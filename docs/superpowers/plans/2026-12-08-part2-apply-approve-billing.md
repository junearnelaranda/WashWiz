# Part 2 — Apply, approve, Billing (Free day) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new account lands on **Billing** and walks through these steps:
1. learn about WashWiz
2. answer the application questions
3. wait for review (or see a decline and resend)
4. once approved, start the **Free day** plan
5. set up and open the shop

You approve or decline on the super admin site, and emails go out at each step. Plans expire on time.

**Architecture:**
- Database tables `plans` and `applications` hold the data. New `shops` columns carry each shop's plan.
- Security-definer RPCs hold every rule: submit, review, start free day, open shop, expire.
- A pg_cron job expires plans.
- One Edge Function, `send-email`, sends Gmail SMTP mail. It always works out the recipient from the database, never from the request.
- `billing.html` is a new neumorphic facility page.
- Paid Monthly/Yearly plans (PayMongo) are Part 3 and not in this plan. Their plan cards show "Coming soon" until Part 3 replaces them.

**Tech Stack:** as in Part 1, plus pg_cron and `npm:nodemailer` in the Edge Function.

**Spec:** `docs/superpowers/specs/2026-12-08-roles-and-subscriptions-design.md`, sections:
- "Shop application flow"
- "Billing is where a new account starts"
- "Billing page"
- "Plans and payment" (Free day, plan clock, expiry)
- "Decisions"

**Depends on:** Part 1 merged. It uses `tests/ui/fake-supabase.cjs`, `WashWizRole`, the `owner-only` class, the SQL test conventions and the fixtures.

## Global Constraints

- Everything in Part 1's Global Constraints applies.
- Plan ids are exactly `free_day`, `monthly` and `yearly`. Free day is ₱0 for **24 hours**, **once per shop**, only after approval.
- Shop status values: `Active`, `Paused` and `Expired`. Customers see and book only `Active` shops; `create_booking` already refuses the others.
- A new shop starts `Paused` with no plan. **Open shop** needs an active plan (`plan_ends_at > now()`) and at least one machine.
- When a plan ends, the shop becomes `Expired`:
  - its status before expiry is kept in `status_before_expiry`
  - new bookings are refused
  - owner and staff can still update existing bookings and machine status
  - nothing is deleted
- Application questions and labels must match the mockup `.superpowers/mockups/billing-flow.html` screen "2 · Questions":
  - **Owner:** full name, mobile
  - **Shop:** shop name, city/area, street address, running now or opening soon, washers, dryers, services (Self-service, Drop-off wash & fold, Ironing, Dry cleaning, Pickup & delivery)
  - **Business:** permit/DTI (optional), how they heard (Facebook, A friend or another shop, Search, Event / pitch, Other), what they want help with
  - terms checkbox
- Exact email subjects and headlines:
  - Approved: subject `You're approved! Welcome to WashWiz`, headline `You're approved, <first name>! 🎉`
  - Declined: subject `About your WashWiz application`, which includes the reason word for word
  - First plan started: subject `Thank you for trusting WashWiz`, headline `Thank you for trusting WashWiz!`, body includes `Good luck with your business!`
- Prices on screen are only ever real values from `plans`. No sample or placeholder price text.
- Email is sent from the Gmail account in the secrets `GMAIL_USER` and `GMAIL_APP_PASSWORD`, over SMTP port **465** (TLS). Supabase Edge Functions block outgoing ports 25 and 587.
- A failed email never undoes the action it reports on. The UI says `Approved, but the email couldn't be sent. You can resend it from the application.`

## Review Focus

1. **An applicant sends the form twice, or resends after a decline.** Expected: still one application per account, status back to `submitted`, and the reason cleared. Test: Task 1.
2. **Two super admin tabs approve the same application, or someone approves one that was already decided.** Expected: the second call fails with `This application was already reviewed.`, and only one shop is created. Test: Task 1.
3. **Shop names that make awkward ids** ("Ñ Laundry", "Labahan ni Aling Nena!!", a name already used, a 1-character name). Expected: a unique id matching `^[a-z0-9-]{2,40}$`. Test: Task 1.
4. **Free day pressed twice, including double-clicking the button.** Expected: one plan, and the second call fails with `This shop already used its free day.` Test: Task 2.
5. **The plan expires while a customer's laundry is in progress.** Expected: staff can still move that booking to `Ready for Pickup`, the customer's order page still loads, and new bookings and walk-ins are refused. Test: Task 2.

---

### Task 1: Plans, applications, submit and review

**Files:**
- Create: `supabase/migrations/20261208110000_plans_and_applications.sql`, `supabase/tests/applications.sql`

**Interfaces:**
- Produces:
  - table `public.plans(id text primary key, name text not null, price numeric(10,2), period interval not null, active boolean not null default true, sort_order int)`
    - seed `free_day` (0, `1 day`)
    - seed `monthly` (price null, `1 month`)
    - seed `yearly` (price null, `1 year`)
    - **a null price means it can't be bought yet**
    - RLS: everyone can select; only the super admin can update
  - table `public.applications(id uuid pk default gen_random_uuid(), user_id uuid unique not null references auth.users on delete cascade, email text, owner_name text, phone text, shop_name text, address text, area text, answers jsonb not null default '{}', status text not null check (status in ('submitted','approved','declined')) default 'submitted', decline_reason text, decided_by uuid, decided_at timestamptz, shop_id text references public.shops on delete set null, created_at timestamptz default now(), updated_at timestamptz default now())`
    - RLS: the applicant can select their own row; the super admin can select all
    - all writes go through RPCs only
  - `shops` new columns:
    - `plan_id text references plans`
    - `plan_ends_at timestamptz`
    - `free_day_used boolean not null default false`
    - `status_before_expiry text`
  - the status check now allows `Expired`
  - demo shops `bluewater`, `spin-city` and `fresh-fold` get `plan_ends_at = '2099-12-31'`
  - `public.submit_application(p_owner_name text, p_phone text, p_shop_name text, p_address text, p_area text, p_answers jsonb) returns uuid`
    - the caller must be a `staff` row with `status='pending'` and `shop_id is null`
    - required: name, phone, shop name and address, 1–200 characters each
    - inserts, or for an existing row sets `status='submitted'` and clears `decline_reason`
  - `public.review_application(p_id uuid, p_approve boolean, p_reason text) returns json`
    - super admin only
    - locks the row `for update`; if the status isn't `submitted`, raises `This application was already reviewed.`
    - **approve:**
      - creates the shop: id = `public.make_shop_id(shop_name)`, status `Paused`, name, address, area, empty services and addons
      - sets the applicant's staff row to `owner` / `active` / that shop
      - sets the application to `approved`, plus `shop_id`, `decided_*`
    - **decline:** the reason (1–300 characters) is required
    - returns `{ "application_id", "status", "shop_id" }`
  - `public.make_shop_id(p_name text) returns text`
    - lowercase, remove accents (`extensions.unaccent` if available, otherwise `translate` for ñ, á and similar), replace non `[a-z0-9]` runs with `-`, trim `-`, cut to 32 characters
    - if shorter than 2, use `shop`
    - append `-2`, `-3`, … until unused

- [ ] **Step 1: Write the failing test `supabase/tests/applications.sql`**

Use the Part 1 pattern: transaction, `auth.users` inserts, impersonation, rollback. Assertions:
- `applicant_submits`
- `resubmit_after_decline_resets` (Review Focus 1)
- `non_pending_cannot_submit` (an owner calling it raises)
- `only_admin_reviews`
- `approve_creates_paused_shop_and_owner`
- `second_review_refused` (Review Focus 2)
- `decline_requires_reason`
- `shop_ids_valid_and_unique`: for names `Ñ Laundry`, `Labahan ni Aling Nena!!`, `x` and `Bluewater`, every id matches the pattern, `Bluewater` doesn't collide with `bluewater`, and `x` becomes `shop` (Review Focus 3)
- `applicant_sees_only_own_application`

- [ ] **Step 2: Run it to see it fail**

Expected: an error that `public.submit_application` does not exist.

- [ ] **Step 3: Write and apply the migration** (`apply_migration` name `plans_and_applications`), and save the file.

- [ ] **Step 4: Run it to see it pass.** Expected: no error.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261208110000_plans_and_applications.sql supabase/tests/applications.sql
git commit -m "Applications and plans: submit, approve or decline, new shops start paused"
```

---

### Task 2: Free day, open shop, expiry

**Files:**
- Create: `supabase/migrations/20261208120000_plan_lifecycle.sql`, `supabase/tests/plan_lifecycle.sql`

**Interfaces:**
- Consumes: Task 1 tables and columns.
- Produces:
  - `public.start_free_day(p_shop text) returns timestamptz` (the new `plan_ends_at`)
    - owner only
    - row lock; raises `This shop already used its free day.` if `free_day_used`
    - sets `plan_id='free_day'`, `plan_ends_at = greatest(now(), coalesce(plan_ends_at, now())) + interval '1 day'`, `free_day_used = true`
    - if the status is `Expired`, restores `status_before_expiry`, or `Paused` if that's null
  - `public.open_my_shop(p_shop text) returns void`
    - owner only
    - raises `Start a plan on Billing first.` with no active plan
    - raises `Add at least one machine before opening your shop.` with no machines
    - sets `Active`
  - owners can also pause again with `public.pause_my_shop(p_shop text)`
  - `public.shop_plan_active(p_shop text) returns boolean`: `plan_ends_at > now()`
  - `public.expire_plans() returns int`: every shop with `plan_ends_at <= now()` and status not `Expired` gets `status_before_expiry = status, status = 'Expired'`; returns the count
  - pg_cron job `washwiz-expire-plans`, schedule `*/15 * * * *`, runs `select public.expire_plans();`. Enable `pg_cron` in the migration (`create extension if not exists pg_cron;`).
  - a trigger `bookings_need_active_plan` (before insert on `bookings`) raises `This shop's plan isn't active. Renew it on Billing to take new bookings.` unless `public.shop_plan_active(new.shop_id)` or `public.is_admin()`
  - `update_my_shop` must not change `status`; it already doesn't, so keep it that way

- [ ] **Step 1: Write the failing test `supabase/tests/plan_lifecycle.sql`**

Assertions:
- `free_day_starts_24h` (within ±1 minute)
- `free_day_twice_refused` (Review Focus 4)
- `open_needs_plan`
- `open_needs_machine`
- `open_works_then_customer_can_book` (call `create_booking` as `anon` on the opened shop)
- `expire_marks_expired_and_remembers_status`
- `expired_refuses_customer_booking`
- `expired_refuses_walk_in_insert`
- `expired_staff_can_update_existing_booking` (Review Focus 5)
- `expired_get_booking_still_works`
- `free_day_on_expired_shop_restores_status`: expire a shop that hasn't used its free day and was `Active`, call `start_free_day`, and its status is `Active` again

- [ ] **Step 2: Run it to see it fail** (`start_free_day` does not exist).

- [ ] **Step 3: Write and apply the migration** (`plan_lifecycle`), and save the file. Confirm the cron job exists: `select jobname, schedule from cron.job;` → `washwiz-expire-plans | */15 * * * *`.

- [ ] **Step 4: Run it to see it pass.**

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261208120000_plan_lifecycle.sql supabase/tests/plan_lifecycle.sql
git commit -m "Free day plan, open shop, plan expiry every 15 minutes"
```

---

### Task 3: `send-email` Edge Function (Gmail SMTP)

**Files:**
- Create: `supabase/functions/send-email/index.ts`, `supabase/functions/send-email/templates.ts`, `tests/functions/send-email.check.cjs`

**Interfaces:**
- Consumes: `applications`, `shops`, `staff` (Task 1).
- Produces: `POST /functions/v1/send-email` with the caller's token and one of these bodies:
  - `{ "template": "approved", "application_id": uuid }`: caller is super admin, application `approved`
  - `{ "template": "declined", "application_id": uuid }`: caller is super admin, application `declined`
  - `{ "template": "thank_you", "shop_id": text }`: caller is the shop's active owner, and the shop's plan is active
  - → `200 {"ok":true}`, or `403` / `400 {"error"}`, or `502 {"error":"Email could not be sent"}`
  - the recipient is always the application's or owner's email from the database
- `templates.ts` exports `render(template, data) → { subject, html, text }` with the exact subjects and headlines from Global Constraints. The HTML follows the mockup's email screens (blue gradient header, logo, rounded card).
- Before deploying, the project owner sets the secrets `GMAIL_USER` and `GMAIL_APP_PASSWORD` (a Google app password).

- [ ] **Step 1: Write the failing check `tests/functions/send-email.check.cjs`**

- Uses the Part 1 fixtures plus an approved application for `owner.check@washwiz.test`.
- Asserts the permission matrix:
  - owner → `approved` gives 403
  - owner of another shop → `thank_you` gives 403
  - super admin → `approved` gives 200
  - a body with an extra `"to"` field is ignored
- `templates.ts` is checked by a separate small Node import of a compiled copy, or by calling the function with the header `x-dry-run: 1`. That header is only honored for the super admin and returns `{subject, text}` without sending. Assert the exact subjects.
- Print `PASS send-email`.

- [ ] **Step 2: Run it to see it fail** (404).

- [ ] **Step 3: Implement**

`nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } })`. The from-name is `WashWiz`. Deploy with `deploy_edge_function` (`verify_jwt: true`).

- [ ] **Step 4: Run it to see it pass.** Also send one real `approved` email to a mailbox the project owner chooses, and confirm it arrives and looks like the mockup.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/send-email tests/functions/send-email.check.cjs
git commit -m "send-email: approved, declined and thank-you emails via Gmail"
```

---

### Task 4: Billing page and sign-in routing

**Files:**
- Create: `billing.html` (settings shell, `data-page="billing"`, title `WashWiz - Billing`), `js/billing-page.js`, `css/billing.css`, `tests/ui/billing.check.cjs`
- Modify:
  - `js/facility-layout.js`: nav link `owner-only` `billing.html`, `data-page-link="billing"`, icon `credit-card`, placed before Settings; add `"billing"` to `hasNeumorphicFacilityTheme`; a lock marker on other links while `body.plan-locked`
  - `js/app.js` (`enterFacility`)
  - `css/theme.css`: `body.plan-locked .nav-link:not([data-page-link="billing"])` uses the locked look from the mockup, and is not clickable

**Interfaces:**
- Consumes: Task 1–3 RPCs and functions, `WashWizRole`.
- Produces:
  - `body.plan-locked` when the account is an applicant, or an owner whose shop has no active plan
  - `window.WashWizApplicant = { application }` for applicants

**Routing in `enterFacility()`** (replacing the "No shop is linked" sign-out):
- `staff` + `pending` + no shop → applicant: load their `applications` row, `location.replace("billing.html")` if they're on another page, `plan-locked`
- `owner` with `shop_plan_active` false → `plan-locked`, sent to `billing.html`
- `staff` (with a shop) whose shop plan is inactive → signed out with `This shop's plan isn't active. Ask the owner to check Billing.`

**Billing stages** (`js/billing-page.js`), matching the mockup screens:

| State | Screen |
|---|---|
| applicant, no application | **1 · Apply** (learn, how joining works, plans from `plans`; null price → "Price coming soon") and a **Start application** button |
| **Start application** clicked | **2 · Questions**, then `submit_application` |
| application `submitted` | **3 · Waiting** |
| application `declined` | **3b · Declined** (reason) and **Edit and resend application** (form prefilled) |
| owner, no active plan | **4 · Approved**: Free day card with **Start free day** (calls `start_free_day`, then `send-email thank_you` on the first plan, then reloads); Monthly and Yearly cards show their price and a disabled button **Coming soon** (Part 3) |
| owner, active plan | **5 · Active**: current plan, days left, end date, plus the setup checklist (machines, services & prices, staff, **Open shop** → `open_my_shop`, **Pause shop** → `pause_my_shop`); payment history shows `No payments yet.` until Part 3 |
| owner, `Expired` | banner `Your plan has ended. Renew to reopen your shop.` above the plan cards |

- [ ] **Step 1: Write the failing check `tests/ui/billing.check.cjs`**

One block per row of the table above, using fixtures. Plus:
- double-clicking **Start free day** records exactly one `start_free_day` RPC call (Review Focus 4, UI side)
- the questions form refuses to submit without the shop name, address, phone or the terms checkbox
- as an applicant, every nav link except Billing is locked, and opening `dashboard.html` ends on `billing.html`
- no text matching `/sample price/i` appears anywhere

Print `PASS billing`.

- [ ] **Step 2: Run it to see it fail.**

- [ ] **Step 3: Implement**, reusing the neumorphic classes from `css/styles.css` and `css/theme.css` (`clay`, `primary-btn`, `secondary-btn`, `status-pill`, and inset fields as in Settings). `css/billing.css` holds layout only (plan grid, steps tracker).

- [ ] **Step 4: Run `billing`, `roles` and `team` checks.** All PASS.

- [ ] **Step 5: Compare each stage side by side with the mockup** in the browser pane.

- [ ] **Step 6: Commit**

```bash
git add billing.html js/billing-page.js css/billing.css js/facility-layout.js js/app.js css/theme.css tests/ui/billing.check.cjs
git commit -m "Billing page: apply, wait, approved free day, setup checklist; new accounts start here"
```

---

### Task 5: Super admin Applications page

**Files:**
- Modify:
  - `js/admin.js`: new view `applications`; load `applications` and `plans`; realtime on `applications`
  - `superadmin.html`: nav button `Applications` with a waiting-count badge, placed after Overview
  - `js/admin.js` `shopsView()`: add Plan and Ends columns
- Create: `tests/ui/admin-applications.check.cjs`

**Interfaces:**
- Consumes: `review_application`, `send-email` (`approved` / `declined`).

- [ ] **Step 1: Write the failing check**

With fixtures of 2 submitted applications, 1 approved and 1 declined:
- the badge shows 2
- the Waiting, Approved and Declined tabs show their counts
- the detail shows every answer with the mockup's labels
- **Decline** with an empty reason shows `Write a reason. It's emailed to the applicant.`, and records no call
- **Approve** records `rpc/review_application {p_id, p_approve:true}`, then `functions/v1/send-email {template:"approved", application_id}`
- when `send-email` returns 502, the toast is `Approved, but the email couldn't be sent. You can resend it from the application.` and the application shows a **Resend email** button

Print `PASS admin-applications`.

- [ ] **Step 2: Run it to see it fail.**

- [ ] **Step 3: Implement** with `css/admin.css` classes only.

- [ ] **Step 4: Run it to see it pass**, along with all other checks.

- [ ] **Step 5: Commit**

```bash
git add js/admin.js superadmin.html tests/ui/admin-applications.check.cjs
git commit -m "Super admin Applications: approve or decline with emails"
```

---

### Task 6: End-to-end run on the real project

**Files:** none new. This is verification, plus fixes if something fails.

- [ ] **Step 1: Run the whole flow with throwaway accounts.**
  1. Register `e2e.owner@washwiz.test` on the Facility login, using a test password generated in this session and recorded in `supabase/tests/fixtures/README.md`. Confirm the email via SQL `update auth.users set email_confirmed_at=now()`, if email confirmation is on.
  2. Land on Billing and send the application.
  3. Approve it in `superadmin.html`. This needs the super admin to sign in; ask the project owner to do it in the browser pane.
  4. Back as the owner: start the free day, add a machine on the Dashboard, then **Open shop**.
  5. `customer.html` lists the shop, and a booking can be made.
  6. Run `update shops set plan_ends_at = now() - interval '1 minute' where id = …; select public.expire_plans();`. The customer page hides the shop, and Billing shows the expired banner.

- [ ] **Step 2: Clean up** the throwaway accounts and shop (the cleanup fixture plus `delete from shops where id = …`).

- [ ] **Step 3: Commit any fixes** with messages naming what failed.
