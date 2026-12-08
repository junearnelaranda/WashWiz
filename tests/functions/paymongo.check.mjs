// PayMongo helpers shared by create-checkout and paymongo-webhook. Run: node tests/functions/paymongo.check.mjs
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifySignature, paidFromSession, checkoutBody } from "../../supabase/functions/_shared/paymongo.ts";

const secret = "whsk_test";
const body = JSON.stringify({ data: { id: "evt_1", attributes: { type: "checkout_session.payment.paid", livemode: false } } });
const sign = (t, raw, key = secret) => createHmac("sha256", key).update(`${t}.${raw}`).digest("hex");
const t = "1700000000";
const header = `t=${t},te=${sign(t, body)},li=`;

assert.equal(await verifySignature(header, body, secret, false), true, "a genuine test signature passes");
assert.equal(await verifySignature(header, body + " ", secret, false), false, "a tampered body fails");
assert.equal(await verifySignature(header, body, "whsk_other", false), false, "a wrong secret fails");
assert.equal(await verifySignature(null, body, secret, false), false, "a missing header fails");
assert.equal(await verifySignature("", body, secret, false), false, "an empty header fails");
assert.equal(await verifySignature(header, body, secret, true), false, "a test signature on a live event fails");
assert.equal(await verifySignature(`t=${t},te=,li=${sign(t, body)}`, body, secret, true), true, "a genuine live signature passes");
assert.equal(await verifySignature(`te=${sign(t, body)}`, body, secret, false), false, "no timestamp fails");

const payment = (status, type) => ({ id: `pay_${status}`, attributes: { amount: 49900, status, source: { type } } });
assert.deepEqual(
  paidFromSession({ id: "cs_1", attributes: { payments: [payment("failed", "gcash"), payment("paid", "qrph")] } }),
  { paymentId: "pay_paid", amount: 49900, method: "qrph" },
  "the paid entry is picked"
);
assert.equal(paidFromSession({ attributes: { payments: [payment("failed", "gcash")] } }), null, "no paid entry → null");
assert.equal(paidFromSession({ attributes: {} }), null, "no payments → null");
assert.equal(paidFromSession({ attributes: { payments: [payment("paid", "card")] } }).method, null, "other methods → null");

const made = checkoutBody({
  amount: 499, planName: "Monthly", reference: "WW-ABCD1234",
  successUrl: "https://example.test/billing.html?payment=success&id=x", cancelUrl: "https://example.test/billing.html?payment=cancelled&id=x",
  metadata: { payment_id: "x", shop_id: "s", plan_id: "monthly" }
}).data.attributes;
assert.equal(made.line_items[0].amount, 49900, "centavos");
assert.equal(made.line_items[0].currency, "PHP");
assert.equal(made.line_items[0].quantity, 1);
assert.equal(made.line_items[0].name, "WashWiz Monthly plan");
assert.deepEqual(made.payment_method_types, ["gcash", "qrph"], "GCash and QR Ph only");
assert.equal(made.send_email_receipt, true);
assert.equal(made.reference_number, "WW-ABCD1234");
assert.equal(made.success_url, "https://example.test/billing.html?payment=success&id=x");
assert.equal(checkoutBody({ amount: 19.995, planName: "x", reference: "r", successUrl: "a", cancelUrl: "b", metadata: {} }).data.attributes.line_items[0].amount, 2000, "rounds to whole centavos");

// Every function that uses the helper must ship the same copy.
const shared = readFileSync(new URL("../../supabase/functions/_shared/paymongo.ts", import.meta.url), "utf8");
for (const fn of ["create-checkout", "paymongo-webhook"]) {
  const url = new URL(`../../supabase/functions/${fn}/paymongo.ts`, import.meta.url);
  let copy = null;
  try { copy = readFileSync(url, "utf8"); } catch { /* no copy: the function imports ../_shared */ }
  if (copy !== null) assert.equal(copy, shared, `${fn}/paymongo.ts matches _shared`);
}

console.log("PASS paymongo");
