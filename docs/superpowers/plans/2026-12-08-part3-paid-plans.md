# Part 3 — Paid plans with PayMongo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An approved owner pays for Monthly or Yearly with GCash or QR Ph through PayMongo Hosted Checkout. PayMongo's confirmation starts or extends the plan. Billing shows the payment history. The super admin sets prices and sees every payment. Owners get a reminder 3 days before a paid plan ends and an email when any plan ends.

**Architecture:**
- **Database:** a `payments` table plus security-definer RPCs hold every money rule: start a payment, record a paid one (idempotent), expire stale ones, set prices.
- **Edge Functions:**
  - `create-checkout` (owner): starts a PayMongo checkout session, or re-checks one with PayMongo.
  - `paymongo-webhook` (public, signature-checked): records `checkout_session.payment.paid`.
  - Both share `supabase/functions/_shared/paymongo.ts`.
- **Emails:** `send-email` gains an internal caller, authenticated by a secret kept in Supabase Vault. That caller is used for the paid thank-you email and the hourly reminder / plan-ended run, which pg_cron starts through pg_net.
- **Super admin:** the Plans & prices and Payments pages move here from Part 4, because nothing can be bought until a price is set.

**Tech Stack:** as in Parts 1–2, plus PayMongo REST (`https://api.paymongo.com/v1`), pg_net, Supabase Vault, and WebCrypto HMAC-SHA256. Node 24 runs the `.ts` helper directly in checks.

**Spec:** `docs/superpowers/specs/2026-12-08-roles-and-subscriptions-design.md`. Relevant sections:
- "Billing page"
- "Plans and payment"
- "Super admin site" items 3–4
- "How it's built" (payments table, `create-checkout`, `paymongo-webhook`, `send-email`, scheduled job)
- "Anti-goals"
- "What you need to set up"

**Depends on:** Parts 1 and 2, as staged on `feature/roles-and-billing`. It uses:
- `tests/ui/fake-supabase.cjs`
- the SQL test conventions and `supabase/tests/fixtures/`
- `send-email` and its `templates.ts`
- `js/billing-page.js` `ownerPlanCards(shop)`
- the `D` / `ui` objects in `js/admin.js`

## Global Constraints

- Everything in the Part 1 and Part 2 Global Constraints still applies.
- **Payment methods:** only `payment_method_types: ["gcash", "qrph"]`. No cards.
- **Only a paid event confirms money.** Only PayMongo's `checkout_session.payment.paid` webhook, or a server-side `GET /v1/checkout_sessions/{id}` showing a payment with `status: "paid"`, marks a payment `paid`. No screen ever shows money as received for any other reason, and there is no simulated payment.
- **Amounts:**
  - The amount is fixed when the payment starts. It is the plan's price at that moment, saved in `payments.amount`.
  - PayMongo gets `round(amount * 100)` centavos, currency `PHP`.
  - A paid event whose amount differs from the saved one is refused.
- **Price limits:** Monthly and Yearly prices are null (not on sale) or **₱20.00–₱100,000.00**. ₱20.00 is PayMongo's minimum. Free day stays ₱0, and only its on/off can change.
- **Plan clock:** a paid period starts from `greatest(now(), plan_ends_at)` and adds `plans.period`. An `Expired` shop goes back to `status_before_expiry`, or to `Paused` if that is null. These are the same rules as `start_free_day`.
- **Test mode:**
  - Payments keep PayMongo's `livemode`. `livemode = false` always shows a **Test** badge.
  - Test payments are left out of every income total.
- **Payment status words, everywhere:**

  | status | shown as |
  |---|---|
  | `pending` | Waiting for PayMongo |
  | `paid` | Paid |
  | `failed` | Didn't start |
  | `expired` | Not completed |
  | `refunded` | Refunded |

- **Method words:** `gcash` is shown as GCash, `qrph` as QR Ph, and null as `—`.
- **Secrets:**
  - Edge Function secrets `PAYMONGO_SECRET_KEY` and `PAYMONGO_WEBHOOK_SECRET` are set by the project owner. They are never in site code, never in the repo, and never typed by the agent.
  - When `PAYMONGO_SECRET_KEY` is missing, `create-checkout` answers 503 `Payments aren't set up yet.`
- **Exact error texts:**
  - `Pick Monthly or Yearly.`
  - `This plan isn't on sale yet.`
  - `Only the shop's owner can pay for its plan.`
  - `Too many payment attempts. Try again in an hour.` (5 or more pending payments for the shop created in the last hour)
  - `Enter a price from ₱20 to ₱100,000.`
  - `The free day isn't offered right now.`
- **Email subjects:**
  - Reminder: `Your WashWiz plan ends on <Month D>`. The date is in Asia/Manila, for example `Your WashWiz plan ends on December 11`.
  - Plan ended: `Your WashWiz plan has ended`
  - Thank-you after the **first paid** payment of a shop: the existing `thank_you` template, with Amount taken from the payment.
- **No reminder for the Free day.** A plan-ended email goes out for every plan, including the Free day.
- PayMongo sends its own receipt (`send_email_receipt: true`). Renewals get no WashWiz email beyond that receipt.

## Review Focus

1. **PayMongo sends the same paid event twice, retries it, or delivers it after the 24-hour cleanup marked the payment `expired`.** Expected: the plan is extended exactly once, a late event for an `expired` payment is still recorded as paid, and the webhook answers 200 every time. Test: Task 1 `paid_twice_extends_once` and `late_paid_after_expiry_accepted`; Task 2 webhook check.
2. **The owner pays with 10 days left, or a week after the plan expired, on a shop that was Paused or Active before expiry.** Expected: the new end is the old end + period, or now + period. Expired shops return to how the owner left them. Test: Task 1 `renewal_extends_from_end` and `renewal_after_expiry_restores_status`.
3. **The owner comes back from PayMongo before the webhook arrives, presses Back on the PayMongo page, or the webhook is misconfigured.** Expected: Billing says `Waiting for PayMongo to confirm your payment.` and never "paid" until the row is paid. **Check again** asks PayMongo directly. A cancelled return says `Payment not completed.` Test: Task 3 billing check.
4. **The super admin changes the Monthly price while an owner's checkout is open.** Expected: the paid event is checked against the amount saved at checkout, the plan starts, and history and the thank-you email show what was actually paid. Test: Task 1 `price_change_mid_checkout_uses_saved_amount`.
5. **A forged webhook (no header, wrong signature, or a test signature on a live event).** Expected: 401 and nothing changes. A genuine test-mode event is stored with `livemode = false`, badged **Test**, and left out of totals. Test: Task 2 `paymongo.check.mjs` and webhook check; Task 4 admin check.

---

### Task 1: Payments table and money rules

**Files:**
- Create: `supabase/migrations/20261208130000_payments.sql`
- Create: `supabase/tests/payments.sql`

**Interfaces:**
- Consumes: `plans`, the `shops` plan columns, `is_admin()`, `is_shop_owner(text)`, and `start_free_day` (Part 2).
- Produces:
  - **Table `public.payments`.** Columns:
    - `id uuid pk default gen_random_uuid()`
    - `user_id uuid references auth.users on delete set null` (nullable, so that a payment outlives a deleted account)
    - `shop_id text not null references public.shops on delete cascade`
    - `plan_id text not null references public.plans`
    - `amount numeric(10,2) not null check (amount > 0)`
    - `currency text not null default 'PHP'`
    - `method text check (method in ('gcash','qrph'))`
    - `status text not null default 'pending' check (status in ('pending','paid','failed','expired','refunded'))`
    - `checkout_session_id text unique`
    - `payment_id text unique` (PayMongo `pay_…`)
    - `reference text not null unique`. Format: `WW-` plus the first 8 hex characters of `id`, in upper case.
    - `livemode boolean`
    - `paid_at timestamptz`
    - `created_at timestamptz not null default now()`

    Its RLS and grants:
    - select when `user_id = auth.uid() or public.is_shop_owner(shop_id)` (the shop's owner or the super admin; staff see none)
    - no insert, update or delete grants
    - added to the `supabase_realtime` publication
  - **`public.begin_plan_payment(p_shop text, p_plan text) returns json`**
    - Returns `{payment_id, amount, plan_name, reference}`.
    - The caller must be the shop's active `owner` staff row, otherwise it raises `Only the shop's owner can pay for its plan.`
    - `p_plan` must be `monthly` or `yearly`.
    - The plan must be active with a non-null price.
    - It enforces the attempt limit.
    - It inserts a `pending` row.
  - **`public.attach_checkout(p_payment uuid, p_session text) returns void`** and **`public.fail_payment(p_payment uuid) returns void`**: `service_role` only, pending rows only.
  - **`public.record_payment_paid(p_session text, p_payment_id text, p_amount_centavos bigint, p_method text, p_livemode boolean) returns json`**
    - Returns `{payment_id, shop_id, already_paid, first_paid, plan_ends_at}`. `service_role` only.
    - It locks the payment and then the shop.
    - It raises `Unknown checkout session.`, or `Paid amount does not match.` when `p_amount_centavos <> round(amount*100)`.
    - A row already `paid` returns `already_paid: true` and changes nothing.
    - Rows in `pending` or `expired` become `paid`, with the method, `payment_id`, `livemode` and `paid_at = now()`. The shop gets `plan_id` and the new end, per Global Constraints.
    - `first_paid` is true when the shop had no other `paid` payment.
  - **`public.expire_stale_payments() returns int`**
    - Sets `pending` rows older than 24 hours to `expired`. `service_role` only.
    - Scheduled with `cron.schedule('washwiz-expire-payments', '7 * * * *', 'select public.expire_stale_payments();')`.
  - **`public.set_plan(p_id text, p_price numeric, p_active boolean) returns void`**
    - Super admin only.
    - Validates the price limits. A `free_day` price other than 0 raises `Enter a price from ₱20 to ₱100,000.` as well.
    - `revoke update on public.plans from authenticated`.
  - **`start_free_day` redefined:** first raises `The free day isn't offered right now.` when `plans.active` is false for `free_day`. The rest is unchanged.
  - **Internal secret:**
    - Vault secret `washwiz_internal_secret` = `encode(extensions.gen_random_bytes(32),'hex')`, created only if missing.
    - **`public.internal_secret() returns text`** reads it from `vault.decrypted_secrets`. `service_role` only.

- [ ] **Step 1: Write the failing test `supabase/tests/payments.sql`**

  Use the Part 2 pattern: `begin … rollback`, `b000…`/`c000…` users, impersonation through `set local role` + `request.jwt.claims`, `set local role service_role` for the service calls, and prices set inside the transaction. Name each assertion in its `raise exception`:
  - `owner_begins_payment`: amount = the current price, `WW-` reference, status pending
  - `non_owner_refused` (staff of the shop, the super admin, another owner)
  - `price_null_refused`, `free_day_refused`, `sixth_attempt_refused`
  - `paid_twice_extends_once` (Review Focus 1)
  - `late_paid_after_expiry_accepted` (Review Focus 1)
  - `renewal_extends_from_end`: plan with 10 days left + monthly → old end + 1 month
  - `renewal_after_expiry_restores_status`: both `Active` and `Paused` before expiry (Review Focus 2)
  - `price_change_mid_checkout_uses_saved_amount` (Review Focus 4)
  - `wrong_amount_refused`, `unknown_session_refused`
  - `first_paid_only_once`: the first is true, the second false, even after a free day
  - `staff_and_others_see_no_payments`, `owner_sees_own_payments`
  - `set_plan_rules`: 19.99, 100000.01 and a free_day price are refused; null and 499 are accepted; a non-admin is refused
  - `free_day_off_refused`
  - `authenticated_cannot_call_service_rpcs`: `record_payment_paid`, `internal_secret` and `expire_stale_payments` raise `permission denied`

- [ ] **Step 2: Run it through `execute_sql`.** Expected: error `function public.begin_plan_payment(…) does not exist`.
- [ ] **Step 3: Write and apply the migration** (`apply_migration` name `payments`), and save the file.
- [ ] **Step 4: Run the test again, plus `applications.sql` and `plan_lifecycle.sql`.** Expected: all three complete with no error.
- [ ] **Step 5: Commit** `supabase/migrations/20261208130000_payments.sql` and `supabase/tests/payments.sql`, with the message `Payments: start, record PayMongo-confirmed payments, prices`.

---

### Task 2: create-checkout and paymongo-webhook

**Files:**
- Create: `supabase/functions/_shared/paymongo.ts`
- Create: `supabase/functions/create-checkout/index.ts`
- Create: `supabase/functions/paymongo-webhook/index.ts`
- Modify: `supabase/functions/send-email/index.ts`, to add an internal caller and `payment_id` for `thank_you`
- Test: `tests/functions/paymongo.check.mjs` (pure helper) and `tests/functions/payments.check.cjs` (deployed functions)

**Interfaces:**
- Consumes: Task 1 RPCs and `internal_secret()`. Also `send-email` `render("thank_you", …)` and `siteUrl(req)`.
- Produces, in `_shared/paymongo.ts`, using WebCrypto only (no Deno or npm imports, so Node can import it):
  - **`verifySignature(header: string | null, rawBody: string, secret: string, livemode: boolean): Promise<boolean>`**
    - Parses `t=…,te=…,li=…`.
    - Computes the HMAC-SHA256 hex of `` `${t}.${rawBody}` ``.
    - Compares in constant time with `li` when `livemode` is true, otherwise with `te`.
    - Returns false for a missing header or part.
  - **`paidFromSession(session: any): { paymentId: string, amount: number, method: string | null } | null`**
    - Reads the first `payments[]` entry with `attributes.status === "paid"`.
    - `method` comes from `attributes.source.type`, and only when it is `gcash` or `qrph`.
  - **`checkoutBody(p: { amount: number, planName: string, reference: string, successUrl: string, cancelUrl: string, metadata: Record<string,string> })`** returns the PayMongo `{data:{attributes:{…}}}` with:
    - one line item `{amount: round(amount*100), currency: "PHP", name: "WashWiz <planName> plan", quantity: 1}`
    - `payment_method_types: ["gcash","qrph"]`
    - `send_email_receipt: true`, `show_description: true`, `show_line_items: true`
    - `reference_number`, `description`, `metadata`
- **`create-checkout`** (`verify_jwt` true). POST body is either `{shop_id, plan_id}` or `{payment_id}`.
  - **Start:**
    1. 503 if there is no key.
    2. Calls `rpc begin_plan_payment` with the caller's JWT, so the database decides who may pay.
    3. `site = siteUrl(req)`; if none, 400 `Open WashWiz from its web address to pay.`
    4. Calls `POST /v1/checkout_sessions` with Basic `base64(key + ":")`. The URLs are `${site}/billing.html?payment=success&id=<payment_id>` and `?payment=cancelled&id=<payment_id>`. The metadata is `{payment_id, shop_id, plan_id}`.
    5. On success: `attach_checkout`, then returns `{checkout_url, payment_id}`.
    6. On a PayMongo error: `fail_payment`, then 502 `PayMongo couldn't start the payment. Try again in a minute.`
  - **Check:**
    1. Reads the payment with the caller's JWT, so RLS decides who may see it. None → 404 `Payment not found.`
    2. If it is `paid` → `{status:"paid"}`.
    3. If it is `pending` or `expired` with a session → `GET /v1/checkout_sessions/{id}`. When `paidFromSession` finds a paid payment → `record_payment_paid` (service role, `livemode` from the session), and the thank-you email when `first_paid`.
    4. Returns `{status}` with the row's status after that.
- **`paymongo-webhook`** (`verify_jwt` false). Steps:
  1. Read the raw text body.
  2. If there is no `PAYMONGO_WEBHOOK_SECRET`, answer 503 so PayMongo retries.
  3. Parse the JSON. Then `livemode = data.attributes.livemode`, and on a bad signature answer 401 `{error:"Bad signature"}`.
  4. For any type other than `checkout_session.payment.paid`, answer 200 `{ignored:true}`.
  5. Take `paidFromSession(data.attributes.data)` and call `record_payment_paid(data.attributes.data.id, …)`.
  6. The database errors `Unknown checkout session.` and `Paid amount does not match.` get a log line and 200 `{ignored:"<message>"}`, so PayMongo does not disable the webhook. Any other error gets 500, so PayMongo retries.
  7. When `first_paid`, send the thank-you email inside `EdgeRuntime.waitUntil`, POSTing to `send-email` with the header `x-washwiz-internal`.
  8. Answer 200 `{ok:true}`.
- **`send-email`**: deploy with `verify_jwt` false, because its code already checks the token itself.
  - A request whose `x-washwiz-internal` header equals `internal_secret()` (constant-time compare) skips the user check. It may use `thank_you` (and `notices`, added in Task 5).
  - `thank_you` accepts an optional `payment_id`. When given, Plan and Amount come from that payment, not the current price.
  - A wrong internal header → 401 `{error:"Sign in again."}`.

- [ ] **Step 1: Write the failing pure check `tests/functions/paymongo.check.mjs`**

  It imports `../../supabase/functions/_shared/paymongo.ts` and asserts:
  - `verifySignature` is true for a test signature computed in the check with `node:crypto` for `t=1700000000` and secret `whsk_test`
  - false for: a tampered body, a wrong secret, a missing header, and `livemode` true when only `te` matches (Review Focus 5)
  - `paidFromSession` picks the paid entry out of `[failed, paid]` and maps `source.type` `qrph` → `"qrph"`; it returns null with no paid entry
  - `checkoutBody({amount: 499, …})` has `line_items[0].amount === 49900`, `payment_method_types` exactly `["gcash","qrph"]`, and `send_email_receipt === true`

  It prints `PASS paymongo` on success.
- [ ] **Step 2: Run `node tests/functions/paymongo.check.mjs`.** Expected: FAIL, cannot find module `paymongo.ts`.
- [ ] **Step 3: Write `_shared/paymongo.ts`; run again.** Expected: `PASS paymongo`.
- [ ] **Step 4: Write the failing deployed check `tests/functions/payments.check.cjs`** (same style as `send-email.check.cjs`, with `@washwiz.test` fixtures). It asserts:
  - webhook POST with no `Paymongo-Signature` → 401, or 503 while the secret is unset (either is accepted and printed); a forged `t=1,te=00,li=00` → the same
  - `create-checkout` as staff → 403 or 503, and as owner.check → 503 `Payments aren't set up yet.` while the key is unset. Once the key is set, it gives `This plan isn't on sale yet.` (prices null) or a `checkout_url` starting with `https://checkout.paymongo.com/`
  - `create-checkout {payment_id: <random uuid>}` as owner.check → 404 `Payment not found.` (or 503 while unset)
  - `send-email` with a wrong `x-washwiz-internal` → 401
  - `send-email` as a signed-in admin with dry-run `thank_you` still works (no regression)
- [ ] **Step 5: Run it.** Expected: FAIL, because `create-checkout` and `paymongo-webhook` return 404 (not deployed).
- [ ] **Step 6: Write both functions, update `send-email`, and deploy all three.** Each deploy includes `../_shared/paymongo.ts` among its files. Ruling to ledger if MCP deploy rejects the `../_shared` path: copy the file into each function folder, and have `paymongo.check.mjs` import one copy and assert the copies are byte-identical.
- [ ] **Step 7: Run both checks, then `node tests/functions/send-email.check.cjs`.** Expected: `PASS paymongo`, `PASS payments` (it prints which mode it found), `PASS send-email`.
- [ ] **Step 8: Commit** the three function folders, `_shared/`, and both checks, with the message `PayMongo checkout and signed webhook`.

---

### Task 3: Billing pay buttons, return states, payment history

**Files:**
- Modify: `js/billing-page.js` (`ownerPlanCards`, `activeScreen`, `expiredScreen`, `approvedScreen`, `loadOwnerExtras`)
- Modify: `css/billing.css`
- Test: `tests/ui/billing.check.cjs` (extend)

**Interfaces:**
- Consumes:
  - `functions.invoke("create-checkout", {body:{shop_id, plan_id}})` → `{checkout_url, payment_id}`
  - `functions.invoke("create-checkout", {body:{payment_id}})` → `{status}`
  - the `payments` table under RLS
  - realtime on `payments`
- Produces (DOM contract for the checks):
  - **Plan cards:**
    - `button[data-pay="monthly"|"yearly"]`, text `Pay ₱<price> with GCash / QR Ph`
    - a plan with a null price keeps `Price coming soon` and a disabled `Not on sale yet` button
    - the Free day card is hidden when `plans.active` is false for `free_day`
  - **Return banner `#paymentReturn`:**
    - `?payment=success&id=X` with the row not paid → class `warn`, text `Waiting for PayMongo to confirm your payment.`, plus button `#checkPayment` (**Check again**)
    - when it is paid → class `ok`, `Payment confirmed. Your plan runs until <date>.`
    - `?payment=cancelled` → class `warn`, `Payment not completed.`
    - after a confirmed or cancelled banner shows, the query string is removed with `history.replaceState`
  - **History `#paymentHistory`:**
    - a table with columns Date, Plan, Amount, Method, Status, Reference (newest first, up to 50 rows), shown on the active, expired and approved screens
    - a `.billing-test-badge` with the text `Test` on rows where `livemode === false`
    - the status and method words follow Global Constraints
    - with no rows, it reads `No payments yet.`

- [ ] **Step 1: Extend `tests/ui/billing.check.cjs`** with `monthly` priced 499, `yearly` null, and these payments: one paid test-mode (`livemode:false`, `qrph`) and one paid live (`gcash`). Assert:
  - the Monthly button reads `Pay ₱499.00 with GCash / QR Ph`
  - the Yearly button is disabled with `Not on sale yet`
  - clicking Pay posts `{shop_id, plan_id:"monthly"}` to `functions/create-checkout`; route `https://checkout.paymongo.com/**` to a stub page and assert the page navigated there
  - the history has 2 rows, one `Test` badge, `GCash` and `QR Ph`, and `Paid`
  - open `billing.html?payment=success&id=p-new` with a `pending` row `p-new` → the waiting banner. Make the fake `create-checkout {payment_id}` return `{status:"paid"}` and flip the row to paid, click `#checkPayment` → the confirmed banner (Review Focus 3)
  - `?payment=cancelled&id=p-new` → `Payment not completed.`
  - with `free_day` `active:false`, there is no `[data-plan-card="free_day"]`
  - a `create-checkout` 503 shows `Payments aren't set up yet.` in `#billingMessage`, and the button is enabled again
- [ ] **Step 2: Run it.** Expected: FAIL at the first new assertion (the `Coming soon` button).
- [ ] **Step 3: Implement it in `js/billing-page.js` and `css/billing.css`**, with the same busy guard pattern as `startFreeDay`. Payment rows load in `loadOwnerExtras`, and a realtime subscription on `payments` filtered `shop_id=eq.<id>` re-renders.
- [ ] **Step 4: Run `billing.check.cjs`, `roles.check.cjs` and `team.check.cjs`.** Expected: all PASS.
- [ ] **Step 5: Look at it.** Take a Playwright screenshot of the active screen with history, and check it stays neumorphic and matches the existing cards.
- [ ] **Step 6: Commit** `js/billing-page.js`, `css/billing.css` and `tests/ui/billing.check.cjs`, with the message `Billing: pay with GCash / QR Ph, payment history`.

---

### Task 4: Super admin Plans & prices and Payments

**Files:**
- Modify: `js/admin.js`, `superadmin.html`, `css/admin.css`
- Create: `tests/ui/admin-payments.check.cjs`

**Interfaces:**
- Consumes: `rpc set_plan`, and the `payments` and `plans` tables (the admin sees all rows).
- Produces:
  - **Nav order:** Overview, Applications, **Payments** (`data-admin-view="payments"`), **Plans & prices** (`data-admin-view="plans"`), then the existing ones.
  - **Plans view:**
    - one row per plan: name, length (`24 hours`, `1 month`, `1 year`), and a price input `[data-plan-price="<id>"]`
    - the price input is disabled for `free_day`; empty means not on sale
    - an on/off checkbox `[data-plan-active="<id>"]` and a save button `[data-plan-save="<id>"]`
    - out-of-range prices show the toast `Enter a price from ₱20 to ₱100,000.` and make no call
    - saving calls `set_plan {p_id, p_price (number or null), p_active}`, then toasts `Saved.`
  - **Payments view:**
    - stat tiles `#payLiveMonth` (live `paid` amounts with `paid_at` in the current Asia/Manila month) and `#payLiveTotal` (all live `paid`)
    - a table: Date, Shop (name), Plan, Amount, Method, Status, Reference, PayMongo id, with a `Test` pill on test rows
    - a filter `[data-pay-filter="all"|"live"|"test"]`, default `all`
  - **Applications, approved tab:** each item also shows `Paid` or `Not paid yet`, depending on whether that shop has a `paid` payment.
  - **Realtime:** `payments` is added to the admin's realtime tables.

- [ ] **Step 1: Write `tests/ui/admin-payments.check.cjs`.** Use plans with monthly 499 and yearly null, and payments: live paid 499 this month, live paid 4990 last year, test paid 499 this month, and one pending. Assert:
  - the nav order
  - `#payLiveMonth` is `₱499.00` and `#payLiveTotal` is `₱5,489.00`: the test row and the pending row are excluded (Review Focus 5)
  - one `Test` pill
  - the `test` filter shows 1 row
  - saving yearly `10` toasts the range error with no `rpc/set_plan` call
  - saving yearly `4990` sends `{p_id:"yearly", p_price:4990, p_active:true}`
  - clearing monthly sends `p_price:null`
  - the approved application for the shop with a paid payment shows `Paid`
- [ ] **Step 2: Run it.** Expected: FAIL, because no `[data-admin-view="payments"]` exists.
- [ ] **Step 3: Implement it** in `js/admin.js` (views `paymentsView()`, `plansView()`; load `D.payments`), plus `superadmin.html` nav buttons and `css/admin.css` rules if needed.
- [ ] **Step 4: Run `admin-payments`, `admin-applications` and `admin-accounts`.** Expected: all PASS.
- [ ] **Step 5: Commit** with the message `Super admin: Plans & prices, Payments`.

---

### Task 5: Reminder and plan-ended emails

**Files:**
- Create: `supabase/migrations/20261208140000_plan_notices.sql`
- Create: `supabase/tests/plan_notices.sql`
- Modify: `supabase/functions/send-email/index.ts` and `templates.ts`
- Test: `tests/functions/send-email.check.cjs` (extend)

**Interfaces:**
- Consumes: `internal_secret()` (Task 1) and the `send-email` internal caller (Task 2).
- Produces:
  - `create extension if not exists pg_net`.
  - `shops` columns `reminder_sent_for timestamptz` and `ended_notice_sent_for timestamptz`.
  - Vault secret `washwiz_functions_url` = `https://wvvmdyyklxzpiealkdco.supabase.co/functions/v1`, created only if missing.
  - **`public.due_plan_notices() returns table(kind text, shop_id text, shop_name text, plan_name text, plan_ends_at timestamptz, email text, owner_name text)`**, `service_role` only. It only includes shops with an active owner that has an email.
    - `reminder` when all of these hold:
      - `plan_id in ('monthly','yearly')`
      - `status <> 'Expired'`
      - `plan_ends_at` is in `(now(), now() + 3 days]`
      - `reminder_sent_for is distinct from plan_ends_at`
    - `ended` when all of these hold:
      - `status = 'Expired'`
      - `plan_ends_at > now() - 3 days`
      - `ended_notice_sent_for is distinct from plan_ends_at`
  - **`public.mark_plan_notice(p_shop text, p_kind text, p_ends_at timestamptz) returns void`**, `service_role` only.
  - **`public.send_plan_notices() returns bigint`**
    - Does `net.http_post` to `<functions_url>/send-email`, body `{"template":"notices"}`, with the header `x-washwiz-internal`. Revoked from everyone.
    - Scheduled with `cron.schedule('washwiz-plan-notices', '20 * * * *', 'select public.send_plan_notices();')`.
  - **`send-email` template `notices`** (internal only; a signed-in caller gets 403 `Only WashWiz itself can send this email.`):
    - For each `due_plan_notices()` row: render `reminder` or `plan_ended`, deliver, then `mark_plan_notice`.
    - A failed delivery is not marked, so it is tried again next hour.
    - Returns `{ok:true, sent, failed}`.
  - **`templates.ts`**, extending `Template` with `"reminder" | "plan_ended"`:
    - **Reminder:**
      - subject per Global Constraints
      - body: `Your <Plan> plan for <Shop> ends on <date, time>.`, `Renew on Billing before then to keep taking bookings. Renewing adds the new period after your current end date, so you don't lose any days.`
      - a Billing button
    - **Plan ended:**
      - body: `<Shop> is now hidden from customers and can't take new bookings.`, `Your data is safe. Nothing was deleted.`, `Renew on Billing to reopen your shop.`
      - a Billing button

- [ ] **Step 1: Write the failing test `supabase/tests/plan_notices.sql`.** Assertions:
  - `paid_plan_2_days_left_due` (reminder)
  - `free_day_never_reminded`
  - `reminded_once_per_end`: after a mark it is not due; after a renewal moves `plan_ends_at` it is due again
  - `expired_shop_ended_due` for a Free day shop too
  - `old_expiry_not_due` (8 days ago)
  - `shop_without_owner_skipped` (demo shops)
  - `authenticated_cannot_call`
- [ ] **Step 2: Run it.** Expected: error, `due_plan_notices` does not exist.
- [ ] **Step 3: Apply the migration** (`apply_migration` name `plan_notices`) and save the file; run the test. Expected: no error.
- [ ] **Step 4: Extend `send-email.check.cjs`** with `templates.ts` render assertions run through Node: `render("reminder", {…planEndsAt:"2026-12-11T04:00:00Z"})` has subject `Your WashWiz plan ends on December 11`, and `plan_ended` has its subject and the text `Nothing was deleted.` Also assert that a signed-in admin `notices` call gets 403. Run it. Expected: FAIL on the reminder subject.
- [ ] **Step 5: Implement the templates and the `notices` branch; deploy `send-email`; run the check.** Expected: `PASS send-email`.
- [ ] **Step 6: Run it live once.**
  - `select public.send_plan_notices();`
  - then `select status_code, content from net._http_response order by id desc limit 1`

  Expected: 200 with `"ok":true`. Read the `sent` count and confirm that every row it sent to was a real owner and not a fixture `.test` address. Ruling if any fixture is due: give fixture shops no owner email due in the window.
- [ ] **Step 7: Commit** the migration, test, `send-email` and the check, with the message `Plan reminder and plan-ended emails`.

---

### Task 6: Whole-part check and handoff

- [ ] Run every SQL test (`applications`, `plan_lifecycle`, `payments`, `plan_notices`), every `tests/ui/*.check.cjs`, and every `tests/functions/*.check.*`. Expected: all PASS.
- [ ] Whole-part review against this plan's Review Focus; record the result in the ledger.
- [ ] Write the owner's setup list in the final message. The agent never enters these values:
  - In PayMongo (test mode), create a webhook for `checkout_session.payment.paid` at `https://wvvmdyyklxzpiealkdco.supabase.co/functions/v1/paymongo-webhook`.
  - Set the Edge Function secrets `PAYMONGO_SECRET_KEY` (sk_test_…) and `PAYMONGO_WEBHOOK_SECRET` (the webhook's `whsk_…`).
  - Set the Monthly and Yearly prices on Plans & prices.
  - Re-run `tests/functions/payments.check.cjs`.
  - Pay once on PayMongo's test checkout page. The agent then confirms that the row became `paid` with `livemode = false` and that `plan_ends_at` moved.
