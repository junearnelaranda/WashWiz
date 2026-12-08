// Checks the deployed manage-staff function end to end with throwaway @washwiz.test accounts.
// Before: run supabase/tests/fixtures/test_owner_setup.sql. After: run test_owner_cleanup.sql.
// Run: node tests/functions/manage-staff.check.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dbFile = fs.readFileSync(path.join(__dirname, "../../js/washwiz-db.js"), "utf8");
const URL_BASE = dbFile.match(/SUPABASE_URL = "([^"]+)"/)[1];
const ANON = dbFile.match(/SUPABASE_KEY = "([^"]+)"/)[1];
const PASSWORD = "CheckOwner#2026";
const DUPLICATE = "This email already has a WashWiz account. Use a different email.";

async function signIn(email, password) {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password })
  });
  const body = await res.json();
  return res.ok ? body : null;
}

async function call(token, body) {
  const headers = { apikey: ANON, "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${URL_BASE}/functions/v1/manage-staff`, { method: "POST", headers, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

(async () => {
  const owner = await signIn("owner.check@washwiz.test", PASSWORD);
  assert(owner, "owner can sign in (run test_owner_setup.sql first)");
  const other = await signIn("other.check@washwiz.test", PASSWORD);
  assert(other, "other owner can sign in");
  const token = owner.access_token;

  let r = await call(token, { action: "add", name: "Ana Cruz", email: "ana.check@washwiz.test", password: "Counter#2026" });
  assert.equal(r.status, 200, `add Ana: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.staff.status, "active");
  assert.equal(r.body.staff.name, "Ana Cruz");
  const anaId = r.body.staff.user_id;
  assert(await signIn("ana.check@washwiz.test", "Counter#2026"), "Ana can sign in with the starting password");

  r = await call(token, { action: "add", name: "Short Pass", email: "short.check@washwiz.test", password: "short" });
  assert.equal(r.status, 400, "short password refused");

  r = await call(token, { action: "add", name: "Me Again", email: "owner.check@washwiz.test", password: "Counter#2026" });
  assert.equal(r.status, 409, "own email refused");
  assert.equal(r.body.error, DUPLICATE);

  r = await call(token, { action: "add", name: "Other Owner", email: "OTHER.check@washwiz.test", password: "Counter#2026" });
  assert.equal(r.status, 409, "another shop's owner email refused (case-insensitive)");
  assert.equal(r.body.error, DUPLICATE);

  r = await call(token, { action: "set_status", user_id: anaId, status: "disabled" });
  assert.equal(r.status, 200, "turn Ana off");

  r = await call(token, { action: "set_status", user_id: other.user.id, status: "disabled" });
  assert.equal(r.status, 403, "cannot turn off another shop's owner");

  r = await call(token, { action: "remove", user_id: owner.user.id });
  assert.equal(r.status, 403, "cannot remove yourself");

  for (let i = 1; i <= 19; i++) {
    const n = String(i).padStart(2, "0");
    r = await call(token, { action: "add", name: `Staff ${n}`, email: `s${n}.check@washwiz.test`, password: "Counter#2026" });
    assert.equal(r.status, 200, `add staff ${n}: ${JSON.stringify(r.body)}`);
  }
  r = await call(token, { action: "add", name: "Staff 21", email: "s21.check@washwiz.test", password: "Counter#2026" });
  assert.equal(r.status, 400, "21st staff refused");
  assert.equal(r.body.error, "A shop can have up to 20 staff accounts.");

  r = await call(token, { action: "remove", user_id: anaId });
  assert.equal(r.status, 200, "remove Ana");
  assert.equal(await signIn("ana.check@washwiz.test", "Counter#2026"), null, "Ana can no longer sign in");

  r = await call(null, { action: "add", name: "No Token", email: "nt.check@washwiz.test", password: "Counter#2026" });
  assert.equal(r.status, 401, "no token refused");

  console.log("PASS manage-staff");
})().catch(error => { console.error("FAIL manage-staff:", error.message); process.exit(1); });
