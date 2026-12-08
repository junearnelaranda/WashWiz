-- Payments through PayMongo. Only PayMongo's confirmation (webhook or a server-side session check) marks a payment paid.

-- ---------- payments ----------
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  shop_id text not null references public.shops (id) on delete cascade,
  plan_id text not null references public.plans (id),
  amount numeric(10, 2) not null check (amount > 0),            -- fixed when the payment starts
  currency text not null default 'PHP',
  method text check (method in ('gcash', 'qrph')),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'expired', 'refunded')),
  checkout_session_id text unique,
  payment_id text unique,                                         -- PayMongo pay_…
  reference text not null unique,                                 -- WW-XXXXXXXX, sent to PayMongo
  livemode boolean,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists payments_shop_created on public.payments (shop_id, created_at desc);
alter table public.payments enable row level security;
drop policy if exists "owner and admin see payments" on public.payments;
create policy "owner and admin see payments" on public.payments for select
  using (user_id = (select auth.uid()) or (select public.is_shop_owner(payments.shop_id)));
revoke all on public.payments from anon, authenticated;
grant select on public.payments to authenticated;
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'payments') then
    alter publication supabase_realtime add table public.payments;
  end if;
end $$;

-- ---------- the owner starts a payment ----------
create or replace function public.begin_plan_payment(p_shop text, p_plan text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.plans;
  v_id uuid := gen_random_uuid();
  v_ref text;
begin
  if not exists (select 1 from public.staff where user_id = auth.uid() and role = 'owner' and status = 'active' and shop_id = p_shop) then
    raise exception 'Only the shop''s owner can pay for its plan.';
  end if;
  if p_plan is null or p_plan not in ('monthly', 'yearly') then raise exception 'Pick Monthly or Yearly.'; end if;
  select * into v_plan from public.plans where id = p_plan;
  if not found or not v_plan.active or v_plan.price is null or v_plan.price <= 0 then
    raise exception 'This plan isn''t on sale yet.';
  end if;
  perform 1 from public.shops where id = p_shop for update;
  if (select count(*) from public.payments
      where shop_id = p_shop and status = 'pending' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many payment attempts. Try again in an hour.';
  end if;
  v_ref := 'WW-' || upper(left(replace(v_id::text, '-', ''), 8));
  insert into public.payments (id, user_id, shop_id, plan_id, amount, reference)
  values (v_id, auth.uid(), p_shop, p_plan, v_plan.price, v_ref);
  return json_build_object('payment_id', v_id, 'amount', v_plan.price, 'plan_name', v_plan.name, 'reference', v_ref);
end $$;
revoke all on function public.begin_plan_payment(text, text) from public, anon;
grant execute on function public.begin_plan_payment(text, text) to authenticated;

-- ---------- service-only: PayMongo session bookkeeping ----------
create or replace function public.attach_checkout(p_payment uuid, p_session text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.payments set checkout_session_id = p_session where id = p_payment and status = 'pending';
  if not found then raise exception 'Payment not found.'; end if;
end $$;

create or replace function public.fail_payment(p_payment uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.payments set status = 'failed' where id = p_payment and status = 'pending';
end $$;

-- PayMongo confirmed a payment: mark it paid once, then start or extend the shop's plan.
create or replace function public.record_payment_paid(p_session text, p_payment_id text, p_amount_centavos bigint, p_method text, p_livemode boolean)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_pay public.payments;
  v_period interval;
  v_first boolean;
  v_ends timestamptz;
begin
  select * into v_pay from public.payments where checkout_session_id = p_session for update;
  if not found then raise exception 'Unknown checkout session.'; end if;
  if v_pay.status = 'paid' then
    return json_build_object('payment_id', v_pay.id, 'shop_id', v_pay.shop_id, 'already_paid', true, 'first_paid', false,
      'plan_ends_at', (select plan_ends_at from public.shops where id = v_pay.shop_id));
  end if;
  if p_amount_centavos is distinct from round(v_pay.amount * 100)::bigint then raise exception 'Paid amount does not match.'; end if;
  if v_pay.status not in ('pending', 'expired') then raise exception 'This payment can''t be marked paid.'; end if;

  perform 1 from public.shops where id = v_pay.shop_id for update;
  v_first := not exists (select 1 from public.payments where shop_id = v_pay.shop_id and status = 'paid');
  select period into v_period from public.plans where id = v_pay.plan_id;

  update public.payments set
    status = 'paid',
    method = case when p_method in ('gcash', 'qrph') then p_method else null end,
    payment_id = p_payment_id,
    livemode = coalesce(p_livemode, false),
    paid_at = now()
  where id = v_pay.id;

  update public.shops set
    plan_id = v_pay.plan_id,
    plan_ends_at = greatest(now(), coalesce(plan_ends_at, now())) + v_period,
    status = case when status = 'Expired' then coalesce(status_before_expiry, 'Paused') else status end,
    status_before_expiry = case when status = 'Expired' then null else status_before_expiry end
  where id = v_pay.shop_id
  returning plan_ends_at into v_ends;

  return json_build_object('payment_id', v_pay.id, 'shop_id', v_pay.shop_id, 'already_paid', false, 'first_paid', v_first, 'plan_ends_at', v_ends);
end $$;

-- Checkouts nobody finished within a day. A late paid event is still accepted.
create or replace function public.expire_stale_payments()
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.payments set status = 'expired' where status = 'pending' and created_at < now() - interval '24 hours';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- internal secret for WashWiz's own server-to-server calls ----------
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'washwiz_internal_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'washwiz_internal_secret', 'WashWiz internal calls (webhook and cron to send-email)');
  end if;
end $$;

create or replace function public.internal_secret()
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'washwiz_internal_secret' limit 1;
$$;

do $$ declare f text; begin
  foreach f in array array[
    'public.attach_checkout(uuid, text)', 'public.fail_payment(uuid)',
    'public.record_payment_paid(text, text, bigint, text, boolean)',
    'public.expire_stale_payments()', 'public.internal_secret()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

select cron.schedule('washwiz-expire-payments', '7 * * * *', 'select public.expire_stale_payments();');

-- ---------- prices: super admin only, within PayMongo's range ----------
create or replace function public.set_plan(p_id text, p_price numeric, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the WashWiz super admin can change plans.'; end if;
  if not exists (select 1 from public.plans where id = p_id) then raise exception 'Plan not found.'; end if;
  if p_id = 'free_day' then
    if p_price is distinct from 0 then raise exception 'Enter a price from ₱20 to ₱100,000.'; end if;
  elsif p_price is not null and (p_price < 20 or p_price > 100000) then
    raise exception 'Enter a price from ₱20 to ₱100,000.';
  end if;
  update public.plans set price = round(p_price, 2), active = coalesce(p_active, active) where id = p_id;
end $$;
revoke all on function public.set_plan(text, numeric, boolean) from public, anon;
grant execute on function public.set_plan(text, numeric, boolean) to authenticated;
revoke update on public.plans from authenticated;

-- ---------- Free day can be switched off ----------
create or replace function public.start_free_day(p_shop text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_shop public.shops;
  v_ends timestamptz;
begin
  if not public.is_shop_owner(p_shop) then raise exception 'Only the shop owner can start a plan.'; end if;
  if not coalesce((select active from public.plans where id = 'free_day'), false) then
    raise exception 'The free day isn''t offered right now.';
  end if;
  select * into v_shop from public.shops where id = p_shop for update;
  if not found then raise exception 'Shop not found.'; end if;
  if v_shop.free_day_used then raise exception 'This shop already used its free day.'; end if;
  update public.shops set
    plan_id = 'free_day',
    plan_ends_at = greatest(now(), coalesce(plan_ends_at, now())) + interval '1 day',
    free_day_used = true,
    status = case when status = 'Expired' then coalesce(status_before_expiry, 'Paused') else status end,
    status_before_expiry = case when status = 'Expired' then null else status_before_expiry end
  where id = p_shop
  returning plan_ends_at into v_ends;
  return v_ends;
end $$;
revoke all on function public.start_free_day(text) from public, anon;
grant execute on function public.start_free_day(text) to authenticated;
