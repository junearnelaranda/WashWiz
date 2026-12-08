-- Reminder (3 days before a paid plan ends) and plan-ended emails. Every hour the database asks send-email to
-- mail whoever is due, through pg_net, with WashWiz's internal secret. The Free day gets no reminder.

create extension if not exists pg_net with schema extensions;

alter table public.shops add column if not exists reminder_sent_for timestamptz;      -- the plan end we last reminded about
alter table public.shops add column if not exists ended_notice_sent_for timestamptz;  -- the plan end we last said "ended" about

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'washwiz_functions_url') then
    perform vault.create_secret('https://wvvmdyyklxzpiealkdco.supabase.co/functions/v1', 'washwiz_functions_url', 'Where WashWiz Edge Functions live');
  end if;
end $$;

-- Shops whose owner should get an email now. Only shops with an active owner who has an email address.
create or replace function public.due_plan_notices()
returns table (kind text, shop_id text, shop_name text, plan_name text, plan_ends_at timestamptz, email text, owner_name text)
language sql stable security definer set search_path = '' as $$
  select n.kind, s.id, s.name, coalesce(p.name, s.plan_id), s.plan_ends_at, o.email, o.name
  from public.shops s
  left join public.plans p on p.id = s.plan_id
  cross join lateral (
    select st.email, st.name from public.staff st
    where st.shop_id = s.id and st.role = 'owner' and st.status = 'active' and st.email is not null
    order by st.created_at limit 1
  ) o
  cross join lateral (
    select 'reminder'::text as kind
    where s.plan_id in ('monthly', 'yearly') and s.status <> 'Expired'
      and s.plan_ends_at > now() and s.plan_ends_at <= now() + interval '3 days'
      and s.reminder_sent_for is distinct from s.plan_ends_at
    union all
    select 'ended'
    where s.status = 'Expired' and s.plan_ends_at > now() - interval '3 days'
      and s.ended_notice_sent_for is distinct from s.plan_ends_at
  ) n;
$$;

create or replace function public.mark_plan_notice(p_shop text, p_kind text, p_ends_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'reminder' then update public.shops set reminder_sent_for = p_ends_at where id = p_shop;
  elsif p_kind = 'ended' then update public.shops set ended_notice_sent_for = p_ends_at where id = p_shop;
  else raise exception 'Unknown notice.';
  end if;
end $$;

-- Hourly: if anyone is due, ask send-email to mail them. Returns the pg_net request id (null when nobody is due).
create or replace function public.send_plan_notices()
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_url text;
begin
  if not exists (select 1 from public.due_plan_notices()) then return null; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'washwiz_functions_url' limit 1;
  return net.http_post(
    url := v_url || '/send-email',
    body := jsonb_build_object('template', 'notices'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-washwiz-internal', public.internal_secret()),
    timeout_milliseconds := 60000
  );
end $$;

revoke all on function public.due_plan_notices() from public, anon, authenticated;
revoke all on function public.mark_plan_notice(text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.send_plan_notices() from public, anon, authenticated;
grant execute on function public.due_plan_notices() to service_role;
grant execute on function public.mark_plan_notice(text, text, timestamptz) to service_role;

select cron.schedule('washwiz-plan-notices', '20 * * * *', 'select public.send_plan_notices();');
