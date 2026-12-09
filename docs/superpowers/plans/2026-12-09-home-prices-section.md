# Home Page Prices Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The home page menu says "Prices" and scrolls to a new Prices section showing the live plan prices from the `plans` table, whose buttons open Billing on the Register tab.

**Architecture:** `index.html` gets a static Prices section (three fallback cards saying "Price coming soon") plus the Supabase client and `js/washwiz-db.js`; `landing.js` reads `plans` with the public key and re-renders the cards. `js/app.js` selects the Register tab when Billing opens with `#register`.

**Tech Stack:** Plain HTML/CSS/JS, supabase-js v2 from the CDN, Playwright checks in `tests/ui/` against `tests/ui/fake-supabase.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-09-home-prices-section-design.md`

## Global Constraints

- Menu order: Home · Features · About · Prices · Contact; Prices links to `#prices`. No `billing.html` link stays in the menu.
- Section order: … About, **Prices**, Contact. Eyebrow `SIMPLE PRICING`; heading `Start free. <em>Pay when you're ready.</em>`.
- Prices come only from `plans` (`price`, `active`, `sort_order`, `name`, `id`); inactive plans hidden; `price` null → `Price coming soon` (Billing's wording).
- Price text: `₱0` for free_day, `₱499 / month` for monthly, `₱4,990 / year` for yearly (en-PH grouping, no decimals). Other ids: price with no period.
- Buttons: free_day `Start free`, every other plan `Get started`; every button `href="billing.html#register"`.
- Monthly card is highlighted (class `popular`).
- A failed load (plans request error, or supabase-js not loading) leaves the fallback cards and every other section working, with no uncaught page error.
- Mobile (≤760px): cards in one column, like `.cards` in Features.
- Run checks with: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/<file>`

## Review Focus

1. Super admin changes a price → the home page shows the new price on the next load (not a typed-in number). Pinned by Task 1's "live price" check.
2. Super admin turns a plan off → its card disappears from the home page. Pinned by Task 1's "inactive hidden" check.
3. Supabase or the CDN is down → the home page still renders every section and the buttons still lead to Register. Pinned by Task 1's two failure checks.
4. A visitor already signed in as an owner clicks "Get started" → lands on their Billing page, not a broken Register form. Pinned by Task 2's signed-in check.
5. Phone visitors → cards stack and the ☰ menu lists Prices. Pinned by Task 1's mobile check.

---

### Task 1: Prices section with live prices on the home page

**Files:**
- Modify: `index.html` (menu link line 4; new `<section class="pricing wrap" id="prices">` between the About section and the Contact section; script tags before `landing.js`)
- Modify: `landing.js` (price loading and rendering)
- Modify: `landing.css` (pricing styles + the 760px media query)
- Test: `tests/ui/home-prices.check.cjs` (new)

**Interfaces:**
- Consumes: `window.WashWizDB.client` from `js/washwiz-db.js` (exists); `fakeSupabase`, `launch`, `pageUrl` from `tests/ui/fake-supabase.cjs`.
- Produces: DOM contract used by Task 2's click-through check — `#prices .price-card[data-plan="<id>"]`, each containing `.price-name`, `.price-amount`, `a.price-btn[href="billing.html#register"]`.

- [ ] **Step 1: Write the failing check `tests/ui/home-prices.check.cjs`**

Opens `index.html` with `fakeSupabase(page, { plans })` (no `user`), waits for `#prices .price-card`, and asserts:

```js
const live = () => [
  { id: "free_day", name: "Free day", price: "0.00", active: true, sort_order: 1 },
  { id: "monthly", name: "Monthly", price: "499.00", active: true, sort_order: 2 },
  { id: "yearly", name: "Yearly", price: "4990.00", active: true, sort_order: 3 }
];
// menu
assert.deepEqual(await page.locator(".links a").allTextContents(), ["Home", "Features", "About", "Prices", "Contact"]);
assert.equal(await page.locator('.links a:has-text("Prices")').getAttribute("href"), "#prices");
assert.equal(await page.locator('.links a[href="billing.html"]').count(), 0);
// live prices (wait until the amounts are no longer the fallback)
assert.deepEqual(await amounts(page), ["₱0", "₱499 / month", "₱4,990 / year"]);
assert.deepEqual(await page.locator("#prices .price-name").allTextContents(), ["Free day", "Monthly", "Yearly"]);
assert(await page.locator('.price-card[data-plan="monthly"]').evaluate(el => el.classList.contains("popular")));
assert.deepEqual(await page.locator("#prices .price-btn").allTextContents(), ["Start free", "Get started", "Get started"]);
for (const href of await page.locator("#prices .price-btn").evaluateAll(a => a.map(x => x.getAttribute("href")))) assert.equal(href, "billing.html#register");
// live price: monthly 599 → "₱599 / month"
// inactive hidden: yearly active:false → cards ["free_day","monthly"]
// no price: yearly price:null → third amount "Price coming soon"
// plans request fails: page.route(/rest\/v1\/plans/, r => r.fulfill({ status: 500, body: "{}" })) registered after fakeSupabase → 3 cards, all amounts "Price coming soon", #contact and #features visible, pageerrors []
// CDN blocked: page.route(/supabase-js/, r => r.abort()) → same as above, pageerrors []
// mobile: viewport 375x800 → card[1].top >= card[0].bottom; click .menu → ".links" shows "Prices"
// every scenario: pageerrors []
```

`amounts(page)` waits up to 5s for `.price-amount` texts to stop containing only fallback text when the scenario expects live prices, then returns `allTextContents()`.

- [ ] **Step 2: Run it and watch it fail**

Run: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/home-prices.check.cjs`
Expected: FAIL on the menu assertion (`Billing` instead of `Prices`).

- [ ] **Step 3: Build the section**

- `index.html`: menu `<a href="billing.html">Billing</a>` removed; `<a href="#prices">Prices</a>` inserted before Contact. Static section with three fallback cards (`data-plan` free_day / monthly / yearly, names Free day / Monthly / Yearly, amount `Price coming soon`, buttons as in Global Constraints). Copy lines: free_day `24 hours to try everything, once per shop`; monthly `Every feature, paid monthly with GCash or QR Ph`; yearly `Every feature for 12 months, one payment`. Add one script tag before `landing.js`: `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2`. Do **not** add a static `js/washwiz-db.js` tag: it calls `window.supabase.createClient` as it loads, which throws when the CDN is blocked.
- `landing.js`: `async function loadPrices(): Promise<void>` — if `window.supabase` is missing, return (fallback stays); otherwise load `js/washwiz-db.js` by appending a script tag and awaiting its `load` event; select `id,name,price,active,sort_order` from `plans` via `window.WashWizDB.client`, ordered by `sort_order`; on any error return; else rebuild `#prices .price-grid` from active rows using `priceText(plan): string` and the copy lines above (unknown ids: no copy line). Plan names go through a local HTML-escape function.
- `landing.css`: `.pricing` section, `.price-grid` 3 columns (1 column at ≤760px), `.price-card` in the `.cards article` style, `.price-card.popular` outlined in `var(--blue)`, `.price-btn` using the existing `.btn.primary` / `.btn.soft` look (Monthly primary, others soft).

- [ ] **Step 4: Run it and watch it pass**

Run: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/home-prices.check.cjs`
Expected: all scenarios pass, prints `home prices: ok`.

- [ ] **Step 5: Commit**

```bash
git add index.html landing.js landing.css tests/ui/home-prices.check.cjs
git commit -m "Add a Prices section to the home page with live plan prices."
```

### Task 2: Billing opens on Register from `#register`

**Files:**
- Modify: `js/app.js` (after the auth-tab click handler near line 626)
- Test: `tests/ui/billing-register.check.cjs` (new)

**Interfaces:**
- Consumes: Task 1's `a.price-btn[href="billing.html#register"]`; `[data-auth-tab="register"]`, `#registerForm`, `#loginForm` (exist).
- Produces: nothing later tasks use.

- [ ] **Step 1: Write the failing check `tests/ui/billing-register.check.cjs`**

Signed-out (`fakeSupabase(page, { plans })`, no user). Do not use `ready()` (it needs an auth message); wait for `#auth:not(.hidden)` instead.

```js
// billing.html#register → Register tab selected
assert(await page.locator("#registerForm").isVisible());
assert(!(await page.locator("#loginForm").isVisible()));
assert(await page.locator('[data-auth-tab="register"]').evaluate(el => el.classList.contains("active")));
// billing.html (no hash) → Login still the default
assert(await page.locator("#loginForm").isVisible());
// click-through: index.html → click '.price-card[data-plan="monthly"] .price-btn' → URL ends "billing.html#register", #registerForm visible
// signed-in owner with an active plan (reuse the owner data shape from billing.check.cjs, plan_ends_at in the future) opening billing.html#register → #app visible, #auth hidden
// every scenario: pageerrors []
```

- [ ] **Step 2: Run it and watch it fail**

Run: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/billing-register.check.cjs`
Expected: FAIL — `#registerForm` not visible.

- [ ] **Step 3: Select the Register tab on `#register`**

In `js/app.js`, once the auth-tab handler is registered: if `location.hash === "#register"`, activate the register tab through the same code path as a click (`document.querySelector('[data-auth-tab="register"]')?.click()`).

- [ ] **Step 4: Run both checks and the existing billing check**

Run: `$env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/billing-register.check.cjs; node tests/ui/home-prices.check.cjs; node tests/ui/billing.check.cjs`
Expected: all three print ok.

- [ ] **Step 5: Commit**

```bash
git add js/app.js tests/ui/billing-register.check.cjs
git commit -m "Open the Register tab when Billing is opened from a Prices button."
```
