-- Removes every throwaway test account and test shop.
delete from auth.users where email like '%@washwiz.test';
delete from public.shops where id in ('check-shop', 'check-shop-b');
