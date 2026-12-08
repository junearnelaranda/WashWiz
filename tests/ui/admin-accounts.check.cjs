// Super admin Accounts page. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/admin-accounts.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const shops = [
  { id: "shop-a", name: "Alpha Laundry", status: "Active", sort_order: 1, services: [], addons: [] },
  { id: "shop-b", name: "Beta Wash", status: "Active", sort_order: 2, services: [], addons: [] }
];
const staff = [
  { user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" },
  { user_id: "u-owner", email: "owner@washwiz.test", role: "owner", status: "active", shop_id: "shop-a", name: "Olive Owner", created_at: "2026-11-02T00:00:00Z" },
  { user_id: "u-s1", email: "s1@washwiz.test", role: "staff", status: "active", shop_id: "shop-a", name: "Sam Staff", created_at: "2026-11-03T00:00:00Z" },
  { user_id: "u-s2", email: "s2@washwiz.test", role: "staff", status: "disabled", shop_id: "shop-a", name: "Sue Staff", created_at: "2026-11-04T00:00:00Z" },
  { user_id: "u-app", email: "applicant@washwiz.test", role: "staff", status: "pending", shop_id: null, created_at: "2026-11-05T00:00:00Z" }
];

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const { calls } = await fakeSupabase(page, { user: { id: "u-admin", email: "admin@washwiz.test" }, shops, staff });
    await page.goto(pageUrl("superadmin.html"));
    await page.locator("#adminApp:not(.hidden)").waitFor({ timeout: 15000 });
    await page.locator(".admin-stats").waitFor();

    assert((await page.locator(".admin-stats").textContent()).includes("Shop owners"), "overview card says Shop owners");
    const ownerCard = page.locator(".admin-card", { hasText: "Shop owners" });
    assert.equal((await ownerCard.locator(".value").textContent()).trim(), "1", "one shop owner");

    assert.equal((await page.locator('[data-admin-view="facilities"]').textContent()).trim(), "Accounts");
    await page.click('[data-admin-view="facilities"]');
    assert.equal((await page.locator("#adminTitle").textContent()).trim(), "Accounts");

    const rows = await page.locator("#adminView tbody tr").evaluateAll(trs => trs.map(tr => [...tr.cells].map(td => td.textContent.trim())));
    const typeOf = email => rows.find(cells => cells[0].includes(email))?.[1];
    assert.equal(typeOf("admin@washwiz.test"), "Super admin");
    assert.equal(typeOf("owner@washwiz.test"), "Owner");
    assert.equal(typeOf("s1@washwiz.test"), "Staff");
    assert.equal(typeOf("applicant@washwiz.test"), "Applicant");
    const order = rows.map(cells => cells[0]);
    const idx = email => order.findIndex(text => text.includes(email));
    assert(idx("owner@washwiz.test") < idx("s1@washwiz.test") && idx("s1@washwiz.test") < idx("s2@washwiz.test"), "shop A accounts grouped, owner first");
    assert(idx("applicant@washwiz.test") === order.length - 1, "applicants listed last");

    // Turning off a staff account must not pause the shop.
    await page.click('[data-account="u-s1"]');
    await page.waitForFunction(() => document.getElementById("adminToast").textContent.length > 0);
    const shopWrites = calls.filter(call => call.path === "shops");
    assert.equal(shopWrites.length, 0, "staff turn-off leaves the shop open");
    assert(calls.some(call => call.path === "staff" && call.method === "PATCH"), "staff status updated");
    assert.deepEqual(errors, [], "no page errors");

    console.log("PASS admin-accounts");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error("FAIL admin-accounts:", error.message); process.exit(1); });
