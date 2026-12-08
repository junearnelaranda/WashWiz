-- Owners vs staff: the WashWiz chat is for shop owners only, and owners can see their own staff.

alter table public.staff add column if not exists name text check (name is null or length(name) <= 80);

drop policy if exists "shop and admin read shop chat" on public.shop_messages;
drop policy if exists "shop and admin post shop chat" on public.shop_messages;
drop policy if exists "shop and admin mark read" on public.shop_messages;

-- is_shop_owner() is also true for active super admins.
create policy "owner and admin read shop chat" on public.shop_messages
  for select using ((select public.is_shop_owner(shop_messages.shop_id)));

create policy "owner and admin post shop chat" on public.shop_messages
  for insert with check (
    (select public.is_shop_owner(shop_messages.shop_id))
    and sender = case when (select public.is_admin()) then 'Admin' else 'Facility' end
  );

create policy "owner and admin mark read" on public.shop_messages
  for update using ((select public.is_shop_owner(shop_messages.shop_id)))
  with check ((select public.is_shop_owner(shop_messages.shop_id)));

drop policy if exists "owners see their shop staff" on public.staff;
create policy "owners see their shop staff" on public.staff
  for select using (shop_id is not null and (select public.is_shop_owner(staff.shop_id)));
