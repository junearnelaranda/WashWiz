// create-checkout: the shop's owner starts a PayMongo Hosted Checkout (GCash, QR Ph) for Monthly or Yearly,
// or asks PayMongo again whether an earlier checkout was paid.
// POST {shop_id, plan_id, return_to}  → {checkout_url, payment_id}
// POST {payment_id}                   → {status}
// Secrets: PAYMONGO_SECRET_KEY. Optional: SITE_URL (where the site is hosted).
import { createClient } from "npm:@supabase/supabase-js@2";
import { checkoutBody, paidFromSession, PAYMONGO_API, paymongoAuth } from "../_shared/paymongo.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// The Billing page to come back to: SITE_URL if set, otherwise the page the owner paid from,
// accepted only when it is on the same origin that made the request.
function billingUrl(req: Request, returnTo: unknown): string | undefined {
  const fixed = Deno.env.get("SITE_URL");
  if (fixed) return `${fixed.replace(/\/+$/, "")}/billing.html`;
  if (typeof returnTo !== "string") return undefined;
  try {
    const url = new URL(returnTo);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) return undefined;
    if (url.origin !== req.headers.get("origin")) return undefined;
    if (!url.pathname.endsWith("/billing.html")) return undefined;
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

async function sendThankYou(shopId: string, paymentId: string) {
  const { data: secret } = await admin.rpc("internal_secret");
  if (!secret) return;
  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-washwiz-internal": secret },
    body: JSON.stringify({ template: "thank_you", shop_id: shopId, payment_id: paymentId }),
  });
  if (!res.ok) console.error("thank-you email failed:", res.status, await res.text());
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) return reply(401, { error: "Sign in again." });
  const { data: who, error: whoError } = await admin.auth.getUser(token);
  if (whoError || !who?.user) return reply(401, { error: "Sign in again." });

  const secretKey = Deno.env.get("PAYMONGO_SECRET_KEY");
  if (!secretKey) return reply(503, { error: "Payments aren't set up yet." });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "Send a JSON body." }); }

  // Everything the owner may do is decided by the database, under the owner's own login.
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  // ---------- check an earlier checkout ----------
  if (typeof body.payment_id === "string") {
    const { data: payment } = await asUser.from("payments")
      .select("id,shop_id,status,checkout_session_id").eq("id", body.payment_id).maybeSingle();
    if (!payment) return reply(404, { error: "Payment not found." });
    if (payment.status === "paid" || !payment.checkout_session_id || !["pending", "expired"].includes(payment.status)) {
      return reply(200, { status: payment.status });
    }
    const res = await fetch(`${PAYMONGO_API}/checkout_sessions/${encodeURIComponent(payment.checkout_session_id)}`, {
      headers: { Authorization: paymongoAuth(secretKey), Accept: "application/json" },
    });
    if (!res.ok) {
      console.error("PayMongo session lookup failed:", res.status, await res.text());
      return reply(502, { error: "Couldn't reach PayMongo. Try again in a minute." });
    }
    const session = (await res.json()).data;
    const paid = paidFromSession(session);
    if (!paid) return reply(200, { status: payment.status });
    const { data: recorded, error } = await admin.rpc("record_payment_paid", {
      p_session: payment.checkout_session_id,
      p_payment_id: paid.paymentId,
      p_amount_centavos: paid.amount,
      p_method: paid.method,
      p_livemode: Boolean(session?.attributes?.livemode),
    });
    if (error) {
      console.error("record_payment_paid failed:", error.message);
      return reply(409, { error: "PayMongo shows a payment we couldn't match. Contact WashWiz support." });
    }
    if (recorded?.first_paid) EdgeRuntime.waitUntil(sendThankYou(recorded.shop_id, recorded.payment_id));
    return reply(200, { status: "paid", plan_ends_at: recorded?.plan_ends_at });
  }

  // ---------- start a checkout ----------
  const shopId = typeof body.shop_id === "string" ? body.shop_id : "";
  const planId = typeof body.plan_id === "string" ? body.plan_id : "";
  const { data: started, error: startError } = await asUser.rpc("begin_plan_payment", { p_shop: shopId, p_plan: planId });
  if (startError || !started) return reply(400, { error: startError?.message || "Couldn't start the payment." });

  const page = billingUrl(req, body.return_to);
  if (!page) {
    await admin.rpc("fail_payment", { p_payment: started.payment_id });
    return reply(400, { error: "Open WashWiz from its web address to pay." });
  }
  const back = (state: string) => `${page}?payment=${state}&id=${started.payment_id}`;

  const res = await fetch(`${PAYMONGO_API}/checkout_sessions`, {
    method: "POST",
    headers: { Authorization: paymongoAuth(secretKey), "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(checkoutBody({
      amount: Number(started.amount),
      planName: started.plan_name,
      reference: started.reference,
      successUrl: back("success"),
      cancelUrl: back("cancelled"),
      metadata: { payment_id: String(started.payment_id), shop_id: shopId, plan_id: planId },
    })),
  });
  const created = await res.json().catch(() => null);
  const sessionId = created?.data?.id;
  const checkoutUrl = created?.data?.attributes?.checkout_url;
  if (!res.ok || !sessionId || !checkoutUrl) {
    console.error("PayMongo checkout failed:", res.status, JSON.stringify(created));
    await admin.rpc("fail_payment", { p_payment: started.payment_id });
    return reply(502, { error: "PayMongo couldn't start the payment. Try again in a minute." });
  }
  const { error: attachError } = await admin.rpc("attach_checkout", { p_payment: started.payment_id, p_session: sessionId });
  if (attachError) {
    console.error("attach_checkout failed:", attachError.message);
    return reply(500, { error: "Couldn't start the payment. Try again in a minute." });
  }
  return reply(200, { checkout_url: checkoutUrl, payment_id: started.payment_id });
});
