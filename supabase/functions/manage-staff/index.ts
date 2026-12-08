// manage-staff: a shop owner adds, turns off/on, and removes their shop's staff accounts.
// Creating logins for other people needs the service role, which never leaves this function.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_STAFF = 20;
const DUPLICATE = "This email already has a WashWiz account. Use a different email.";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const isUuid = (value: unknown) => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return reply(401, { error: "Sign in again." });
  const { data: who, error: whoError } = await admin.auth.getUser(token);
  if (whoError || !who?.user) return reply(401, { error: "Sign in again." });

  const { data: caller } = await admin.from("staff").select("role,status,shop_id").eq("user_id", who.user.id).maybeSingle();
  if (!caller || caller.role !== "owner" || caller.status !== "active" || !caller.shop_id) {
    return reply(403, { error: "Only the shop owner can manage staff." });
  }
  const shopId = caller.shop_id as string;

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "Send a JSON body." }); }

  if (body.action === "add") {
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (name.length < 1 || name.length > 80) return reply(400, { error: "Enter the staff member's name." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: "Enter a valid email address." });
    if (password.length < 8) return reply(400, { error: "Use at least 8 characters for the starting password." });

    const { count } = await admin.from("staff").select("user_id", { count: "exact", head: true }).eq("shop_id", shopId).eq("role", "staff");
    if ((count ?? 0) >= MAX_STAFF) return reply(400, { error: `A shop can have up to ${MAX_STAFF} staff accounts.` });

    const { data: existing } = await admin.from("staff").select("user_id").ilike("email", email.replace(/[%_\\]/g, "\\$&")).limit(1);
    if (existing && existing.length) return reply(409, { error: DUPLICATE });

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { name },
    });
    if (createError || !created?.user) {
      const text = (createError?.message || "").toLowerCase();
      if (text.includes("already") || text.includes("registered") || text.includes("exists")) return reply(409, { error: DUPLICATE });
      return reply(400, { error: createError?.message || "Could not create the account." });
    }

    const row = { user_id: created.user.id, email, name, role: "staff", status: "active", shop_id: shopId };
    const { data: saved, error: saveError } = await admin.from("staff")
      .upsert(row, { onConflict: "user_id" })
      .select("user_id,name,email,status,created_at").single();
    if (saveError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return reply(400, { error: "Could not save the staff account. Please try again." });
    }
    return reply(200, { ok: true, staff: saved });
  }

  if (body.action === "set_status" || body.action === "remove") {
    if (!isUuid(body.user_id)) return reply(400, { error: "Pick a staff member." });
    const { data: target } = await admin.from("staff").select("role,shop_id").eq("user_id", body.user_id).maybeSingle();
    if (!target || target.role !== "staff" || target.shop_id !== shopId) {
      return reply(403, { error: "You can only manage staff of your own shop." });
    }
    if (body.action === "set_status") {
      if (body.status !== "active" && body.status !== "disabled") return reply(400, { error: "Status must be active or disabled." });
      const { error } = await admin.from("staff").update({ status: body.status }).eq("user_id", body.user_id);
      if (error) return reply(400, { error: "Could not change the status. Please try again." });
      return reply(200, { ok: true });
    }
    const { error } = await admin.auth.admin.deleteUser(body.user_id as string);
    if (error) return reply(400, { error: "Could not remove the staff member. Please try again." });
    return reply(200, { ok: true });
  }

  return reply(400, { error: "Unknown action." });
});
