// send-email: the approved, declined, thank-you, reminder and plan-ended emails, sent from the WashWiz Gmail account over SMTP 465.
// The recipient always comes from the database, never from the request.
// Callers: a signed-in WashWiz account, or WashWiz itself (paymongo-webhook, create-checkout, the hourly job)
// with the header x-washwiz-internal = public.internal_secret(). Deployed with verify_jwt off: the code checks the login.
// Secrets: GMAIL_USER, GMAIL_APP_PASSWORD (a Google app password). Optional: SITE_URL (where the site is hosted).
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";
import { render, type Template } from "./templates.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-dry-run, x-washwiz-internal",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const isUuid = (value: unknown) => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
const firstName = (name: string) => (name || "").trim().split(/\s+/)[0] || "there";
const peso = (value: number) => `₱${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const manilaTime = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Manila" }).format(new Date(iso));

// Where links in the email point: the SITE_URL secret, or else the folder of the page that asked.
function siteUrl(req: Request): string | undefined {
  const fixed = Deno.env.get("SITE_URL");
  if (fixed) return fixed.replace(/\/+$/, "");
  const referer = req.headers.get("referer");
  if (!referer) return undefined;
  try {
    const url = new URL(referer);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return undefined;
    return `${url.origin}${url.pathname.replace(/\/[^/]*$/, "")}`;
  } catch {
    return undefined;
  }
}

async function deliver(to: string, mail: { subject: string; html: string; text: string }) {
  const user = Deno.env.get("GMAIL_USER");
  const pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD are not set");
  const transport = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
  await transport.sendMail({ from: { name: "WashWiz", address: user }, to, subject: mail.subject, html: mail.html, text: mail.text });
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  // WashWiz's own server-to-server calls carry the internal secret instead of a login.
  const internalHeader = req.headers.get("x-washwiz-internal");
  const internal = internalHeader !== null;
  let caller: { role: string; status: string; shop_id: string | null } | null = null;
  if (internal) {
    const { data: secret } = await admin.rpc("internal_secret");
    if (!secret || !sameText(internalHeader ?? "", secret)) return reply(401, { error: "Sign in again." });
  } else {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return reply(401, { error: "Sign in again." });
    const { data: who, error: whoError } = await admin.auth.getUser(token);
    if (whoError || !who?.user) return reply(401, { error: "Sign in again." });
    const { data: row } = await admin.from("staff").select("role,status,shop_id").eq("user_id", who.user.id).maybeSingle();
    if (!row || row.status !== "active") return reply(403, { error: "This account can't send WashWiz emails." });
    caller = row;
  }
  const isAdmin = caller?.role === "admin";

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "Send a JSON body." }); }
  const template = body.template as Template;
  const site = siteUrl(req);

  // Hourly reminder and plan-ended emails, asked for by the database (send_plan_notices) with the internal secret.
  if (template === "notices") {
    if (!internal) return reply(403, { error: "Only WashWiz itself can send this email." });
    const { data: due, error: dueError } = await admin.rpc("due_plan_notices");
    if (dueError) return reply(500, { error: "Couldn't read who is due." });
    let sent = 0;
    let failed = 0;
    for (const row of due ?? []) {
      const notice = render(row.kind === "reminder" ? "reminder" : "plan_ended", {
        firstName: firstName(row.owner_name ?? ""), shopName: row.shop_name, planName: row.plan_name, planEndsAt: row.plan_ends_at, siteUrl: site,
      });
      try {
        await deliver(row.email, notice);
        await admin.rpc("mark_plan_notice", { p_shop: row.shop_id, p_kind: row.kind, p_ends_at: row.plan_ends_at });
        sent++;
      } catch (error) {
        failed++;   // not marked, so the next hourly run tries again
        console.error("notice failed:", row.kind, row.shop_id, error instanceof Error ? error.message : error);
      }
    }
    return reply(200, { ok: true, sent, failed });
  }

  let to: string | null = null;
  let mail: { subject: string; html: string; text: string };

  if (template === "approved" || template === "declined") {
    if (internal || !isAdmin) return reply(403, { error: "Only the WashWiz super admin can send this email." });
    if (!isUuid(body.application_id)) return reply(400, { error: "Pick an application." });
    const { data: app } = await admin.from("applications")
      .select("user_id,email,owner_name,shop_name,status,decline_reason").eq("id", body.application_id).maybeSingle();
    if (!app) return reply(400, { error: "Application not found." });
    if (app.status !== template) return reply(400, { error: `This application isn't ${template}.` });
    to = app.email;
    if (!to) {
      const { data: account } = await admin.auth.admin.getUserById(app.user_id);
      to = account?.user?.email ?? null;
    }
    mail = render(template, { firstName: firstName(app.owner_name), shopName: app.shop_name, reason: app.decline_reason ?? "", siteUrl: site });
  } else if (template === "thank_you") {
    const shopId = typeof body.shop_id === "string" ? body.shop_id : "";
    if (!shopId) return reply(400, { error: "Pick a shop." });
    if (!internal && !isAdmin && !(caller?.role === "owner" && caller?.shop_id === shopId)) {
      return reply(403, { error: "Only this shop's owner can send this email." });
    }
    const { data: shop } = await admin.from("shops").select("id,name,plan_id,plan_ends_at").eq("id", shopId).maybeSingle();
    if (!shop) return reply(400, { error: "Shop not found." });
    if (!shop.plan_ends_at || new Date(shop.plan_ends_at) <= new Date()) return reply(400, { error: "This shop's plan isn't active." });
    const { data: ownerRow } = await admin.from("staff").select("email,name")
      .eq("shop_id", shopId).eq("role", "owner").order("created_at").limit(1).maybeSingle();
    to = ownerRow?.email ?? null;
    // After a payment, Plan and Amount come from what was actually paid, not today's price.
    let planId: string | null = shop.plan_id;
    let paidAmount: number | null = null;
    if (body.payment_id !== undefined) {
      if (!isUuid(body.payment_id)) return reply(400, { error: "Pick a payment." });
      const { data: payment } = await admin.from("payments").select("shop_id,plan_id,amount,status").eq("id", body.payment_id).maybeSingle();
      if (!payment || payment.shop_id !== shopId || payment.status !== "paid") return reply(400, { error: "This payment isn't paid." });
      planId = payment.plan_id;
      paidAmount = Number(payment.amount);
    }
    const { data: plan } = planId
      ? await admin.from("plans").select("name,price").eq("id", planId).maybeSingle()
      : { data: null };
    const amount = paidAmount ?? (plan && plan.price !== null ? Number(plan.price) : null);
    mail = render("thank_you", {
      firstName: firstName(ownerRow?.name ?? ""),
      shopName: shop.name,
      planName: plan?.name,
      amount: amount !== null ? peso(amount) : undefined,
      activeUntil: manilaTime(shop.plan_ends_at),
      siteUrl: site,
    });
  } else {
    return reply(400, { error: "Unknown email template." });
  }

  if (!to) return reply(400, { error: "There's no email address on file for this account." });

  if (isAdmin && req.headers.get("x-dry-run") === "1") {
    return reply(200, { ok: true, dry_run: true, to, subject: mail.subject, text: mail.text });
  }

  try {
    await deliver(to, mail);
  } catch (error) {
    console.error("send-email failed:", template, error instanceof Error ? error.message : error);
    return reply(502, { error: "Email could not be sent" });
  }
  return reply(200, { ok: true });
});
