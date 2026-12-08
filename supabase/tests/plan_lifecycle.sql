-- Plan lifecycle: Free day, open shop, expiry. One transaction, rolled back.
-- Run: paste into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;
create temporary table life_ids (k text primary key, v text) on commit drop;
grant all on life_ids to anon, authenticated;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('c0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'life.owner@washwiz.test', '', '{}', '{}', now(), now()),
  ('c0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'life.staff@washwiz.test', '', '{}', '{}', now(), now()),
  ('c0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'life.owner2@washwiz.test', '', '{}', '{}', now(), now());
insert into public.shops (id, name, address, status, services) values
  ('test-life', 'Life Laundry', '1 Life St', 'Paused', '[{"name":"Wash & Fold","price":150}]'::jsonb),
  ('test-life-b', 'Life Laundry B', '2 Life St', 'Active', '[{"name":"Wash & Fold","price":150}]'::jsonb);
update public.shops set plan_id = 'monthly', plan_ends_at = now() - interval '1 minute' where id = 'test-life-b';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-life' where user_id = 'c0000000-0000-4000-8000-000000000001';
update public.staff set role = 'staff', status = 'active', shop_id = 'test-life' where user_id = 'c0000000-0000-4000-8000-000000000002';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-life-b' where user_id = 'c0000000-0000-4000-8000-000000000003';

-- ---------- staff cannot start a plan ----------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
do $$ declare refused boolean := false; begin
  begin perform public.start_free_day('test-life');
  exception when others then refused := true; end;
  assert refused, 'staff_cannot_start_free_day';
end $$;

-- ---------- owner: open needs a plan, then Free day, twice refused ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare v_msg text := ''; v_ends timestamptz; begin
  begin perform public.open_my_shop('test-life');
  exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Start a plan on Billing first.', 'open_needs_plan: ' || v_msg;

  v_ends := public.start_free_day('test-life');
  assert v_ends between now() + interval '1 day' - interval '1 minute' and now() + interval '1 day' + interval '1 minute', 'free_day_starts_24h';
  assert (select plan_id || '/' || free_day_used from public.shops where id = 'test-life') = 'free_day/true', 'free_day_starts_24h: plan recorded';
  assert public.shop_plan_active('test-life'), 'free_day_starts_24h: plan active';

  v_msg := '';
  begin perform public.start_free_day('test-life');
  exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'This shop already used its free day.', 'free_day_twice_refused: ' || v_msg;

  v_msg := '';
  begin perform public.open_my_shop('test-life');
  exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'Add at least one machine before opening your shop.', 'open_needs_machine: ' || v_msg;

  insert into public.machines (shop_id, id, type, label) values ('test-life', 'W-L1', 'washer', 'Washer 1');
  perform public.open_my_shop('test-life');
  assert (select status from public.shops where id = 'test-life') = 'Active', 'open_works';

  perform public.pause_my_shop('test-life');
  assert (select status from public.shops where id = 'test-life') = 'Paused', 'pause_works';
  perform public.open_my_shop('test-life');
end $$;

-- ---------- a customer books the opened shop ----------
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true);
insert into life_ids values ('booking', public.create_booking('test-life', 'Life Laundry', '1 Life St', 'Ana Customer', '0917',
  'Wash & Fold', (now() at time zone 'Asia/Manila')::date, '10:00 AM', ''));
do $$ begin
  assert (select v from life_ids where k = 'booking') like 'WW-%', 'open_works_then_customer_can_book';
end $$;

-- ---------- the plan ends ----------
reset role;
update public.shops set plan_ends_at = now() - interval '1 second' where id = 'test-life';
do $$ declare n int; begin
  n := public.expire_plans();
  assert n >= 2, 'expire_plans counts both test shops: ' || n;
  assert (select status || '/' || status_before_expiry from public.shops where id = 'test-life') = 'Expired/Active',
    'expire_marks_expired_and_remembers_status';
  assert public.expire_plans() = 0, 'expire_plans is idempotent';
end $$;

set local role anon;
do $$ declare refused boolean := false; begin
  begin perform public.create_booking('test-life', 'Life Laundry', '1 Life St', 'Ben Customer', '0918',
    'Wash & Fold', (now() at time zone 'Asia/Manila')::date, '11:00 AM', '');
  exception when others then refused := true; end;
  assert refused, 'expired_refuses_customer_booking';
  assert public.get_booking((select v from life_ids where k = 'booking'), 'Ana Customer') is not null, 'expired_get_booking_still_works';
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
do $$ declare v_msg text := ''; begin
  begin insert into public.bookings (shop_id, facility, customer, source) values ('test-life', 'Life Laundry', 'Walk In', 'walk-in');
  exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'This shop''s plan isn''t active. Renew it on Billing to take new bookings.', 'expired_refuses_walk_in_insert: ' || v_msg;

  update public.bookings set status = 'Ready for Pickup' where id = (select v from life_ids where k = 'booking');
  assert (select status from public.bookings where id = (select v from life_ids where k = 'booking')) = 'Ready for Pickup',
    'expired_staff_can_update_existing_booking';
  update public.machines set status = 'occupied' where shop_id = 'test-life' and id = 'W-L1';
  assert (select status from public.machines where shop_id = 'test-life' and id = 'W-L1') = 'occupied', 'expired_staff_can_update_machine';
end $$;

-- the owner cannot open an expired shop, and no free day is left
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare refused boolean := false; begin
  begin perform public.open_my_shop('test-life');
  exception when others then refused := true; end;
  assert refused, 'expired_shop_cannot_open';
end $$;

-- ---------- Free day on an expired shop that never used it ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
do $$ begin
  assert (select status from public.shops where id = 'test-life-b') = 'Expired', 'shop b expired';
  perform public.start_free_day('test-life-b');
  assert (select status from public.shops where id = 'test-life-b') = 'Active', 'free_day_on_expired_shop_restores_status';
  assert (select status_before_expiry from public.shops where id = 'test-life-b') is null, 'restore clears status_before_expiry';
end $$;

-- ---------- the expiry job is scheduled ----------
reset role;
do $$ begin
  assert exists (select 1 from cron.job where jobname = 'washwiz-expire-plans' and schedule = '*/15 * * * *'), 'cron_job_scheduled';
end $$;

rollback;
