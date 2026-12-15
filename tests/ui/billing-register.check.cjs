// Billing opens on the Register tab from the home page's Prices buttons. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/billing-register.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const plans = () => [
  { id: "free_day", name: "Free day", price: "0.00", active: true, sort_order: 1 },
  { id: "monthly", name: "Monthly", price: "499.00", active: true, sort_order: 2 },
  { id: "yearly", name: "Yearly", price: "4990.00", active: true, sort_order: 3 }
];
const owner = () => ({
  user: { id: "u-owner", email: "maria@washwiz.test", aud: "authenticated", role: "authenticated" },
  staff: [{ user_id: "u-owner", email: "maria@washwiz.test", role: "owner", status: "active", shop_id: "suds", name: "Maria Santos", created_at: "2026-12-08T00:00:00Z" }],
  shops: [{ id: "suds", name: "Suds & Bubbles Laundry", address: "123 A.C. Cortes Ave.", status: "Open", sort_order: 9, services: [], addons: [],
    plan_id: "monthly", plan_ends_at: new Date(Date.now() + 20 * 86400000).toISOString(), free_day_used: true, status_before_expiry: null }],
  machines: [],
  plans: plans(),
  applications: []
});

async function open(context, data, file) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await fakeSupabase(page, data);
  await page.goto(pageUrl(file.split("#")[0]) + (file.includes("#") ? `#${file.split("#")[1]}` : ""));
  return { page, errors };
}

const authShown = page => page.waitForSelector("#auth:not(.hidden)", { timeout: 15000 });

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- 1 · billing.html#register selects Register ----------
    let { page, errors } = await open(context, { plans: plans() }, "billing.html#register");
    await authShown(page);
    assert(await page.locator("#registerForm").isVisible(), "register form shown");
    assert(!(await page.locator("#loginForm").isVisible()), "login form hidden");
    assert(await page.locator('[data-auth-tab="register"]').evaluate(el => el.classList.contains("active")), "Register tab active");
    assert.deepEqual(errors, [], "no page errors (#register)");
    await page.close();

    // ---------- 2 · billing.html without a hash keeps Login ----------
    ({ page, errors } = await open(context, { plans: plans() }, "billing.html"));
    await authShown(page);
    assert(await page.locator("#loginForm").isVisible(), "login is the default");
    assert(!(await page.locator("#registerForm").isVisible()), "register hidden by default");
    assert.deepEqual(errors, [], "no page errors (no hash)");
    await page.close();

    // ---------- 3 · Click-through from the home page ----------
    ({ page, errors } = await open(context, { plans: plans() }, "index.html"));
    await page.waitForFunction(() => document.querySelector("#prices .price-grid")?.dataset.loaded === "live", null, { timeout: 8000 });
    await page.click('#prices .price-card[data-plan="monthly"] .price-btn');
    await page.waitForURL(/billing\.html#register$/, { timeout: 10000 });
    await authShown(page);
    assert(await page.locator("#registerForm").isVisible(), "register form after click-through");
    assert.deepEqual(errors, [], "no page errors (click-through)");
    await page.close();

    // ---------- 4 · Signed-in owner lands on their Billing page ----------
    ({ page, errors } = await open(context, owner(), "billing.html#register"));
    await page.waitForSelector("#app:not(.hidden)", { timeout: 15000 });
    assert(await page.locator("#auth").evaluate(el => el.classList.contains("hidden")), "sign-in form hidden for a signed-in owner");
    assert.deepEqual(errors, [], "no page errors (owner)");
    await page.close();

    // ---------- 5 · Signed-in super admin is sent to their console, not signed out ----------
    {
      const adminPage = await context.newPage();
      const { calls } = await fakeSupabase(adminPage, {
        user: { id: "u-admin", email: "superadmin@washwiz.test", aud: "authenticated", role: "authenticated" },
        staff: [{ user_id: "u-admin", email: "superadmin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-12-08T00:00:00Z" }],
        plans: plans()
      });
      await adminPage.goto(pageUrl("billing.html") + "#register");
      await adminPage.waitForURL(/superadmin\.html/, { timeout: 15000 });
      assert.equal(calls.filter(call => call.path.startsWith("auth/logout")).length, 0, "admin is not signed out");
      await adminPage.close();
    }

    // ---------- 6 · Registering sends the confirmation link back to this site's Billing page ----------
    {
      const regPage = await context.newPage();
      const newUser = { id: "u-new", email: "new@washwiz.test", aud: "authenticated", role: "authenticated", identities: [{ id: "i-1" }] };
      const { calls } = await fakeSupabase(regPage, { plans: plans() }, { "auth/signup": () => ({ status: 200, body: newUser }) });
      await regPage.goto(pageUrl("billing.html") + "#register");
      await authShown(regPage);
      await regPage.fill("#facilityEmail", "new@washwiz.test");
      await regPage.fill("#facilityPassword", "secret123");
      await regPage.click('#registerForm button[type="submit"]');
      await regPage.waitForFunction(() => /confirm/i.test(document.getElementById("authMessage")?.textContent || ""), null, { timeout: 10000 });
      const signup = calls.find(call => call.path === "auth/signup");
      assert(signup, "signup request sent");
      const redirect = new URLSearchParams(signup.query).get("redirect_to") || "";
      assert(/\/billing\.html$/.test(redirect), `confirmation link returns to this site's billing.html (redirect_to = "${redirect}")`);
      await regPage.close();
    }

    console.log("billing register: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
