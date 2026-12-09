// Revenue counts only money the shop has collected. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/revenue.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // Asia/Manila, as the app counts it
const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Active", services: [], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };
const machines = [{ shop_id: "test-shop", id: "W-01", type: "washer", size: "medium", label: "Washer 1", load: "", price: 60, status: "available", eta: "Ready now", sort_order: 1 }];
const booking = (id, customer, status, source, total) => ({ id, shop_id: "test-shop", customer, contact: "0917", service: "Wash", type: "Washer", machine: "W-01", status, source, booking_date: today, booking_time: "10:00 AM", notes: "", total, created_at: `${today}T01:00:00Z` });
const bookings = [
  booking("WW-A", "Ana", "Requested", "customer", 100),       // not paid yet: not revenue
  booking("WW-B", "Ana", "Paid", "customer", 200),            // paid at the shop: revenue
  booking("WW-C", "Ben", "Completed", "customer", 300),       // released, paid: revenue
  booking("WW-D", "Walk-in Customer", "In Cycle", "walk-in", 60), // cash taken at the desk: revenue
  booking("WW-E", "Cara", "Cancelled", "walk-in", 500),       // cancelled: not revenue
  booking("WW-F", "Dino", "Ready for Pickup", "customer", 150) // waiting for pickup and payment: not revenue
];

const user = { id: "u-1", email: "owner@washwiz.test", aud: "authenticated", role: "authenticated" };
const data = { user, shops: [shop], machines, bookings, staff: [{ user_id: "u-1", email: user.email, role: "owner", status: "active", shop_id: "test-shop", name: "Owner", created_at: "2026-12-01T00:00:00Z" }] };

async function open(context, file) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await fakeSupabase(page, data);
  await page.goto(pageUrl(file));
  await ready(page);
  await page.waitForTimeout(300);
  return { page, errors };
}

const metric = (page, root, label) => page.locator(`#${root} .metric`).filter({ hasText: label }).locator("b").innerText();

(async () => {
  const { browser, context } = await launch();
  try {
    let { page, errors } = await open(context, "revenue.html");
    assert.equal(await metric(page, "revenueMetrics", "Total Revenue"), "PHP 560", "total revenue: paid, completed and walk-in only");
    assert.equal(await metric(page, "revenueMetrics", "Total Transactions"), "3", "transactions: collected bookings only");
    assert.equal(await metric(page, "revenueMetrics", "Average Ticket Size"), "PHP 187", "average ticket: 560 / 3");
    const rows = await page.locator("#transactionsTable tr").count();
    assert.equal(rows, 3, "ledger lists only collected bookings");
    const ledger = await page.locator("#transactionsTable").innerText();
    for (const name of ["Dino", "Cara"]) assert(!ledger.includes(name), `ledger leaves out ${name}`);
    const bars = await page.locator("#barChart .bar").evaluateAll(nodes => nodes.map(node => node.getAttribute("title")));
    assert.equal(bars.at(-1), "PHP 560", "today's bar shows collected money");
    assert.deepEqual(errors, [], "revenue page: no page errors");
    await page.close();

    ({ page, errors } = await open(context, "dashboard.html"));
    assert.equal(await metric(page, "metrics", "Today's Revenue"), "PHP 560", "dashboard: today's revenue is collected money");
    assert.deepEqual(errors, [], "dashboard: no page errors");
    await page.close();

    ({ page, errors } = await open(context, "details.html"));
    const ana = page.locator("#customersTable tr").filter({ hasText: "Ana" });
    assert.equal((await ana.locator(".customer-spend").innerText()).trim(), "PHP 200", "customer spend counts only what they paid");
    assert.deepEqual(errors, [], "customers page: no page errors");
    await page.close();

    console.log("revenue: all checks passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
