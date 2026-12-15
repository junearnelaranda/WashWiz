"use strict";

// Billing: a new account applies here and follows its application; an approved owner starts and renews the shop's plan.
// Every rule (who may apply, Free day once, open needs a plan) is enforced by the database; this page only explains and asks.
(() => {
  const db = window.WashWizDB;
  const esc = db.escape;
  const root = byId("billing");
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const SERVICES = ["Self-service", "Drop-off wash & fold", "Ironing", "Dry cleaning", "Pickup & delivery"];
  const HEARD = ["Facebook", "A friend or another shop", "Search", "Event / pitch", "Other"];
  const PERIOD = { free_day: "24 hours", monthly: "month", yearly: "year" };
  const PERKS = {
    free_day: ["Every feature for 24 hours", "One per shop", "No payment needed"],
    monthly: ["All features", "Renew each month"],
    yearly: ["All features", "One payment for the year"]
  };

  let plans = [];
  let ownApplication = null;
  let staffCount = 0;
  let showingForm = false;
  let busy = false;
  let payments = [];
  let paymentsChannel = null;

  // Coming back from PayMongo: ?payment=success|cancelled&id=<payment id>. Kept in memory; the address is cleaned up.
  const query = new URLSearchParams(location.search);
  const paymentReturn = ["success", "cancelled"].includes(query.get("payment")) && query.get("id")
    ? { state: query.get("payment"), id: query.get("id") } : null;

  const STATUS_WORDS = { pending: "Waiting for PayMongo", paid: "Paid", failed: "Didn't start", expired: "Not completed", refunded: "Refunded" };
  const STATUS_TONE = { pending: "warning", paid: "success", failed: "danger", expired: "", refunded: "" };
  const METHOD_WORDS = { gcash: "GCash", qrph: "QR Ph" };

  const peso = value => `₱${Number(value).toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
  const firstName = name => String(name || "").trim().split(/\s+/)[0] || "";
  const longDate = iso => new Date(iso).toLocaleString("en-PH", { month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const shortDate = iso => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const planName = id => plans.find(plan => plan.id === id)?.name || "No plan yet";

  function message(text, error = false, id = "billingMessage") {
    const node = byId(id) || byId("billingMessage");
    if (!node) return;
    node.textContent = text;
    node.classList.toggle("error", error);
  }

  const head = (text, pill, tone) =>
    `<div class="billing-head"><p>${text}</p>${pill ? `<span class="status-pill ${tone}">${esc(pill)}</span>` : ""}</div>`;

  const banner = (tone, title, body, id = "") =>
    `<div class="billing-banner ${tone}"${id ? ` id="${id}"` : ""}><div><b>${title}</b>${body ? `<p>${body}</p>` : ""}</div></div>`;

  function steps(current, notes = []) {
    const names = [["Apply", "Answer a few questions about you and your shop."], ["We review", "The WashWiz team checks your application and emails you."],
      ["Choose a plan", "Start a free day, or pay with GCash or QR Ph."], ["Go live", "Add machines, prices and staff, then open your shop."]];
    return `<ol class="billing-steps">${names.map(([name, text], index) => {
      const state = index < current ? "done" : index === current ? "now" : "";
      return `<li class="billing-step ${state}"><span class="billing-step-number">${index < current ? "✓" : index + 1}</span><b>${name}</b><span>${esc(notes[index] ?? text)}</span></li>`;
    }).join("")}</ol>`;
  }

  // Prices are always the real ones from the plans table; a plan with no price yet says so.
  function planCard(plan, button = "") {
    const price = plan.price === null || plan.price === undefined
      ? '<div class="billing-price billing-price-soon">Price coming soon</div>'
      : `<div class="billing-price">${peso(plan.price)} <small>/ ${PERIOD[plan.id] || "period"}</small></div>`;
    return `<article class="billing-plan${plan.id === "monthly" ? " featured" : ""}" data-plan-card="${esc(plan.id)}">
      <b>${esc(plan.name)}</b>${price}
      <ul>${(PERKS[plan.id] || []).map(perk => `<li>${perk}</li>`).join("")}</ul>${button}
    </article>`;
  }

  function ownerPlanCards(shop) {
    const cards = plans.filter(plan => plan.active !== false).map(plan => {
      if (plan.id === "free_day") {
        return shop.free_day_used ? "" : planCard(plan, '<button id="startFreeDay" type="button" class="secondary-btn billing-block">Start free day</button>');
      }
      if (plan.price === null || plan.price === undefined || Number(plan.price) <= 0) {
        return planCard(plan, '<button type="button" class="primary-btn billing-block" disabled>Not on sale yet</button>');
      }
      return planCard(plan, `<button type="button" class="primary-btn billing-block" data-pay="${esc(plan.id)}">Pay ${peso(plan.price)} with GCash / QR Ph</button>`);
    }).filter(Boolean);
    return `<div class="billing-plans">${cards.join("")}</div>`;
  }

  // Payment history: only what PayMongo confirmed is ever called Paid. Test-mode payments carry a Test badge.
  function paymentHistory() {
    const rows = [...payments].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 50);
    if (!rows.length) return `<section class="clay billing-card"><h3>Payment history</h3><p class="billing-muted">No payments yet.</p></section>`;
    const body = rows.map(row => `<tr>
        <td>${esc(shortDate(row.paid_at || row.created_at))}</td>
        <td>${esc(planName(row.plan_id))}</td>
        <td>${peso(row.amount)}</td>
        <td>${esc(METHOD_WORDS[row.method] || "—")}</td>
        <td><span class="status-pill ${STATUS_TONE[row.status] || ""}">${esc(STATUS_WORDS[row.status] || row.status)}</span>${row.livemode === false ? ' <span class="billing-test-badge">Test</span>' : ""}</td>
        <td><code>${esc(row.reference)}</code></td>
      </tr>`).join("");
    return `<section class="clay billing-card"><h3>Payment history</h3>
      <div class="billing-table-wrap"><table id="paymentHistory" class="billing-table">
        <thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Method</th><th>Status</th><th>Reference</th></tr></thead>
        <tbody>${body}</tbody></table></div></section>`;
  }

  // The banner after PayMongo sends the owner back. "Confirmed" only when the payment row says paid.
  function returnBanner(shop) {
    if (!paymentReturn) return "";
    const row = payments.find(item => item.id === paymentReturn.id);
    if (row?.status === "paid") {
      return banner("ok", `Payment confirmed. Your plan runs until ${esc(longDate(shop.plan_ends_at))}.`,
        "Thank you! PayMongo also emails you a receipt.", "paymentReturn");
    }
    if (paymentReturn.state === "cancelled") {
      return banner("warn", "Payment not completed.", "Nothing was charged here. You can try again below whenever you're ready.", "paymentReturn");
    }
    return `<div class="billing-banner warn" id="paymentReturn"><div><b>Waiting for PayMongo to confirm your payment.</b>
      <p>This usually takes a few seconds. Your plan starts as soon as PayMongo confirms it.</p></div>
      <button id="checkPayment" type="button" class="secondary-btn">Check again</button></div>`;
  }

  function cleanReturnAddress() {
    if (!paymentReturn || !location.search) return;
    const row = payments.find(item => item.id === paymentReturn.id);
    if (row?.status === "paid" || paymentReturn.state === "cancelled") history.replaceState(null, "", location.pathname);
  }

  // ---------- applicant screens ----------
  function applyScreen() {
    const features = [["layout-dashboard", "Live machines", "See every washer and dryer: running, free or needs a check."],
      ["calendar-days", "Bookings", "Customers book online; your staff add walk-ins at the counter."],
      ["message-circle", "Customers & chat", "Customers track their order and message your shop."],
      ["users", "Staff & revenue", "Add staff accounts and see what your shop earns."]];
    return `${head("Apply to run your laundry shop on WashWiz.", "Not applied yet", "info")}
      <section class="clay billing-card billing-hero">
        <div>
          <span class="billing-eyebrow">Welcome to WashWiz</span>
          <h2>Laundry operations,<br><em>made effortless.</em></h2>
          <p class="billing-muted">WashWiz keeps your machines, bookings, customers and staff in one calm workspace. Here's what you get and how joining works.</p>
          <button id="billingStart" type="button" class="primary-btn">Start application</button>
        </div>
        <img src="logo-transparent.png" alt="WashWiz logo">
      </section>
      <section class="clay billing-card"><h3>What WashWiz does for your shop</h3>
        <div class="billing-features">${features.map(([icon, title, text]) =>
          `<div class="billing-feature"><span class="billing-feature-icon">${dashboardIcon(icon)}</span><b>${title}</b><p>${text}</p></div>`).join("")}</div>
      </section>
      <section class="clay billing-card"><h3>How joining works</h3>${steps(0)}</section>
      <section class="clay billing-card"><h3>Plans</h3><p class="billing-muted">You choose a plan after you're approved. Nothing to pay now.</p>
        <div class="billing-plans">${plans.filter(plan => plan.active !== false).map(plan => planCard(plan)).join("")}</div>
      </section>`;
  }

  function formScreen(previous) {
    const answers = previous?.answers || {};
    const value = text => esc(text ?? "");
    const option = (item, chosen) => `<option${item === chosen ? " selected" : ""}>${esc(item)}</option>`;
    const services = Array.isArray(answers.services) ? answers.services : [];
    return `${head("Takes about 3 minutes. We'll email you when it's reviewed.", "", "")}
      <form id="applyForm" class="clay billing-card billing-form" novalidate>
        <div class="billing-form-section"><h3>About you</h3>
          <div class="settings-fields">
            <label>Full name<input id="applyName" maxlength="200" autocomplete="name" value="${value(previous?.owner_name)}"></label>
            <label>Mobile number<input id="applyPhone" maxlength="40" inputmode="tel" autocomplete="tel" value="${value(previous?.phone)}"></label>
          </div>
        </div>
        <div class="billing-form-section"><h3>About your shop</h3>
          <div class="settings-fields">
            <label>Shop name<input id="applyShop" maxlength="100" value="${value(previous?.shop_name)}"></label>
            <label>City / area<input id="applyArea" maxlength="200" value="${value(previous?.area)}"></label>
            <label class="billing-wide">Street address<input id="applyAddress" maxlength="200" value="${value(previous?.address)}"></label>
            <label>Is your shop already running?<select id="applyRunning">${["Yes, it's open now", "Opening soon"].map(item => option(item, answers.running)).join("")}</select></label>
            <div class="billing-pair">
              <label>Washers<input id="applyWashers" type="number" min="0" max="999" step="1" value="${value(answers.washers)}"></label>
              <label>Dryers<input id="applyDryers" type="number" min="0" max="999" step="1" value="${value(answers.dryers)}"></label>
            </div>
          </div>
          <p class="billing-label">Services you offer</p>
          <div class="billing-checks">${SERVICES.map(service =>
            `<label><input type="checkbox" name="services" value="${esc(service)}"${services.includes(service) ? " checked" : ""}>${esc(service)}</label>`).join("")}</div>
        </div>
        <div class="billing-form-section"><h3>About your business</h3>
          <div class="settings-fields">
            <label>Business permit / DTI number <small>Optional</small><input id="applyPermit" maxlength="60" value="${value(answers.permit)}"></label>
            <label>How did you hear about WashWiz?<select id="applyHeard"><option value="">Choose one</option>${HEARD.map(item => option(item, answers.heard)).join("")}</select></label>
            <label class="billing-wide">What do you most want WashWiz to help with?<textarea id="applyHelp" maxlength="1000" rows="3">${value(answers.help)}</textarea></label>
          </div>
        </div>
        <label class="billing-terms"><input id="applyTerms" type="checkbox"><span>I agree to the <a href="terms.html" target="_blank" rel="noopener">WashWiz terms</a>.</span></label>
        <p id="applyMessage" class="settings-feedback error" role="status" aria-live="polite"></p>
        <div class="settings-actions billing-form-actions">
          <button type="button" class="secondary-btn" data-billing-back>Cancel</button>
          <button type="submit" class="primary-btn">Send application</button>
        </div>
      </form>`;
  }

  function waitingScreen(application, email) {
    const answers = application.answers || {};
    const machines = [answers.washers !== undefined && answers.washers !== null && answers.washers !== "" ? plural(Number(answers.washers), "washer") : "",
      answers.dryers !== undefined && answers.dryers !== null && answers.dryers !== "" ? plural(Number(answers.dryers), "dryer") : ""].filter(Boolean).join(", ");
    const rows = [["Shop", [application.shop_name, application.area].filter(Boolean).join(" · ")], ["Address", application.address],
      ["Machines", machines], ["Services", (answers.services || []).join(", ")], ["Contact", `${application.owner_name} · ${application.phone}`]].filter(([, text]) => text);
    return `${head("Your application is with the WashWiz team.", "Waiting for review", "warning")}
      ${banner("warn", "Application sent", `We'll email <strong>${esc(email)}</strong> as soon as it's reviewed. You don't need to do anything now.`, "billingWaiting")}
      <section class="clay billing-card">${steps(1, [`Sent ${shortDate(application.updated_at || application.created_at)}`, "In progress", "After approval", "Set up and open"])}</section>
      <section class="clay billing-card"><h3>What you sent</h3>
        <dl class="billing-summary">${rows.map(([label, text]) => `<dt>${label}</dt><dd>${esc(text)}</dd>`).join("")}</dl>
      </section>`;
  }

  function declinedScreen(application) {
    return `${head("Your application was reviewed.", "Declined", "danger")}
      ${banner("bad", "We couldn't approve this application yet", `Reason from the WashWiz team: “${esc(application.decline_reason || "")}”`, "billingDeclined")}
      <section class="clay billing-card"><p>You can fix the details and send it again.</p>
        <button id="billingResend" type="button" class="primary-btn">Edit and resend application</button>
      </section>`;
  }

  // ---------- owner screens ----------
  function approvedScreen(shop) {
    const name = firstName(ownApplication?.owner_name);
    return `${head("Choose a plan to open your dashboard.", "Approved", "success")}
      ${returnBanner(shop)}
      ${banner("ok", `You're approved${name ? `, ${esc(name)}` : ""}!`, `${esc(shop.name)} is ready on WashWiz. Pick a plan below to unlock your dashboard.`, "billingApproved")}
      ${ownerPlanCards(shop)}
      <p id="billingMessage" class="settings-feedback" role="status" aria-live="polite"></p>
      <section class="clay billing-card billing-pay-note"><p class="billing-muted">Monthly and Yearly are paid with GCash or QR Ph on PayMongo's secure page. Your plan starts as soon as PayMongo confirms the payment.</p></section>
      ${payments.length ? paymentHistory() : ""}`;
  }

  function timeLeft(iso) {
    const left = new Date(iso) - Date.now();
    return left >= DAY ? [Math.floor(left / DAY), Math.floor(left / DAY) === 1 ? "day left" : "days left"]
      : [Math.max(1, Math.ceil(left / HOUR)), Math.ceil(left / HOUR) <= 1 ? "hour left" : "hours left"];
  }

  function currentPlanCard(shop, ended) {
    const [count, unit] = ended ? [0, "days left"] : timeLeft(shop.plan_ends_at);
    return `<section class="clay billing-card billing-current">
      <div><span class="billing-eyebrow">Current plan</span><h2>${esc(planName(shop.plan_id))}</h2>
        <p class="billing-muted">${ended ? "Ended" : "Active until"} <strong>${esc(longDate(shop.plan_ends_at))}</strong></p></div>
      <div class="billing-days"><strong>${count}</strong><small>${unit}</small></div>
    </section>`;
  }

  function checklist(shop) {
    const machineCount = typeof machines !== "undefined" ? machines.length : 0;
    const serviceCount = Array.isArray(shop.services) ? shop.services.length : 0;
    const open = shop.status === "Active";
    const item = (done, title, detail, action) => `<li class="settings-store billing-check-item">
      <span class="settings-store-icon">${dashboardIcon(done ? "circle-check" : "plus")}</span>
      <div class="settings-store-copy"><h4>${title}</h4><p>${detail}</p></div>${action}</li>`;
    return `<section class="clay billing-card"><h3>Set up your shop</h3>
      <ol class="settings-store-list billing-checklist">
        ${item(machineCount > 0, "Machines", plural(machineCount, "machine"), '<a class="secondary-btn" href="dashboard.html">Manage machines</a>')}
        ${item(serviceCount > 0, "Services & prices", plural(serviceCount, "service"), '<a class="secondary-btn" href="settings.html">Set prices</a>')}
        ${item(staffCount > 0, "Staff", plural(staffCount, "staff account"), '<a class="secondary-btn" href="team.html">Add staff</a>')}
        ${item(open, "Open shop", open ? "Customers can see and book your shop." : "Hidden from customers until you open it.",
          open ? '<button id="pauseShop" type="button" class="secondary-btn">Pause shop</button>' : '<button id="openShop" type="button" class="primary-btn">Open shop</button>')}
      </ol>
      <p id="billingMessage" class="settings-feedback" role="status" aria-live="polite"></p>
    </section>`;
  }

  function activeScreen(shop) {
    return `${head("Your plan and your shop.", "Active", "success")}
      ${returnBanner(shop)}
      <div id="billingActive">${currentPlanCard(shop, false)}</div>
      ${checklist(shop)}
      <section class="clay billing-card"><h3>Renew or switch</h3>
        <p class="billing-muted">Pay with GCash or QR Ph. A new plan starts right after your current one ends, so you never lose days.</p>
        ${ownerPlanCards(shop)}
        <p id="payMessage" class="settings-feedback" role="status" aria-live="polite"></p>
        ${shop.free_day_used ? '<p class="billing-muted">Free day already used.</p>' : ""}
      </section>
      ${paymentHistory()}`;
  }

  function expiredScreen(shop) {
    return `${head("Renew your plan to take new bookings again.", "Expired", "danger")}
      ${returnBanner(shop)}
      ${banner("bad", "Your plan has ended. Renew to reopen your shop.", "Your shop is hidden from customers and new bookings are paused. Bookings already in progress can still be finished.", "billingExpired")}
      ${currentPlanCard(shop, true)}
      <section class="clay billing-card"><h3>Renew</h3>${ownerPlanCards(shop)}
        <p id="billingMessage" class="settings-feedback" role="status" aria-live="polite"></p>
      </section>
      ${paymentHistory()}`;
  }

  // ---------- render ----------
  function render() {
    if (busy) return;
    const role = window.WashWizRole;
    if (role === "applicant") {
      const { application, email } = window.WashWizApplicant || {};
      if (showingForm) root.innerHTML = formScreen(application);
      else if (!application) root.innerHTML = applyScreen();
      else if (application.status === "declined") root.innerHTML = declinedScreen(application);
      else root.innerHTML = waitingScreen(application, email);
      return;
    }
    if (role !== "owner") return;
    const shop = window.WashWizCurrentShop;
    if (!shop) return;
    if (!shop.plan_ends_at) root.innerHTML = approvedScreen(shop);
    else if (new Date(shop.plan_ends_at) <= new Date()) root.innerHTML = expiredScreen(shop);
    else root.innerHTML = activeScreen(shop);
    cleanReturnAddress();
  }

  async function loadPlans() {
    const { data } = await db.client.from("plans").select("*").order("sort_order");
    plans = data || [];
  }

  async function loadOwnerExtras() {
    const shop = window.WashWizCurrentShop;
    const userId = window.WashWizCurrentUserId;
    const [appRes, staffRes] = await Promise.all([
      ownApplication || !userId ? Promise.resolve({ data: ownApplication }) : db.client.from("applications").select("owner_name").eq("user_id", userId).maybeSingle(),
      db.client.from("staff").select("user_id").eq("shop_id", shop.id).eq("role", "staff")
    ]);
    ownApplication = appRes.data || ownApplication;
    staffCount = (staffRes.data || []).length;
    await loadPayments(shop);
  }

  async function loadPayments(shop) {
    const { data } = await db.client.from("payments")
      .select("id,plan_id,amount,method,status,reference,livemode,paid_at,created_at")
      .eq("shop_id", shop.id).order("created_at", { ascending: false }).limit(50);
    payments = data || [];
    if (paymentsChannel) return;
    // PayMongo's confirmation reaches the database through the webhook; show it the moment it lands.
    paymentsChannel = db.client.channel(`billing-payments-${shop.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "payments", filter: `shop_id=eq.${shop.id}` }, async () => {
        const waiting = paymentReturn && payments.find(item => item.id === paymentReturn.id)?.status !== "paid";
        await loadPayments(shop);
        if (waiting && payments.find(item => item.id === paymentReturn.id)?.status === "paid") { location.reload(); return; }
        render();
      })
      .subscribe();
  }

  async function functionError(error, fallback) {
    try { return (await error.context.json()).error || fallback; } catch { return fallback; }
  }

  // ---------- actions ----------
  function readForm() {
    const number = id => { const text = byId(id).value.trim(); return text === "" ? null : Math.max(0, Math.min(999, Math.round(Number(text)) || 0)); };
    return {
      p_owner_name: byId("applyName").value.trim(),
      p_phone: byId("applyPhone").value.trim(),
      p_shop_name: byId("applyShop").value.trim(),
      p_address: byId("applyAddress").value.trim(),
      p_area: byId("applyArea").value.trim(),
      p_answers: {
        running: byId("applyRunning").value,
        washers: number("applyWashers"),
        dryers: number("applyDryers"),
        services: [...root.querySelectorAll('input[name="services"]:checked')].map(input => input.value),
        permit: byId("applyPermit").value.trim(),
        heard: byId("applyHeard").value,
        help: byId("applyHelp").value.trim(),
        agreed_to_terms: true
      }
    };
  }

  async function sendApplication() {
    const form = readForm();
    const problem = !form.p_owner_name ? "Enter your full name."
      : !form.p_phone ? "Enter your mobile number."
      : !form.p_shop_name ? "Enter your shop name."
      : !form.p_address ? "Enter your shop's street address."
      : !byId("applyTerms").checked ? "Agree to the WashWiz terms to send your application."
      : "";
    const note = byId("applyMessage");
    if (problem) { note.textContent = problem; return; }
    busy = true;
    note.textContent = "";
    const submit = root.querySelector('#applyForm button[type="submit"]');
    submit.disabled = true;
    submit.textContent = "Sending...";
    const { error } = await db.client.rpc("submit_application", form);
    if (error) {
      busy = false;
      submit.disabled = false;
      submit.textContent = "Send application";
      note.textContent = db.errorText(error);
      return;
    }
    const applicant = window.WashWizApplicant;
    const { data } = await db.client.from("applications").select("*").eq("user_id", applicant.userId).maybeSingle();
    applicant.application = data || { ...form, owner_name: form.p_owner_name, phone: form.p_phone, shop_name: form.p_shop_name,
      address: form.p_address, area: form.p_area, answers: form.p_answers, status: "submitted", created_at: new Date().toISOString() };
    busy = false;
    showingForm = false;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function startFreeDay(button) {
    if (busy) return;
    busy = true;
    button.disabled = true;
    button.textContent = "Starting...";
    const shop = window.WashWizCurrentShop;
    const firstPlan = !shop.plan_ends_at;
    const { error } = await db.client.rpc("start_free_day", { p_shop: shop.id });
    if (error) {
      busy = false;
      button.disabled = false;
      button.textContent = "Start free day";
      message(db.errorText(error), true);
      return;
    }
    let note = "Your free day has started.";
    if (firstPlan) {
      const { error: mailError } = await db.client.functions.invoke("send-email", { body: { template: "thank_you", shop_id: shop.id } });
      if (mailError) note += " We couldn't send the thank-you email, but your plan is active.";
    }
    message(`${note} Opening your dashboard...`);
    window.setTimeout(() => location.reload(), 1200);
  }

  async function payForPlan(button) {
    if (busy) return;
    busy = true;
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "Opening PayMongo...";
    const shop = window.WashWizCurrentShop;
    const { data, error } = await db.client.functions.invoke("create-checkout", {
      body: { shop_id: shop.id, plan_id: button.dataset.pay, return_to: `${location.origin}${location.pathname}` }
    });
    if (error || !data?.checkout_url) {
      busy = false;
      button.disabled = false;
      button.textContent = label;
      message(error ? await functionError(error, "Couldn't reach PayMongo. Try again in a minute.") : "Couldn't reach PayMongo. Try again in a minute.", true, "payMessage");
      return;
    }
    location.assign(data.checkout_url);
  }

  async function checkPayment(button) {
    if (busy || !paymentReturn) return;
    busy = true;
    button.disabled = true;
    button.textContent = "Checking...";
    const { data, error } = await db.client.functions.invoke("create-checkout", { body: { payment_id: paymentReturn.id } });
    busy = false;
    if (!error && data?.status === "paid") { location.reload(); return; }
    button.disabled = false;
    button.textContent = "Check again";
    const text = error ? await functionError(error, "Couldn't reach PayMongo. Try again in a minute.")
      : "PayMongo hasn't confirmed this payment yet. If you finished paying, check again in a minute.";
    const note = byId("paymentReturn")?.querySelector("p");
    if (note) note.textContent = text;
  }

  async function setShopOpen(open, button) {
    if (busy) return;
    busy = true;
    button.disabled = true;
    const shop = window.WashWizCurrentShop;
    const { error } = await db.client.rpc(open ? "open_my_shop" : "pause_my_shop", { p_shop: shop.id });
    busy = false;
    if (error) { button.disabled = false; message(db.errorText(error), true); return; }
    shop.status = open ? "Active" : "Paused";
    render();
    message(open ? "Your shop is open. Customers can now find and book it." : "Your shop is paused and hidden from customers.");
  }

  root.addEventListener("click", event => {
    if (event.target.closest("#billingStart") || event.target.closest("#billingResend")) {
      showingForm = true;
      render();
      byId("applyName")?.focus();
      return;
    }
    if (event.target.closest("[data-billing-back]")) { showingForm = false; render(); return; }
    const pay = event.target.closest("[data-pay]");
    if (pay) { payForPlan(pay); return; }
    const check = event.target.closest("#checkPayment");
    if (check) { checkPayment(check); return; }
    const freeDay = event.target.closest("#startFreeDay");
    if (freeDay) { startFreeDay(freeDay); return; }
    const openButton = event.target.closest("#openShop");
    if (openButton) { setShopOpen(true, openButton); return; }
    const pauseButton = event.target.closest("#pauseShop");
    if (pauseButton) setShopOpen(false, pauseButton);
  });

  root.addEventListener("submit", event => {
    if (event.target.id !== "applyForm") return;
    event.preventDefault();
    if (!busy) sendApplication();
  });

  document.addEventListener("washwiz:data", async () => {
    if (showingForm || busy) return;
    if (!plans.length) await loadPlans();
    if (window.WashWizRole === "owner" && window.WashWizCurrentShop) await loadOwnerExtras();
    render();
  });
})();
