// Paying for a plan with the WashWiz admin's own GCash QR.
// Admin: upload a GCash picture (only the QR is kept), name and number; confirm or reject owners' payments.
// Owner: sees the QR, name and number (with Copy), pays, sends the reference number and a screenshot.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/gcash-qr.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const DAY = 86400000;
const now = Date.now();
const QR_PH = "00020101021127830012com.p2pqrpay0111GXCHPHM2XXX02089999999904160000000000000000520460165303608540514995802PH5913JUNE ARNEL A.6006Cebu C6304ABCD";
const plans = () => [
  { id: "free_day", name: "Free day", price: 0, period: "1 day", active: true, sort_order: 1 },
  { id: "monthly", name: "Monthly", price: 1499, period: "1 mon", active: true, sort_order: 2 },
  { id: "yearly", name: "Yearly", price: null, period: "1 year", active: true, sort_order: 3 }
];
const settings = extra => [{ id: 1, gcash_name: "JUNE ARNEL A.", gcash_number: "0968 725 0000", qr_path: "gcash-1.png", updated_at: new Date(now).toISOString(), ...extra }];

// Loads a script from the CDN into a page (QR maker / reader for the test pictures).
const useScript = (page, src) => page.evaluate(src => new Promise((done, failed) => {
  const script = document.createElement("script");
  script.src = src; script.onload = done; script.onerror = failed; document.head.append(script);
}), src);

// A phone screenshot of a GCash QR: blue page, white card, the QR, the name and a masked number.
async function gcashScreenshot(page, text) {
  await useScript(page, "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js");
  return Buffer.from(await page.evaluate(async text => {
    const qr = window.qrcode(0, "M"); qr.addData(text); qr.make();
    const image = new Image(); image.src = qr.createDataURL(6, 0); await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = 480; canvas.height = 860;
    const c = canvas.getContext("2d");
    c.fillStyle = "#0a5ce6"; c.fillRect(0, 0, 480, 860);
    c.fillStyle = "#fff"; c.font = "bold 48px sans-serif"; c.fillText("GCash", 160, 120);
    c.fillRect(45, 190, 390, 530);
    c.drawImage(image, 240 - 110, 280, 220, 220);
    c.fillStyle = "#0a5ce6"; c.font = "bold 24px sans-serif"; c.fillText("JU*E AR**L A.", 150, 590);
    c.fillStyle = "#999"; c.font = "16px sans-serif"; c.fillText("Mobile No.: +63 968 725 ****", 130, 625);
    return canvas.toDataURL("image/png").split(",")[1];
  }, text), "base64");
}

// Reads the QR in an <img> on the page.
async function readQr(page, selector) {
  await useScript(page, "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js");
  return page.evaluate(async selector => {
    const image = document.querySelector(selector); await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const c = canvas.getContext("2d"); c.fillStyle = "#fff"; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(image, 0, 0);
    return { text: window.jsQR(c.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data || null, width: canvas.width, height: canvas.height };
  }, selector);
}

const blankPng = async page => Buffer.from(await page.evaluate(() => {
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 300;
  const c = canvas.getContext("2d"); c.fillStyle = "#0a5ce6"; c.fillRect(0, 0, 300, 300);
  return canvas.toDataURL("image/png").split(",")[1];
}), "base64");

(async () => {
  const { browser, context } = await launch();
  try {
    // ================= Admin: set up GCash =================
    {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const { calls } = await fakeSupabase(page, {
        user: { id: "u-admin", email: "admin@washwiz.test" },
        staff: [{ user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" }],
        shops: [], plans: plans(), payments: [], applications: [], paymentSettings: [{ id: 1, gcash_name: null, gcash_number: null, qr_path: null }]
      }, { "rpc/set_gcash_details": () => ({ status: 200, body: null }) });
      await page.goto(pageUrl("superadmin.html"));
      await page.locator("#adminApp:not(.hidden)").waitFor({ timeout: 15000 });
      await page.click('[data-admin-view="plans"]');
      await page.locator("#gcashCard").waitFor();
      assert((await page.locator("#gcashCard").innerText()).includes("No QR yet"), "says when no QR is set");

      // A picture without a QR is refused.
      await page.setInputFiles("#gcashQrFile", { name: "blank.png", mimeType: "image/png", buffer: await blankPng(page) });
      await page.waitForFunction(() => /couldn't find a QR/i.test(document.getElementById("gcashQrNote").textContent), null, { timeout: 15000 });

      // The whole GCash screenshot goes in; only a clean QR of the same code comes out.
      await page.setInputFiles("#gcashQrFile", { name: "gcash.png", mimeType: "image/png", buffer: await gcashScreenshot(page, QR_PH) });
      await page.waitForSelector("#gcashQrPreview img[data-new]", { timeout: 15000 });
      const preview = await readQr(page, "#gcashQrPreview img");
      assert.equal(preview.text, QR_PH, "the kept QR pays the same GCash account");
      assert.equal(preview.width, preview.height, "only the square QR is kept, not the whole screenshot");

      await page.fill("#gcashName", "JUNE ARNEL A.");
      await page.fill("#gcashNumber", "0968 725 0000");
      await page.click("#gcashSave");
      await page.waitForFunction(() => /saved/i.test(document.getElementById("adminToast").textContent), null, { timeout: 15000 });
      const upload = calls.find(call => call.path.startsWith("storage/upload/payment-qr/"));
      assert(upload, "the clean QR is uploaded to payment-qr");
      const saved = calls.find(call => call.path === "rpc/set_gcash_details");
      assert.deepEqual(saved.body, { p_name: "JUNE ARNEL A.", p_number: "0968 725 0000", p_qr_path: upload.path.replace("storage/upload/payment-qr/", "") });
      assert.deepEqual(errors, [], "no page errors (admin setup)");
      await page.close();
    }

    // ================= Admin: confirm and reject =================
    {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const submitted = (id, extra) => ({ id, user_id: "u-owner", shop_id: "suds", plan_id: "monthly", amount: 1499, currency: "PHP", method: "gcash_qr", status: "submitted",
        checkout_session_id: null, payment_id: null, reference: `WW-${id.toUpperCase()}`, livemode: true, paid_at: null, created_at: new Date(now).toISOString(),
        gcash_reference: "1234567890123", proof_path: `suds/${id}.png`, review_note: null, ...extra });
      const { calls } = await fakeSupabase(page, {
        user: { id: "u-admin", email: "admin@washwiz.test" },
        staff: [{ user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" }],
        shops: [{ id: "suds", name: "Suds & Bubbles Laundry", status: "Paused", sort_order: 1, services: [], addons: [], plan_id: null, plan_ends_at: null }],
        plans: plans(), applications: [], paymentSettings: settings(),
        payments: [submitted("aaaa1111"), submitted("bbbb2222", { gcash_reference: "9999999999999" })]
      }, {
        "rpc/review_gcash_payment": body => ({ status: 200, body: body.p_approve
          ? { payment_id: body.p_payment, shop_id: "suds", status: "paid", first_paid: true, plan_ends_at: new Date(now + 30 * DAY).toISOString() }
          : { payment_id: body.p_payment, shop_id: "suds", status: "rejected" } })
      });
      await page.goto(pageUrl("superadmin.html"));
      await page.locator("#adminApp:not(.hidden)").waitFor({ timeout: 15000 });
      await page.click('[data-admin-view="payments"]');
      const table = await page.locator("#adminView table").innerText();
      for (const word of ["Waiting for you", "GCash QR", "1234567890123", "9999999999999"]) assert(table.includes(word), `payments show ${word}`);

      // The screenshot opens through a short-lived private link.
      const [shot] = await Promise.all([context.waitForEvent("page"), page.click('[data-gcash-proof="aaaa1111"]')]);
      await shot.close();
      assert(calls.some(call => call.path === "storage/sign/payment-proofs/suds/aaaa1111.png"), "screenshot link is signed");

      page.once("dialog", dialog => dialog.accept());
      await page.click('[data-gcash-confirm="aaaa1111"]');
      await page.waitForFunction(() => /confirmed/i.test(document.getElementById("adminToast").textContent), null, { timeout: 15000 });
      assert.deepEqual(calls.find(call => call.path === "rpc/review_gcash_payment").body, { p_payment: "aaaa1111", p_approve: true, p_note: null });
      const mail = calls.find(call => call.path === "functions/send-email");
      assert.deepEqual(mail?.body, { template: "thank_you", shop_id: "suds", payment_id: "aaaa1111" }, "first paid plan sends the thank-you email");

      page.once("dialog", dialog => dialog.accept("No payment with this reference in my GCash."));
      await page.click('[data-gcash-reject="bbbb2222"]');
      await page.waitForFunction(() => /rejected/i.test(document.getElementById("adminToast").textContent), null, { timeout: 15000 });
      assert.deepEqual(calls.filter(call => call.path === "rpc/review_gcash_payment")[1].body,
        { p_payment: "bbbb2222", p_approve: false, p_note: "No payment with this reference in my GCash." });
      assert.deepEqual(errors, [], "no page errors (admin review)");
      await page.close();
    }

    // ================= Owner: pay with GCash =================
    const ownerData = extra => ({
      user: { id: "u-owner", email: "maria@washwiz.test", aud: "authenticated", role: "authenticated" },
      adminUser: null,
      staff: [{ user_id: "u-owner", email: "maria@washwiz.test", role: "owner", status: "active", shop_id: "suds", name: "Maria Santos", created_at: "2026-12-08T00:00:00Z" }],
      shops: [{ id: "suds", name: "Suds & Bubbles Laundry", address: "1 St", status: "Paused", sort_order: 9, services: [], addons: [], plan_id: null, plan_ends_at: null, free_day_used: true }],
      machines: [], plans: plans(), paymentSettings: settings(),
      applications: [{ id: "app-1", user_id: "u-owner", owner_name: "Maria Santos", status: "approved", shop_id: "suds", created_at: new Date(now).toISOString() }],
      ...extra
    });
    {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const payments = [];
      const { calls } = await fakeSupabase(page, ownerData({ payments }), {
        "rpc/submit_gcash_payment": body => {
          payments.push({ id: "p-new", user_id: "u-owner", shop_id: "suds", plan_id: body.p_plan, amount: 1499, currency: "PHP", method: "gcash_qr", status: "submitted",
            reference: "WW-NEW00001", livemode: true, paid_at: null, gcash_reference: body.p_reference, review_note: null, created_at: new Date().toISOString() });
          return { status: 200, body: { payment_id: "p-new", reference: "WW-NEW00001", amount: 1499, plan_name: "Monthly" } };
        }
      });
      await page.goto(pageUrl("billing.html"));
      await ready(page);
      await page.locator("#billingApproved").waitFor({ timeout: 15000 });
      const pay = page.locator('[data-plan-card="monthly"] button');
      assert.equal((await pay.innerText()).trim(), "Pay ₱1,499 with GCash", "pay button names GCash only");
      assert(!(await page.locator("#billing").innerText()).includes("PayMongo"), "no PayMongo on the page");
      await pay.click();
      await page.locator("#gcashDialog[open]").waitFor();
      const dialog = await page.locator("#gcashDialog").innerText();
      for (const word of ["JUNE ARNEL A.", "0968 725 0000", "₱1,499", "Monthly"]) assert(dialog.includes(word), `dialog shows ${word}`);
      assert((await page.getAttribute("#gcashDialog img", "src")).includes("/storage/v1/object/public/payment-qr/gcash-1.png"), "shows the admin's QR");

      // Copy the number.
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.click("#gcashCopyNumber");
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "09687250000", "copies the number without spaces");
      assert(/copied/i.test(await page.locator("#gcashCopyNumber").innerText()), "says it was copied");

      // Reference and screenshot are both needed.
      await page.click("#gcashSend");
      assert(/13-digit/.test(await page.locator("#gcashMessage").innerText()), "asks for the reference");
      await page.fill("#gcashReference", "1234 567 890123");
      await page.click("#gcashSend");
      assert(/screenshot/i.test(await page.locator("#gcashMessage").innerText()), "asks for the screenshot");
      assert.equal(calls.filter(call => call.path === "rpc/submit_gcash_payment").length, 0, "nothing sent yet");

      await page.setInputFiles("#gcashProof", { name: "receipt.png", mimeType: "image/png", buffer: await blankPng(page) });
      await page.click("#gcashSend");
      await page.waitForFunction(() => /WashWiz will check/i.test(document.getElementById("billing").textContent), null, { timeout: 15000 });
      const upload = calls.find(call => call.path.startsWith("storage/upload/payment-proofs/suds/"));
      assert(upload, "the screenshot goes into the shop's own folder");
      const sent = calls.find(call => call.path === "rpc/submit_gcash_payment").body;
      assert.deepEqual(sent, { p_shop: "suds", p_plan: "monthly", p_reference: "1234567890123", p_proof_path: upload.path.replace("storage/upload/payment-proofs/", "") });
      assert(!(await page.locator("#gcashDialog").evaluate(node => node.open)), "the payment window closes");
      assert(!calls.some(call => call.path === "functions/create-checkout"), "PayMongo is never called");
      assert.deepEqual(errors, [], "no page errors (owner pays)");
      await page.close();
    }

    // ================= Owner: waiting, rejected, not set up =================
    {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const row = (id, status, extra) => ({ id, user_id: "u-owner", shop_id: "suds", plan_id: "monthly", amount: 1499, currency: "PHP", method: "gcash_qr", status,
        reference: `WW-${id}`, livemode: true, paid_at: null, gcash_reference: "1234567890123", review_note: null, created_at: new Date(now - DAY).toISOString(), ...extra });
      await fakeSupabase(page, ownerData({ payments: [row("REJ00001", "rejected", { review_note: "No payment with this reference in my GCash." }), row("SUB00001", "submitted", { created_at: new Date(now).toISOString() })] }));
      await page.goto(pageUrl("billing.html"));
      await ready(page);
      await page.locator("#paymentHistory").waitFor({ timeout: 15000 });
      const text = await page.locator("#billing").textContent();
      assert(text.includes("Waiting for WashWiz"), "history shows waiting");
      assert(text.includes("Rejected") && text.includes("No payment with this reference in my GCash."), "history shows the reject reason");
      assert(await page.locator("#gcashWaiting").isVisible(), "banner says the payment is being checked");
      assert.deepEqual(errors, [], "no page errors (owner history)");
      await page.close();
    }
    {
      const page = await context.newPage();
      await fakeSupabase(page, ownerData({ paymentSettings: [{ id: 1, gcash_name: null, gcash_number: null, qr_path: null }] }));
      await page.goto(pageUrl("billing.html"));
      await ready(page);
      await page.locator("#billingApproved").waitFor({ timeout: 15000 });
      await page.click('[data-plan-card="monthly"] button');
      await page.waitForFunction(() => /isn't ready yet/i.test(document.getElementById("billing").textContent));
      assert.equal(await page.locator("#gcashDialog[open]").count(), 0, "no payment window without a QR");
      await page.close();
    }
    console.log("gcash qr: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
