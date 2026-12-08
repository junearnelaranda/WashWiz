-- Owner vs staff rules. Runs in one transaction and rolls back: leaves no data behind.
-- Run: paste this whole file into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('a0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner.a@washwiz.test', '', '{}', '{}', now(), now()),
  ('a0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff.a@washwiz.test', '', '{}', '{}', now(), now()),
  ('a0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner.b@washwiz.test', '', '{}', '{}', now(), now());

insert into public.shops (id, name, status) values ('test-shop-a', 'Test Shop A', 'Paused'), ('test-shop-b', 'Test Shop B', 'Paused');
update public.staff set role = 'owner', status = 'active', shop_id = 'test-shop-a' where user_id = 'a0000000-0000-4000-8000-000000000001';
update public.staff set role = 'staff', status = 'active', shop_id = 'test-shop-a' where user_id = 'a0000000-0000-4000-8000-000000000002';
update public.staff set role = 'owner', status = 'active', shop_id = 'test-shop-b' where user_id = 'a0000000-0000-4000-8000-000000000003';
insert into public.machines (shop_id, id, type, size, label, price, status, sort_order)
values ('test-shop-a', 'W-T1', 'washer', 'medium', 'Test washer', 60, 'available', 1);
insert into public.shop_messages (shop_id, sender, body) values ('test-shop-a', 'Admin', 'Hello from WashWiz');

-- ---------- as staff A ----------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

do $$ begin
  assert (select count(*) from public.shop_messages where shop_id = 'test-shop-a') = 0, 'staff_cannot_read_washwiz_chat';
end $$;

do $$ declare refused boolean := false; begin
  begin
    insert into public.shop_messages (shop_id, sender, body) values ('test-shop-a', 'Facility', 'x');
  exception when others then refused := true;
  end;
  assert refused, 'staff_cannot_post_washwiz_chat';
end $$;

do $$ declare refused boolean := false; begin
  begin
    update public.machines set price = price + 1 where shop_id = 'test-shop-a' and id = 'W-T1';
  exception when others then refused := true;
  end;
  assert refused, 'staff_cannot_change_price';
end $$;

do $$ begin
  update public.machines set status = 'occupied' where shop_id = 'test-shop-a' and id = 'W-T1';
  assert found, 'staff_can_change_status';
end $$;

-- ---------- as owner A ----------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

do $$ begin
  assert (select count(*) from public.shop_messages where shop_id = 'test-shop-a') = 1, 'owner_reads_washwiz_chat';
  assert (select count(*) from public.staff where shop_id = 'test-shop-a') = 2, 'owner_sees_own_staff';
  assert (select count(*) from public.staff where shop_id = 'test-shop-b') = 0, 'owner_cannot_see_other_shop_staff';
end $$;

reset role;
rollback;
