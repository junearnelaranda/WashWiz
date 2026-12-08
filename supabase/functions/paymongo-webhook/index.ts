// paymongo-webhook: PayMongo calls this with checkout_session.payment.paid. Only a correctly signed event counts.
// Register in PayMongo: URL <project>/functions/v1/paymongo-webhook, event checkout_session.payment.paid.
// Secrets: PAYMONGO_WEBHOOK_SECRET (the webhook's whsk_… key). Deployed with verify_jwt off: PayMongo sends no login.
import { createClient } from "npm:@supabase/supabase-js@2";
import { paidFromSession, verifySignature } from "../_shared/paymongo.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Answered with 200 so PayMongo stops retrying: retrying can't fix these.
const NOT_RETRYABLE = ["Unknown checkout session.", "Paid amount does not match.", "This payment can't be marked paid."];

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
  if (req.method !== "POST") return json(405, { error: "Use POST." });
  const secret = Deno.env.get("PAYMONGO_WEBHOOK_SECRET");
  if (!secret) return json(503, { error: "Webhook isn't set up yet." });

  const raw = await req.text();
  let event: any;
  try { event = JSON.parse(raw); } catch { return json(400, { error: "Bad JSON" }); }
  const attributes = event?.data?.attributes;
  const livemode = attributes?.livemode === true;
  if (!(await verifySignature(req.headers.get("paymongo-signature"), raw, secret, livemode))) {
    return json(401, { error: "Bad signature" });
  }

  if (attributes?.type !== "checkout_session.payment.paid") return json(200, { ignored: true });

  const session = attributes?.data;
  const paid = paidFromSession(session);
  if (!session?.id || !paid) {
    console.error("paid event without a paid payment:", event?.data?.id);
    return json(200, { ignored: "no paid payment in event" });
  }

  const { data: recorded, error } = await admin.rpc("record_payment_paid", {
    p_session: session.id,
    p_payment_id: paid.paymentId,
    p_amount_centavos: paid.amount,
    p_method: paid.method,
    p_livemode: livemode,
  });
  if (error) {
    if (NOT_RETRYABLE.includes(error.message)) {
      console.error("paid event refused:", event?.data?.id, session.id, error.message);
      return json(200, { ignored: error.message });
    }
    console.error("record_payment_paid failed:", error.message);
    return json(500, { error: "Try again" });
  }

  if (recorded?.first_paid) EdgeRuntime.waitUntil(sendThankYou(recorded.shop_id, recorded.payment_id));
  return json(200, { ok: true });
});
