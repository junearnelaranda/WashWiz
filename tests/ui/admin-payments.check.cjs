// Super admin Payments and Plans & prices. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/admin-payments.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const DAY = 86400000;
const now = Date.now();
const pay = (id, extra) => ({
  id, user_id: "u-owner", shop_id: "bluewater", plan_id: "monthly", amount: 499, currency: "PHP", method: "gcash", status: "paid",
  checkout_session_id: `cs_${id}`, payment_id: `pay_${id}`, reference: `WW-${id.toUpperCase().padEnd(8, "0").slice(0, 8)}`, livemode: true,
  paid_at: new Date(now).toISOString(), created_at: new Date(now).toISOString(), ...extra
});
const app = (id, extra) => ({
  id, user_id: `u-${id}`, email: `${id}@washwiz.test`, owner_name: "Maria Santos", phone: "0917", shop_name: "Wash", address: "1 St", area: "Cebu",
  answers: {}, status: "approved", decline_reason: null, created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString(), ...extra
});
const data = () => ({
  user: { id: "u-admin", email: "admin@washwiz.test" },
  staff: [{ user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" }],
  shops: [
    { id: "bluewater", name: "Bluewater Laundry", status: "Active", sort_order: 1, services: [], addons: [], plan_id: "monthly", plan_ends_at: "2099-12-31T00:00:00Z" },
    { id: "spin", name: "Spin City", status: "Paused", sort_order: 2, services: [], addons: [], plan_id: null, plan_ends_at: null }
  ],
  plans: [
    { id: "free_day", name: "Free day", price: 0, period: "1 day", active: true, sort_order: 1 },
    { id: "monthly", name: "Monthly", price: 499, period: "1 mon", active: true, sort_order: 2 },
    { id: "yearly", name: "Yearly", price: null, period: "1 year", active: true, sort_order: 3 }
  ],
  payments: [
    pay("live1"),
    pay("live2", { plan_id: "yearly", amount: 4990, method: "qrph", paid_at: new Date(now - 400 * DAY).toISOString(), created_at: new Date(now - 400 * DAY).toISOString() }),
    pay("test1", { livemode: false }),
    pay("pend1", { status: "pending", method: null, payment_id: null, livemode: null, paid_at: null })
  ],
  applications: [app("a-paid", { shop_name: "Bluewater Laundry", shop_id: "bluewater" }), app("a-unpaid", { shop_name: "Spin City", shop_id: "spin", created_at: new Date(now - DAY).toISOString() })]
});

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const { calls } = await fakeSupabase(page, data(), { "rpc/set_plan": () => ({ status: 200, body: null }) });
    await page.goto(pageUrl("superadmin.html"));
    await page.locator("#adminApp:not(.hidden)").waitFor({ timeout: 15000 });
    await page.locator(".admin-stats").waitFor();

    const order = await page.locator(".admin-nav").evaluateAll(buttons => buttons.map(button => button.dataset.adminView));
    assert.deepEqual(order.slice(0, 4), ["overview", "applications", "payments", "plans"], `nav order: ${order}`);

    // ---------- Payments ----------
    await page.click('[data-admin-view="payments"]');
    assert.equal((await page.locator("#adminTitle").textContent()).trim(), "Payments");
    assert.equal((await page.locator("#payLiveMonth").textContent()).trim(), "₱499.00", "this month: live paid only");
    assert.equal((await page.locator("#payLiveTotal").textContent()).trim(), "₱5,489.00", "all time: live paid only");
    assert.equal(await page.locator("#adminView tbody tr").count(), 4, "every payment listed");
    assert.equal(await page.locator("#adminView .pill.test").count(), 1, "one Test pill");
    const table = await page.locator("#adminView table").textContent();
    for (const word of ["Bluewater Laundry", "Monthly", "Yearly", "GCash", "QR Ph", "Paid", "Waiting for PayMongo", "pay_live1", "WW-LIVE1000"]) {
      assert(table.includes(word), `payments table shows ${word}`);
    }
    await page.click('[data-pay-filter="test"]');
    assert.equal(await page.locator("#adminView tbody tr").count(), 1, "test filter");
    await page.click('[data-pay-filter="live"]');
    assert.equal(await page.locator("#adminView tbody tr").count(), 2, "live filter: paid live rows and none of the test ones");

    // ---------- Plans & prices ----------
    await page.click('[data-admin-view="plans"]');
    assert.equal((await page.locator("#adminTitle").textContent()).trim(), "Plans & prices");
    assert(await page.locator('[data-plan-price="free_day"]').isDisabled(), "free day price is fixed");
    const setPlan = () => calls.filter(call => call.path === "rpc/set_plan");

    await page.fill('[data-plan-price="yearly"]', "10");
    await page.click('[data-plan-save="yearly"]');
    await page.waitForFunction(() => document.getElementById("adminToast").textContent.length > 0);
    assert.equal((await page.locator("#adminToast").textContent()).trim(), "Enter a price from ₱20 to ₱100,000.");
    assert.equal(setPlan().length, 0, "no call for an out-of-range price");

    await page.fill('[data-plan-price="yearly"]', "4990");
    await page.click('[data-plan-save="yearly"]');
    await page.waitForFunction(() => document.getElementById("adminToast").textContent.trim() === "Saved.");
    assert.deepEqual(setPlan().at(-1).body, { p_id: "yearly", p_price: 4990, p_active: true });

    await page.fill('[data-plan-price="monthly"]', "");
    await page.click('[data-plan-save="monthly"]');
    await page.waitForTimeout(200);
    assert.deepEqual(setPlan().at(-1).body, { p_id: "monthly", p_price: null, p_active: true }, "empty price = not on sale");

    await page.uncheck('[data-plan-active="free_day"]');
    await page.click('[data-plan-save="free_day"]');
    await page.waitForTimeout(200);
    assert.deepEqual(setPlan().at(-1).body, { p_id: "free_day", p_price: 0, p_active: false }, "free day off");

    // ---------- Applications: paid or not ----------
    await page.click('[data-admin-view="applications"]');
    await page.click('[data-app-tab="approved"]');
    assert((await page.locator('[data-app="a-paid"]').textContent()).includes("Paid"), "paid shop says Paid");
    assert((await page.locator('[data-app="a-unpaid"]').textContent()).includes("Not paid yet"), "unpaid shop says Not paid yet");

    assert.deepEqual(errors, [], "no page errors");
    console.log("PASS admin-payments");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error("FAIL admin-payments:", error.message); process.exit(1); });
