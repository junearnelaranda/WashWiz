// One browser holds one WashWiz login, shared by every tab. When it changes (someone signs in as another account,
// or signs out, in any tab), open pages must not keep showing the old account's screens.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/session-switch.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Active", services: [], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };
const admin = { id: "u-admin", email: "admin@washwiz.test", aud: "authenticated", role: "authenticated" };
const owner = { id: "u-owner", email: "owner@washwiz.test", aud: "authenticated", role: "authenticated" };
const staff = [
  { user_id: admin.id, email: admin.email, role: "admin", status: "active", shop_id: null, name: "Admin", created_at: "2026-12-01T00:00:00Z" },
  { user_id: owner.id, email: owner.email, role: "owner", status: "active", shop_id: "test-shop", name: "Owner", created_at: "2026-12-01T00:00:00Z" }
];
const sessionFor = user => ({ access_token: `token-${user.id}`, refresh_token: `refresh-${user.id}`, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user });
// Signing in "in another tab" is the same event for this page: the shared login now belongs to someone else.
const signInAs = user => ({ "auth/token": () => ({ status: 200, body: sessionFor(user) }) });

async function open(context, user, file, handlers = {}, adminUser = user) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const fake = await fakeSupabase(page, { user, adminUser, staff, shops: [shop], machines: [], bookings: [], plans: [], payments: [], applications: [] }, handlers);
  await page.goto(pageUrl(file));
  return { page, errors, calls: fake.calls };
}

// The fake login is put back on every page load, so record where the page goes rather than where it ends up.
const leaves = (page, pattern) => page.waitForEvent("framenavigated", { predicate: frame => frame === page.mainFrame() && pattern.test(frame.url()), timeout: 5000 })
  .then(() => true).catch(() => false);
const adminReady = page => page.waitForFunction(() => !document.getElementById("adminApp").classList.contains("hidden"), null, { timeout: 15000 });

(async () => {
  const { browser, context } = await launch();
  try {
    // 1. Admin console open, then the browser's login becomes a shop owner's: the console must close.
    let { page } = await open(context, admin, "superadmin.html", signInAs(owner));
    await adminReady(page);
    let left = leaves(page, /staff-login\.html/);
    await page.evaluate(() => { window.WashWizDB.client.auth.signInWithPassword({ email: "owner@washwiz.test", password: "x" }); });
    assert(await left, "admin console closes (goes to the staff login) when another account signs in");
    await page.close();

    // 2. Admin console open, then the browser signs out elsewhere: the console must close.
    ({ page } = await open(context, admin, "superadmin.html"));
    await adminReady(page);
    left = leaves(page, /staff-login\.html/);
    await page.evaluate(() => { window.WashWizDB.client.auth.signOut(); });
    assert(await left, "admin console closes (goes to the staff login) on sign-out");
    await page.close();

    // 3. Owner dashboard open, then the browser's login becomes the admin's: the page must start over for the new account.
    ({ page } = await open(context, owner, "dashboard.html", signInAs(admin)));
    await ready(page);
    let reloaded = page.waitForEvent("framenavigated", { timeout: 5000 }).then(() => true).catch(() => false);
    await page.evaluate(() => { window.WashWizDB.client.auth.signInWithPassword({ email: "admin@washwiz.test", password: "x" }); });
    assert(await reloaded, "shop dashboard starts over when another account signs in");
    await page.close();

    // 4. Owner dashboard open, then a sign-out elsewhere: the page must start over (and show the login).
    ({ page } = await open(context, owner, "dashboard.html"));
    await ready(page);
    reloaded = page.waitForEvent("framenavigated", { timeout: 5000 }).then(() => true).catch(() => false);
    await page.evaluate(() => { window.WashWizDB.client.auth.signOut(); });
    assert(await reloaded, "shop dashboard starts over on sign-out");
    await page.close();

    // 5. The owner logging in on the shop login form must not trigger a pointless reload loop: same page, one entry.
    let errors;
    ({ page, errors } = await open(context, owner, "dashboard.html"));
    await ready(page);
    let navigations = 0;
    page.on("framenavigated", () => { navigations += 1; });
    await page.evaluate(() => window.WashWizDB.client.auth.refreshSession());
    await page.waitForTimeout(800);
    assert.equal(navigations, 0, "a token refresh for the same account does not reload the page");
    assert.deepEqual(errors, [], "no page errors");
    await page.close();

    // ---------- The admin console has its own login: a shop account in another tab never touches it ----------
    {
      const { page: adminPage } = await open(context, owner, "superadmin.html", {}, admin);
      await adminReady(adminPage);
      assert.equal(await adminPage.locator("#adminEmail").innerText(), admin.email, "admin console shows the admin, not the shop account");
      const { page: shopPage } = await open(context, owner, "dashboard.html", {}, admin);
      await ready(shopPage);
      assert(/dashboard\.html/.test(shopPage.url()), `shop account stays on its dashboard (on ${shopPage.url()})`);
      const moved = adminPage.waitForEvent("framenavigated", { timeout: 2500 }).then(() => true).catch(() => false);
      await shopPage.evaluate(() => { window.WashWizDB.client.auth.signOut(); });
      assert(!(await moved), "signing out of the shop tab leaves the admin console open");
      await shopPage.close(); await adminPage.close();
    }

    console.log("session switch: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
