// Super admin Shop chats: the message box sits at the bottom of the chat card, however long the shop list is.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/admin-chats.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const shops = Array.from({ length: 6 }, (_, i) => ({ id: `shop-${i}`, name: `Shop ${i}`, status: "Paused", sort_order: i, services: [], addons: [] }));
const data = {
  user: { id: "u-admin", email: "admin@washwiz.test" },
  staff: [{ user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" }],
  shops,
  shopMessages: [{ id: 1, shop_id: "shop-0", sender: "Facility", body: "Hello", read_by_admin: true, created_at: "2026-12-15T12:22:00Z" }],
  plans: [], payments: [], applications: []
};

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
    await fakeSupabase(page, data);
    await page.goto(pageUrl("superadmin.html"));
    await page.waitForSelector(".admin-stats", { timeout: 15000 });
    await page.click('[data-admin-view="chats"]');
    await page.waitForSelector("#adminReply");
    const gap = await page.evaluate(() => {
      const card = document.getElementById("adminReply").closest(".admin-card").getBoundingClientRect();
      const form = document.getElementById("adminReply").getBoundingClientRect();
      return Math.round(card.bottom - form.bottom);
    });
    assert(gap <= 40, `message box sits at the bottom of the chat card (${gap}px of empty space below it)`);
    console.log("admin chats: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
