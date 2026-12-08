// PayMongo helpers for create-checkout and paymongo-webhook.
// WebCrypto only (no Deno or npm imports), so the Node checks can import this file directly.

const encoder = new TextEncoder();

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
}

// Paymongo-Signature: t=<timestamp>,te=<test signature>,li=<live signature>
// The signature is HMAC-SHA256 of "<t>.<raw body>" with the webhook's secret key.
export async function verifySignature(header: string | null, rawBody: string, secret: string, livemode: boolean): Promise<boolean> {
  if (!header || !secret) return false;
  const parts: Record<string, string> = {};
  for (const piece of header.split(",")) {
    const at = piece.indexOf("=");
    if (at > 0) parts[piece.slice(0, at).trim()] = piece.slice(at + 1).trim();
  }
  const expected = livemode ? parts.li : parts.te;
  if (!parts.t || !expected) return false;
  return sameText(await hmacHex(secret, `${parts.t}.${rawBody}`), expected.toLowerCase());
}

export type PaidPayment = { paymentId: string; amount: number; method: string | null };

// The paid payment inside a checkout session (webhook event data or GET /v1/checkout_sessions/{id}).
export function paidFromSession(session: any): PaidPayment | null {
  const payments = session?.attributes?.payments;
  if (!Array.isArray(payments)) return null;
  const paid = payments.find((payment: any) => payment?.attributes?.status === "paid");
  if (!paid) return null;
  const type = paid.attributes?.source?.type;
  return {
    paymentId: String(paid.id),
    amount: Number(paid.attributes.amount),
    method: type === "gcash" || type === "qrph" ? type : null,
  };
}

export type CheckoutInput = {
  amount: number;
  planName: string;
  reference: string;
  successUrl: string;
  cancelUrl: string;
  metadata: Record<string, string>;
};

// Body for POST /v1/checkout_sessions: one line item, GCash and QR Ph only.
export function checkoutBody(p: CheckoutInput) {
  const description = `WashWiz ${p.planName} plan`;
  return {
    data: {
      attributes: {
        line_items: [{ amount: Math.round(Number((p.amount * 100).toFixed(2))), currency: "PHP", name: description, quantity: 1 }],
        payment_method_types: ["gcash", "qrph"],
        success_url: p.successUrl,
        cancel_url: p.cancelUrl,
        description,
        reference_number: p.reference,
        metadata: p.metadata,
        send_email_receipt: true,
        show_description: true,
        show_line_items: true,
      },
    },
  };
}

export const PAYMONGO_API = "https://api.paymongo.com/v1";
export const paymongoAuth = (secretKey: string) => `Basic ${btoa(`${secretKey}:`)}`;
