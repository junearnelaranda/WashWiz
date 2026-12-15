// Super admin actions show their result right away, without waiting for a live update from the database.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/admin-actions.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const shops = [{ id: "june", name: "June Laundry Shop", status: "Paused", sort_order: 1, services: [], addons: [], plan_id: "free_day", plan_ends_at: "2099-12-31T00:00:00Z" }];
const data = {
  user: { id: "u-admin", email: "admin@washwiz.test" },
  staff: [
    { user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" },
    { user_id: "u-june", email: "june@washwiz.test", role: "owner", status: "active", shop_id: "june", created_at: "2026-12-15T00:00:00Z" }
  ],
  shops, plans: [], payments: [], applications: []
};

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await fakeSupabase(page, data);
    // The database applies the change; no live update message ever arrives (the fake drops them).
    await page.route("**/rest/v1/shops**", async route => {
      if (route.request().method() === "PATCH") {
        const id = new URL(route.request().url()).searchParams.get("id").replace(/^eq\./, "");
        Object.assign(shops.find(shop => shop.id === id), route.request().postDataJSON());
      }
      await route.fallback();
    });
    await page.goto(pageUrl("superadmin.html"));
    await page.waitForSelector(".admin-stats", { timeout: 15000 });
    await page.click('[data-admin-view="shops"]');
    const row = page.locator(".admin-table tbody tr").filter({ hasText: "June Laundry Shop" });
    await row.locator("[data-shop-status]").click();
    await row.locator('[data-shop-status="Paused"]').waitFor({ timeout: 5000 }).catch(() => {});
    const button = row.locator("[data-shop-status]");
    assert.equal((await button.innerText()).trim(), "Pause", "after Open, the button turns into Pause");
    assert(await button.isEnabled(), "the button is usable again");
    assert((await row.innerText()).includes("Active"), "the shop shows as Active");
    assert.deepEqual(errors, [], "no page errors");
    console.log("admin actions: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
