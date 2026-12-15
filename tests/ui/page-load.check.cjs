// Moving between dashboard pages goes straight to the next page: no loading screen, and never the sign-in card
// while a signed-in shop's data is still loading. Signed-out visitors still get the sign-in card.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/page-load.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Paused", services: [], addons: [], sort_order: 1, plan_id: "free_day", plan_ends_at: "2099-12-31T00:00:00Z" };
const owner = { id: "u-owner", email: "owner@washwiz.test", aud: "authenticated", role: "authenticated" };
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const bookings = [{ id: "WW-FAST0001", shop_id: shop.id, customer: "Ana Cruz", contact: "0917", service: "Wash", type: "Washer", machine: "W-01", status: "Paid", source: "customer", booking_date: today, booking_time: "10:00 AM", notes: "", total: 200, created_at: `${today}T01:00:00Z` }];
const staff = [{ user_id: owner.id, email: owner.email, role: "owner", status: "active", shop_id: shop.id, name: "Owner", created_at: "2026-12-01T00:00:00Z" }];
const shown = (page, id) => page.evaluate(id => {
  const node = document.getElementById(id);
  return Boolean(node) && !node.classList.contains("hidden") && getComputedStyle(node).display !== "none";
}, id);

(async () => {
  const { browser, context } = await launch();
  try {
    // Signed in, on a slow connection: the staff lookup takes 1.5 s.
    const page = await context.newPage();
    await fakeSupabase(page, { user: owner, staff, shops: [shop], machines: [], bookings, plans: [], payments: [], applications: [], adminUser: null });
    await page.route("**/rest/v1/staff**", async route => { await new Promise(done => setTimeout(done, 1500)); await route.fallback(); });
    await page.goto(pageUrl("details.html"));
    await page.waitForTimeout(500);
    assert(!(await shown(page, "auth")), "sign-in card stays hidden while a signed-in shop is loading");
    assert(await page.locator("#loadingScreen").evaluate(node => node.classList.contains("is-done")), "no loading screen while the page loads");
    await page.waitForSelector("#app:not(.hidden)", { timeout: 15000 });
    assert(!(await shown(page, "auth")), "sign-in card hidden once the page is ready");
    await page.unroute("**/rest/v1/staff**");

    // Clicking another page in the sidebar opens it straight away, with no loading screen first. It usually takes ~0.1 s;
    // the old loading screen held it back 0.72 s, so 0.65 s tells them apart without failing when the computer is busy.
    const leaving = page.waitForEvent("framenavigated", { predicate: frame => frame === page.mainFrame() && /bookings\.html/.test(frame.url()), timeout: 650 })
      .then(() => true).catch(() => false);
    await page.click('.sidebar a[href="bookings.html"]');
    assert(await page.locator("#loadingScreen").evaluate(node => node.classList.contains("is-done")).catch(() => true), "no loading screen on the way");
    assert(await leaving, "the next page opens right away");
    await page.waitForSelector("#app:not(.hidden)", { timeout: 15000 });
    assert(await page.locator("#loadingScreen").evaluate(node => node.classList.contains("is-done")), "no loading screen on the new page");

    // Once a page has loaded, the next page shows straight away from what this tab already has,
    // even on a slow connection, then refreshes from the database.
    await page.route("**/rest/v1/**", async route => { await new Promise(done => setTimeout(done, 2500)); await route.fallback(); });
    await page.click('.sidebar a[href="dashboard.html"]');
    await page.waitForURL(/dashboard\.html/);
    await page.click('.sidebar a[href="bookings.html"]');
    await page.waitForURL(/bookings\.html/);
    const started = Date.now();
    await page.waitForSelector("#app:not(.hidden)", { timeout: 1500 });
    assert(Date.now() - started < 1500, "the next page shows without waiting for the database");
    assert((await page.locator("#app").innerText()).includes("Ana Cruz"), "it shows the shop's bookings right away");
    assert(!(await shown(page, "auth")), "no sign-in card on the way");
    await page.close();

    // Another account in the same tab never sees the last account's data.
    const other = await context.newPage();
    // This tab last showed the owner's shop; now another account is signed in here.
    await other.addInitScript(({ shop, bookings, staff }) => sessionStorage.setItem("washwizFacilitySnapshot", JSON.stringify({
      userId: staff[0].user_id, staff: staff[0], shopId: shop.id,
      rows: { shops: [shop], machines: [], bookings, threads: [], messages: [], adminChat: [] }
    })), { shop, bookings, staff });
    await fakeSupabase(other, { user: { ...owner, id: "u-other", email: "other@washwiz.test" }, staff: [], shops: [shop], bookings, adminUser: null });
    await other.goto(pageUrl("dashboard.html"));
    await other.waitForSelector("#auth:not(.hidden)", { timeout: 15000 });
    assert(!(await other.locator("#app").innerText()).includes("Ana Cruz"), "another account doesn't see the last account's bookings");
    await other.close();

    // Signed out: the sign-in card is there.
    const out = await context.newPage();
    await fakeSupabase(out, { user: null, adminUser: null, plans: [] });
    await out.goto(pageUrl("dashboard.html"));
    await out.waitForSelector("#auth:not(.hidden)", { timeout: 15000 });
    assert(await out.locator("#loadingScreen").evaluate(node => node.classList.contains("is-done")), "no loading screen left over when signed out");
    await out.close();

    console.log("page load: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
