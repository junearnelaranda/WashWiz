// Owner vs staff in the shop app. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/roles.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Active", services: [], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };
const machines = [
  { shop_id: "test-shop", id: "W-01", type: "washer", size: "medium", label: "Washer 1", load: "", price: 60, status: "available", eta: "Ready now", sort_order: 1 },
  { shop_id: "test-shop", id: "D-01", type: "dryer", size: "medium", label: "Dryer 1", load: "", price: 50, status: "occupied", eta: "20 min", sort_order: 2 }
];
const bookings = [{ id: "WW-TEST0001", shop_id: "test-shop", customer: "Juan", contact: "", service: "Wash", type: "Wash", machine: "W-01", status: "Requested", source: "customer", booking_date: "2026-12-08", booking_time: "10:00 AM", notes: "", total: 60, created_at: "2026-12-08T01:00:00Z" }];

function data(role, status = "active") {
  const user = { id: "u-1", email: `${role}@washwiz.test`, aud: "authenticated", role: "authenticated" };
  return {
    user, shops: [shop], machines, bookings,
    staff: [{ user_id: "u-1", email: user.email, role, status, shop_id: "test-shop", name: "Tester", created_at: "2026-12-01T00:00:00Z" }],
    shopMessages: [{ id: 1, shop_id: "test-shop", sender: "Admin", body: "Hello from WashWiz", read_by_admin: true, read_by_facility: false, created_at: "2026-12-08T01:00:00Z" }]
  };
}

async function open(context, role, file, status) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await fakeSupabase(page, data(role, status));
  await page.goto(pageUrl(file));
  return { page, errors };
}

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- staff ----------
    let { page, errors } = await open(context, "staff", "dashboard.html");
    await ready(page);
    assert(!(await page.locator('.sidebar [data-page-link="revenue"]').isVisible()), "staff: no Revenue link");
    for (const link of ["team", "billing"]) {
      const node = page.locator(`.sidebar [data-page-link="${link}"]`);
      assert(!(await node.count()) || !(await node.isVisible()), `staff: no ${link} link`);
    }
    assert(!(await page.locator("[data-add-machine]").isVisible()), "staff: no add-machine card");
    assert(!(await page.locator("[data-edit-machine]").first().isVisible()), "staff: no edit machine button");
    assert(!(await page.locator("[data-delete-machine]").first().isVisible()), "staff: no delete machine button");
    assert(await page.locator('[data-machine-status="occupied"]').first().isVisible(), "staff: can still set machine status");
    assert.deepEqual(errors, [], "staff dashboard: no page errors");
    await page.close();

    ({ page } = await open(context, "staff", "revenue.html"));
    await page.waitForURL(/dashboard\.html/, { timeout: 15000 });
    await page.close();

    ({ page } = await open(context, "staff", "settings.html"));
    await ready(page);
    await page.waitForTimeout(300);
    const staffTabs = await page.locator("[data-settings-tab]:visible").evaluateAll(nodes => nodes.map(node => node.dataset.settingsTab));
    assert.deepEqual(staffTabs, ["security"], "staff: settings shows only Security");
    assert(await page.locator("#settingsPanel-security").isVisible(), "staff: security panel open");
    await page.close();

    ({ page } = await open(context, "staff", "support.html"));
    await ready(page);
    await page.waitForTimeout(300);
    assert(!(await page.locator("#supportThreads").innerText()).includes("WashWiz Support"), "staff: no WashWiz chat");
    await page.close();

    // ---------- owner ----------
    ({ page, errors } = await open(context, "owner", "dashboard.html"));
    await ready(page);
    assert(await page.locator('.sidebar [data-page-link="revenue"]').isVisible(), "owner: Revenue link");
    assert(await page.locator("[data-add-machine]").isVisible(), "owner: add-machine card");
    assert(await page.locator("[data-edit-machine]").first().isVisible(), "owner: edit machine button");
    assert.deepEqual(errors, [], "owner dashboard: no page errors");
    await page.close();

    ({ page } = await open(context, "owner", "settings.html"));
    await ready(page);
    assert((await page.locator("[data-settings-tab]:visible").count()) > 1, "owner: all settings tabs");
    await page.close();

    ({ page } = await open(context, "owner", "support.html"));
    await ready(page);
    await page.waitForTimeout(300);
    assert((await page.locator("#supportThreads").innerText()).includes("WashWiz Support"), "owner: WashWiz chat");
    await page.close();

    // ---------- turned-off staff ----------
    ({ page } = await open(context, "staff", "dashboard.html", "disabled"));
    await ready(page);
    assert.equal((await page.locator("#authMessage").innerText()).trim(), "This staff account is turned off. Ask your shop owner to turn it back on.");
    await page.close();

    console.log("PASS roles");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error("FAIL roles:", error.message); process.exit(1); });
