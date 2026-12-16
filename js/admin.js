"use strict";

// WashWiz super admin site: applications, every shop, machine, booking, account and chat, updating live.
(() => {
  const db = window.WashWizDB;
  const esc = db.escape;
  const $ = id => document.getElementById(id);
  const peso = value => `PHP ${Number(value || 0).toLocaleString("en-PH")}`;
  const money = value => `₱${Number(value || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const PAY_WORDS = { pending: "Waiting for PayMongo", submitted: "Waiting for you", paid: "Paid", rejected: "Rejected", failed: "Didn't start", expired: "Not completed", refunded: "Refunded" };
  const PAY_TONE = { pending: "warn", submitted: "warn", paid: "ok", rejected: "bad", failed: "bad" };
  const METHOD_WORDS = { gcash: "GCash", qrph: "QR Ph", gcash_qr: "GCash QR" };
  const PRICE_RANGE = "Enter a price from ₱20 to ₱100,000.";
  const PLAN_LENGTH = { free_day: "24 hours", monthly: "1 month", yearly: "1 year" };
  const manilaMonth = iso => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit" });
  const todayISO = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

  const D = { shops: [], machines: [], bookings: [], staff: [], shopMessages: [], applications: [], plans: [], payments: [], paymentSettings: null };
  let gcashDraft = null; // { blob, url }: a clean QR read from the picture the admin chose, not saved yet
  const ui = { view: "overview", shop: "all", status: "all", search: "", chatShop: null, openShop: null, appTab: "submitted", appId: null, payFilter: "all" };
  let me = null;
  let reviewing = false;
  const APPROVED_MAIL_FAILED = "Approved, but the email couldn't be sent. You can resend it from the application.";
  const DECLINED_MAIL_FAILED = "Declined, but the email couldn't be sent. You can resend it from the application.";

  function toast(text, bad = false) {
    const node = $("adminToast");
    node.textContent = text;
    node.className = `admin-toast show${bad ? " bad" : ""}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { node.className = "admin-toast"; }, 3000);
  }
  const fail = error => { toast(db.errorText(error), true); return false; };
  const shopName = id => D.shops.find(shop => shop.id === id)?.name || id || "No shop";
  const statusPill = status => {
    const kind = ["Active", "active", "available", "Completed", "Paid", "Ready for Pickup", "resolved"].includes(status) ? "ok"
      : ["Paused", "pending", "occupied", "Requested", "In Cycle", "Drying", "Processing"].includes(status) ? "warn"
      : ["disabled", "maintenance", "Cancelled", "Declined"].includes(status) ? "bad" : "";
    return `<span class="pill ${kind}">${esc(status)}</span>`;
  };

  // ---------- data ----------
  async function load() {
    const [shops, machines, bookings, staff, shopMessages, applications, plans, payments, paymentSettings] = await Promise.all([
      db.client.from("shops").select("*").order("sort_order"),
      db.client.from("machines").select("*").order("sort_order"),
      db.client.from("bookings").select("*").order("created_at", { ascending: false }).limit(1000),
      db.client.from("staff").select("*").order("created_at", { ascending: false }),
      db.client.from("shop_messages").select("*").order("id"),
      db.client.from("applications").select("*").order("created_at", { ascending: false }),
      db.client.from("plans").select("*").order("sort_order"),
      db.client.from("payments").select("*").order("created_at", { ascending: false }).limit(1000),
      db.client.from("payment_settings").select("*").eq("id", 1).maybeSingle()
    ]);
    const error = shops.error || machines.error || bookings.error || staff.error || shopMessages.error || applications.error || plans.error || payments.error;
    if (error) return fail(error);
    Object.assign(D, { shops: shops.data, machines: machines.data, bookings: bookings.data, staff: staff.data, shopMessages: shopMessages.data,
      applications: applications.data, plans: plans.data, payments: payments.data, paymentSettings: paymentSettings.data || null });
    render();
    return true;
  }

  // Don't redraw under someone's fingers: wait until they leave the field.
  let pending = false;
  function render() {
    const active = document.activeElement;
    if (active && $("adminView").contains(active) && /INPUT|TEXTAREA/.test(active.tagName)) { pending = true; return; }
    pending = false;
    const open = new Set(D.shopMessages.filter(m => m.sender === "Facility" && !m.read_by_admin).map(m => m.shop_id)).size;
    $("adminChatBadge").textContent = open;
    $("adminChatBadge").classList.toggle("hidden", !open);
    const waiting = D.applications.filter(app => app.status === "submitted").length;
    $("adminAppBadge").textContent = waiting;
    $("adminAppBadge").classList.toggle("hidden", !waiting);
    const payWaiting = D.payments.filter(payment => payment.status === "submitted").length;
    $("adminPayBadge").textContent = payWaiting;
    $("adminPayBadge").classList.toggle("hidden", !payWaiting);
    ({ overview, applications: applicationsView, payments: paymentsView, plans: plansView, shops: shopsView, bookings: bookingsView, facilities, chats })[ui.view]();
  }
  $("adminView").addEventListener("change", event => { if (event.target.id === "gcashQrFile") chooseGcashQr(event.target); });
  $("adminView").addEventListener("focusout", () => setTimeout(() => { if (pending) render(); }, 60));

  function setTitle(title, subtitle) { $("adminTitle").textContent = title; $("adminSubtitle").textContent = subtitle; }

  // ---------- views ----------
  function overview() {
    setTitle("Overview", "Every laundry shop on WashWiz");
    const counted = D.bookings.filter(booking => !["Cancelled", "Declined"].includes(booking.status));
    // Revenue is money a shop has collected: walk-ins pay at the desk, other bookings once marked Paid or Completed.
    const collected = rows => rows.filter(booking => booking.source === "walk-in" || ["Paid", "Completed"].includes(booking.status));
    const sum = rows => collected(rows).reduce((total, booking) => total + Number(booking.total), 0);
    const today = counted.filter(booking => booking.booking_date === todayISO());
    const owners = D.staff.filter(account => account.role === "owner");
    const card = (label, value, note) => `<article class="admin-card"><div class="label">${label}</div><div class="value">${esc(value)}</div><div class="note">${esc(note)}</div></article>`;
    const perShop = D.shops.map(shop => {
      const rows = counted.filter(booking => booking.shop_id === shop.id);
      const machines = D.machines.filter(machine => machine.shop_id === shop.id);
      return `<tr><td><strong>${esc(shop.name)}</strong><small>${esc(shop.address || "")}</small></td><td>${statusPill(shop.status)}</td>
        <td>${machines.filter(m => m.status === "available").length} / ${machines.length} free</td>
        <td>${rows.filter(b => b.booking_date === todayISO()).length}</td><td>${rows.length}</td><td>${peso(sum(rows))}</td></tr>`;
    }).join("");
    $("adminView").innerHTML = `<div class="admin-stats">
        ${card("Shops", D.shops.length, `${D.shops.filter(s => s.status === "Active").length} open to customers`)}
        ${card("Shop owners", owners.length, `${owners.filter(a => a.status === "active").length} active`)}
        ${card("Bookings today", today.length, `${peso(sum(today))} collected today`)}
        ${card("Total revenue", peso(sum(counted)), "Paid bookings and walk-ins, all shops")}
      </div>
      <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Shop</th><th>Status</th><th>Machines</th><th>Today</th><th>Bookings</th><th>Revenue</th></tr></thead>
      <tbody>${perShop || '<tr><td colspan="6" class="empty">No shops yet. A shop is created when you approve an application.</td></tr>'}</tbody></table></div>`;
  }

  const when = iso => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const planLabel = shop => shop.plan_id ? (D.plans.find(plan => plan.id === shop.plan_id)?.name || shop.plan_id) : shop.plan_ends_at ? "Demo shop" : "No plan yet";
  const planEnds = shop => !shop.plan_ends_at ? "-" : new Date(shop.plan_ends_at).getFullYear() >= 2099 ? "Never (demo)"
    : `${new Date(shop.plan_ends_at) <= new Date() ? "Ended " : ""}${when(shop.plan_ends_at)}`;

  const hasPaid = shopId => Boolean(shopId) && D.payments.some(payment => payment.shop_id === shopId && payment.status === "paid");

  // Every payment PayMongo was asked to take. Only PayMongo-confirmed, live payments count as income.
  function paymentsView() {
    const waiting = D.payments.filter(payment => payment.status === "submitted").length;
    setTitle("Payments", waiting ? `${waiting} GCash payment${waiting === 1 ? "" : "s"} waiting for you to check` : "Plan payments from shop owners");
    const livePaid = D.payments.filter(payment => payment.status === "paid" && payment.livemode === true);
    const month = manilaMonth(new Date().toISOString());
    const thisMonth = livePaid.filter(payment => manilaMonth(payment.paid_at) === month);
    const sum = rows => rows.reduce((total, payment) => total + Number(payment.amount), 0);
    const shown = D.payments.filter(payment => ui.payFilter === "all" || (ui.payFilter === "live" ? payment.livemode === true : payment.livemode === false));
    const card = (label, id, value, note) => `<article class="admin-card"><div class="label">${label}</div><div class="value" id="${id}">${esc(value)}</div><div class="note">${esc(note)}</div></article>`;
    const rows = shown.map(payment => `<tr>
        <td>${esc(when(payment.paid_at || payment.created_at))}</td>
        <td><strong>${esc(shopName(payment.shop_id))}</strong></td>
        <td>${esc(D.plans.find(plan => plan.id === payment.plan_id)?.name || payment.plan_id)}</td>
        <td>${money(payment.amount)}</td>
        <td>${esc(METHOD_WORDS[payment.method] || "—")}</td>
        <td><span class="pill ${PAY_TONE[payment.status] || ""}">${esc(PAY_WORDS[payment.status] || payment.status)}</span>${payment.livemode === false ? ' <span class="pill test">Test</span>' : ""}</td>
        <td>${esc(payment.reference)}</td>
        <td>${paymentDetails(payment)}</td></tr>`).join("");
    const filters = [["all", "All"], ["live", "Live"], ["test", "Test"]];
    $("adminView").innerHTML = `<div class="admin-stats">
        ${card("Paid this month", "payLiveMonth", money(sum(thisMonth)), `${thisMonth.length} live payment${thisMonth.length === 1 ? "" : "s"}, Manila time`)}
        ${card("Paid, all time", "payLiveTotal", money(sum(livePaid)), "Live payments only. Test payments are left out.")}
      </div>
      <div class="admin-toolbar">${filters.map(([id, label]) =>
        `<button class="btn sm ${ui.payFilter === id ? "primary" : ""}" type="button" data-pay-filter="${id}">${label}</button>`).join("")}</div>
      <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Date</th><th>Shop</th><th>Plan</th><th>Amount</th><th>Method</th><th>Status</th><th>Reference</th><th>Details</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8" class="empty">No payments yet.</td></tr>'}</tbody></table></div>`;
  }

  // A GCash QR payment: the owner's GCash reference, their receipt screenshot, and Confirm / Reject while it waits.
  function paymentDetails(payment) {
    if (payment.method !== "gcash_qr") return `<small style="display:inline">${esc(payment.payment_id || "—")}</small>`;
    const id = esc(payment.id);
    return `<div class="admin-gcash-pay">
      <span>GCash ref <b>${esc(payment.gcash_reference || "—")}</b></span>
      ${payment.proof_path ? `<button class="btn sm" type="button" data-gcash-proof="${id}">View screenshot</button>` : ""}
      ${payment.status === "submitted" ? `<span class="admin-gcash-actions">
        <button class="btn sm primary" type="button" data-gcash-confirm="${id}">Confirm</button>
        <button class="btn sm danger" type="button" data-gcash-reject="${id}">Reject</button></span>` : ""}
      ${payment.review_note ? `<small>${esc(payment.review_note)}</small>` : ""}</div>`;
  }

  async function openProof(button) {
    const payment = D.payments.find(item => item.id === button.dataset.gcashProof);
    // Opened first so the browser doesn't block it as a pop-up; the private link is filled in when it's ready.
    const tab = window.open("", "_blank");
    const { data, error } = await db.client.storage.from("payment-proofs").createSignedUrl(payment.proof_path, 300);
    if (error || !data?.signedUrl) { tab?.close(); fail(error || { message: "Couldn't open the screenshot." }); return; }
    if (tab) tab.location.href = data.signedUrl; else window.location.assign(data.signedUrl);
  }

  async function reviewGcash(paymentId, approve, button) {
    const payment = D.payments.find(item => item.id === paymentId);
    if (!payment) return;
    const shop = shopName(payment.shop_id);
    let note = null;
    if (approve) {
      if (!window.confirm(`Confirm ${money(payment.amount)} from ${shop}?\n\nOnly confirm after you see GCash reference ${payment.gcash_reference} in your GCash. This starts their plan.`)) return;
    } else {
      note = window.prompt(`Why are you rejecting ${shop}'s payment? The owner sees this.`, "");
      if (note === null) return;
      if (!note.trim()) { toast("Write why, so the owner can fix it.", true); return; }
      note = note.trim();
    }
    button.disabled = true;
    const { data, error } = await db.client.rpc("review_gcash_payment", { p_payment: paymentId, p_approve: approve, p_note: note });
    if (error) { button.disabled = false; fail(error); return; }
    if (approve && data?.first_paid) {
      await db.client.functions.invoke("send-email", { body: { template: "thank_you", shop_id: payment.shop_id, payment_id: paymentId } });
    }
    toast(approve ? `Confirmed. ${shop}'s plan runs until ${when(data.plan_ends_at)}.` : `Rejected. ${shop} sees your reason.`);
    await load();
  }

  // The admin's GCash: from any GCash picture, only the QR code is kept, redrawn clean. Owners see it with the name and number.
  function gcashCard() {
    const settings = D.paymentSettings || {};
    const saved = settings.qr_path ? db.client.storage.from("payment-qr").getPublicUrl(settings.qr_path).data.publicUrl : "";
    const preview = gcashDraft ? `<img src="${gcashDraft.url}" alt="New GCash QR" data-new>`
      : saved ? `<img src="${esc(saved)}" alt="Your GCash QR">` : '<span class="admin-gcash-empty">No QR yet</span>';
    return `<section class="admin-card admin-gcash" id="gcashCard">
      <div class="admin-gcash-qr" id="gcashQrPreview">${preview}</div>
      <div class="admin-gcash-form">
        <h3>GCash for plan payments</h3>
        <p class="admin-note">Owners pay by scanning this QR or sending to this number, then send you the reference number and a screenshot.</p>
        <label>Account name<input id="gcashName" type="text" autocomplete="off" value="${esc(settings.gcash_name || "")}" placeholder="As shown in GCash"></label>
        <label>GCash number<input id="gcashNumber" type="tel" inputmode="tel" autocomplete="off" value="${esc(settings.gcash_number || "")}" placeholder="0917 123 4567"></label>
        <div class="admin-gcash-buttons">
          <label class="btn">${saved || gcashDraft ? "Change QR picture" : "Choose GCash QR picture"}<input id="gcashQrFile" type="file" accept="image/*" hidden></label>
          <button class="btn primary" type="button" id="gcashSave">Save</button>
        </div>
        <small id="gcashQrNote" class="admin-gcash-note">Use a screenshot of your GCash QR. Only the QR code is kept; the rest of the picture is not saved.</small>
      </div>
    </section>`;
  }

  async function chooseGcashQr(input) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const note = $("gcashQrNote");
    note.textContent = "Reading the QR...";
    note.classList.remove("bad");
    try {
      const text = await window.WashWizQR.read(file);
      if (!text) throw new Error("We couldn't find a QR code in that picture. Try a clearer screenshot of your GCash QR.");
      if (!text.startsWith("000201")) throw new Error("That QR isn't a GCash / QR Ph payment code. Use the QR from GCash > Receive > QR.");
      gcashDraft = await window.WashWizQR.png(text);
      $("gcashQrPreview").innerHTML = `<img src="${gcashDraft.url}" alt="New GCash QR" data-new>`;
      note.textContent = "QR ready. Check the name and number, then Save.";
    } catch (error) {
      note.textContent = error.message;
      note.classList.add("bad");
    }
  }

  async function saveGcash(button) {
    const name = $("gcashName").value.trim();
    const number = $("gcashNumber").value.trim();
    if (!name) { toast("Enter the GCash account name.", true); return; }
    if (!gcashDraft && !D.paymentSettings?.qr_path) { toast("Choose your GCash QR picture first.", true); return; }
    button.disabled = true;
    let path = null;
    if (gcashDraft) {
      path = `gcash-${Date.now()}.png`;
      const { error } = await db.client.storage.from("payment-qr").upload(path, gcashDraft.blob, { contentType: "image/png", upsert: false });
      if (error) { button.disabled = false; fail(error); return; }
    }
    const { error } = await db.client.rpc("set_gcash_details", { p_name: name, p_number: number, p_qr_path: path });
    button.disabled = false;
    if (error) { fail(error); return; }
    gcashDraft = null;
    toast("Saved. Owners now see this GCash QR on Billing.");
    $("gcashSave").blur();
    await load();
  }

  // Prices owners pay. Empty = not on sale. PayMongo's minimum is ₱20.
  function plansView() {
    setTitle("Plans & prices", "What shop owners pay for WashWiz, and the GCash they pay to");
    const rows = D.plans.map(plan => `<tr>
        <td><strong>${esc(plan.name)}</strong></td>
        <td>${esc(PLAN_LENGTH[plan.id] || "")}</td>
        <td><input class="admin-price" type="number" min="20" max="100000" step="0.01" inputmode="decimal" placeholder="Not on sale"
          aria-label="${esc(plan.name)} price in pesos" data-plan-price="${esc(plan.id)}" value="${plan.price === null || plan.price === undefined ? "" : esc(plan.price)}"${plan.id === "free_day" ? " disabled" : ""}></td>
        <td><label class="admin-check"><input type="checkbox" data-plan-active="${esc(plan.id)}"${plan.active !== false ? " checked" : ""}> Offered</label></td>
        <td><button class="btn sm primary" type="button" data-plan-save="${esc(plan.id)}">Save</button></td></tr>`).join("");
    $("adminView").innerHTML = `${gcashCard()}<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Plan</th><th>Length</th><th>Price (₱)</th><th>On/off</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="admin-note">Monthly and Yearly can be bought once they have a price. A new price applies to checkouts started after you save it.</p>`;
  }

  async function savePlan(button) {
    const id = button.dataset.planSave;
    const text = document.querySelector(`[data-plan-price="${id}"]`).value.trim();
    const active = document.querySelector(`[data-plan-active="${id}"]`).checked;
    let price = null;
    if (id === "free_day") price = 0;
    else if (text !== "") {
      price = Number(text);
      if (!Number.isFinite(price) || price < 20 || price > 100000) { toast(PRICE_RANGE, true); return; }
    }
    button.disabled = true;
    const { error } = await db.client.rpc("set_plan", { p_id: id, p_price: price, p_active: active });
    button.disabled = false;
    if (error) { fail(error); return; }
    toast("Saved.");
    load();
  }

  // Laundry shops asking to join. Approving creates the shop (Paused, no plan) and emails the owner; declining emails the reason.
  function applicationsView() {
    setTitle("Applications", "Laundry shops asking to join WashWiz");
    const tabs = [["submitted", "Waiting"], ["approved", "Approved"], ["declined", "Declined"]];
    const inTab = D.applications.filter(app => app.status === ui.appTab);
    if (!D.applications.some(app => app.id === ui.appId)) ui.appId = inTab[0]?.id || null;
    const app = D.applications.find(item => item.id === ui.appId);
    const list = inTab.map(item => `<button class="thread ${item.id === ui.appId ? "active" : ""}" type="button" data-app="${esc(item.id)}">
        <strong>${esc(item.shop_name)}</strong>
        <small>${esc([item.owner_name, item.area].filter(Boolean).join(" · "))}</small>
        <small>Sent ${esc(when(item.updated_at || item.created_at))}</small>
        ${item.status === "approved" ? (hasPaid(item.shop_id) ? '<span class="pill ok">Paid</span>' : '<span class="pill">Not paid yet</span>') : ""}</button>`).join("")
      || `<p class="empty">No ${tabs.find(([id]) => id === ui.appTab)[1].toLowerCase()} applications.</p>`;
    $("adminView").innerHTML = `<div class="admin-chat">
        <div>
          <div class="admin-toolbar">${tabs.map(([id, label]) =>
            `<button class="btn sm ${ui.appTab === id ? "primary" : ""}" type="button" data-app-tab="${id}">${label} (${D.applications.filter(item => item.status === id).length})</button>`).join("")}</div>
          ${list}
        </div>
        <div class="admin-card" id="appDetail">${app ? applicationDetail(app) : '<p class="empty">Pick an application.</p>'}</div>
      </div>`;
  }

  function applicationDetail(app) {
    const answers = app.answers || {};
    const count = (value, word) => value === null || value === undefined || value === "" ? "" : `${value} ${word}${Number(value) === 1 ? "" : "s"}`;
    const given = text => text ? esc(text) : '<span style="color:var(--muted)">Not given</span>';
    const rows = [
      ["Owner", esc(app.owner_name)],
      ["Email / mobile", esc([app.email, app.phone].filter(Boolean).join(" · "))],
      ["Address", esc([app.address, app.area].filter(Boolean).join(", "))],
      ["Running now?", given(answers.running)],
      ["Machines", given([count(answers.washers, "washer"), count(answers.dryers, "dryer")].filter(Boolean).join(", "))],
      ["Services", given((answers.services || []).join(", "))],
      ["Permit / DTI", given(answers.permit)],
      ["Heard about us", given(answers.heard)],
      ["Wants help with", answers.help ? `“${esc(answers.help)}”` : given("")]
    ];
    const pill = app.status === "submitted" ? '<span class="pill warn">Waiting for review</span>'
      : app.status === "approved" ? '<span class="pill ok">Approved</span>' : '<span class="pill bad">Declined</span>';
    const actions = app.status === "submitted" ? `
        <label class="admin-reason">Reason (needed only to decline; it's emailed to the applicant)
          <textarea id="appReason" maxlength="300" placeholder="e.g. Please add your business permit number."></textarea></label>
        <div class="admin-toolbar" style="justify-content:flex-end;margin-top:14px">
          <button class="btn danger" type="button" id="appDecline" ${reviewing ? "disabled" : ""}>Decline</button>
          <button class="btn primary" type="button" id="appApprove" ${reviewing ? "disabled" : ""}>Approve &amp; email owner</button>
        </div>
        <p class="note" style="color:var(--muted)">Approving creates the shop (hidden from customers until the owner opens it) and emails the owner to choose a plan on Billing.</p>`
      : `<p>${app.status === "approved"
          ? `Shop created: <strong>${esc(shopName(app.shop_id))}</strong>. The owner chooses a plan on Billing.`
          : `Reason sent: “${esc(app.decline_reason || "")}”`}</p>
        <button class="btn" type="button" id="appResend">Resend ${app.status === "approved" ? "approval" : "decline"} email</button>`;
    return `<div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap">
        <div><strong style="font-size:20px">${esc(app.shop_name)}</strong><small style="display:block;color:var(--muted)">Applied ${esc(when(app.created_at))}</small></div>${pill}
      </div>
      <table class="admin-table" style="margin:14px 0"><tbody>${rows.map(([label, value]) => `<tr><th scope="row">${label}</th><td>${value}</td></tr>`).join("")}</tbody></table>
      ${actions}`;
  }

  async function sendEmail(template, applicationId) {
    const { error } = await db.client.functions.invoke("send-email", { body: { template, application_id: applicationId } });
    return !error;
  }

  async function review(approve) {
    const app = D.applications.find(item => item.id === ui.appId);
    if (!app || app.status !== "submitted" || reviewing) return;
    const reason = ($("appReason")?.value || "").trim();
    if (!approve && !reason) { toast("Write a reason. It's emailed to the applicant.", true); return; }
    reviewing = true;
    document.querySelectorAll("#appApprove, #appDecline").forEach(button => { button.disabled = true; });
    const { data, error } = await db.client.rpc("review_application", { p_id: app.id, p_approve: approve, p_reason: approve ? null : reason });
    if (error) { reviewing = false; fail(error); render(); return; }
    Object.assign(app, { status: approve ? "approved" : "declined", decline_reason: approve ? null : reason, shop_id: data?.shop_id || null });
    const sent = await sendEmail(app.status, app.id);
    reviewing = false;
    render();
    if (sent) toast(approve ? `Approved. ${app.owner_name} was emailed to choose a plan.` : "Declined. The reason was emailed to the applicant.");
    else toast(approve ? APPROVED_MAIL_FAILED : DECLINED_MAIL_FAILED, true);
  }

  function shopsView() {
    setTitle("Shops & machines", "Pause a shop to hide it from customers");
    const rows = D.shops.map(shop => {
      const machines = D.machines.filter(machine => machine.shop_id === shop.id);
      const owner = D.staff.find(account => account.shop_id === shop.id);
      const services = Array.isArray(shop.services) ? shop.services : [];
      const open = ui.openShop === shop.id;
      return `<tr><td><strong>${esc(shop.name)}</strong><small>${esc([shop.address, shop.area].filter(Boolean).join(", "))}</small></td>
        <td>${esc(owner?.email || "-")}</td><td>${statusPill(shop.status)}</td><td>${esc(planLabel(shop))}</td><td>${esc(planEnds(shop))}</td>
        <td>${services.length ? services.map(s => `${esc(s.name)} <small style="display:inline">${peso(s.price)}</small>`).join("<br>") : '<small>None yet</small>'}</td>
        <td><button class="btn sm" type="button" data-open-shop="${esc(shop.id)}">${machines.length} machines ${open ? "&#9650;" : "&#9660;"}</button></td>
        <td><button class="btn sm ${shop.status === "Active" ? "danger" : "primary"}" type="button" data-shop-status="${shop.status === "Active" ? "Paused" : "Active"}" data-shop="${esc(shop.id)}">${shop.status === "Active" ? "Pause" : "Open"}</button></td></tr>
        ${open ? `<tr><td colspan="8"><table class="admin-table"><thead><tr><th>Machine</th><th>Size</th><th>Price</th><th>Status</th><th>Shown to customers</th></tr></thead><tbody>
          ${machines.map(m => `<tr><td><strong>${esc(m.id)}</strong><small>${esc(m.label)} / ${esc(m.type)}</small></td><td>${esc((db.SIZES.find(([v]) => v === m.size) || [0, m.size])[1])}</td><td>${peso(m.price)}</td><td>${statusPill(m.status)}</td><td>${esc(m.eta)}</td></tr>`).join("") || '<tr><td colspan="5" class="empty">This shop has not added machines yet.</td></tr>'}
        </tbody></table></td></tr>` : ""}`;
    }).join("");
    $("adminView").innerHTML = `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Shop</th><th>Owner</th><th>Status</th><th>Plan</th><th>Ends</th><th>Services &amp; prices</th><th>Machines</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8" class="empty">No shops yet.</td></tr>'}</tbody></table></div>`;
  }

  function bookingsView() {
    setTitle("All bookings", "Every booking across all shops");
    const term = ui.search.toLowerCase();
    const list = D.bookings.filter(b => (ui.shop === "all" || b.shop_id === ui.shop) && (ui.status === "all" || b.status === ui.status)
      && `${b.id} ${b.customer} ${b.contact} ${b.service || ""} ${b.machine}`.toLowerCase().includes(term));
    const statuses = [...new Set([...db.STATUSES, ...D.bookings.map(b => b.status)])];
    $("adminView").innerHTML = `<div class="admin-toolbar">
        <input id="adminSearch" type="search" placeholder="Search order, customer, machine" value="${esc(ui.search)}">
        <select id="adminShopFilter"><option value="all">All shops</option>${D.shops.map(s => `<option value="${esc(s.id)}" ${ui.shop === s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
        <select id="adminStatusFilter"><option value="all">All statuses</option>${statuses.map(s => `<option ${ui.status === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
      </div>
      <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Order</th><th>Shop</th><th>Customer</th><th>Service</th><th>Drop-off</th><th>Machine</th><th>Status</th><th>Total</th></tr></thead><tbody>
      ${list.slice(0, 300).map(b => `<tr><td><strong>${esc(b.id)}</strong><small>${b.source === "walk-in" ? "Walk-in" : "Online"}</small></td><td>${esc(shopName(b.shop_id))}</td>
        <td>${esc(b.customer)}<small>${esc(b.contact)}</small></td><td>${esc(b.service || b.type || "-")}</td><td>${esc(db.bookingTime(b))}</td><td>${esc(b.machine)}</td>
        <td><select data-booking-status="${esc(b.id)}">${statuses.map(s => `<option ${s === b.status ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></td><td>${peso(b.total)}</td></tr>`).join("")
        || '<tr><td colspan="8" class="empty">No bookings match.</td></tr>'}
      </tbody></table></div>`;
  }

  // Every account on WashWiz: super admins, then each shop's owner and staff, then applicants waiting for a shop.
  const accountType = account => account.role === "admin" ? "Super admin" : account.role === "owner" ? "Owner" : account.shop_id ? "Staff" : "Applicant";
  function facilities() {
    setTitle("Accounts", "Super admins, shop owners, staff and applicants");
    const rank = account => account.role === "admin" ? 0 : account.shop_id ? 1 : 2;
    const sorted = [...D.staff].sort((x, y) => rank(x) - rank(y)
      || shopName(x.shop_id).localeCompare(shopName(y.shop_id))
      || (x.role === "owner" ? 0 : 1) - (y.role === "owner" ? 0 : 1)
      || new Date(x.created_at) - new Date(y.created_at));
    const rows = sorted.map(account => {
      const manageable = account.user_id !== me.id && (account.role === "owner" || (account.role === "staff" && account.shop_id));
      return `<tr><td><strong>${esc(account.email || "-")}</strong><small>${account.name ? `${esc(account.name)} / ` : ""}Joined ${esc(new Date(account.created_at).toLocaleDateString("en-PH"))}</small></td>
      <td>${esc(accountType(account))}</td><td>${account.role === "admin" ? "All shops" : account.shop_id ? esc(shopName(account.shop_id)) : "-"}</td><td>${statusPill(account.status)}</td>
      <td>${!manageable ? "" : account.status === "active"
        ? `<button class="btn sm danger" type="button" data-account-status="disabled" data-account="${esc(account.user_id)}">Turn off</button>`
        : `<button class="btn sm primary" type="button" data-account-status="active" data-account="${esc(account.user_id)}">Turn on</button>`}</td></tr>`;
    }).join("");
    $("adminView").innerHTML = `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Account</th><th>Type</th><th>Shop</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="empty">No accounts yet.</td></tr>'}</tbody></table></div>
      <p class="note" style="color:var(--muted)">Turning a shop owner off also pauses their shop, so customers can't book there. Turning them back on reopens it. Turning off a staff member only stops that person from signing in.</p>`;
  }

  // Chat between WashWiz (admin) and each laundry shop.
  function chats() {
    setTitle("Chats", "Conversations with the laundry shops on WashWiz");
    const lastOf = id => [...D.shopMessages].reverse().find(m => m.shop_id === id);
    const unread = id => D.shopMessages.filter(m => m.shop_id === id && m.sender === "Facility" && !m.read_by_admin).length;
    const shops = [...D.shops].sort((x, y) => (lastOf(y)?.id || 0) - (lastOf(x)?.id || 0));
    if (!shops.some(shop => shop.id === ui.chatShop)) ui.chatShop = shops[0]?.id || null;
    const shop = D.shops.find(item => item.id === ui.chatShop);
    const msgs = D.shopMessages.filter(m => m.shop_id === ui.chatShop);
    const owner = shop && D.staff.find(account => account.shop_id === shop.id);
    $("adminView").innerHTML = `<div class="admin-chat"><div>${shops.map(item => {
        const last = lastOf(item.id);
        const count = unread(item.id);
        return `<button class="thread ${item.id === ui.chatShop ? "active" : ""}" type="button" data-chat-shop="${esc(item.id)}">
          <strong>${esc(item.name)}</strong> ${count ? `<span class="pill bad">${count} new</span>` : ""}
          <small>${esc(D.staff.find(account => account.shop_id === item.id)?.email || "No owner account")}</small>
          <small>${last ? `${last.sender === "Admin" ? "You: " : ""}${esc(last.body)}` : "No messages yet"}</small></button>`;
      }).join("") || '<p class="empty">No shops yet.</p>'}</div>
      <div class="admin-card admin-chat-panel">${shop ? `<div><strong>${esc(shop.name)}</strong> ${statusPill(shop.status)}<small style="display:block;color:var(--muted)">${esc(owner?.email || "No owner account yet")}</small></div>
        <div class="messages" id="adminMessages">${msgs.map(m => `<div class="msg ${m.sender === "Admin" ? "me" : ""}">${esc(m.body)}<small>${m.sender === "Admin" ? "WashWiz" : esc(shop.name)} / ${esc(new Date(m.created_at).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</small></div>`).join("") || '<p class="empty">Start the conversation with this shop.</p>'}</div>
        <form class="composer" id="adminReply"><input id="adminReplyInput" maxlength="2000" placeholder="Message ${esc(shop.name)}"><button class="btn primary" type="submit">Send</button></form>`
        : '<p class="empty">Pick a shop.</p>'}</div></div>`;
    const box = $("adminMessages");
    if (box) box.scrollTop = box.scrollHeight;
    markRead();
  }

  // Opening a shop's conversation marks that shop's messages as read by the admin.
  async function markRead() {
    const ids = D.shopMessages.filter(m => m.shop_id === ui.chatShop && m.sender === "Facility" && !m.read_by_admin).map(m => m.id);
    if (!ids.length) return;
    D.shopMessages.forEach(m => { if (ids.includes(m.id)) m.read_by_admin = true; });
    await db.client.from("shop_messages").update({ read_by_admin: true }).in("id", ids);
  }

  // ---------- actions ----------
  document.addEventListener("click", async event => {
    const nav = event.target.closest("[data-admin-view]");
    if (nav) {
      ui.view = nav.dataset.adminView;
      document.querySelectorAll("[data-admin-view]").forEach(button => button.classList.toggle("active", button === nav));
      render();
    }
    const payFilter = event.target.closest("[data-pay-filter]");
    if (payFilter) { ui.payFilter = payFilter.dataset.payFilter; render(); }
    const planSave = event.target.closest("[data-plan-save]");
    if (planSave) { savePlan(planSave); return; }
    const gcashSave = event.target.closest("#gcashSave");
    if (gcashSave) { saveGcash(gcashSave); return; }
    const proof = event.target.closest("[data-gcash-proof]");
    if (proof) { openProof(proof); return; }
    const gcashConfirm = event.target.closest("[data-gcash-confirm]");
    if (gcashConfirm) { reviewGcash(gcashConfirm.dataset.gcashConfirm, true, gcashConfirm); return; }
    const gcashReject = event.target.closest("[data-gcash-reject]");
    if (gcashReject) { reviewGcash(gcashReject.dataset.gcashReject, false, gcashReject); return; }
    const openShop = event.target.closest("[data-open-shop]");
    if (openShop) { ui.openShop = ui.openShop === openShop.dataset.openShop ? null : openShop.dataset.openShop; render(); }
    const shopButton = event.target.closest("[data-shop-status]");
    if (shopButton) {
      shopButton.disabled = true;
      const { error } = await db.client.from("shops").update({ status: shopButton.dataset.shopStatus }).eq("id", shopButton.dataset.shop);
      if (error) { shopButton.disabled = false; fail(error); return; }
      toast(shopButton.dataset.shopStatus === "Active" ? "Shop is open to customers." : "Shop paused and hidden from customers.");
      // Show the result now; live updates from the database can arrive late or not at all.
      await load();
    }
    const accountButton = event.target.closest("[data-account-status]");
    if (accountButton) {
      accountButton.disabled = true;
      const status = accountButton.dataset.accountStatus;
      const account = D.staff.find(item => item.user_id === accountButton.dataset.account);
      const { error } = await db.client.from("staff").update({ status }).eq("user_id", accountButton.dataset.account);
      if (error) { accountButton.disabled = false; fail(error); return; }
      // Only an owner's account controls the shop; a staff member's account never pauses it.
      if (account?.role === "owner" && account.shop_id) {
        await db.client.from("shops").update({ status: status === "active" ? "Active" : "Paused" }).eq("id", account.shop_id);
        toast(status === "active" ? "Owner turned on and their shop reopened." : "Owner turned off and their shop paused.");
      } else toast(status === "active" ? "Staff member can sign in again." : "Staff member turned off.");
      await load();
    }
    const chatShop = event.target.closest("[data-chat-shop]");
    if (chatShop) { ui.chatShop = chatShop.dataset.chatShop; render(); }
    const appTab = event.target.closest("[data-app-tab]");
    if (appTab) {
      ui.appTab = appTab.dataset.appTab;
      ui.appId = D.applications.find(app => app.status === ui.appTab)?.id || null;
      render();
    }
    const appItem = event.target.closest("[data-app]");
    if (appItem) { ui.appId = appItem.dataset.app; render(); }
    if (event.target.closest("#appApprove")) review(true);
    if (event.target.closest("#appDecline")) review(false);
    const resend = event.target.closest("#appResend");
    if (resend) {
      const app = D.applications.find(item => item.id === ui.appId);
      if (!app) return;
      resend.disabled = true;
      const sent = await sendEmail(app.status, app.id);
      resend.disabled = false;
      if (sent) toast(`Email sent to ${app.email || "the applicant"}.`);
      else toast("The email couldn't be sent. Try again in a moment.", true);
    }
  });

  document.addEventListener("change", async event => {
    if (event.target.id === "adminShopFilter") { ui.shop = event.target.value; render(); }
    if (event.target.id === "adminStatusFilter") { ui.status = event.target.value; render(); }
    const booking = event.target.closest("[data-booking-status]");
    if (booking) {
      const { error } = await db.client.from("bookings").update({ status: booking.value }).eq("id", booking.dataset.bookingStatus);
      if (error) fail(error); else toast(`Order ${booking.dataset.bookingStatus} set to ${booking.value}.`);
    }
  });
  document.addEventListener("input", event => {
    if (event.target.id === "adminSearch") { ui.search = event.target.value; const pos = event.target.selectionStart; bookingsView(); $("adminSearch").focus(); $("adminSearch").setSelectionRange(pos, pos); }
  });
  document.addEventListener("submit", async event => {
    if (event.target.id !== "adminReply") return;
    event.preventDefault();
    const input = $("adminReplyInput");
    const body = input.value.trim();
    if (!body || !ui.chatShop) return;
    const { error } = await db.client.from("shop_messages").insert({ shop_id: ui.chatShop, sender: "Admin", body });
    if (error) { fail(error); return; }
    input.value = "";
    input.blur();
    await load();
  });

  $("adminSignOut").addEventListener("click", async () => {
    await db.client.auth.signOut();
    location.replace("staff-login.html");
  });

  // ---------- start: admins only ----------
  (async () => {
    const { data: { session } } = await db.client.auth.getSession();
    if (!session) { location.replace("staff-login.html"); return; }
    const { data: staff } = await db.client.from("staff").select("role,status").eq("user_id", session.user.id).maybeSingle();
    if (!staff || staff.role !== "admin" || staff.status !== "active") { await db.client.auth.signOut(); location.replace("staff-login.html"); return; }
    me = session.user;
    // A browser holds one login, shared by every tab: if another account signs in or anyone signs out, close the console.
    db.client.auth.onAuthStateChange((event, next) => {
      if (event === "SIGNED_OUT" || (next && next.user.id !== me.id)) location.replace("staff-login.html");
    });
    $("adminEmail").textContent = me.email;
    $("adminApp").classList.remove("hidden");
    await load();
    const refresh = db.debounce(load, 300);
    const channel = db.client.channel("admin-all");
    ["shops", "machines", "bookings", "staff", "shop_messages", "applications", "payments", "plans"].forEach(table =>
      channel.on("postgres_changes", { event: "*", schema: "public", table }, refresh));
    channel.subscribe();
  })();
})();
