-- A shop accepts or declines a customer's booking request; a decline needs a reason the customer can read. One transaction, rolled back.
-- Run: paste into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('f0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'br.owner@washwiz.test', '', '{}', '{}', now(), now()),
  ('f0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'br.staff@washwiz.test', '', '{}', '{}', now(), now()),
  ('f0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'br.other@washwiz.test', '', '{}', '{}', now(), now());
insert into public.shops (id, name, address, status, services, plan_id, plan_ends_at) values
  ('test-br', 'BR Laundry', '1 BR St', 'Active', '[]'::jsonb, 'monthly', now() + interval '5 days'),
  ('test-br-b', 'BR Laundry B', '2 BR St', 'Active', '[]'::jsonb, 'monthly', now() + interval '5 days');
update public.staff set role = 'owner', status = 'active', shop_id = 'test-br' where user_id = 'f0000000-0000-4000-8000-000000000001';
update public.staff set role = 'staff', status = 'active', shop_id = 'test-br' where user_id = 'f0000000-0000-4000-8000-000000000002';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-br-b' where user_id = 'f0000000-0000-4000-8000-000000000003';
insert into public.bookings (id, shop_id, facility, customer, service, status, source, booking_date, booking_time) values
  ('WI-BRTEST0001', 'test-br', 'BR Laundry', 'Ana Cruz', 'Wash', 'Requested', 'customer', current_date, '10:00 AM'),
  ('WI-BRTEST0002', 'test-br', 'BR Laundry', 'Ben Reyes', 'Wash', 'Requested', 'customer', current_date, '11:00 AM'),
  ('WI-BRTEST0003', 'test-br', 'BR Laundry', 'Cara Lim', 'Wash', 'In Cycle', 'customer', current_date, '9:00 AM');

-- ---------- customers (not signed in) can't answer requests ----------
set local role anon;
do $$ declare v_msg text; begin
  begin perform public.respond_to_booking('WI-BRTEST0001', true, null); assert false, 'anon: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'permission denied%', 'anon: ' || v_msg; end;
end $$;

set local role authenticated;

-- ---------- another shop's owner can't answer this shop's requests ----------
select set_config('request.jwt.claims', json_build_object('sub', 'f0000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
do $$ declare v_msg text; begin
  begin perform public.respond_to_booking('WI-BRTEST0001', true, null); assert false, 'other_shop: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg = 'Booking not found.', 'other_shop: ' || v_msg; end;
end $$;

-- ---------- staff of the shop: decline needs a reason, accept works once ----------
select set_config('request.jwt.claims', json_build_object('sub', 'f0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
do $$ declare v_msg text; v json; begin
  begin perform public.respond_to_booking('WI-BRTEST0001', false, '   '); assert false, 'no_reason: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Say why%', 'no_reason: ' || v_msg; end;

  begin perform public.respond_to_booking('WI-BRTEST0001', false, repeat('x', 201)); assert false, 'long_reason: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg like 'Keep the reason%', 'long_reason: ' || v_msg; end;

  v := public.respond_to_booking('WI-BRTEST0001', true, 'ignored');
  assert v->>'status' = 'Confirmed', 'accept: ' || v::text;
  assert v->>'decline_reason' is null, 'accept keeps no reason: ' || v::text;

  begin perform public.respond_to_booking('WI-BRTEST0001', false, 'Too late'); assert false, 'answered_twice: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg = 'This request was already answered.', 'answered_twice: ' || v_msg; end;

  -- only waiting requests can be answered
  begin perform public.respond_to_booking('WI-BRTEST0003', false, 'No machine'); assert false, 'in_cycle: allowed';
  exception when assert_failure then raise; when others then get stacked diagnostics v_msg = message_text;
    assert v_msg = 'This request was already answered.', 'in_cycle: ' || v_msg; end;
end $$;

-- ---------- the owner declines with a reason ----------
select set_config('request.jwt.claims', json_build_object('sub', 'f0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare v json; begin
  v := public.respond_to_booking('WI-BRTEST0002', false, '  No machine available at that time  ');
  assert v->>'status' = 'Declined', 'decline: ' || v::text;
  assert v->>'decline_reason' = 'No machine available at that time', 'decline reason trimmed: ' || v::text;
end $$;

-- ---------- the customer sees the answer and the reason with their number and name ----------
set local role anon;
do $$ declare v json; begin
  v := public.get_booking('wi-brtest0002', 'ben reyes');
  assert v->>'status' = 'Declined', 'customer sees declined: ' || coalesce(v::text, 'null');
  assert v->>'decline_reason' = 'No machine available at that time', 'customer sees reason: ' || v::text;
  v := public.get_booking('WI-BRTEST0001', 'Ana Cruz');
  assert v->>'status' = 'Confirmed', 'customer sees accepted: ' || coalesce(v::text, 'null');
end $$;

reset role;
select 'booking response: all passed' as result;
rollback;
