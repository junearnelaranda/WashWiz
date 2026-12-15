-- Paying with the admin's GCash QR: owner sends reference + screenshot, admin confirms or rejects. One transaction, rolled back.
-- Run: paste into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;
create temporary table gq (k text primary key, v text) on commit drop;
grant all on gq to anon, authenticated, service_role;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('e0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gq.owner@washwiz.test', '', '{}', '{}', now(), now()),
  ('e0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gq.staff@washwiz.test', '', '{}', '{}', now(), now()),
  ('e0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gq.other@washwiz.test', '', '{}', '{}', now(), now()),
  ('e0000000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gq.admin@washwiz.test', '', '{}', '{}', now(), now());
insert into public.shops (id, name, address, status, services) values
  ('test-gq', 'GQ Laundry', '1 GQ St', 'Expired', '[]'::jsonb),
  ('test-gq-b', 'GQ Laundry B', '2 GQ St', 'Active', '[]'::jsonb);
update public.shops set plan_id = 'monthly', plan_ends_at = now() - interval '1 day', status_before_expiry = 'Active' where id = 'test-gq';
update public.shops set plan_id = 'monthly', plan_ends_at = now() + interval '5 days' where id = 'test-gq-b';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-gq' where user_id = 'e0000000-0000-4000-8000-000000000001';
update public.staff set role = 'staff', status = 'active', shop_id = 'test-gq' where user_id = 'e0000000-0000-4000-8000-000000000002';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-gq-b' where user_id = 'e0000000-0000-4000-8000-000000000003';
update public.staff set role = 'admin', status = 'active', shop_id = null where user_id = 'e0000000-0000-4000-8000-000000000004';
update public.plans set price = 499, active = true where id = 'monthly';
update public.payment_settings set qr_path = null where id = 1;
insert into storage.objects (bucket_id, name) values
  ('payment-qr', 'gcash-test.png'),
  ('payment-proofs', 'test-gq/receipt-1.png'),
  ('payment-proofs', 'test-gq/receipt-2.png'),
  ('payment-proofs', 'test-gq-b/receipt-b.png');

set local role authenticated;

-- ---------- before the admin sets up GCash, owners can't pay with it ----------
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare v_msg text; begin
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '1234567890123', 'test-gq/receipt-1.png'); assert false, 'not_ready: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'GCash payment isn''t ready yet%', 'not_ready: ' || v_msg; end;
  -- and can't set it up themselves
  begin perform public.set_gcash_details('Owner', null, 'gcash-test.png'); assert false, 'owner_sets_qr: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Only the WashWiz admin%', 'owner_sets_qr: ' || v_msg; end;
end $$;

-- ---------- the admin sets up GCash ----------
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000004', 'role', 'authenticated')::text, true);
do $$ begin
  perform public.set_gcash_details(' June Arnel A. ', '0968 725 0000', 'gcash-test.png');
  assert (select gcash_name from public.payment_settings) = 'June Arnel A.', 'admin_sets_qr: name';
  assert (select qr_path from public.payment_settings) = 'gcash-test.png', 'admin_sets_qr: path';
  -- saving the name again keeps the QR
  perform public.set_gcash_details('June Arnel A.', null, null);
  assert (select qr_path from public.payment_settings) = 'gcash-test.png', 'admin_keeps_qr';
end $$;

-- ---------- owners see the GCash details ----------
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare r json; v_msg text; begin
  assert (select qr_path from public.payment_settings) = 'gcash-test.png', 'owner_sees_qr';

  -- bad input is refused
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '12345', 'test-gq/receipt-1.png'); assert false, 'short_ref: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Enter the 13-digit reference%', 'short_ref: ' || v_msg; end;
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '1234567890123', 'test-gq/missing.png'); assert false, 'no_proof: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Attach a screenshot%', 'no_proof: ' || v_msg; end;
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '1234567890123', 'test-gq-b/receipt-b.png'); assert false, 'other_shop_proof: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Attach a screenshot%', 'other_shop_proof: ' || v_msg; end;
  begin perform public.submit_gcash_payment('test-gq-b', 'monthly', '1234567890123', 'test-gq-b/receipt-b.png'); assert false, 'other_shop: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Only the shop''s owner%', 'other_shop: ' || v_msg; end;

  -- a good one waits for the admin; spaces in the reference are fine
  r := public.submit_gcash_payment('test-gq', 'monthly', '1234 567 890123', 'test-gq/receipt-1.png');
  insert into gq values ('first', r->>'payment_id');
  assert (r->>'amount')::numeric = 499, 'submit: amount';
  assert (select status from public.payments where id = (r->>'payment_id')::uuid) = 'submitted', 'submit: status';
  assert (select gcash_reference from public.payments where id = (r->>'payment_id')::uuid) = '1234567890123', 'submit: reference';
  assert (select method from public.payments where id = (r->>'payment_id')::uuid) = 'gcash_qr', 'submit: method';
  assert (select plan_ends_at < now() from public.shops where id = 'test-gq'), 'submit: plan not started yet';

  -- the same reference can't be sent twice
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '1234567890123', 'test-gq/receipt-2.png'); assert false, 'dup_ref: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'This GCash reference number was already sent%', 'dup_ref: ' || v_msg; end;

  -- owners can't confirm their own payment
  begin perform public.review_gcash_payment((r->>'payment_id')::uuid, true, null); assert false, 'owner_confirms: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Only the WashWiz admin%', 'owner_confirms: ' || v_msg; end;

  r := public.submit_gcash_payment('test-gq', 'monthly', '9999999999999', 'test-gq/receipt-2.png');
  insert into gq values ('second', r->>'payment_id');
end $$;

-- staff can't pay
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
do $$ declare v_msg text; begin
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '1111111111111', 'test-gq/receipt-1.png'); assert false, 'staff_pays: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Only the shop''s owner%', 'staff_pays: ' || v_msg; end;
end $$;

-- ---------- the admin confirms one and rejects the other ----------
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000004', 'role', 'authenticated')::text, true);
do $$ declare r json; v_msg text; begin
  assert (select count(*) from public.payments where shop_id = 'test-gq') = 2, 'admin_sees_payments';
  r := public.review_gcash_payment((select v from gq where k = 'first')::uuid, true, null);
  assert r->>'status' = 'paid', 'confirm: status ' || r::text;
  assert (select status from public.payments where id = (select v from gq where k = 'first')::uuid) = 'paid', 'confirm: paid';
  assert (select plan_ends_at between now() + interval '27 days' and now() + interval '32 days' from public.shops where id = 'test-gq'), 'confirm: plan started';
  assert (select status from public.shops where id = 'test-gq') = 'Active', 'confirm: shop back to how it was';

  begin perform public.review_gcash_payment((select v from gq where k = 'first')::uuid, true, null); assert false, 'confirm_twice: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'This payment was already checked%', 'confirm_twice: ' || v_msg; end;

  begin perform public.review_gcash_payment((select v from gq where k = 'second')::uuid, false, '  '); assert false, 'reject_no_reason: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Say why%', 'reject_no_reason: ' || v_msg; end;
  r := public.review_gcash_payment((select v from gq where k = 'second')::uuid, false, 'No payment with this reference in GCash.');
  assert (select status from public.payments where id = (select v from gq where k = 'second')::uuid) = 'rejected', 'reject: status';
  assert (select review_note from public.payments where id = (select v from gq where k = 'second')::uuid) = 'No payment with this reference in GCash.', 'reject: note';
end $$;

-- a rejected reference can be sent again (e.g. after fixing a typo elsewhere)
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ begin
  perform public.submit_gcash_payment('test-gq', 'monthly', '9999999999999', 'test-gq/receipt-2.png');
end $$;

-- anonymous visitors can't do any of it
reset role;
set local role anon;
do $$ declare v_msg text; begin
  begin perform public.submit_gcash_payment('test-gq', 'monthly', '2222222222222', 'test-gq/receipt-1.png'); assert false, 'anon_pays: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'permission denied%', 'anon_pays: ' || v_msg; end;
end $$;

rollback;
