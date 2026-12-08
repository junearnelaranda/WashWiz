// Checks the deployed create-checkout and paymongo-webhook functions, and send-email's internal caller.
// Works before and after the PayMongo secrets are set; it prints which mode it found.
// Before: run supabase/tests/fixtures/test_owner_setup.sql. After: run test_owner_cleanup.sql.
// Run: node tests/functions/payments.check.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const dbFile = fs.readFileSync(path.join(__dirname, "../../js/washwiz-db.js"), "utf8");
const URL_BASE = dbFile.match(/SUPABASE_URL = "([^"]+)"/)[1];
const ANON = dbFile.match(/SUPABASE_KEY = "([^"]+)"/)[1];
const PASSWORD = "CheckOwner#2026";
const NOT_SET_UP = "Payments aren't set up yet.";

async function signIn(email) {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD })
  });
  const body = await res.json();
  assert(res.ok, `${email} can sign in (run test_owner_setup.sql first)`);
  return body.access_token;
}

async function call(fn, { token, body, headers = {}, raw } = {}) {
  const all = { apikey: ANON, "Content-Type": "application/json", ...headers };
  if (token) all.Authorization = `Bearer ${token}`;
  const res = await fetch(`${URL_BASE}/functions/v1/${fn}`, { method: "POST", headers: all, body: raw ?? JSON.stringify(body ?? {}) });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

(async () => {
  const owner = await signIn("owner.check@washwiz.test");
  const other = await signIn("other.check@washwiz.test");
  const admin = await signIn("admin.check@washwiz.test");

  // ---------- webhook: unsigned and forged events change nothing ----------
  const event = JSON.stringify({ data: { id: "evt_check", attributes: { type: "checkout_session.payment.paid", livemode: false,
    data: { id: "cs_check_forged", attributes: { payments: [{ id: "pay_forged", attributes: { amount: 49900, status: "paid", source: { type: "gcash" } } }] } } } } });
  const unsigned = await call("paymongo-webhook", { raw: event });
  const webhookReady = unsigned.status !== 503;
  assert(unsigned.status === 401 || unsigned.status === 503, `unsigned webhook → 401/503, got ${unsigned.status}`);
  const forged = await call("paymongo-webhook", { raw: event, headers: { "Paymongo-Signature": "t=1,te=00,li=00" } });
  assert.equal(forged.status, unsigned.status, "forged signature refused like unsigned");
  const selfSigned = crypto.createHmac("sha256", "whsk_guess").update(`1.${event}`).digest("hex");
  const guessed = await call("paymongo-webhook", { raw: event, headers: { "Paymongo-Signature": `t=1,te=${selfSigned},li=` } });
  assert.equal(guessed.status, unsigned.status, "a signature made with a guessed secret is refused");
  console.log(`webhook: ${webhookReady ? "secret set (401 on bad signatures)" : "PAYMONGO_WEBHOOK_SECRET not set (503)"}`);

  // ---------- create-checkout ----------
  const noToken = await call("create-checkout", { body: { shop_id: "check-shop", plan_id: "monthly" } });
  assert.equal(noToken.status, 401, "create-checkout needs a signed-in user");

  const start = await call("create-checkout", { token: owner, body: { shop_id: "check-shop", plan_id: "monthly" } });
  const keySet = !(start.status === 503 && start.body?.error === NOT_SET_UP);
  if (!keySet) {
    console.log("create-checkout: PAYMONGO_SECRET_KEY not set (503)");
  } else if (start.status === 200) {
    assert(start.body.checkout_url.startsWith("https://checkout.paymongo.com/"), "checkout url from PayMongo");
    console.log("create-checkout: key set, Monthly on sale, checkout session created");
  } else if (start.body?.error === "Open WashWiz from its web address to pay.") {
    console.log("create-checkout: key set, Monthly on sale, no billing page given (refused before PayMongo)");
  } else {
    assert.equal(start.body?.error, "This plan isn't on sale yet.", `start: ${JSON.stringify(start.body)}`);
    console.log("create-checkout: key set, Monthly not on sale yet");
  }

  const notOwner = await call("create-checkout", { token: other, body: { shop_id: "check-shop", plan_id: "monthly" } });
  if (keySet) assert.equal(notOwner.body?.error, "Only the shop's owner can pay for its plan.", "non-owner refused");
  else assert.equal(notOwner.status, 503, "non-owner gets 503 while unset");

  const adminPays = await call("create-checkout", { token: admin, body: { shop_id: "check-shop", plan_id: "monthly" } });
  if (keySet) assert.equal(adminPays.body?.error, "Only the shop's owner can pay for its plan.", "super admin can't pay for a shop");

  const unknown = await call("create-checkout", { token: owner, body: { payment_id: crypto.randomUUID() } });
  if (keySet) assert.equal(unknown.status, 404, "unknown payment → 404");
  else assert.equal(unknown.status, 503);
  if (keySet) assert.equal(unknown.body?.error, "Payment not found.");

  // ---------- send-email internal caller ----------
  const wrongInternal = await call("send-email", { body: { template: "thank_you", shop_id: "check-shop" }, headers: { "x-washwiz-internal": "nope" } });
  assert.equal(wrongInternal.status, 401, "wrong internal secret → 401");
  const dry = await call("send-email", { token: admin, body: { template: "thank_you", shop_id: "check-shop" }, headers: { "x-dry-run": "1" } });
  assert.equal(dry.status, 200, `admin dry run still works: ${JSON.stringify(dry.body)}`);
  assert.equal(dry.body.subject, "Thank you for trusting WashWiz");

  console.log("PASS payments");
})().catch(error => { console.error("FAIL payments:", error.message); process.exit(1); });
