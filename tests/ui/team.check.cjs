// Owner's Staff page. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/team.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const DUPLICATE = "This email already has a WashWiz account. Use a different email.";
const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", status: "Active", services: [], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };

function data(role) {
  const user = { id: "u-owner", email: `${role}@washwiz.test`, aud: "authenticated", role: "authenticated" };
  return {
    user, shops: [shop],
    staff: [
      { user_id: "u-owner", email: user.email, role, status: "active", shop_id: "test-shop", name: "Owner", created_at: "2026-11-01T00:00:00Z" },
      { user_id: "u-ana", email: "ana@washwiz.test", role: "staff", status: "active", shop_id: "test-shop", name: "Ana Cruz", created_at: "2026-12-01T00:00:00Z" },
      { user_id: "u-ben", email: "ben@washwiz.test", role: "staff", status: "disabled", shop_id: "test-shop", name: "Ben Reyes", created_at: "2026-12-02T00:00:00Z" }
    ]
  };
}

const staffCalls = calls => calls.filter(call => call.path === "functions/manage-staff").map(call => call.body);

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const { calls } = await fakeSupabase(page, data("owner"), {
      "functions/manage-staff": body => body.email === "taken@washwiz.test"
        ? { status: 409, body: { error: DUPLICATE } }
        : { status: 200, body: { ok: true, staff: { user_id: "u-new", name: body.name, email: body.email, status: "active", created_at: "2026-12-08T00:00:00Z" } } }
    });
    await page.goto(pageUrl("team.html"));
    await ready(page);
    await page.locator("#teamList [data-staff-id]").first().waitFor();

    assert.equal(await page.locator("#teamList [data-staff-id]").count(), 2, "two staff rows (owner not listed)");
    assert((await page.locator('[data-staff-id="u-ana"]').textContent()).includes("Active"), "Ana active");
    assert((await page.locator('[data-staff-id="u-ben"]').textContent()).includes("Turned off"), "Ben turned off");
    assert.equal((await page.locator("#teamCount").innerText()).trim(), "2 of 20 staff accounts");
    assert(await page.locator('.sidebar [data-page-link="team"]').isVisible(), "owner sees Staff link");

    await page.fill("#teamName", "Carla Diaz");
    await page.fill("#teamEmail", "carla@washwiz.test");
    await page.fill("#teamPassword", "short");
    await page.click("#teamForm button[type=submit]");
    assert.equal((await page.locator("#teamMessage").innerText()).trim(), "Use at least 8 characters for the starting password.");
    assert.equal(staffCalls(calls).length, 0, "short password: no call");

    await page.fill("#teamPassword", "Counter#2026");
    await page.click("#teamForm button[type=submit]");
    await page.waitForFunction(() => document.getElementById("teamMessage").textContent.includes("Carla Diaz"));
    assert.deepEqual(staffCalls(calls)[0], { action: "add", name: "Carla Diaz", email: "carla@washwiz.test", password: "Counter#2026" });
    assert.equal(await page.inputValue("#teamPassword"), "", "password cleared after adding");

    await page.fill("#teamName", "Someone");
    await page.fill("#teamEmail", "taken@washwiz.test");
    await page.fill("#teamPassword", "Counter#2026");
    await page.click("#teamForm button[type=submit]");
    await page.waitForFunction(text => document.getElementById("teamMessage").textContent.trim() === text, DUPLICATE);

    await page.click('[data-staff-id="u-ben"] [data-team-status]');
    await page.waitForFunction(() => document.getElementById("teamMessage").textContent.includes("Ben Reyes"));
    assert.deepEqual(staffCalls(calls).at(-1), { action: "set_status", user_id: "u-ben", status: "active" });

    let dialogText = "";
    page.once("dialog", dialog => { dialogText = dialog.message(); dialog.accept(); });
    await page.click('[data-staff-id="u-ana"] [data-team-remove]');
    await page.waitForFunction(() => document.getElementById("teamMessage").textContent.includes("removed"));
    assert(dialogText.includes("Ana Cruz"), "remove asks for confirmation by name");
    assert.deepEqual(staffCalls(calls).at(-1), { action: "remove", user_id: "u-ana" });
    assert.deepEqual(errors, [], "no page errors");
    await page.close();

    // A staff member typing team.html is sent to the dashboard.
    const staffPage = await context.newPage();
    const staffData = data("staff");
    await fakeSupabase(staffPage, staffData);
    await staffPage.goto(pageUrl("team.html"));
    await staffPage.waitForURL(/dashboard\.html/, { timeout: 15000 });
    await staffPage.close();

    console.log("PASS team");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error("FAIL team:", error.message); process.exit(1); });
