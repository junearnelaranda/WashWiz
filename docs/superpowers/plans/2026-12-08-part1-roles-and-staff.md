# Part 1 — Owner and staff roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the shop side into **owner** and **staff**. Owners create and manage staff accounts on a new Staff page. Staff only see what the counter needs.

**Architecture:**
- The database already has the roles `admin` / `owner` / `staff`. This part tightens the rules that are still too loose (the WashWiz chat, and owners reading their staff).
- It adds one Supabase Edge Function, `manage-staff`, that creates staff logins with the service role.
- It makes the static facility pages role-aware.
- The site stays static HTML/JS on Supabase.

**Tech Stack:**
- Supabase (Postgres RLS, Edge Functions in TypeScript/Deno, supabase-js v2 from CDN)
- plain JS pages built by `js/facility-layout.js`
- Playwright (already in `.preview-tools/node_modules`) driving Microsoft Edge for UI checks
- Node 24 for HTTP checks

**Spec:** `docs/superpowers/specs/2026-12-08-roles-and-subscriptions-design.md` (sections "The four roles", "What each role can do", "How it's built", "Look and voice").

## Global Constraints

- Supabase project id: `wvvmdyyklxzpiealkdco`. Apply migrations with the Supabase MCP `apply_migration`, and save the same SQL in `supabase/migrations/<version>_<name>.sql`.
- Deploy functions with the Supabase MCP `deploy_edge_function`, and save the source in `supabase/functions/<name>/index.ts`.
- Roles stay exactly `admin` (super admin), `owner`, `staff`. Statuses stay `pending`, `active`, `disabled`. Never rename the `admin` role.
- Every permission is enforced in the database or the Edge Function. Hiding a button is never the only guard.
- UI: the original WashWiz neumorphism:
  - `body.washwiz-theme`, the shared shell from `js/facility-layout.js`
  - `css/styles.css`, `css/dashboard.css` and `css/theme.css`, with tokens `--raised`, `--raised-small`, `--pressed`
  - no new visual language
- Copy is plain and calm (Brand Book voice). Error text tells the person what to do next.
- Staff limit: **20 staff accounts per shop**. Minimum starting password length: **8**.
- SQL tests live in `supabase/tests/*.sql`. Each test is one script wrapped in `begin; … rollback;`, so it never leaves data behind. A failed `assert` raises an error.
  - Run a test by pasting the whole file into the Supabase MCP `execute_sql`.
  - **Pass** = no error. **Fail** = an `assert` error naming the check.
- UI checks live in `tests/ui/*.check.cjs`. Run them from the repo root with PowerShell: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/<file>.check.cjs`. **Pass** = prints `PASS <file>` and exits 0.
- Commit after every task, with only that task's files staged.

## Review Focus

1. **A staff member types `revenue.html`, `team.html` or `billing.html` into the address bar.** Expected: sent to `dashboard.html`, never shown owner data. Test: Task 4.
2. **The owner adds staff with an email that already has a WashWiz account** (an applicant, another shop's staff, the super admin). Expected: a refusal ("This email already has a WashWiz account. Use a different email."). The existing account must not be taken over. Test: Task 3.
3. **A crafted request to `manage-staff` targets someone outside the owner's shop:** the owner themself, another shop's staff, or the super admin. Expected: 403, and nothing changes. Test: Task 3.
4. **A turned-off staff member signs in.** Expected: signed out, with "This staff account is turned off. Ask your shop owner to turn it back on." Test: Task 4.
5. **The owner adds a 21st staff member.** Expected: refused with "A shop can have up to 20 staff accounts." Test: Task 3.

---

### Task 1: Save the current work and the design

The uncommitted changes (WashWiz shop chat, demo-data cleanup, `superadmin.html` rename) are the base for everything else.

**Files:**
- Modify (commit as is): `css/admin.css`, `js/admin.js`, `js/app.js`, `js/facility-layout.js`, `js/revenue-page.js`, `js/settings-page.js`, `js/settings-store.js`, `staff-login.html`, `staff.html` → `superadmin.html`
- Add: `docs/superpowers/specs/2026-12-08-roles-and-subscriptions-design.md`, `docs/superpowers/plans/*.md`, `.gitignore` (add the line `.superpowers/`)

- [ ] **Step 1: Check the working tree is what we expect**

Run: `git status --short`
Expected: exactly the files above, plus `docs/` and `.superpowers/`.

- [ ] **Step 2: Add `.superpowers/` to `.gitignore`**, so mockups stay local.

- [ ] **Step 3: Commit**

```bash
git add css/admin.css js/admin.js js/app.js js/facility-layout.js js/revenue-page.js js/settings-page.js js/settings-store.js staff-login.html superadmin.html staff.html .gitignore docs/
git commit -m "Shop-to-WashWiz chat, real data only, super admin page rename, roles design and plans"
```

---

### Task 2: Database rules for owners and staff

**Files:**
- Create: `supabase/migrations/20261208100000_owner_staff_roles.sql`
- Test: `supabase/tests/owner_staff_roles.sql`

**Interfaces:**
- Produces:
  - column `public.staff.name text` (nullable, at most 80 characters)
  - RLS: owners can `select` the `staff` rows of their own shop
  - RLS: `shop_messages` select, insert and update are allowed only when `public.is_shop_owner(shop_id)` is true. That function already returns true for active admins.

- [ ] **Step 1: Write the failing test `supabase/tests/owner_staff_roles.sql`**

Setup inside the transaction:
- Insert into `auth.users` three users with fixed UUIDs: owner A, staff A and owner B. The existing `handle_new_user` trigger creates their `staff` rows.
- Insert two shops, `test-shop-a` and `test-shop-b`, with status `Paused`.
- Update the staff rows to (`owner`, `active`, `test-shop-a`), (`staff`, `active`, `test-shop-a`) and (`owner`, `active`, `test-shop-b`).
- Insert one machine `W-T1` in `test-shop-a`, and one `shop_messages` row for `test-shop-a` with sender `Admin`.

Impersonate a user with:
```sql
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '<uuid>', 'role', 'authenticated')::text, true);
```
and use `reset role;` between users.

Assertions, each a `do $$ begin assert …, '<name>'; end $$;` block:
- `staff_cannot_read_washwiz_chat`: as staff A, `select count(*) from shop_messages where shop_id='test-shop-a'` = 0
- `staff_cannot_post_washwiz_chat`: as staff A, inserting `(shop_id 'test-shop-a', sender 'Facility', body 'x')` raises (catch `insufficient_privilege` or check violation inside the block, and assert it was raised)
- `owner_reads_washwiz_chat`: as owner A, the count = 1
- `owner_sees_own_staff`: as owner A, `select count(*) from staff where shop_id='test-shop-a'` = 2
- `owner_cannot_see_other_shop_staff`: as owner A, `select count(*) from staff where shop_id='test-shop-b'` = 0
- `staff_cannot_change_price` (existing rule, regression check): as staff A, `update machines set price = price + 1 where id='W-T1'` raises
- `staff_can_change_status`: as staff A, `update machines set status='occupied' where id='W-T1'` succeeds
- End with `rollback;`

- [ ] **Step 2: Run it to see it fail**

Run: paste the file into `execute_sql`.
Expected: FAIL with `staff_cannot_read_washwiz_chat`. Today's `can_manage_shop` lets staff read the chat.

- [ ] **Step 3: Write the migration `20261208100000_owner_staff_roles.sql`**

- `alter table public.staff add column if not exists name text check (name is null or length(name) <= 80);`
- Drop the policies `shop and admin read shop chat`, `shop and admin post shop chat` and `shop and admin mark read`. Recreate them with `public.is_shop_owner(shop_id)` in place of `public.can_manage_shop(shop_id)`. Keep the insert's sender `CASE` exactly as it is today.
- Create the policy `owners see their shop staff` on `public.staff`, for select, `using (public.is_shop_owner(shop_id))`. It sits alongside the existing `see own row or admin sees all`.

Apply it with `apply_migration` (name `owner_staff_roles`), and save the same SQL in the file.

- [ ] **Step 4: Run the test to see it pass**

Run: paste `supabase/tests/owner_staff_roles.sql` into `execute_sql`.
Expected: no error.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261208100000_owner_staff_roles.sql supabase/tests/owner_staff_roles.sql
git commit -m "Owner-only WashWiz chat, owners can see their staff"
```

---

### Task 3: `manage-staff` Edge Function

**Files:**
- Create: `supabase/functions/manage-staff/index.ts`
- Test: `tests/functions/manage-staff.check.cjs`, `supabase/tests/fixtures/test_owner_setup.sql`, `supabase/tests/fixtures/test_owner_cleanup.sql`

**Interfaces:**
- Consumes: `staff.name` (Task 2).
- Produces: `POST {SUPABASE_URL}/functions/v1/manage-staff` with header `Authorization: Bearer <caller access token>` and a JSON body that is one of:
  - `{ "action": "add", "name": string, "email": string, "password": string }` → `200 { "ok": true, "staff": { user_id, name, email, status, created_at } }`
  - `{ "action": "set_status", "user_id": uuid, "status": "active" | "disabled" }` → `200 { "ok": true }`
  - `{ "action": "remove", "user_id": uuid }` → `200 { "ok": true }`
- Errors are `{ "error": string }`:
  - `401`: no or invalid token
  - `403`: the caller isn't an active owner, or the target isn't `role='staff'` in the caller's shop
  - `400`: validation failed
  - `409`: the email already exists, with the exact text `This email already has a WashWiz account. Use a different email.`
- Pages call it with `db.client.functions.invoke("manage-staff", { body })`.

- [ ] **Step 1: Write the test fixtures**

`test_owner_setup.sql` creates, with no rollback, a confirmed throwaway owner:
- email `owner.check@washwiz.test`, password `CheckOwner#2026` set via `extensions.crypt(…, extensions.gen_salt('bf'))`, `email_confirmed_at = now()`
- shop `check-shop` (Paused)
- staff row set to `owner` / `active` / `check-shop`
- a second confirmed user `other.check@washwiz.test` in shop `check-shop-b` as owner

`test_owner_cleanup.sql` deletes every `auth.users` row whose email ends in `@washwiz.test`, and the shops `check-shop` and `check-shop-b`.

- [ ] **Step 2: Write the failing check `tests/functions/manage-staff.check.cjs`**

The script:
1. Signs in as `owner.check@washwiz.test` through `POST /auth/v1/token?grant_type=password`, using the anon key from `js/washwiz-db.js`.
2. Calls the function and asserts:
   - add `{name:"Ana Cruz", email:"ana.check@washwiz.test", password:"Counter#2026"}` → 200, and `staff.status === "active"`
   - signing in as `ana.check@washwiz.test` with that password works
   - add with `password:"short"` → 400
   - add with `email:"owner.check@washwiz.test"` → 409, with the exact text above
   - add with `email:"other.check@washwiz.test"` → 409
   - `set_status` on Ana to `disabled` → 200
   - `set_status` on the other owner's `user_id` → 403
   - `remove` on the caller's own `user_id` → 403
   - adding staff until the shop has 20 (emails `s01.check@washwiz.test`…), then one more → 400 with `A shop can have up to 20 staff accounts.`
   - `remove` Ana → 200, and signing in as Ana now fails
   - no Authorization header → 401
3. Prints `PASS manage-staff`.

- [ ] **Step 3: Run it to see it fail**

Run: `execute_sql` on the setup fixture, then `node tests/functions/manage-staff.check.cjs`.
Expected: FAIL. The first add returns 404 because the function doesn't exist yet.

- [ ] **Step 4: Implement `supabase/functions/manage-staff/index.ts`**

- `Deno.serve` with CORS for the site (`Access-Control-Allow-Origin: *`, allowing headers `authorization, content-type, apikey, x-client-info`, and answering `OPTIONS`).
- Create the admin client with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Supabase provides these to Edge Functions automatically.
- Identify the caller with `admin.auth.getUser(token)`. Load their `staff` row and require `role='owner'`, `status='active'` and a non-null `shop_id`.
- **add:**
  - trim the name (1–80 characters); lowercase and trim the email, which must look like an email; password at least 8 characters
  - count the shop's `role='staff'` rows, refusing at 20
  - `admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } })`
  - on an "already registered" error → 409
  - then update the new user's `staff` row (made by `handle_new_user`) to `role 'staff', status 'active', shop_id, name`
- **set_status / remove:** load the target row, and require `role='staff'` and `shop_id` equal to the caller's shop, else 403. `remove` calls `admin.auth.admin.deleteUser(user_id)`; the cascade deletes the staff row.

Deploy it with `deploy_edge_function` (name `manage-staff`, `verify_jwt: true`).

- [ ] **Step 5: Run the check to see it pass**

Run: `node tests/functions/manage-staff.check.cjs`
Expected: `PASS manage-staff`. Then run the cleanup fixture.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/manage-staff tests/functions/manage-staff.check.cjs supabase/tests/fixtures
git commit -m "manage-staff function: owners add, turn off and remove staff"
```

---

### Task 4: Role-aware shop app (owner vs staff)

**Files:**
- Create: `tests/ui/fake-supabase.cjs`, `tests/ui/roles.check.cjs`
- Modify: `js/app.js` (`enterFacility`, `loadShopData`), `js/facility-layout.js` (nav, owner-only markers), `js/settings-page.js` (staff see only the Security tab), `css/theme.css` (one rule)

**Interfaces:**
- Produces:
  - `window.WashWizRole`: `"owner"` | `"staff"`, set before the first render
  - `document.body.classList` contains `role-owner` or `role-staff`
  - any element with class `owner-only` is hidden for staff by `body.role-staff .owner-only { display: none !important; }`
  - `tests/ui/fake-supabase.cjs` exports `async function fakeSupabase(page, { user, staff, shops, machines, bookings, threads, shopMessages })`, which returns `{ calls }`, an array of `{ method, url, body }` for every REST, RPC and function call

- [ ] **Step 1: Write `tests/ui/fake-supabase.cjs`**

- Before navigation, put a non-expired session JSON (`access_token` any string, `expires_at` one hour ahead, the `user`) in localStorage under `sb-wvvmdyyklxzpiealkdco-auth-token`.
- `page.route("https://wvvmdyyklxzpiealkdco.supabase.co/**")`:
  - `GET /rest/v1/<table>`: answer with the matching fixture array. Honor an `eq.` filter on `shop_id` / `user_id` and `Accept: application/vnd.pgrst.object+json` (a single row) for `maybeSingle`.
  - `POST /rest/v1/rpc/*` and `/functions/v1/*`: record the call and answer `200 {}`, unless a handler override is given.
  - `PATCH` / `POST` / `DELETE` on tables: record and answer `204`.
- Abort the realtime websocket.
- Launch Edge as the existing `.preview-tools/verify-*.cjs` scripts do (`executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'`), and open pages with `file://` URLs.

- [ ] **Step 2: Write the failing check `tests/ui/roles.check.cjs`**

Use one shop, `test-shop`, with 2 machines and 1 booking.

As **staff** (`role:'staff', status:'active'`):
- the sidebar has no visible links with `data-page-link` `revenue`, `team` or `billing`
- opening `revenue.html` ends on `dashboard.html`
- `settings.html` shows only the `security` tab button
- the dashboard's add-machine control and each machine's edit and delete controls are not visible
- `support.html` has no thread titled `WashWiz Support`

As **owner**: all of those are visible.

As **disabled staff**: the auth message reads exactly `This staff account is turned off. Ask your shop owner to turn it back on.`

Print `PASS roles`.

- [ ] **Step 3: Run it to see it fail**

Run: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/roles.check.cjs`
Expected: FAIL on the first staff assertion (the Revenue link is visible).

- [ ] **Step 4: Implement**

In `enterFacility()`:
- after loading `facility.staff`, set `window.WashWizRole` and the body class
- refuse `role` values other than `owner` / `staff`
- message for disabled accounts: staff get the exact text above; owners keep `This facility account is turned off. Contact WashWiz support.`
- if staff land on a page in `["revenue", "team", "billing"]`, call `location.replace("dashboard.html")` before rendering

In `loadShopData()`:
- query `shop_messages` and add the `WashWiz Support` thread only when the role is `owner`

In `js/facility-layout.js`:
- add `owner-only` to the Revenue nav link and to the dashboard's machine add, edit and delete controls

In `js/settings-page.js`:
- when `WashWizRole === "staff"`, render only the `security` tab and panel, and open it by default

- [ ] **Step 5: Run the check to see it pass**

Run: `node tests/ui/roles.check.cjs`
Expected: `PASS roles`.

- [ ] **Step 6: Commit**

```bash
git add tests/ui/fake-supabase.cjs tests/ui/roles.check.cjs js/app.js js/facility-layout.js js/settings-page.js css/theme.css
git commit -m "Shop app shows owners everything and staff only the counter pages"
```

---

### Task 5: Staff page for owners

**Files:**
- Create: `team.html` (copy the `settings.html` shell with `data-page="team"` and title `WashWiz - Staff`), `js/team-page.js`, `css/team.css`, `tests/ui/team.check.cjs`
- Modify: `js/facility-layout.js`:
  - nav link `<a class="nav-link owner-only" href="team.html" data-page-link="team">`, with the icon `users-round`, placed after Live Support
  - add `"team"` to `hasNeumorphicFacilityTheme`
  - the team page section markup

**Interfaces:**
- Consumes: `manage-staff` (Task 3), `WashWizRole` and `fake-supabase.cjs` (Task 4).
- Produces: none for later tasks.

- [ ] **Step 1: Write the failing check `tests/ui/team.check.cjs`**

As an owner, with 2 staff fixtures (Ana active, Ben disabled):
- `#teamList` shows 2 rows, with Ana marked `Active` and Ben marked `Turned off`
- filling `#teamName`, `#teamEmail` and `#teamPassword` with a 5-character password and submitting shows `#teamMessage` = `Use at least 8 characters for the starting password.`, and records no function call
- with a valid password, the recorded call is `POST /functions/v1/manage-staff` with body `{action:"add", name, email, password}`
- when the function override returns 409 with the duplicate-email text, `#teamMessage` shows that text
- Ben's "Turn on" records `{action:"set_status", user_id, status:"active"}`
- Ana's "Remove" asks for confirmation (`page.on('dialog')` accepts) and records `{action:"remove", user_id}`
- the count line reads `2 of 20 staff accounts`

Print `PASS team`.

- [ ] **Step 2: Run it to see it fail**

Run: `node tests/ui/team.check.cjs`
Expected: FAIL (`team.html` missing).

- [ ] **Step 3: Implement the page**

- `js/team-page.js` reads the shop's staff from `db.client.from("staff").select("user_id,name,email,status,created_at").eq("shop_id", shopId).eq("role","staff").order("created_at")` after the first data load (hook into it the same way `js/settings-page.js` does).
- Render it with the existing neumorphic classes (`clay`, `primary-btn`, `secondary-btn`, `status-pill`). `css/team.css` holds layout only.
- Validate locally before calling the function.
- After any successful call, reload the list and show the toast or message text from the spec voice.

- [ ] **Step 4: Run the check to see it pass**

Run: `node tests/ui/team.check.cjs` and `node tests/ui/roles.check.cjs`
Expected: `PASS team` and `PASS roles`.

- [ ] **Step 5: Look at it in the browser pane as an owner fixture**, and compare it with `settings.html` for spacing and tile style.

- [ ] **Step 6: Commit**

```bash
git add team.html js/team-page.js css/team.css js/facility-layout.js tests/ui/team.check.cjs
git commit -m "Staff page: owners add, turn off and remove staff accounts"
```

---

### Task 6: Super admin "Accounts" page shows owners and staff

**Files:**
- Modify: `js/admin.js` (`facilities()` view, nav label), `superadmin.html` (nav button text `Accounts`)
- Test: `tests/ui/admin-accounts.check.cjs` (uses `fake-supabase.cjs`)

- [ ] **Step 1: Write the failing check**

As an admin, with staff fixtures for 1 admin, 1 owner (shop A), 2 staff (shop A) and 1 pending applicant (no shop):
- the title is `Accounts`
- rows are grouped by shop
- the Type column shows `Super admin`, `Owner`, `Staff` or `Applicant`
- the overview card label reads `Shop owners`, with a count of 1

Print `PASS admin-accounts`.

- [ ] **Step 2: Run it to see it fail**

Run: `node tests/ui/admin-accounts.check.cjs`
Expected: FAIL (the title is still `Facility accounts`).

- [ ] **Step 3: Implement**

Rename the view and the overview label. Add the type mapping `admin→Super admin`, `owner→Owner`, `staff+shop→Staff`, `staff+no shop→Applicant`. Turning off an owner still pauses their shop, as today.

- [ ] **Step 4: Run it to see it pass**

Expected: `PASS admin-accounts`.

- [ ] **Step 5: Commit**

```bash
git add js/admin.js superadmin.html tests/ui/admin-accounts.check.cjs
git commit -m "Super admin Accounts page lists owners, staff and applicants"
```
