// Test helper: runs WashWiz pages in Edge against fake Supabase data, so UI checks never touch the real database.
// Usage: const { launch, fakeSupabase } = require("./fake-supabase.cjs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const PROJECT = "wvvmdyyklxzpiealkdco";
const BASE = `https://${PROJECT}.supabase.co`;
const ROOT = path.resolve(__dirname, "../..");

async function launch() {
  const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  return { browser, context };
}

const pageUrl = file => pathToFileURL(path.join(ROOT, file)).href;

function applyFilters(rows, params) {
  let out = rows;
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(key)) continue;
    const eq = /^eq\.(.*)$/.exec(value);
    if (eq) { out = out.filter(row => String(row[key]) === decodeURIComponent(eq[1])); continue; }
    const inList = /^in\.\((.*)\)$/.exec(value);
    if (inList) {
      const allowed = inList[1].split(",").map(item => decodeURIComponent(item.replace(/^"|"$/g, "")));
      out = out.filter(row => allowed.includes(String(row[key])));
    }
  }
  return out;
}

/**
 * Fakes the Supabase API for one page.
 * data: { user, staff: [], shops: [], machines: [], bookings: [], threads: [], messages: [], shopMessages: [], plans: [], applications: [] }
 * handlers: { "rpc/name": (body) => ({ status, body }), "functions/name": (body) => ({ status, body }), "auth/token": (body) => ({ status, body }) }
 * Storage: uploads are recorded as { method, path: "storage/upload/<bucket>/<path>", contentType }; signed links as "storage/sign/<bucket>/<path>".
 * Returns { calls }: every write, RPC, function and auth call as { method, path, body } (auth calls also carry the query).
 */
async function fakeSupabase(page, data, handlers = {}) {
  const calls = [];
  const tables = {
    staff: data.staff || [], shops: data.shops || [], machines: data.machines || [], bookings: data.bookings || [],
    support_threads: data.threads || [], support_messages: data.messages || [], shop_messages: data.shopMessages || [],
    plans: data.plans || [], applications: data.applications || [], payments: data.payments || [],
    payment_settings: data.paymentSettings || []
  };
  const files = new Map(); // storage: "bucket/path" -> uploaded bytes
  const user = data.user;
  const session = {
    access_token: "fake-token", refresh_token: "fake-refresh", token_type: "bearer", expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, user
  };
  // Shop pages and admin pages keep separate logins; data.adminUser (default: data.user) is the admin pages' login.
  const adminUser = "adminUser" in data ? data.adminUser : user;
  const adminSession = adminUser ? { ...session, access_token: "fake-admin-token", refresh_token: "fake-admin-refresh", user: adminUser } : null;
  await page.addInitScript(logins => { for (const [key, value] of logins) if (value) localStorage.setItem(key, value); },
    [[`sb-${PROJECT}-auth-token`, user ? JSON.stringify(session) : null], [`sb-${PROJECT}-admin-auth-token`, adminSession ? JSON.stringify(adminSession) : null]]);

  if (page.routeWebSocket) await page.routeWebSocket(/realtime/, ws => { ws.onMessage(() => {}); });

  await page.route(`${BASE}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const rel = url.pathname.replace(/^\/(rest|auth|functions)\/v1\//, (_, kind) => `${kind}/`);
    let body = null;
    try { body = request.postDataJSON(); } catch { body = request.postData(); }
    const json = (status, payload, headers = {}) => route.fulfill({
      status, contentType: "application/json", headers: { "access-control-allow-origin": "*", ...headers },
      body: payload === undefined ? "" : JSON.stringify(payload)
    });

    const storage = /^\/storage\/v1\/object\/(.+)$/.exec(url.pathname);
    if (storage && method !== "OPTIONS") {
      const rest = decodeURIComponent(storage[1]);
      const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      if (method === "GET" || method === "HEAD") {
        const key = rest.replace(/^(public|sign|authenticated)\//, "");
        return route.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: files.get(key) || tinyPng });
      }
      if (rest.startsWith("sign/")) {
        const key = rest.slice("sign/".length);
        calls.push({ method, path: `storage/sign/${key}`, body });
        return json(200, { signedURL: `/object/sign/${key}?token=fake` });
      }
      calls.push({ method, path: `storage/upload/${rest}`, contentType: request.headers()["content-type"] || "" });
      files.set(rest, request.postDataBuffer() || Buffer.alloc(0));
      return json(200, { Key: rest, Id: "file-1" });
    }

    if (method === "OPTIONS") return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });

    if (rel.startsWith("auth/")) {
      if (rel !== "auth/user" || method !== "GET") calls.push({ method, path: rel, body, query: url.search });
      if (handlers[rel]) { const result = handlers[rel](body); return json(result.status, result.body); }
      if (rel === "auth/user") return user ? json(200, user) : json(401, { message: "not signed in" });
      if (rel.startsWith("auth/logout")) return json(204);
      return json(200, session);
    }

    if (rel.startsWith("functions/")) {
      const name = rel.slice("functions/".length);
      calls.push({ method, path: rel, body });
      const handler = handlers[`functions/${name}`];
      const result = handler ? handler(body) : { status: 200, body: { ok: true } };
      return json(result.status, result.body);
    }

    const rpc = /^rest\/rpc\/(.+)$/.exec(rel);
    if (rpc) {
      calls.push({ method, path: `rpc/${rpc[1]}`, body });
      const handler = handlers[`rpc/${rpc[1]}`];
      const result = handler ? handler(body) : { status: 200, body: null };
      return json(result.status, result.body);
    }

    const table = /^rest\/([a-z_]+)$/.exec(rel)?.[1];
    if (!table) return json(404, { message: "unknown path" });
    if (method === "GET" || method === "HEAD") {
      const rows = applyFilters(tables[table] || [], url.searchParams);
      const wantsObject = (request.headers().accept || "").includes("vnd.pgrst.object");
      if (wantsObject) {
        return rows.length === 1 ? json(200, rows[0])
          : json(406, { code: "PGRST116", details: `The result contains ${rows.length} rows`, message: "JSON object requested, multiple (or no) rows returned" });
      }
      return json(200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
    }
    calls.push({ method, path: table, body, query: url.search });
    return json(method === "POST" ? 201 : 204, method === "POST" ? [] : undefined);
  });

  return { calls };
}

async function ready(page) {
  await page.waitForFunction(() => {
    const app = document.getElementById("app");
    const auth = document.getElementById("auth");
    return (app && !app.classList.contains("hidden")) || (auth && !auth.classList.contains("hidden") && document.getElementById("authMessage")?.textContent);
  }, null, { timeout: 15000 });
}

module.exports = { launch, fakeSupabase, pageUrl, ready, ROOT };
