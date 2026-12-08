-- Plans, shop applications, and each shop's plan. New accounts apply; the super admin approves or declines.

-- ---------- plans ----------
create table if not exists public.plans (
  id text primary key check (id in ('free_day', 'monthly', 'yearly')),
  name text not null,
  price numeric(10, 2) check (price is null or price >= 0),   -- null = not on sale yet
  period interval not null,
  active boolean not null default true,
  sort_order int not null default 0
);
insert into public.plans (id, name, price, period, sort_order) values
  ('free_day', 'Free day', 0, interval '1 day', 1),
  ('monthly', 'Monthly', null, interval '1 month', 2),
  ('yearly', 'Yearly', null, interval '1 year', 3)
on conflict (id) do nothing;
alter table public.plans enable row level security;
drop policy if exists "everyone sees plans" on public.plans;
create policy "everyone sees plans" on public.plans for select using (true);
drop policy if exists "super admin edits plans" on public.plans;
create policy "super admin edits plans" on public.plans for update
  using ((select public.is_admin())) with check ((select public.is_admin()));
grant select on public.plans to anon, authenticated;
grant update (price, active) on public.plans to authenticated;

-- ---------- shops carry their plan ----------
alter table public.shops add column if not exists plan_id text references public.plans (id);
alter table public.shops add column if not exists plan_ends_at timestamptz;
alter table public.shops add column if not exists free_day_used boolean not null default false;
alter table public.shops add column if not exists status_before_expiry text;
alter table public.shops drop constraint if exists shops_status_check;
alter table public.shops add constraint shops_status_check check (status in ('Active', 'Paused', 'Expired'));
-- The three demo shops stay on for demos.
update public.shops set plan_ends_at = '2099-12-31 00:00:00+00' where id in ('bluewater', 'spin-city', 'fresh-fold') and plan_ends_at is null;

-- ---------- applications ----------
create table if not exists public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  email text,
  owner_name text not null,
  phone text not null,
  shop_name text not null,
  address text not null,
  area text not null default '',
  answers jsonb not null default '{}'::jsonb,
  status text not null default 'submitted' check (status in ('submitted', 'approved', 'declined')),
  decline_reason text,
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  shop_id text references public.shops (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.applications enable row level security;
drop policy if exists "applicant or super admin sees application" on public.applications;
create policy "applicant or super admin sees application" on public.applications for select
  using (user_id = (select auth.uid()) or (select public.is_admin()));
grant select on public.applications to authenticated;

-- ---------- helpers and actions ----------
-- A readable, unique shop id from a shop name: "Ñ Laundry" -> "n-laundry", taken ids get -2, -3...
create or replace function public.make_shop_id(p_name text)
returns text language plpgsql stable set search_path = '' as $$
declare
  v_base text;
  v_id text;
  n int := 1;
begin
  v_base := translate(lower(coalesce(p_name, '')), 'áàâäãåéèêëíìîïóòôöõúùûüñç', 'aaaaaaeeeeiiiiooooouuuunc');
  v_base := trim(both '-' from regexp_replace(v_base, '[^a-z0-9]+', '-', 'g'));
  v_base := trim(both '-' from left(v_base, 32));
  if length(v_base) < 2 then v_base := 'shop'; end if;
  v_id := v_base;
  while exists (select 1 from public.shops where id = v_id) loop
    n := n + 1;
    v_id := v_base || '-' || n;
  end loop;
  return v_id;
end $$;
revoke all on function public.make_shop_id(text) from public, anon, authenticated;

create or replace function public.submit_application(p_owner_name text, p_phone text, p_shop_name text, p_address text, p_area text, p_answers jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_staff public.staff;
  v_id uuid;
begin
  select * into v_staff from public.staff where user_id = v_me;
  if not found or v_staff.role <> 'staff' or v_staff.status <> 'pending' or v_staff.shop_id is not null then
    raise exception 'Only a new account that has no shop yet can apply.';
  end if;
  if length(trim(coalesce(p_owner_name, ''))) not between 1 and 200 then raise exception 'Enter your full name.'; end if;
  if length(trim(coalesce(p_phone, ''))) not between 1 and 40 then raise exception 'Enter your mobile number.'; end if;
  if length(trim(coalesce(p_shop_name, ''))) not between 1 and 100 then raise exception 'Enter your shop name.'; end if;
  if length(trim(coalesce(p_address, ''))) not between 1 and 200 then raise exception 'Enter your shop''s street address.'; end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then p_answers := '{}'::jsonb; end if;
  if length(p_answers::text) > 5000 then raise exception 'Your answers are too long.'; end if;

  insert into public.applications as a (user_id, email, owner_name, phone, shop_name, address, area, answers)
  values (v_me, (select email from auth.users where id = v_me), trim(p_owner_name), trim(p_phone), trim(p_shop_name),
          trim(p_address), left(trim(coalesce(p_area, '')), 200), p_answers)
  on conflict (user_id) do update set
    owner_name = excluded.owner_name, phone = excluded.phone, shop_name = excluded.shop_name,
    address = excluded.address, area = excluded.area, answers = excluded.answers,
    status = 'submitted', decline_reason = null, decided_by = null, decided_at = null, updated_at = now()
    where a.status <> 'approved'
  returning id into v_id;
  if v_id is null then raise exception 'This application was already approved.'; end if;
  return v_id;
end $$;
revoke all on function public.submit_application(text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.submit_application(text, text, text, text, text, jsonb) to authenticated;

create or replace function public.review_application(p_id uuid, p_approve boolean, p_reason text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_app public.applications;
  v_shop text;
begin
  if not public.is_admin() then raise exception 'Only the WashWiz super admin can review applications.'; end if;
  select * into v_app from public.applications where id = p_id for update;
  if not found then raise exception 'Application not found.'; end if;
  if v_app.status <> 'submitted' then raise exception 'This application was already reviewed.'; end if;

  if p_approve then
    v_shop := public.make_shop_id(v_app.shop_name);
    insert into public.shops (id, name, address, area, status, sort_order)
    values (v_shop, left(v_app.shop_name, 100), left(v_app.address, 200), left(v_app.area, 200), 'Paused',
            (select coalesce(max(sort_order), 0) + 1 from public.shops));
    update public.staff set role = 'owner', status = 'active', shop_id = v_shop, name = coalesce(name, left(v_app.owner_name, 80))
      where user_id = v_app.user_id;
    update public.applications set status = 'approved', shop_id = v_shop, decided_by = auth.uid(), decided_at = now(), updated_at = now()
      where id = p_id;
  else
    if length(trim(coalesce(p_reason, ''))) not between 1 and 300 then raise exception 'Write a reason. It''s emailed to the applicant.'; end if;
    update public.applications set status = 'declined', decline_reason = trim(p_reason), decided_by = auth.uid(), decided_at = now(), updated_at = now()
      where id = p_id;
  end if;
  return json_build_object('application_id', p_id, 'status', case when p_approve then 'approved' else 'declined' end, 'shop_id', v_shop);
end $$;
revoke all on function public.review_application(uuid, boolean, text) from public, anon;
grant execute on function public.review_application(uuid, boolean, text) to authenticated;

alter publication supabase_realtime add table public.applications;
