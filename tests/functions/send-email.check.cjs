// Checks the deployed send-email function: who may send which email, and the exact subjects (dry run, nothing is sent).
// Before: run supabase/tests/fixtures/test_owner_setup.sql. After: run test_owner_cleanup.sql.
// Run: node tests/functions/send-email.check.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dbFile = fs.readFileSync(path.join(__dirname, "../../js/washwiz-db.js"), "utf8");
const URL_BASE = dbFile.match(/SUPABASE_URL = "([^"]+)"/)[1];
const ANON = dbFile.match(/SUPABASE_KEY = "([^"]+)"/)[1];
const PASSWORD = "CheckOwner#2026";

async function signIn(email) {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD })
  });
  const body = await res.json();
  assert(res.ok, `${email} can sign in (run test_owner_setup.sql first)`);
  return body.access_token;
}

async function rest(token, pathAndQuery) {
  const res = await fetch(`${URL_BASE}/rest/v1/${pathAndQuery}`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  return res.json();
}

async function send(token, body, dryRun = true) {
  const headers = { apikey: ANON, "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (dryRun) headers["x-dry-run"] = "1";
  const res = await fetch(`${URL_BASE}/functions/v1/send-email`, { method: "POST", headers, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

(async () => {
  const owner = await signIn("owner.check@washwiz.test");
  const other = await signIn("other.check@washwiz.test");
  const admin = await signIn("admin.check@washwiz.test");

  const apps = await rest(admin, "applications?select=id,user_id,status&user_id=in.(c0000000-0000-4000-8000-000000000001,c0000000-0000-4000-8000-000000000002)");
  const approvedId = apps.find(a => a.status === "approved").id;
  const declinedId = apps.find(a => a.status === "declined").id;

  let r = await send(null, { template: "approved", application_id: approvedId });
  assert.equal(r.status, 401, "no token → 401");

  r = await send(owner, { template: "approved", application_id: approvedId });
  assert.equal(r.status, 403, `owner → approved gives 403: ${JSON.stringify(r.body)}`);

  r = await send(other, { template: "thank_you", shop_id: "check-shop" });
  assert.equal(r.status, 403, `owner of another shop → thank_you gives 403: ${JSON.stringify(r.body)}`);

  r = await send(admin, { template: "approved", application_id: approvedId, to: "attacker@example.com" });
  assert.equal(r.status, 200, `super admin → approved gives 200: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.to, "owner.check@washwiz.test", "recipient comes from the database, not the body");
  assert.equal(r.body.subject, "You're approved! Welcome to WashWiz");
  assert(r.body.text.includes("You're approved, Olive! 🎉"), "approved headline uses the first name");
  assert(r.body.text.includes("Check check-shop"), "approved names the shop");

  r = await send(admin, { template: "approved", application_id: declinedId });
  assert.equal(r.status, 400, "approved email for a declined application → 400");

  r = await send(admin, { template: "declined", application_id: declinedId });
  assert.equal(r.status, 200, `declined: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.to, "other.check@washwiz.test");
  assert.equal(r.body.subject, "About your WashWiz application");
  assert(r.body.text.includes("Please add your business permit number."), "declined email quotes the reason word for word");

  r = await send(admin, { template: "thank_you", shop_id: "check-shop" });
  assert.equal(r.status, 200, `thank_you: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.to, "owner.check@washwiz.test");
  assert.equal(r.body.subject, "Thank you for trusting WashWiz");
  assert(r.body.text.includes("Thank you for trusting WashWiz!"), "thank-you headline");
  assert(r.body.text.includes("Good luck with your business!"), "thank-you wishes good luck");
  assert(r.body.text.includes("Free day"), "thank-you names the plan");

  r = await send(admin, { template: "thank_you", shop_id: "check-shop-b" });
  assert.equal(r.status, 400, "thank_you for a shop with no active plan → 400");

  r = await send(admin, { template: "nope", shop_id: "check-shop" });
  assert.equal(r.status, 400, "unknown template → 400");

  // An owner may ask for their own shop's thank-you; it is refused here only because that shop has no plan.
  // (No real send in this check: it would go to a .test address and bounce.)
  r = await send(other, { template: "thank_you", shop_id: "check-shop-b" });
  assert.equal(r.status, 400, `own shop without a plan → 400: ${JSON.stringify(r.body)}`);
  assert(!("subject" in (r.body || {})), "an owner never gets a dry-run preview");

  // Hourly notices: only WashWiz itself may ask for them.
  r = await send(admin, { template: "notices" });
  assert.equal(r.status, 403, `signed-in admin → notices gives 403: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.error, "Only WashWiz itself can send this email.");

  // Reminder and plan-ended wording (rendered locally, nothing is sent).
  const { render } = await import("../../supabase/functions/send-email/templates.ts");
  const base = { firstName: "Paula", shopName: "Notice Paid", planName: "Monthly", planEndsAt: "2026-12-11T04:00:00Z", siteUrl: "https://washwiz.example" };
  const reminder = render("reminder", base);
  assert.equal(reminder.subject, "Your WashWiz plan ends on December 11");
  assert(reminder.text.includes("Your Monthly plan for Notice Paid ends on December 11, 2026 at 12:00 PM."), `reminder date in Manila time: ${reminder.text}`);
  assert(reminder.text.includes("Renewing adds the new period after your current end date, so you don't lose any days."));
  assert(reminder.text.includes("https://washwiz.example/billing.html"), "reminder links to Billing");
  const ended = render("plan_ended", base);
  assert.equal(ended.subject, "Your WashWiz plan has ended");
  assert(ended.text.includes("Notice Paid is now hidden from customers and can't take new bookings."));
  assert(ended.text.includes("Your data is safe. Nothing was deleted."));
  assert(ended.text.includes("Renew on Billing to reopen your shop."));
  assert(!render("plan_ended", { ...base, siteUrl: undefined }).html.includes("undefined"), "no broken link without a site address");

  console.log("PASS send-email");
})().catch(error => { console.error("FAIL send-email:", error.message); process.exit(1); });
