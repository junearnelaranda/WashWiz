-- A shop accepts or declines a customer's booking request. A decline says why, and the customer reads it with their request number and name.
alter table public.bookings add column if not exists decline_reason text;
alter table public.bookings drop constraint if exists bookings_decline_reason_check;
alter table public.bookings add constraint bookings_decline_reason_check check (decline_reason is null or length(decline_reason) between 1 and 200);

create or replace function public.respond_to_booking(p_id text, p_accept boolean, p_reason text default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.bookings;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  select * into v from public.bookings where upper(id) = upper(trim(p_id)) for update;
  if not found or not public.can_manage_shop(v.shop_id) then raise exception 'Booking not found.'; end if;
  if v.status <> 'Requested' then raise exception 'This request was already answered.'; end if;
  if not p_accept and v_reason is null then raise exception 'Say why you can''t take this booking, so the customer knows.'; end if;
  if not p_accept and length(v_reason) > 200 then raise exception 'Keep the reason under 200 characters.'; end if;

  update public.bookings
     set status = case when p_accept then 'Confirmed' else 'Declined' end,
         decline_reason = case when p_accept then null else v_reason end
   where id = v.id
  returning * into v;
  return json_build_object('id', v.id, 'status', v.status, 'decline_reason', v.decline_reason);
end $$;

revoke all on function public.respond_to_booking(text, boolean, text) from public, anon;
grant execute on function public.respond_to_booking(text, boolean, text) to authenticated;

-- The customer's order check also returns the shop's reason when it declined.
create or replace function public.get_booking(p_id text, p_name text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select row_to_json(b) from (
    select id, shop_id, facility, facility_address, customer, service, type, machine, status, source,
           booking_date, booking_time, notes, total, created_at, updated_at, decline_reason
    from public.bookings
    where upper(id) = upper(trim(p_id)) and lower(trim(customer)) = lower(trim(p_name))
  ) b;
$$;
