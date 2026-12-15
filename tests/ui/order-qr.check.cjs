// A booking receipt shows a real QR of the customer's order link, and it is on the printout and the download.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/order-qr.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const shop = { id: "test-shop", name: "Test Laundry", address: "1 Test St", area: "Cebu", status: "Active", services: [], addons: [], sort_order: 1, plan_ends_at: "2099-12-31T00:00:00Z" };
const user = { id: "u-1", email: "owner@washwiz.test", aud: "authenticated", role: "authenticated" };
const data = {
  user, adminUser: null, shops: [shop], machines: [],
  bookings: [{ id: "WW-QR123456", shop_id: "test-shop", customer: "Ana Cruz", contact: "0917", service: "Wash", type: "Washer", machine: "W-01", status: "Paid", source: "customer", booking_date: today, booking_time: "10:00 AM", notes: "", total: 200, created_at: `${today}T01:00:00Z` }],
  staff: [{ user_id: "u-1", email: user.email, role: "owner", status: "active", shop_id: "test-shop", name: "Owner", created_at: "2026-12-01T00:00:00Z" }]
};

// Reads a QR image in the page with jsQR, the reader customers' browsers use.
const decode = (page, selector) => page.evaluate(async selector => {
  if (!window.jsQR) await new Promise((done, failed) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js";
    script.onload = done; script.onerror = failed; document.head.append(script);
  });
  const image = document.querySelector(selector);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);
  return window.jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data || null;
}, selector);

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await fakeSupabase(page, data);
    await page.goto(pageUrl("bookings.html"));
    await ready(page);
    await page.evaluate(() => { window.printed = []; window.print = () => window.printed.push(Boolean(document.querySelector("#receiptQr img"))); });
    await page.locator("tr", { hasText: "Ana Cruz" }).locator("[data-booking-receipt]").click();
    await page.waitForSelector("#receiptQr img", { timeout: 15000 });
    const text = await decode(page, "#receiptQr img");
    assert(text && text.endsWith("customer.html#verify-WW-QR123456"), `QR holds the order link (got ${text})`);
    const receipt = await page.locator("#bookingDialog").innerText();
    assert(receipt.includes("WW-QR123456") && /scan/i.test(receipt), "receipt shows the order ID and says to scan");

    // Printing the receipt prints the QR with it.
    await page.click("[data-print-booking]");
    assert.deepEqual(await page.evaluate(() => window.printed), [true], "print happens with the QR on the receipt");

    // The downloaded receipt has the order ID and the link.
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("[data-download-booking]")]);
    const saved = require("node:fs").readFileSync(await download.path(), "utf8");
    assert(saved.includes("WW-QR123456") && saved.includes("customer.html#verify-WW-QR123456"), `download has the order ID and link: ${saved}`);
    assert.deepEqual(errors, [], "no page errors");
    console.log("order qr: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
