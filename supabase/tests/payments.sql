-- Payments: start a payment, record PayMongo-confirmed payments, prices. One transaction, rolled back.
-- Run: paste into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;
create temporary table pay_ids (k text primary key, v text) on commit drop;
grant all on pay_ids to anon, authenticated, service_role;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('d0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pay.owner@washwiz.test', '', '{}', '{}', now(), now()),
  ('d0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pay.staff@washwiz.test', '', '{}', '{}', now(), now()),
  ('d0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pay.owner.b@washwiz.test', '', '{}', '{}', now(), now()),
  ('d0000000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pay.admin@washwiz.test', '', '{}', '{}', now(), now()),
  ('d0000000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pay.owner.c@washwiz.test', '', '{}', '{}', now(), now());
insert into public.shops (id, name, address, status, services) values
  ('test-pay', 'Pay Laundry', '1 Pay St', 'Active', '[]'::jsonb),
  ('test-pay-b', 'Pay Laundry B', '2 Pay St', 'Active', '[]'::jsonb),
  ('test-pay-c', 'Pay Laundry C', '3 Pay St', 'Paused', '[]'::jsonb);
-- test-pay: on its free day with 10 days left. b and c: plans that just ended.
update public.shops set plan_id = 'free_day', free_day_used = true, plan_ends_at = now() + interval '10 days' where id = 'test-pay';
update public.shops set plan_id = 'monthly', plan_ends_at = now() - interval '1 minute' where id in ('test-pay-b', 'test-pay-c');
update public.staff set role = 'owner', status = 'active', shop_id = 'test-pay' where user_id = 'd0000000-0000-4000-8000-000000000001';
update public.staff set role = 'staff', status = 'active', shop_id = 'test-pay' where user_id = 'd0000000-0000-4000-8000-000000000002';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-pay-b' where user_id = 'd0000000-0000-4000-8000-000000000003';
update public.staff set role = 'admin', status = 'active', shop_id = null where user_id = 'd0000000-0000-4000-8000-000000000004';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-pay-c' where user_id = 'd0000000-0000-4000-8000-000000000005';
update public.plans set price = 499, active = true where id = 'monthly';
update public.plans set price = null, active = true where id = 'yearly';
update public.plans set active = true where id = 'free_day';
select public.expire_plans();
insert into pay_ids values ('old_end', (select plan_ends_at::text from public.shops where id = 'test-pay'));

-- ---------- the owner starts payments; nobody else can ----------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare r json; v_msg text; begin
  r := public.begin_plan_payment('test-pay', 'monthly');
  assert (r->>'amount')::numeric = 499, 'owner_begins_payment: amount ' || r::text;
  assert r->>'reference' = 'WW-' || upper(left(replace(r->>'payment_id', '-', ''), 8)), 'owner_begins_payment: reference ' || r::text;
  assert r->>'plan_name' = 'Monthly', 'owner_begins_payment: plan_name';
  assert (select status from public.payments where id = (r->>'payment_id')::uuid) = 'pending', 'owner_begins_payment: pending';
  insert into pay_ids values ('p1', r->>'payment_id');
  insert into pay_ids values ('p2', public.begin_plan_payment('test-pay', 'monthly')->>'payment_id');

  v_msg := '';
  begin perform public.begin_plan_payment('test-pay', 'yearly'); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'This plan isn''t on sale yet.', 'price_null_refused: ' || v_msg;
  v_msg := '';
  begin perform public.begin_plan_payment('test-pay', 'free_day'); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Pick Monthly or Yearly.', 'free_day_refused: ' || v_msg;

  assert (select count(*) from public.payments where shop_id = 'test-pay') = 2, 'owner_sees_own_payments';
end $$;

-- staff of the shop, another owner, the super admin: refused, and they see nothing
do $$ declare v_user text; v_msg text; begin
  foreach v_user in array array['d0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000003', 'd0000000-0000-4000-8000-000000000004'] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    v_msg := '';
    begin perform public.begin_plan_payment('test-pay', 'monthly'); exception when others then v_msg := sqlerrm; end;
    assert v_msg = 'Only the shop''s owner can pay for its plan.', 'non_owner_refused: ' || v_user || ' ' || v_msg;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
  assert (select count(*) from public.payments) = 0, 'staff_and_others_see_no_payments: staff';
  perform set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
  assert (select count(*) from public.payments where shop_id = 'test-pay') = 0, 'staff_and_others_see_no_payments: other owner';
end $$;

-- authenticated users cannot call the service-only functions
do $$ declare v_msg text; begin
  v_msg := '';
  begin perform public.record_payment_paid('cs_x', 'pay_x', 49900, 'gcash', false); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call_service_rpcs: record ' || v_msg;
  v_msg := '';
  begin perform public.internal_secret(); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call_service_rpcs: secret ' || v_msg;
  v_msg := '';
  begin perform public.expire_stale_payments(); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call_service_rpcs: expire ' || v_msg;
  v_msg := '';
  begin perform public.attach_checkout(gen_random_uuid(), 'cs_x'); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call_service_rpcs: attach ' || v_msg;
end $$;

-- ---------- PayMongo confirms ----------
reset role;
set local role service_role;
do $$ declare r json; v_old timestamptz; v_end timestamptz; v_msg text; begin
  v_old := (select v from pay_ids where k = 'old_end')::timestamptz;
  perform public.attach_checkout((select v from pay_ids where k = 'p1')::uuid, 'cs_test_p1');
  perform public.attach_checkout((select v from pay_ids where k = 'p2')::uuid, 'cs_test_p2');
  assert length(public.internal_secret()) = 64, 'internal_secret_exists';

  v_msg := '';
  begin perform public.record_payment_paid('cs_nope', 'pay_nope', 49900, 'gcash', false); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Unknown checkout session.', 'unknown_session_refused: ' || v_msg;
  v_msg := '';
  begin perform public.record_payment_paid('cs_test_p1', 'pay_1', 100, 'gcash', false); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Paid amount does not match.', 'wrong_amount_refused: ' || v_msg;

  r := public.record_payment_paid('cs_test_p1', 'pay_1', 49900, 'gcash', false);
  assert (r->>'first_paid')::boolean and not (r->>'already_paid')::boolean, 'first_paid_only_once: first ' || r::text;
  v_end := (select plan_ends_at from public.shops where id = 'test-pay');
  assert v_end = v_old + interval '1 month', 'renewal_extends_from_end: ' || v_end::text || ' vs ' || v_old::text;
  assert (select plan_id from public.shops where id = 'test-pay') = 'monthly', 'renewal_extends_from_end: plan id';
  assert (select status || method || payment_id || livemode::text from public.payments where checkout_session_id = 'cs_test_p1') = 'paidgcashpay_1false', 'payment_marked_paid';

  r := public.record_payment_paid('cs_test_p1', 'pay_1', 49900, 'gcash', false);
  assert (r->>'already_paid')::boolean, 'paid_twice_extends_once: flag';
  assert (select plan_ends_at from public.shops where id = 'test-pay') = v_end, 'paid_twice_extends_once: end unchanged';

  -- p2 sits pending for 25 hours, the cleanup expires it, then PayMongo's paid event arrives late
  update public.payments set created_at = now() - interval '25 hours' where checkout_session_id = 'cs_test_p2';
  assert public.expire_stale_payments() >= 1, 'stale_payments_expire';
  assert (select status from public.payments where checkout_session_id = 'cs_test_p2') = 'expired', 'stale_payments_expire: status';
  r := public.record_payment_paid('cs_test_p2', 'pay_2', 49900, 'qrph', true);
  assert (select status from public.payments where checkout_session_id = 'cs_test_p2') = 'paid', 'late_paid_after_expiry_accepted';
  assert not (r->>'first_paid')::boolean, 'first_paid_only_once: second';
  assert (select plan_ends_at from public.shops where id = 'test-pay') = v_end + interval '1 month', 'late_paid_after_expiry_accepted: extended';
end $$;

-- ---------- expired shops: price changes mid-checkout, status comes back ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
insert into pay_ids values ('pb', public.begin_plan_payment('test-pay-b', 'monthly')->>'payment_id');
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000005', 'role', 'authenticated')::text, true);
insert into pay_ids values ('pc', public.begin_plan_payment('test-pay-c', 'monthly')->>'payment_id');
reset role;
update public.plans set price = 599 where id = 'monthly';
set local role service_role;
do $$ declare v_msg text; begin
  assert (select status || '/' || status_before_expiry from public.shops where id = 'test-pay-b') = 'Expired/Active', 'setup: b expired';
  perform public.attach_checkout((select v from pay_ids where k = 'pb')::uuid, 'cs_test_pb');
  perform public.attach_checkout((select v from pay_ids where k = 'pc')::uuid, 'cs_test_pc');
  v_msg := '';
  begin perform public.record_payment_paid('cs_test_pb', 'pay_b', 59900, 'gcash', false); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Paid amount does not match.', 'price_change_mid_checkout_uses_saved_amount: new price refused ' || v_msg;
  perform public.record_payment_paid('cs_test_pb', 'pay_b', 49900, 'gcash', false);
  assert (select amount from public.payments where checkout_session_id = 'cs_test_pb') = 499, 'price_change_mid_checkout_uses_saved_amount: amount kept';
  assert (select status from public.shops where id = 'test-pay-b') = 'Active', 'renewal_after_expiry_restores_status: Active';
  assert (select plan_ends_at from public.shops where id = 'test-pay-b') between now() + interval '1 month' - interval '1 minute' and now() + interval '1 month' + interval '1 minute',
    'renewal_after_expiry_restores_status: from now';
  perform public.record_payment_paid('cs_test_pc', 'pay_c', 49900, 'qrph', false);
  assert (select status from public.shops where id = 'test-pay-c') = 'Paused', 'renewal_after_expiry_restores_status: Paused';
end $$;

-- ---------- attempt limit ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000005', 'role', 'authenticated')::text, true);
do $$ declare i int; v_msg text := ''; begin
  for i in 1..5 loop perform public.begin_plan_payment('test-pay-c', 'monthly'); end loop;
  begin perform public.begin_plan_payment('test-pay-c', 'monthly'); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Too many payment attempts. Try again in an hour.', 'sixth_attempt_refused: ' || v_msg;
end $$;

-- ---------- prices: super admin only, within PayMongo's range ----------
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare v_msg text := ''; n int; begin
  begin perform public.set_plan('monthly', 300, true); exception when others then v_msg := sqlerrm; end;
  assert v_msg <> '', 'set_plan_rules: owner refused';
  v_msg := '';
  begin update public.plans set price = 1 where id = 'monthly'; get diagnostics n = row_count;
  exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'set_plan_rules: no direct update ' || v_msg;
end $$;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000004', 'role', 'authenticated')::text, true);
do $$ declare v_msg text; v_bad numeric; begin
  foreach v_bad in array array[19.99, 100000.01, 0] loop
    v_msg := '';
    begin perform public.set_plan('yearly', v_bad, true); exception when others then v_msg := sqlerrm; end;
    assert v_msg = 'Enter a price from ₱20 to ₱100,000.', 'set_plan_rules: ' || v_bad || ' ' || v_msg;
  end loop;
  v_msg := '';
  begin perform public.set_plan('free_day', 5, true); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Enter a price from ₱20 to ₱100,000.', 'set_plan_rules: free day price ' || v_msg;
  perform public.set_plan('yearly', 4990, true);
  assert (select price from public.plans where id = 'yearly') = 4990, 'set_plan_rules: 4990 saved';
  perform public.set_plan('yearly', null, true);
  assert (select price from public.plans where id = 'yearly') is null, 'set_plan_rules: null saved';
  perform public.set_plan('free_day', 0, false);
  assert not (select active from public.plans where id = 'free_day'), 'set_plan_rules: free day off';
end $$;

-- ---------- free day switched off ----------
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-000000000005', 'role', 'authenticated')::text, true);
do $$ declare v_msg text := ''; begin
  begin perform public.start_free_day('test-pay-c'); exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'The free day isn''t offered right now.', 'free_day_off_refused: ' || v_msg;
end $$;

reset role;
rollback;
