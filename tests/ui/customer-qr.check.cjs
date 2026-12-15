// Customers can scan the QR on their receipt by taking or uploading a photo: it fills in the Order ID.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/customer-qr.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

// Draws a QR image in the browser (qrcode-generator from the CDN) and hands back its bytes.
async function qrImage(page, text) {
  return Buffer.from(await page.evaluate(async text => {
    await new Promise((done, failed) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js";
      script.onload = done; script.onerror = failed; document.head.append(script);
    });
    const qr = window.qrcode(0, "M"); qr.addData(text); qr.make();
    const image = new Image(); image.src = qr.createDataURL(10, 40);
    await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/png").split(",")[1];
  }, text), "base64");
}

(async () => {
  const { browser, context } = await launch();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await fakeSupabase(page, { user: null, adminUser: null, shops: [], machines: [] });
    await page.goto(pageUrl("customer.html"));
    await page.waitForSelector("#qrCamera", { state: "attached" });
    await page.evaluate(() => setCustomerSection("verifyOrder"));
    assert(await page.locator(".qr-action", { hasText: "Take a photo" }).isVisible() && await page.locator(".qr-action", { hasText: "Upload a photo" }).isVisible(), "both photo buttons show");
    assert.equal(await page.getAttribute("#qrCamera", "capture"), "environment", "Take a photo opens the back camera on phones");
    assert.equal(await page.getAttribute("#qrUpload", "capture"), null, "Upload a photo opens the photo library");

    // A receipt QR holds the order link the shop shares.
    const receipt = await qrImage(page, "https://washwiz.pages.dev/customer.html#verify-WW-TEST1234");
    await page.setInputFiles("#qrUpload", { name: "receipt.png", mimeType: "image/png", buffer: receipt });
    await page.waitForFunction(() => document.getElementById("customerOrderId").value === "WW-TEST1234", null, { timeout: 15000 });
    assert(/full name/i.test(await page.locator("#customerVerificationMessage").innerText()), "asks for the full name next");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "customerFullName", "full name field is ready to type");

    // A photo with no QR in it says so.
    await page.fill("#customerOrderId", "");
    const blank = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 200; const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 200, 200); return c.toDataURL("image/png").split(",")[1]; });
    await page.setInputFiles("#qrCamera", { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(blank, "base64") });
    await page.waitForFunction(() => /couldn't find a QR/i.test(document.getElementById("customerVerificationMessage").textContent), null, { timeout: 15000 });
    assert.equal(await page.inputValue("#customerOrderId"), "", "nothing filled in from a photo without a QR");

    // A QR that isn't a WashWiz receipt is not used.
    const other = await qrImage(page, "https://example.com/menu");
    await page.setInputFiles("#qrUpload", { name: "other.png", mimeType: "image/png", buffer: other });
    await page.waitForFunction(() => /isn't a WashWiz/i.test(document.getElementById("customerVerificationMessage").textContent), null, { timeout: 15000 });
    assert.equal(await page.inputValue("#customerOrderId"), "", "nothing filled in from another QR");

    assert.deepEqual(errors, [], "no page errors");
    console.log("customer qr: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
