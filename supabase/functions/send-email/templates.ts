// WashWiz emails: approved, declined, thank_you, reminder, plan_ended. Subjects and headlines are fixed by the design doc.
// The look follows the Billing mockup: blue gradient header with the logo, one rounded white card.

export type Template = "approved" | "declined" | "thank_you" | "reminder" | "plan_ended";

export interface EmailData {
  firstName: string;
  shopName: string;
  reason?: string;
  planName?: string;
  amount?: string;
  activeUntil?: string;
  planEndsAt?: string;
  siteUrl?: string;
}

// Dates in emails are Manila time: "December 11" in subjects, "December 11, 2026 at 12:00 PM" in the text.
const manilaDay = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "Asia/Manila" }).format(new Date(iso));
const manilaDateTime = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Manila" }).format(new Date(iso));

const esc = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));

function layout(siteUrl: string | undefined, headline: string, bodyHtml: string, button?: { label: string; href: string }) {
  const logo = siteUrl
    ? `<img src="${esc(siteUrl)}/logo.png" width="42" height="42" alt="" style="width:42px;height:42px;background:#fff;border-radius:50%;padding:3px;vertical-align:middle;margin-right:10px">`
    : "";
  const cta = button
    ? `<p style="margin:22px 0"><a href="${esc(button.href)}" style="display:inline-block;background:#2563EB;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:12px">${esc(button.label)}</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;padding:28px 16px;background:#eef4fb;font-family:Inter,Arial,sans-serif;color:#10284D">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 10px 30px rgba(16,40,77,.12)">
<tr><td style="background:linear-gradient(135deg,#2563EB,#1499E8);background-color:#2563EB;color:#fff;padding:22px;font-family:'Hanken Grotesk',Arial,sans-serif;font-weight:800;font-size:20px">${logo}WashWiz</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.55">
<h2 style="font-family:'Hanken Grotesk',Arial,sans-serif;font-size:22px;margin:0 0 10px">${esc(headline)}</h2>
${bodyHtml}${cta}
<p style="font-size:12px;color:#5b6b82;margin-top:18px">Questions? Reply to this email or message us from Live Support once your plan is active.</p>
</td></tr></table></td></tr></table></body></html>`;
}

export function render(template: Template, data: EmailData): { subject: string; html: string; text: string } {
  const shop = data.shopName;
  const signIn = data.siteUrl ? { label: "Sign in to WashWiz", href: `${data.siteUrl}/staff-login.html` } : undefined;

  if (template === "approved") {
    const headline = `You're approved, ${data.firstName}! 🎉`;
    const p1 = `Good news: ${shop} has been approved to run on WashWiz.`;
    const p2 = "Your next step: sign in and open Billing to choose your plan. You can start with a free day.";
    return {
      subject: "You're approved! Welcome to WashWiz",
      html: layout(data.siteUrl, headline,
        `<p>Good news: <strong>${esc(shop)}</strong> has been approved to run on WashWiz.</p><p>Your next step: sign in and open <strong>Billing</strong> to choose your plan. You can start with a free day.</p>`,
        signIn),
      text: [headline, "", p1, p2, signIn ? `\nSign in: ${signIn.href}` : ""].join("\n"),
    };
  }

  if (template === "declined") {
    const headline = `About your application, ${data.firstName}`;
    const reason = data.reason ?? "";
    const p1 = `Thank you for applying to run ${shop} on WashWiz. We can't approve it yet, for this reason:`;
    const p2 = "You can fix this and send your application again from Billing.";
    return {
      subject: "About your WashWiz application",
      html: layout(data.siteUrl, headline,
        `<p>Thank you for applying to run <strong>${esc(shop)}</strong> on WashWiz. We can't approve it yet, for this reason:</p>` +
        `<blockquote style="margin:14px 0;padding:12px 14px;border-left:4px solid #A4540B;background:#fff8ef;border-radius:8px">${esc(reason)}</blockquote>` +
        `<p>You can fix this and send your application again from <strong>Billing</strong>.</p>`,
        signIn),
      text: [headline, "", p1, "", `"${reason}"`, "", p2, signIn ? `\nSign in: ${signIn.href}` : ""].join("\n"),
    };
  }

  const billing = data.siteUrl ? { label: "Open Billing", href: `${data.siteUrl}/billing.html` } : undefined;
  const billingLine = billing ? `\nBilling: ${billing.href}` : "";

  if (template === "reminder") {
    const when = manilaDateTime(data.planEndsAt ?? "");
    const headline = `Your plan ends on ${manilaDay(data.planEndsAt ?? "")}`;
    const p1 = `Your ${data.planName ?? "WashWiz"} plan for ${shop} ends on ${when}.`;
    const p2 = "Renew on Billing before then to keep taking bookings. Renewing adds the new period after your current end date, so you don't lose any days.";
    return {
      subject: `Your WashWiz plan ends on ${manilaDay(data.planEndsAt ?? "")}`,
      html: layout(data.siteUrl, headline, `<p>Hi ${esc(data.firstName)},</p><p>${esc(p1)}</p><p>${esc(p2)}</p>`, billing),
      text: [headline, "", `Hi ${data.firstName},`, "", p1, p2, billingLine].join("\n"),
    };
  }

  if (template === "plan_ended") {
    const headline = "Your plan has ended";
    const p1 = `${shop} is now hidden from customers and can't take new bookings.`;
    const p2 = "Your data is safe. Nothing was deleted.";
    const p3 = "Renew on Billing to reopen your shop.";
    return {
      subject: "Your WashWiz plan has ended",
      html: layout(data.siteUrl, headline, `<p>Hi ${esc(data.firstName)},</p><p>${esc(p1)}</p><p>${esc(p2)}</p><p><strong>${esc(p3)}</strong></p>`, billing),
      text: [headline, "", `Hi ${data.firstName},`, "", p1, p2, p3, billingLine].join("\n"),
    };
  }

  const headline = "Thank you for trusting WashWiz!";
  const rows: [string, string | undefined][] = [["Plan", data.planName], ["Amount", data.amount], ["Active until", data.activeUntil]];
  const shown = rows.filter((row): row is [string, string] => Boolean(row[1]));
  const receipt = shown.map(([label, value]) =>
    `<tr><td style="padding:3px 0;color:#5b6b82">${esc(label)}</td><td align="right" style="padding:3px 0"><strong>${esc(value)}</strong></td></tr>`).join("");
  const next = "Next: add your machines, set your services and prices, add your staff, then open your shop to customers.";
  const dashboard = data.siteUrl ? { label: "Open my dashboard", href: `${data.siteUrl}/staff-login.html` } : undefined;
  return {
    subject: "Thank you for trusting WashWiz",
    html: layout(data.siteUrl, headline,
      `<p>Your plan is active and <strong>${esc(shop)}</strong> is ready to set up. Good luck with your business!</p>` +
      `<table role="presentation" width="100%" style="border-radius:12px;background:#f7fcff;border:1px solid #e1ecf8;padding:14px;margin:14px 0;font-size:13px">${receipt}</table>` +
      `<p><strong>Next:</strong> add your machines, set your services and prices, add your staff, then open your shop to customers.</p>`,
      dashboard),
    text: [headline, "", `Your plan is active and ${shop} is ready to set up. Good luck with your business!`, "",
      ...shown.map(([label, value]) => `${label}: ${value}`), "", next, dashboard ? `\nDashboard: ${dashboard.href}` : ""].join("\n"),
  };
}
