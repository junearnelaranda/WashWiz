// Super admin Overview counts only money shops have collected, like each shop's Revenue page.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/admin-overview.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // Asia/Manila
const booking = (id, status, source, total) => ({ id, shop_id: "wash", customer: id, contact: "", service: "Wash", type: "Washer", machine: "W-01", status, source, booking_date: today, booking_time: "10:00 AM", notes: "", total, created_at: `${today}T01:00:00Z` });
const data = {
  user: { id: "u-admin", email: "admin@washwiz.test" },
  staff: [{ user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" }],
  shops: [{ id: "wash", name: "Wash Shop", status: "Active", sort_order: 1, services: [], addons: [], plan_ends_at: "2099-12-31T00:00:00Z" }],
  bookings: [
    booking("unpaid", "Processing", "customer", 800),   // not collected
    booking("paid", "Paid", "customer", 200),           // collected
    booking("done", "Completed", "customer", 300),      // collected
    booking("walkin", "In Cycle", "walk-in", 60),       // cash at the desk: collected
    booking("cancel", "Cancelled", "walk-in", 500)      // never counted
  ],
  plans: [], payments: [], applications: []
};

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await fakeSupabase(page, data);
    await page.goto(pageUrl("superadmin.html"));
    await page.waitForSelector(".admin-stats", { timeout: 15000 });
    const card = label => page.locator(".admin-card").filter({ hasText: label }).locator(".value").innerText();
    assert.equal(await card("Total revenue"), "PHP 560", "total revenue: paid, completed and walk-in only");
    const shopRow = await page.locator(".admin-table tbody tr").filter({ hasText: "Wash Shop" }).innerText();
    assert(shopRow.includes("PHP 560"), `shop row revenue is collected money only: ${shopRow}`);
    assert.deepEqual(errors, [], "no page errors");
    console.log("admin overview: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
