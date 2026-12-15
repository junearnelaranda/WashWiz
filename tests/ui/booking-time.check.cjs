// Customers can pick a usual drop-off time or type their own.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/booking-time.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Active", services: [{ name: "Wash", price: 60 }], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };
const tomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const sent = [];
    await fakeSupabase(page, { user: null, adminUser: null, shops: [shop], machines: [] }, {
      "rpc/create_booking": body => { sent.push(body); return { status: 200, body: "WW-TIME0001" }; }
    });
    await page.goto(pageUrl("customer.html"));
    await page.waitForFunction(() => document.querySelector("[data-book-shop]"));
    await page.click('[data-book-shop="test-shop"]');
    await page.fill("#bookingName", "Ana Cruz");
    await page.fill("#bookingContact", "0917 555 0123");
    await page.fill("#bookingDate", tomorrow);

    // The typed-time box only shows when the customer asks for it.
    assert(!(await page.isVisible("#bookingTimeCustom")), "typed time hidden at first");
    await page.selectOption("#bookingTime", "custom");
    assert(await page.isVisible("#bookingTimeCustom"), "typed time shows after choosing to type one");

    // A typed time is required once chosen.
    await page.click("#customerBookingForm [type=submit]");
    assert.equal(sent.length, 0, "no booking without the typed time");

    await page.fill("#bookingTimeCustom", "15:30");
    assert((await page.innerText("#bookingSummarySchedule")).includes("3:30 PM"), "summary shows the typed time");
    await page.click("#customerBookingForm [type=submit]");
    await page.waitForFunction(() => !document.getElementById("bookingConfirmation").classList.contains("hidden"));
    assert.equal(sent[0].p_time, "3:30 PM", "the shop gets the typed time, written like the others");

    // After the booking the form is back to the usual times.
    assert(!(await page.isVisible("#bookingTimeCustom")), "typed time hidden again after booking");

    // A usual time still works.
    await page.click('[data-book-shop="test-shop"]').catch(() => {});
    await page.evaluate(() => setCustomerSection("bookService"));
    await page.fill("#bookingName", "Ben Reyes");
    await page.fill("#bookingContact", "0917 555 0124");
    await page.fill("#bookingDate", tomorrow);
    await page.selectOption("#bookingTime", "10:00 AM");
    await page.click("#customerBookingForm [type=submit]");
    await page.waitForFunction(() => document.getElementById("bookingMessage").textContent.includes("Ben Reyes"));
    assert.equal(sent[1].p_time, "10:00 AM", "a usual time is sent as before");

    assert.deepEqual(errors, [], "no page errors");
    console.log("booking time: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
