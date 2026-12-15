-- Paying for a plan with the WashWiz admin's own GCash QR.
-- The admin uploads their QR (public picture, it only receives money). An owner pays it in their GCash app, then sends the
-- 13-digit GCash reference number and a screenshot of the receipt. The payment waits ("submitted") until the admin checks
-- their GCash and confirms it, which starts the plan exactly like a PayMongo payment, or rejects it with a reason.

-- ---------- the admin's GCash details: one row ----------
create table if not exists public.payment_settings (
  id int primary key default 1 check (id = 1),
  gcash_name text,
  gcash_number text,
  qr_path text,                                      -- file in the payment-qr bucket
  updated_at timestamptz not null default now()
);
insert into public.payment_settings (id) values (1) on conflict (id) do nothing;
alter table public.payment_settings enable row level security;
drop policy if exists "signed-in users see payment settings" on public.payment_settings;
create policy "signed-in users see payment settings" on public.payment_settings for select to authenticated using (true);
revoke all on public.payment_settings from anon, authenticated;
grant select on public.payment_settings to authenticated;

create or replace function public.set_gcash_details(p_name text, p_number text, p_qr_path text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the WashWiz admin can change the GCash details.'; end if;
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'Enter the GCash account name.'; end if;
  if p_qr_path is not null and not exists (select 1 from storage.objects where bucket_id = 'payment-qr' and name = p_qr_path) then
    raise exception 'Upload the QR picture first.';
  end if;
  update public.payment_settings set
    gcash_name = trim(p_name),
    gcash_number = nullif(trim(coalesce(p_number, '')), ''),
    qr_path = coalesce(p_qr_path, qr_path),
    updated_at = now()
  where id = 1;
end $$;

-- ---------- pictures ----------
-- payment-qr: the admin's QR, readable by anyone (owners scan it). payment-proofs: owners' receipt screenshots, private.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('payment-qr', 'payment-qr', true, 5242880, array['image/png', 'image/jpeg', 'image/webp']),
  ('payment-proofs', 'payment-proofs', false, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "admin uploads the gcash qr" on storage.objects;
create policy "admin uploads the gcash qr" on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-qr' and (select public.is_admin()));
drop policy if exists "admin replaces the gcash qr" on storage.objects;
create policy "admin replaces the gcash qr" on storage.objects for update to authenticated
  using (bucket_id = 'payment-qr' and (select public.is_admin()));
drop policy if exists "admin removes the gcash qr" on storage.objects;
create policy "admin removes the gcash qr" on storage.objects for delete to authenticated
  using (bucket_id = 'payment-qr' and (select public.is_admin()));

-- An owner uploads receipts only into their own shop's folder: payment-proofs/<shop id>/<file>.
create or replace function public.owns_shop_folder(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and role = 'owner' and status = 'active'
                 and shop_id = split_part(p_name, '/', 1));
$$;
drop policy if exists "owner uploads payment proof" on storage.objects;
create policy "owner uploads payment proof" on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-proofs' and (select public.owns_shop_folder(name)));
drop policy if exists "owner and admin see payment proof" on storage.objects;
create policy "owner and admin see payment proof" on storage.objects for select to authenticated
  using (bucket_id = 'payment-proofs' and ((select public.is_admin()) or (select public.owns_shop_folder(name))));

-- ---------- payments: the new states and details ----------
alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments add constraint payments_method_check check (method in ('gcash', 'qrph', 'gcash_qr'));
alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check
  check (status in ('pending', 'submitted', 'paid', 'rejected', 'failed', 'expired', 'refunded'));
alter table public.payments
  add column if not exists gcash_reference text,
  add column if not exists proof_path text,
  add column if not exists review_note text,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid references auth.users (id) on delete set null;
-- One GCash reference number pays for one plan.
create unique index if not exists payments_gcash_reference_once on public.payments (gcash_reference)
  where gcash_reference is not null and status in ('submitted', 'paid');

-- The super admin sees every payment (the owner policy already lets owners see their shop's).
drop policy if exists "admin sees payments" on public.payments;
create policy "admin sees payments" on public.payments for select to authenticated using ((select public.is_admin()));

-- ---------- the owner sends a GCash payment ----------
create or replace function public.submit_gcash_payment(p_shop text, p_plan text, p_reference text, p_proof_path text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.plans;
  v_id uuid := gen_random_uuid();
  v_ref text;
  v_gcash text := regexp_replace(coalesce(p_reference, ''), '\s', '', 'g');
begin
  if not exists (select 1 from public.staff where user_id = auth.uid() and role = 'owner' and status = 'active' and shop_id = p_shop) then
    raise exception 'Only the shop''s owner can pay for its plan.';
  end if;
  if p_plan is null or p_plan not in ('monthly', 'yearly') then raise exception 'Pick Monthly or Yearly.'; end if;
  select * into v_plan from public.plans where id = p_plan;
  if not found or not v_plan.active or v_plan.price is null or v_plan.price <= 0 then raise exception 'This plan isn''t on sale yet.'; end if;
  if (select qr_path from public.payment_settings where id = 1) is null then
    raise exception 'GCash payment isn''t ready yet. Message WashWiz on Support.';
  end if;
  if v_gcash !~ '^[0-9]{13}$' then raise exception 'Enter the 13-digit reference number from your GCash receipt.'; end if;
  if p_proof_path is null or split_part(p_proof_path, '/', 1) <> p_shop
     or not exists (select 1 from storage.objects where bucket_id = 'payment-proofs' and name = p_proof_path) then
    raise exception 'Attach a screenshot of your GCash receipt.';
  end if;
  perform 1 from public.shops where id = p_shop for update;
  if (select count(*) from public.payments where shop_id = p_shop and status = 'submitted') >= 3 then
    raise exception 'You already have payments waiting for WashWiz to check. Please wait for those first.';
  end if;
  if exists (select 1 from public.payments where gcash_reference = v_gcash and status in ('submitted', 'paid')) then
    raise exception 'This GCash reference number was already sent.';
  end if;
  v_ref := 'WW-' || upper(left(replace(v_id::text, '-', ''), 8));
  insert into public.payments (id, user_id, shop_id, plan_id, amount, reference, method, status, gcash_reference, proof_path, livemode)
  values (v_id, auth.uid(), p_shop, p_plan, v_plan.price, v_ref, 'gcash_qr', 'submitted', v_gcash, p_proof_path, true);
  return json_build_object('payment_id', v_id, 'reference', v_ref, 'amount', v_plan.price, 'plan_name', v_plan.name);
end $$;

-- ---------- the admin confirms (starts the plan) or rejects ----------
create or replace function public.review_gcash_payment(p_payment uuid, p_approve boolean, p_note text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_pay public.payments;
  v_period interval;
  v_first boolean;
  v_ends timestamptz;
begin
  if not public.is_admin() then raise exception 'Only the WashWiz admin can check GCash payments.'; end if;
  select * into v_pay from public.payments where id = p_payment for update;
  if not found or v_pay.method is distinct from 'gcash_qr' then raise exception 'Pick a GCash payment.'; end if;
  if v_pay.status <> 'submitted' then raise exception 'This payment was already checked.'; end if;

  if not coalesce(p_approve, false) then
    if nullif(trim(coalesce(p_note, '')), '') is null then raise exception 'Say why, so the owner can fix it.'; end if;
    update public.payments set status = 'rejected', review_note = trim(p_note), reviewed_at = now(), reviewed_by = auth.uid()
    where id = v_pay.id;
    return json_build_object('payment_id', v_pay.id, 'shop_id', v_pay.shop_id, 'status', 'rejected');
  end if;

  perform 1 from public.shops where id = v_pay.shop_id for update;
  v_first := not exists (select 1 from public.payments where shop_id = v_pay.shop_id and status = 'paid');
  select period into v_period from public.plans where id = v_pay.plan_id;
  update public.payments set status = 'paid', paid_at = now(), reviewed_at = now(), reviewed_by = auth.uid(),
    review_note = nullif(trim(coalesce(p_note, '')), '')
  where id = v_pay.id;
  update public.shops set
    plan_id = v_pay.plan_id,
    plan_ends_at = greatest(now(), coalesce(plan_ends_at, now())) + v_period,
    status = case when status = 'Expired' then coalesce(status_before_expiry, 'Paused') else status end,
    status_before_expiry = case when status = 'Expired' then null else status_before_expiry end
  where id = v_pay.shop_id
  returning plan_ends_at into v_ends;
  return json_build_object('payment_id', v_pay.id, 'shop_id', v_pay.shop_id, 'status', 'paid', 'first_paid', v_first, 'plan_ends_at', v_ends);
end $$;

revoke all on function public.set_gcash_details(text, text, text) from public, anon;
revoke all on function public.submit_gcash_payment(text, text, text, text) from public, anon;
revoke all on function public.review_gcash_payment(uuid, boolean, text) from public, anon;
revoke all on function public.owns_shop_folder(text) from public, anon;
grant execute on function public.set_gcash_details(text, text, text) to authenticated;
grant execute on function public.submit_gcash_payment(text, text, text, text) to authenticated;
grant execute on function public.review_gcash_payment(uuid, boolean, text) to authenticated;
grant execute on function public.owns_shop_folder(text) to authenticated;
