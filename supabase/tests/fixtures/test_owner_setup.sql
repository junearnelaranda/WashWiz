-- Throwaway test accounts for function checks (test values only, all on the reserved @washwiz.test domain).
-- Remove them with test_owner_cleanup.sql when the check is done.
do $$
declare
  u record;
begin
  for u in select * from (values
    ('c0000000-0000-4000-8000-000000000001'::uuid, 'owner.check@washwiz.test', 'check-shop'),
    ('c0000000-0000-4000-8000-000000000002'::uuid, 'other.check@washwiz.test', 'check-shop-b'),
    ('c0000000-0000-4000-8000-000000000009'::uuid, 'admin.check@washwiz.test', null)
  ) as t(id, email, shop)
  loop
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, reauthentication_token,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values (u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', u.email,
      extensions.crypt('CheckOwner#2026', extensions.gen_salt('bf')), now(),
      '', '', '', '', '', '',
      '{"provider":"email","providers":["email"]}', '{}', now(), now());
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), u.id, u.id::text, 'email',
      json_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true)::jsonb, now(), now(), now());
    if u.shop is null then
      update public.staff set role = 'admin', status = 'active' where user_id = u.id;   -- a throwaway super admin
    else
      insert into public.shops (id, name, status) values (u.shop, 'Check ' || u.shop, 'Paused') on conflict (id) do nothing;
      update public.staff set role = 'owner', status = 'active', shop_id = u.shop where user_id = u.id;
    end if;
  end loop;
  -- check-shop came from an approved application and is on its Free day (for send-email checks).
  update public.shops set plan_id = 'free_day', plan_ends_at = now() + interval '1 day', free_day_used = true where id = 'check-shop';
  insert into public.applications (user_id, email, owner_name, phone, shop_name, address, area, status, shop_id, decided_at)
  values ('c0000000-0000-4000-8000-000000000001', 'owner.check@washwiz.test', 'Olive Check', '0917 000 0000',
          'Check check-shop', '1 Check St', 'Cebu City', 'approved', 'check-shop', now()),
         ('c0000000-0000-4000-8000-000000000002', 'other.check@washwiz.test', 'Oscar Other', '0918 000 0000',
          'Other Check Laundry', '2 Check St', 'Cebu City', 'declined', null, now())
  on conflict (user_id) do nothing;
  update public.applications set decline_reason = 'Please add your business permit number.'
  where user_id = 'c0000000-0000-4000-8000-000000000002';
end $$;
