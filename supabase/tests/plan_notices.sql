-- Reminder (3 days before a paid plan ends) and plan-ended emails: who is due. One transaction, rolled back.
-- Run: paste into the Supabase SQL runner (MCP execute_sql). Pass = no error.
begin;
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('e0000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'n.paid@washwiz.test', '', '{}', '{}', now(), now()),
  ('e0000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'n.free@washwiz.test', '', '{}', '{}', now(), now()),
  ('e0000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'n.exp@washwiz.test', '', '{}', '{}', now(), now()),
  ('e0000000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'n.old@washwiz.test', '', '{}', '{}', now(), now());
insert into public.shops (id, name, address, status, services, plan_id, plan_ends_at) values
  ('n-paid', 'Notice Paid', '1 N St', 'Active', '[]'::jsonb, 'monthly', now() + interval '2 days'),
  ('n-free', 'Notice Free', '2 N St', 'Active', '[]'::jsonb, 'free_day', now() + interval '2 hours'),
  ('n-exp', 'Notice Expired', '3 N St', 'Expired', '[]'::jsonb, 'free_day', now() - interval '1 hour'),
  ('n-old', 'Notice Old', '4 N St', 'Expired', '[]'::jsonb, 'monthly', now() - interval '8 days'),
  ('n-demo', 'Notice Demo', '5 N St', 'Expired', '[]'::jsonb, 'monthly', now() - interval '1 hour');
update public.staff set role = 'owner', status = 'active', shop_id = 'n-paid', email = 'n.paid@washwiz.test', name = 'Paula Paid' where user_id = 'e0000000-0000-4000-8000-000000000001';
update public.staff set role = 'owner', status = 'active', shop_id = 'n-free', email = 'n.free@washwiz.test' where user_id = 'e0000000-0000-4000-8000-000000000002';
update public.staff set role = 'owner', status = 'active', shop_id = 'n-exp', email = 'n.exp@washwiz.test' where user_id = 'e0000000-0000-4000-8000-000000000003';
update public.staff set role = 'owner', status = 'active', shop_id = 'n-old', email = 'n.old@washwiz.test' where user_id = 'e0000000-0000-4000-8000-000000000004';

-- ---------- signed-in users can't touch any of it ----------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'e0000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
do $$ declare v_msg text; begin
  v_msg := '';
  begin perform * from public.due_plan_notices(); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call: due ' || v_msg;
  v_msg := '';
  begin perform public.mark_plan_notice('n-paid', 'reminder', now()); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call: mark ' || v_msg;
  v_msg := '';
  begin perform public.send_plan_notices(); exception when others then v_msg := sqlerrm; end;
  assert v_msg like 'permission denied%', 'authenticated_cannot_call: send ' || v_msg;
end $$;

-- ---------- who is due ----------
reset role;
set local role service_role;
do $$ declare v_ends timestamptz; begin
  assert exists (select 1 from public.due_plan_notices() where kind = 'reminder' and shop_id = 'n-paid'
    and email = 'n.paid@washwiz.test' and owner_name = 'Paula Paid' and plan_name = 'Monthly' and shop_name = 'Notice Paid'), 'paid_plan_2_days_left_due';
  assert not exists (select 1 from public.due_plan_notices() where shop_id = 'n-free'), 'free_day_never_reminded';
  assert exists (select 1 from public.due_plan_notices() where kind = 'ended' and shop_id = 'n-exp'), 'expired_shop_ended_due (free day too)';
  assert not exists (select 1 from public.due_plan_notices() where shop_id = 'n-old'), 'old_expiry_not_due';
  assert not exists (select 1 from public.due_plan_notices() where shop_id = 'n-demo'), 'shop_without_owner_skipped';

  v_ends := (select plan_ends_at from public.shops where id = 'n-paid');
  perform public.mark_plan_notice('n-paid', 'reminder', v_ends);
  assert not exists (select 1 from public.due_plan_notices() where shop_id = 'n-paid'), 'reminded_once_per_end: marked';
  perform public.mark_plan_notice('n-exp', 'ended', (select plan_ends_at from public.shops where id = 'n-exp'));
  assert not exists (select 1 from public.due_plan_notices() where shop_id = 'n-exp'), 'ended_once_per_end';
end $$;

-- a renewal moves the end date; the next end gets its own reminder
reset role;
update public.shops set plan_ends_at = now() + interval '2 days 12 hours' where id = 'n-paid';
set local role service_role;
do $$ begin
  assert exists (select 1 from public.due_plan_notices() where kind = 'reminder' and shop_id = 'n-paid'), 'reminded_once_per_end: renewed';
end $$;

reset role;
do $$ begin
  assert exists (select 1 from cron.job where jobname = 'washwiz-plan-notices' and schedule = '20 * * * *'), 'cron_job_scheduled';
  assert exists (select 1 from vault.secrets where name = 'washwiz_functions_url'), 'functions_url_saved';
end $$;
rollback;
