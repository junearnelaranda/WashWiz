# WashWiz: roles, shop applications and subscriptions — design

Date: 2026-12-08
Status: approved 2026-12-08 (with the Billing-first flow shown in `.superpowers/mockups/billing-flow.html`)

## Why

WashWiz is being pitched as a business. For that, the app needs a real business shape:

- **WashWiz runs the platform** and earns from shops that subscribe.
- **Shop owners** apply, pay, and run their own shop.
- **Shop staff** work the counter.
- **Customers** book and track laundry.

Today the site has one "facility" account type and a super admin page. The sign-up flow ends at "No shop is linked to this account", and nothing about money reaches WashWiz itself.

Success means you can show this live in a pitch:

1. A laundry owner reads about WashWiz and applies.
2. You approve on the super admin site.
3. They avail a plan on the Billing page: pay with GCash or QR Ph, or start a free day.
4. They get a "Thank you for trusting WashWiz" email.
5. They set up machines, prices and staff.
6. Customers book.
7. You watch income and shop activity on the super admin site.

## The four roles

| Role | Who | Signs in at | Database `staff.role` |
|---|---|---|---|
| **Super admin** | You, the WashWiz team: owner/admin of the whole system | `staff-login.html` → `superadmin.html` | `admin` |
| **Shop owner** | The laundry shop's owner/manager | Facility login (`dashboard.html`) | `owner` |
| **Shop staff** | Counter staff of one shop | Facility login (`dashboard.html`) | `staff` |
| **Customer** | People getting laundry done | No account. Uses `customer.html` and `session.html` with order ID + full name, as today | — |

The database already has `admin`, `owner` and `staff` roles and most of the rules for them (see "What already exists"). The website code does not use `owner` vs `staff` yet. It treats every non-admin as one "facility".

### What each role can do

**Super admin**
- Everything on every shop: pause/open shops, see all bookings and machines, turn accounts on/off.
- Review shop applications: approve or decline.
- Set plan prices.
- See WashWiz income, payments and analytics.
- Chat with each shop owner.

**Shop owner** (everything the facility account can do today, plus staff)
- Prices, services and add-ons; add, edit and delete machines and their sizes; shop details and hours.
- Revenue page.
- **Staff page** (new): add a staff member (name, email, starting password), turn them off or on, remove them.
- **Billing page** (new): avail a plan, renew, and see payment history.
- Chat with WashWiz (the pinned "WashWiz Support" conversation in Live Support).

**Shop staff**
- Dashboard: see machines and change a machine's **status** only. They cannot add, edit or delete machines.
- Bookings: create walk-ins, move orders through statuses, mark paid. They see each booking's total because they collect it.
- Customers page and customer Live Support chat.
- Settings: only the Security tab (change own password).
- Hidden from staff: Revenue, other Settings tabs, the Staff page, the WashWiz chat, the Billing page.
- Honest limit: staff can read bookings and totals, so they could add up sales by hand. "No revenue for staff" means no revenue *page or reports*, not secret data.

**Customer**
- Unchanged: find an open shop, book, open their order with order ID + name, track it, chat with the shop.
- They only see shops whose plan is active.

## Shop application flow (decided: apply first, pay after approval)

The application lives on the **Billing** page (see "Billing is where a new account starts"). The account is created first on the Facility login's Register tab, then Billing shows these steps.

1. **Learn about WashWiz.** One screen explains:
   - what the system does for a shop (machines, bookings, customers, staff, revenue, support chat)
   - the plans and current prices, read live from the `plans` table
   - what happens next: "We review your application, then you choose a plan and pay."
2. **Answer a few questions** (the questions are listed at the end as open question 1):
   - about the owner
   - about the shop
   - why they want WashWiz
3. **Submit.** The account already exists (created on Register).
   - Supabase may send its normal sign-up confirmation email, if email confirmation is on in the project.
   - The applicant sees "Application sent. We'll email you when it's reviewed."
4. **Wait for review.** If the applicant signs in now, they see their application status ("Waiting for review" or "Declined: reason"), never "No shop is linked".
5. **You review it** on the super admin site's **Applications** page: every answer, and when it was sent.
   - **Approve:**
     - creates the shop (**Paused**, hidden from customers, no plan yet)
     - makes the applicant its `owner`
     - emails: *"You're approved! Sign in and open Billing to choose your plan."*
   - **Decline** (short reason required): emails the reason. No money is involved yet, so nothing needs refunding.
6. **Pay on the Billing page.** After approval, the owner's sign-in lands on **Billing** (the only page open until a plan is active).
   - They choose Free day, Monthly or Yearly.
   - For a paid plan they go through PayMongo checkout (GCash or QR Ph).
   - When PayMongo confirms the payment, or right away for the Free day:
     - the plan starts
     - the rest of the dashboard unlocks
     - they get the email *"Thank you for trusting WashWiz. Good luck with your business!"* with the payment details
7. **Set up.** A short checklist: add machines, set services & prices, add staff, **Open shop**. The shop opens to customers only when the owner clicks Open shop, which needs at least one machine.

## Billing is where a new account starts

After someone creates an account on the Facility login's Register tab (email and password only), they land on **Billing**. Billing walks them through every stage, matching the mockup:

1. **Apply:** what WashWiz does, how joining works, the plans with their real prices, and a **Start application** button that opens the questions on the same page.
2. **Waiting:** "Application sent", a progress tracker, and a summary of their answers.
3. **Declined:** your reason, and **Edit and resend application**.
4. **Approved:** plan cards with Start free day / Pay ₱___ (GCash or QR Ph).
5. **Active:** see below.

Every other page in the owner's menu shows a lock until a plan is active.

**Prices on screen are always the real ones from the `plans` table. No "sample price" notes or placeholder text anywhere.**

## Billing page (owner only, new: `billing.html`)

- **Current plan:** name, status (Active, Expired or No plan yet), days left, end date.
- **Avail or renew:** plan cards for Free day (only if not used before), Monthly and Yearly with prices.
  - Each has a button: "Start free day" or "Pay with GCash / QR Ph".
  - Renewing or switching adds the new period after the current end date.
- **Payment history:** date, plan, amount, method, status, and PayMongo reference. Test payments carry a **Test** badge.
- Staff never see Billing. If a staff member signs in to a shop with no active plan, they see "This shop's plan isn't active. Ask the owner to check Billing."

## Plans and payment

**Plans** (a new `plans` table; you edit prices on the super admin site):

| Plan | Price | Length | Notes |
|---|---|---|---|
| Free day | ₱0 | 24 hours | For demos and pitches. One per shop, after approval. |
| Monthly | you set | 1 calendar month | Real payment |
| Yearly | you set | 1 calendar year | Real payment |

**Payment** goes through **PayMongo Hosted Checkout** with payment methods **GCash** and **QR Ph**. QR Ph is the national QR standard, so the same QR can be paid from Maya, GoTyme, bank apps and other e-wallets, as well as GCash. No cards.
- The owner is redirected to PayMongo, pays, and comes back.
- PayMongo calls our webhook with `checkout_session.payment.paid`, and only that marks a payment as paid.
- **Nothing in the app ever shows money as received unless PayMongo confirmed it.** There is no simulated payment.
- Test mode: until your PayMongo account is verified, it runs with PayMongo test keys. Test payments are stored with `livemode = false` and shown with a **Test** badge. They are left out of income totals by default.

**Plan clock**
- The plan starts when PayMongo confirms the payment (or when the free day is started).
- Renewals extend from the current end date, or from now if already expired.

**Expiry**, checked by a scheduled database job (pg_cron, every 15 minutes):
- When a shop's plan ends, the shop becomes **Expired**: hidden from customers, and no new bookings.
- Owner and staff can still sign in, see data, and finish bookings already in progress, so no customer's laundry gets stuck.
- The owner sees "Your plan has ended. Renew to reopen your shop" with Renew buttons. Staff see "This shop's plan has ended. Ask the owner to renew."
- Nothing is deleted.
- **Reminder email** 3 days before a paid plan ends. The Free day gets no reminder.
- Renewal is paid each time (no automatic charging). GCash automatic billing isn't well supported.

## Super admin site (`superadmin.html`)

Sidebar:

1. **Overview / analytics.** Real data only.
   - **WashWiz income:** live subscription payments by month for the last 12 months, split Monthly vs Yearly, and this month's total.
   - **Shops:** counts on a paid plan, on the free day, expiring within 7 days, and expired, plus applications waiting.
   - **Shop activity:** bookings and laundry sales across all shops over the last 30 days, top 5 shops, and "quiet shops" (no bookings in 14 days).
2. **Applications** (new): waiting first, then approved (with "paid / not paid yet") and declined. Shows every answer. Approve / Decline.
3. **Payments** (new): every payment with shop, plan, amount, method, status, reference, and a Test badge where it applies.
4. **Plans & prices** (new): edit Monthly and Yearly prices; turn the Free day plan on or off.
5. **Shops & machines** (existing), with each shop's plan and end date added.
6. **All bookings** (existing).
7. **Accounts** (renamed from "Facility accounts"): owners and staff grouped by shop, turn on/off.
8. **Shop chats** (existing, from the uncommitted work): owners only.

Charts are drawn in plain SVG/CSS (no chart library), following the brand book colors.

## Look and voice

**Use the original WashWiz design: neumorphism.** New shop pages (Billing, Staff) are built like the existing facility pages:
- `body.washwiz-theme`, with the shared sidebar and page shell from `js/facility-layout.js`
- the existing stylesheets `css/styles.css`, `css/dashboard.css` and `css/theme.css`, with their raised, inset and pressed tiles (`--raised`, `--raised-small`, `--pressed`), plus one small page stylesheet if needed

New super admin pages reuse `css/admin.css`. No new visual language, no third-party UI kit.

Follow the WashWiz Brand Book:
- primary `#2563EB`, navy text `#10284D`, background tones as the app already uses
- Hanken Grotesk headings
- soft raised and inset tiles
- plain, calm wording

"Show data as it is; never promise more than the system delivers" is a hard rule for income and payment screens. Success green stays the darker `#047857` for text, for contrast; `#43C998` is used for dots and badges.

## How it's built

Approach chosen: **Supabase Edge Functions + database rules**, keeping the site static.

Considered and set aside:
- A separate Node server on Render or Vercel: one more service to host and pay for, with logic split across two places.
- An embedded payment form: more work and more risk than PayMongo's hosted page, for no benefit now.

**Database changes** (as migrations, also saved in the repo under `supabase/migrations/`):
- `plans`: id (`free_day`, `monthly`, `yearly`), name, price, period, active.
- `applications`:
  - who: user_id, owner_name, phone
  - shop: shop_name, address, area
  - answers (jsonb, the application questions)
  - status (`submitted`, `approved`, `declined`), decline_reason
  - decided_by, decided_at, shop_id once approved, created_at
- `payments`:
  - who and what: user_id, shop_id, plan_id
  - money: amount, currency `PHP`, method, status (`pending`, `paid`, `failed`, `expired`, `refunded`)
  - PayMongo: checkout session id, payment id, reference, livemode
  - paid_at, created_at
- `shops`: add `plan_id`, `plan_ends_at`, `free_day_used`; allow status `Expired` alongside `Active` and `Paused`.
- Rules (RLS):
  - **WashWiz chat (`shop_messages`) becomes owner-only on the shop side.** Today any active shop member can read and post.
  - Applicants see only their own application and payments.
  - Only the super admin sees all applications and payments, and only the super admin edits plans.
  - Customers' shop listing and `create_booking` refuse shops that aren't `Active`.
  - `facility_settings` becomes owner-only.
- The sign-up trigger `handle_new_user` keeps making new sign-ups `staff` / `pending` with no shop. It also creates the `applications` row from the application form's answers (sent as sign-up metadata).

**Edge Functions** (in the repo under `supabase/functions/`):
- `manage-staff` (caller must be the active owner of the shop): create, disable, enable or remove a staff account.
  - Creates the user already confirmed, with the owner-given password. Limit: 20 staff per shop.
  - Removing a staff member deletes their account. Their bookings stay.
- `create-checkout` (caller must be the shop's active owner): creates a PayMongo checkout session for a plan with methods `gcash` and `qrph`, saves a `pending` payment, and returns the checkout URL.
- `paymongo-webhook` (public, verifies PayMongo's signature, idempotent):
  - on paid → mark the payment paid
  - start or extend the shop's plan (`plan_ends_at`), unlock the dashboard, and if the shop was Expired put it back to how the owner left it
  - on a shop's first plan → send the "Thank you for trusting WashWiz" email
- `review-application` (super admin only): approve (create the Paused shop, make the applicant `owner`, email "You're approved") or decline (email the reason).
- `start-free-day` can be a database function instead of an Edge Function: owner only, once per shop.
- `send-email` (internal, secret-protected): sends the approved, declined, thank-you (after first payment), reminder and plan-ended emails. The provider depends on **open question 2**.
- Scheduled job (pg_cron + pg_net): expires shops and triggers reminder emails.

**Website changes:**
- `js/app.js` / `js/facility-layout.js`:
  - role-aware navigation and controls (owner vs staff)
  - application-status screen for applicants still waiting or declined
  - lock owners to Billing until a plan is active; setup checklist; expired-plan banner
  - new Staff page (`team.html`) and Billing page (`billing.html`)
- The apply steps are a section of `billing.html`, not a separate page.
- `js/admin.js` / `superadmin.html`: the new pages listed above.
- `customer.html` / `js/customer.js`: only `Active` shops (the database enforces it too).

## Build order

Each part works on its own:

1. **Roles.** Owner vs staff in the shop app, owner's Staff page (`manage-staff`), owner-only WashWiz chat.
2. **Apply → approve → Billing with the Free day plan**, emails and expiry. *After this part the full sign-up story can be pitched.*
3. **Paid Monthly/Yearly plans** on Billing with PayMongo, renewals, payment history, reminders.
4. **Super admin analytics** and the Payments / Plans pages.

Before part 1: commit the current uncommitted work (the WashWiz shop chat and demo-data cleanup). Part 1 builds on it.

## Goals, non-goals, anti-goals

**Goals:** the four roles enforced in the database; a working learn → apply → approve → avail/pay → email flow; real GCash/QR Ph payments; analytics that reflect real data.

**Non-goals (not now):**
- one owner with several shops/branches
- automatic recurring billing
- card payments
- customer accounts
- staff permission levels beyond one "staff" role
- payroll or time tracking
- invoices/official receipts (BIR)

**Anti-goals (a failure even if it "works"):**
- any screen showing money as received that PayMongo didn't confirm
- staff able to change prices or machines through the browser console
- customers booking at an expired or unapproved shop
- a shop's data deleted because a plan ended
- a paid owner left with no answer about their money

## What already exists

So the builder doesn't redo it:
- Roles `admin` / `owner` / `staff` and status `pending` / `active` / `disabled` on `staff`.
- `is_admin`, `is_shop_owner`, `is_shop_member`, `can_manage_shop`.
- Owner-only machine add/delete; staff limited to machine status (trigger `limit_staff_machine_edits`).
- Owner-only `set_shop_services`, `set_shop_addons`, `update_my_shop`.
- `keep_one_admin` (there is always at least one active super admin).
- First sign-up ever becomes the super admin (already used: one account exists).
- Tables `reports` / `report_messages` and `submit_website_report` exist in the database but no page uses them. Out of scope; leave them alone.
- Three demo shops (`bluewater`, `spin-city`, `fresh-fold`) with no owner. Keep them; give them a long `plan_ends_at` so they stay visible for demos.

## What you (the project owner) need to set up

The builder can't do these:

- **PayMongo account.** Test keys are enough to start. For live payments, complete PayMongo's business verification and turn on GCash and QR Ph. Add the webhook URL of `paymongo-webhook` in the PayMongo dashboard.
- **Secrets in Supabase** (Edge Function secrets, never in the website code):
  - PayMongo secret key and webhook signing secret
  - the email account's credentials
- **Monthly and Yearly prices**, entered on the super admin site's Plans page before those plans can be bought.

## Left to the builder

- Shop id format for new shops: a slug from the shop name plus a short suffix if it's taken.
- Exact wording of emails and screens, in the brand voice.
- Layout of the new pages, following the existing admin and facility styles.

## Calls made by the designer (check these)

- Approval creates the shop right away (Paused, no plan); the dashboard stays locked to Billing until a plan is active.
- New shops start Paused; the owner opens them after adding a machine.
- Expired shops let owner/staff finish bookings already in progress.
- One free day per shop, available only after approval.
- Test payments are excluded from income by default and always badged.
- Staff limit 20 per shop; removing a staff member deletes their login, not their bookings.
- WashWiz chat becomes owner-only.
- Charts in plain SVG/CSS.
- SQL and function code saved in the repo so the code and database stay in step.

## Decisions on the former open questions

1. **Application questions:** as proposed and shown in the mockup:
   - **Owner:** full name, mobile.
   - **Shop:**
     - shop name, address and area
     - running now or opening soon
     - washers and dryers
     - services
   - **Business:**
     - permit/DTI number (optional)
     - how they heard about WashWiz
     - what they want help with
   - Terms checkbox.
2. **Email sender (designer's call, since you said "go"):** a WashWiz **Gmail account with an app password**, sent over SMTP from the `send-email` function. Swappable later for a domain-based service without changing the rest.
3. **Newer code (designer's call):** build on this folder. The Nov 27 database changes are treated as the starting point and kept where they fit.
4. **Customers (designer's call):** no accounts, as today.
5. **Payment timing (yours):** owners pay only after approval, on Billing, so declining never involves a refund.
