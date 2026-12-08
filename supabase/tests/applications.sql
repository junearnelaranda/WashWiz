-- Applications: submit, decline, resubmit, approve. One transaction, rolled back.
-- Run: paste into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('b0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'applicant@washwiz.test', '', '{}', '{}', now(), now()),
  ('b0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin.test@washwiz.test', '', '{}', '{}', now(), now()),
  ('b0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner.test@washwiz.test', '', '{}', '{}', now(), now()),
  ('b0000000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'applicant2@washwiz.test', '', '{}', '{}', now(), now());
update public.staff set role = 'admin', status = 'active' where user_id = 'b0000000-0000-4000-8000-000000000002';
insert into public.shops (id, name, status) values ('test-owned', 'Owned Shop', 'Paused');
update public.staff set role = 'owner', status = 'active', shop_id = 'test-owned' where user_id = 'b0000000-0000-4000-8000-000000000003';

-- make_shop_id (internal helper, called as the database owner here)
do $$ begin
  assert public.make_shop_id('Ñ Laundry') ~ '^[a-z0-9-]{2,40}$', 'shop_ids_valid: accents';
  assert public.make_shop_id('Ñ Laundry') = 'n-laundry', 'shop_ids_valid: n-laundry';
  assert public.make_shop_id('Labahan ni Aling Nena!!') = 'labahan-ni-aling-nena', 'shop_ids_valid: punctuation';
  assert public.make_shop_id('x') = 'shop', 'shop_ids_valid: too short becomes shop';
  assert public.make_shop_id('Bluewater') = 'bluewater-2', 'shop_ids_unique: bluewater taken';
  assert public.make_shop_id(repeat('long name ', 10)) ~ '^[a-z0-9-]{2,40}$', 'shop_ids_valid: long names cut';
end $$;

-- ---------- applicant 1 submits ----------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
select public.submit_application('Maria Santos', '0917 123 4567', 'Suds & Bubbles Laundry', '123 A.C. Cortes Ave.', 'Mandaue City',
  '{"running":"Yes, it''s open now","washers":6,"dryers":4}'::jsonb);
do $$ begin
  assert (select status from public.applications where user_id = 'b0000000-0000-4000-8000-000000000001') = 'submitted', 'applicant_submits';
end $$;

-- applicant 2 submits; applicant 1 only sees their own
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000004', 'role', 'authenticated')::text, true);
select public.submit_application('Jose Reyes', '0918 000 0000', 'FreshPress', '9 Main St', 'Lapu-Lapu', '{}'::jsonb);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ begin
  assert (select count(*) from public.applications) = 1, 'applicant_sees_only_own_application';
end $$;

-- an applicant cannot review
do $$ declare refused boolean := false; begin
  begin perform public.review_application((select id from public.applications limit 1), true, null);
  exception when others then refused := true; end;
  assert refused, 'only_admin_reviews';
end $$;

-- an owner cannot apply
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
do $$ declare refused boolean := false; begin
  begin perform public.submit_application('Owner', '1', 'Shop', 'Addr', '', '{}'::jsonb);
  exception when others then refused := true; end;
  assert refused, 'non_pending_cannot_submit';
end $$;

-- ---------- super admin declines, applicant resubmits ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
do $$ declare refused boolean := false; v_id uuid; begin
  select id into v_id from public.applications where user_id = 'b0000000-0000-4000-8000-000000000001';
  begin perform public.review_application(v_id, false, '  ');
  exception when others then refused := true; end;
  assert refused, 'decline_requires_reason';
  perform public.review_application(v_id, false, 'Please add your business permit number.');
  assert (select status from public.applications where id = v_id) = 'declined', 'decline_works';
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare v_first uuid; v_second uuid; begin
  select id into v_first from public.applications;
  v_second := public.submit_application('Maria Santos', '0917 123 4567', 'Suds & Bubbles Laundry', '123 A.C. Cortes Ave.', 'Mandaue City', '{"permit":"1234567"}'::jsonb);
  assert v_first = v_second, 'resubmit_after_decline_resets: same application';
  assert (select status from public.applications) = 'submitted', 'resubmit_after_decline_resets: status';
  assert (select decline_reason from public.applications) is null, 'resubmit_after_decline_resets: reason cleared';
end $$;

-- ---------- super admin approves ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
do $$ declare v_id uuid; v_result json; v_shop text; v_msg text := ''; begin
  select id into v_id from public.applications where user_id = 'b0000000-0000-4000-8000-000000000001';
  v_result := public.review_application(v_id, true, null);
  v_shop := v_result->>'shop_id';
  assert v_shop = 'suds-bubbles-laundry', 'approve_creates_paused_shop_and_owner: shop id ' || coalesce(v_shop, 'null');
  assert (select status from public.shops where id = v_shop) = 'Paused', 'approve_creates_paused_shop_and_owner: paused';
  assert (select address from public.shops where id = v_shop) = '123 A.C. Cortes Ave.', 'approve copies address';
  assert (select role || '/' || status || '/' || shop_id from public.staff where user_id = 'b0000000-0000-4000-8000-000000000001')
    = 'owner/active/' || v_shop, 'approve_creates_paused_shop_and_owner: owner';
  assert (select plan_ends_at from public.shops where id = v_shop) is null, 'new shop has no plan yet';
  begin perform public.review_application(v_id, true, null);
  exception when others then v_msg := sqlerrm; end;
  assert v_msg = 'This application was already reviewed.', 'second_review_refused: ' || v_msg;
  assert (select count(*) from public.shops where id like 'suds-bubbles-laundry%') = 1, 'second_review_refused: one shop';
end $$;

-- approved applicant can no longer resubmit
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'b0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare refused boolean := false; begin
  begin perform public.submit_application('Maria', '1', 'Again', 'Addr', '', '{}'::jsonb);
  exception when others then refused := true; end;
  assert refused, 'approved_cannot_resubmit';
end $$;

-- plans are readable by everyone; demo shops stay visible
reset role;
set local role anon;
do $$ begin
  assert (select count(*) from public.plans) = 3, 'plans_readable';
  assert (select price from public.plans where id = 'free_day') = 0, 'free_day_is_free';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.shops where id in ('bluewater', 'spin-city', 'fresh-fold') and plan_ends_at > now() + interval '50 years') = 3, 'demo_shops_keep_a_plan';
end $$;

rollback;
