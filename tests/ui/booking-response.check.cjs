// A customer's booking is a request until the shop accepts it; a shop can decline with a reason the customer reads.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/booking-response.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);
const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Active", services: [{ name: "Wash", price: 60 }], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };
const owner = { id: "u-1", email: "owner@washwiz.test", aud: "authenticated", role: "authenticated" };
const booking = (id, customer, status, extra = {}) => ({ id, shop_id: "test-shop", facility: "Test Laundry", customer, contact: "0917", service: "Wash", type: "Washer", machine: "Unassigned", status, source: "customer", booking_date: today, booking_time: "10:00 AM", notes: "", total: 60, created_at: `${today}T01:00:00Z`, ...extra });
const textOf = (page, selector) => page.locator(selector).evaluate(node => node.textContent.replace(/\s+/g, " ").trim());

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- customer requests: they get a request number and are told to wait ----------
    let page = await context.newPage();
    let errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await fakeSupabase(page, { user: null, adminUser: null, shops: [shop], machines: [] }, {
      "rpc/create_booking": () => ({ status: 200, body: "WI-REQ0000001" })
    });
    await page.goto(pageUrl("customer.html"));
    await page.waitForFunction(() => document.querySelector("[data-book-shop]"));
    await page.click('[data-book-shop="test-shop"]');
    await page.fill("#bookingName", "Ana Cruz");
    await page.fill("#bookingContact", "0917 555 0123");
    await page.fill("#bookingDate", tomorrow);
    await page.fill("#bookingTime", "10:00");
    await page.click("#customerBookingForm [type=submit]");
    await page.waitForFunction(() => !document.getElementById("bookingConfirmation").classList.contains("hidden"));
    const sent = await textOf(page, "#bookingConfirmation");
    assert(/request sent/i.test(sent), `says the request was sent: ${sent}`);
    assert(sent.includes("Waiting for Test Laundry to accept"), `says it waits for the shop: ${sent}`);
    assert(/request number/i.test(sent), `calls it a request number: ${sent}`);
    assert(!/booking confirmed/i.test(sent), "doesn't call it confirmed");
    assert.equal(await textOf(page, "#bookingConfirmationId"), "WI-REQ0000001");
    assert.deepEqual(errors, [], "no page errors (customer)");
    await page.close();

    // ---------- the shop accepts or declines ----------
    page = await context.newPage();
    errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const data = {
      user: owner, adminUser: null, shops: [shop],
      machines: [{ shop_id: "test-shop", id: "W1", type: "washer", size: "large", label: "Washer 1", status: "available", price: 60, sort_order: 1 }],
      bookings: [booking("WI-REQ0000001", "Ana Cruz", "Requested"), booking("WI-REQ0000002", "Ben Reyes", "Requested"), booking("WI-REQ0000003", "Cara Lim", "Requested"), booking("WI-DONE000001", "Dan Uy", "Confirmed")],
      staff: [{ user_id: "u-1", email: owner.email, role: "owner", status: "active", shop_id: "test-shop", name: "Owner", created_at: "2026-12-01T00:00:00Z" }]
    };
    const answers = [];
    const calls = (await fakeSupabase(page, data, {
      "rpc/respond_to_booking": body => {
        answers.push(body);
        const row = data.bookings.find(item => item.id === body.p_id);
        row.status = body.p_accept ? "Confirmed" : "Declined";
        row.decline_reason = body.p_accept ? null : body.p_reason;
        return { status: 200, body: { id: row.id, status: row.status, decline_reason: row.decline_reason } };
      }
    })).calls;
    await page.goto(pageUrl("bookings.html"));
    await ready(page);
    await page.waitForSelector('[data-booking-accept="WI-REQ0000001"]');

    // Waiting requests have Accept and Decline and no receipt yet; accepted ones have a receipt.
    const rowOf = id => page.locator("#bookingsTable tr", { has: page.locator(`[data-booking-accept="${id}"], [data-booking-details]`) }).filter({ hasText: id === "WI-DONE000001" ? "Dan Uy" : data.bookings.find(item => item.id === id).customer });
    assert.equal(await rowOf("WI-REQ0000001").locator("[data-booking-receipt]").count(), 0, "no receipt before the shop accepts");
    assert.equal(await rowOf("WI-DONE000001").locator("[data-booking-receipt]").count(), 1, "receipt once accepted");
    assert.equal(await rowOf("WI-DONE000001").locator("[data-booking-accept]").count(), 0, "no Accept on an accepted booking");

    // Accept
    await page.click('[data-booking-accept="WI-REQ0000001"]');
    await page.waitForFunction(() => !document.querySelector('[data-booking-accept="WI-REQ0000001"]'));
    assert.deepEqual(answers[0], { p_id: "WI-REQ0000001", p_accept: true, p_reason: null });
    assert(/confirmed/i.test(await rowOf("WI-REQ0000001").innerText()), "row shows Confirmed after Accept");
    assert.equal(await rowOf("WI-REQ0000001").locator("[data-booking-receipt]").count(), 1, "receipt shows after Accept");

    // Decline needs a reason; a quick choice
    await page.click('[data-booking-decline="WI-REQ0000002"]');
    await page.waitForSelector("#bookingDialog[open] #declineForm");
    assert((await textOf(page, "#bookingDialog")).includes("Ben Reyes"), "dialog names the customer");
    await page.click("#declineForm [type=submit]");
    assert(/choose|reason/i.test(await textOf(page, "#declineMessage")), "asks for a reason");
    assert.equal(answers.length, 1, "nothing sent without a reason");
    await page.check('#declineForm input[value="No machine available at that time"]');
    await page.click("#declineForm [type=submit]");
    await page.waitForFunction(() => !document.querySelector("#bookingDialog[open]"));
    assert.deepEqual(answers[1], { p_id: "WI-REQ0000002", p_accept: false, p_reason: "No machine available at that time" });
    assert(/declined/i.test(await rowOf("WI-REQ0000002").innerText()), "row shows Declined");
    assert.equal(await rowOf("WI-REQ0000002").locator("[data-booking-receipt]").count(), 0, "no receipt for a declined request");

    // Decline with their own words
    await page.click('[data-booking-decline="WI-REQ0000003"]');
    await page.waitForSelector("#bookingDialog[open] #declineForm");
    await page.check('#declineForm input[value="other"]');
    await page.fill("#declineOther", "Water supply is out today");
    await page.click("#declineForm [type=submit]");
    await page.waitForFunction(() => !document.querySelector("#bookingDialog[open]"));
    assert.deepEqual(answers[2], { p_id: "WI-REQ0000003", p_accept: false, p_reason: "Water supply is out today" });

    // The Declined filter
    await page.click('[data-booking-status="Declined"]');
    assert.equal(await page.locator("#bookingsTable tr").count(), 2, "Declined filter shows the two declined requests");
    assert(calls.every(call => !(call.path === "bookings" && call.method === "PATCH")), "answers go through respond_to_booking only");

    // Picking a machine for an accepted booking starts it: the status becomes In Cycle, so the customer sees In Service.
    await page.click('[data-booking-status="all"]');
    await rowOf("WI-REQ0000001").locator("[data-booking-details]").click();
    await page.waitForSelector("#bookingDialog[open] [data-booking-update]");
    assert.equal(await page.inputValue('[data-booking-update] select[name="status"]'), "Confirmed");
    await page.selectOption('[data-booking-update] select[name="machine"]', "W1");
    assert.equal(await page.inputValue('[data-booking-update] select[name="status"]'), "In Cycle", "status follows the machine");
    assert(/in cycle/i.test(await textOf(page, "#machineStatusHint")), "says why the status changed");
    // Back to Unassigned puts the status back.
    await page.selectOption('[data-booking-update] select[name="machine"]', "Unassigned");
    assert.equal(await page.inputValue('[data-booking-update] select[name="status"]'), "Confirmed", "status goes back without a machine");
    await page.selectOption('[data-booking-update] select[name="machine"]', "W1");
    await page.click('[data-booking-update] [type=submit]');
    await page.waitForFunction(() => !document.querySelector("#bookingDialog[open]"));
    const saved = calls.find(call => call.path === "bookings" && call.method === "PATCH");
    assert.equal(saved.body.status, "In Cycle", "saved as In Cycle");
    assert.equal(saved.body.machine, "W1", "saved with the machine");
    assert.deepEqual(errors, [], "no page errors (shop)");
    await page.close();

    // ---------- the customer reads the answer on their order page ----------
    const orderPage = async (row) => {
      const tab = await context.newPage();
      const pageErrors = [];
      tab.on("pageerror", error => pageErrors.push(error.message));
      await fakeSupabase(tab, { user: null, adminUser: null, shops: [shop] }, {
        "rpc/get_booking": () => ({ status: 200, body: row }),
        "rpc/get_order_messages": () => ({ status: 200, body: [] })
      });
      await tab.addInitScript(id => sessionStorage.setItem("washwizOrderSession", JSON.stringify({ id, name: "Ana Cruz" })), row.id);
      await tab.goto(`${pageUrl("session.html")}?orderId=${row.id}`);
      await tab.waitForFunction(() => document.getElementById("sessionOrderId").textContent !== "-");
      return { tab, pageErrors };
    };

    let { tab, pageErrors } = await orderPage(booking("WI-REQ0000001", "Ana Cruz", "Requested"));
    let notice = await textOf(tab, "#requestNotice");
    assert(notice.includes("Waiting for Test Laundry to accept"), `waiting notice: ${notice}`);
    assert(/request/i.test(await textOf(tab, "#orderStatusBadge")), "badge says it's a request");
    assert.deepEqual(pageErrors, [], "no page errors (waiting)");
    await tab.close();

    ({ tab, pageErrors } = await orderPage(booking("WI-REQ0000001", "Ana Cruz", "Confirmed")));
    notice = await textOf(tab, "#requestNotice");
    assert(/accepted|confirmed/i.test(notice), `accepted notice: ${notice}`);
    await tab.close();

    ({ tab, pageErrors } = await orderPage(booking("WI-REQ0000001", "Ana Cruz", "Declined", { decline_reason: "No machine available at that time" })));
    notice = await textOf(tab, "#requestNotice");
    assert(/declined/i.test(notice), `declined notice: ${notice}`);
    assert(notice.includes("No machine available at that time"), "shows the shop's reason");
    assert.equal(await tab.getAttribute("#requestNotice a", "href"), "customer.html", "button to book again");
    assert(/book another/i.test(await textOf(tab, "#requestNotice a")), "says book another time or shop");
    assert((await textOf(tab, "#trackingTimeline")).includes("Declined"), "timeline shows Declined");
    assert.deepEqual(pageErrors, [], "no page errors (declined)");
    await tab.close();

    console.log("booking response: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
