-- Plan lifecycle: the Free day plan, opening and pausing a shop, and plan expiry every 15 minutes.

create extension if not exists pg_cron;

-- Is the shop's plan running right now?
create or replace function public.shop_plan_active(p_shop text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shops where id = p_shop and plan_ends_at > now());
$$;
revoke all on function public.shop_plan_active(text) from public;
grant execute on function public.shop_plan_active(text) to anon, authenticated;

-- Free day: 24 hours, once per shop. An expired shop gets back the status it had.
create or replace function public.start_free_day(p_shop text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_shop public.shops;
  v_ends timestamptz;
begin
  if not public.is_shop_owner(p_shop) then raise exception 'Only the shop owner can start a plan.'; end if;
  select * into v_shop from public.shops where id = p_shop for update;
  if not found then raise exception 'Shop not found.'; end if;
  if v_shop.free_day_used then raise exception 'This shop already used its free day.'; end if;
  update public.shops set
    plan_id = 'free_day',
    plan_ends_at = greatest(now(), coalesce(plan_ends_at, now())) + interval '1 day',
    free_day_used = true,
    status = case when status = 'Expired' then coalesce(status_before_expiry, 'Paused') else status end,
    status_before_expiry = case when status = 'Expired' then null else status_before_expiry end
  where id = p_shop
  returning plan_ends_at into v_ends;
  return v_ends;
end $$;
revoke all on function public.start_free_day(text) from public, anon;
grant execute on function public.start_free_day(text) to authenticated;

-- Open shop: needs a running plan and at least one machine.
create or replace function public.open_my_shop(p_shop text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_shop public.shops;
begin
  if not public.is_shop_owner(p_shop) then raise exception 'Only the shop owner can open the shop.'; end if;
  select * into v_shop from public.shops where id = p_shop for update;
  if not found then raise exception 'Shop not found.'; end if;
  if v_shop.plan_ends_at is null or v_shop.plan_ends_at <= now() then raise exception 'Start a plan on Billing first.'; end if;
  if not exists (select 1 from public.machines where shop_id = p_shop) then
    raise exception 'Add at least one machine before opening your shop.';
  end if;
  update public.shops set status = 'Active', status_before_expiry = null where id = p_shop;
end $$;
revoke all on function public.open_my_shop(text) from public, anon;
grant execute on function public.open_my_shop(text) to authenticated;

-- Pause: an expired shop stays Expired but will come back Paused when the plan is renewed.
create or replace function public.pause_my_shop(p_shop text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_shop_owner(p_shop) then raise exception 'Only the shop owner can pause the shop.'; end if;
  update public.shops set
    status = case when status = 'Expired' then status else 'Paused' end,
    status_before_expiry = case when status = 'Expired' then 'Paused' else status_before_expiry end
  where id = p_shop;
  if not found then raise exception 'Shop not found.'; end if;
end $$;
revoke all on function public.pause_my_shop(text) from public, anon;
grant execute on function public.pause_my_shop(text) to authenticated;

-- Expire every shop whose plan has ended. Nothing is deleted.
create or replace function public.expire_plans()
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.shops set status_before_expiry = status, status = 'Expired'
  where plan_ends_at <= now() and status <> 'Expired';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.expire_plans() from public, anon, authenticated;

select cron.schedule('washwiz-expire-plans', '*/15 * * * *', 'select public.expire_plans();');

-- New bookings (online or walk-in) need a running plan. Existing bookings can still be updated.
create or replace function public.bookings_need_active_plan()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not (public.shop_plan_active(new.shop_id) or public.is_admin()) then
    raise exception 'This shop''s plan isn''t active. Renew it on Billing to take new bookings.';
  end if;
  return new;
end $$;
revoke all on function public.bookings_need_active_plan() from public, anon, authenticated;
drop trigger if exists bookings_need_active_plan on public.bookings;
create trigger bookings_need_active_plan before insert on public.bookings
  for each row execute function public.bookings_need_active_plan();
