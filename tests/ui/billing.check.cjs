// Billing page and sign-in routing. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/billing.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl, ready } = require("./fake-supabase.cjs");

const DAY = 24 * 60 * 60 * 1000;
const plans = () => [
  { id: "free_day", name: "Free day", price: 0, period: "1 day", active: true, sort_order: 1 },
  { id: "monthly", name: "Monthly", price: 1499, period: "1 mon", active: true, sort_order: 2 },
  { id: "yearly", name: "Yearly", price: null, period: "1 year", active: true, sort_order: 3 }
];
const applicantUser = { id: "u-app", email: "maria@washwiz.test", aud: "authenticated", role: "authenticated" };
const applicantStaff = () => [{ user_id: "u-app", email: "maria@washwiz.test", role: "staff", status: "pending", shop_id: null, created_at: "2026-12-08T00:00:00Z" }];
const application = extra => ({
  id: "app-1", user_id: "u-app", email: "maria@washwiz.test", owner_name: "Maria Santos", phone: "0917 123 4567",
  shop_name: "Suds & Bubbles Laundry", address: "123 A.C. Cortes Ave.", area: "Mandaue City",
  answers: { running: "Yes, it's open now", washers: 6, dryers: 4, services: ["Self-service", "Pickup & delivery"], heard: "Facebook" },
  status: "submitted", decline_reason: null, created_at: "2026-12-08T06:14:00Z", updated_at: "2026-12-08T06:14:00Z", ...extra
});
const shop = extra => ({
  id: "suds", name: "Suds & Bubbles Laundry", address: "123 A.C. Cortes Ave.", status: "Paused", sort_order: 9,
  services: [{ name: "Wash & Fold", price: 150 }], addons: [], plan_id: null, plan_ends_at: null, free_day_used: false, status_before_expiry: null, ...extra
});
const ownerData = shopExtra => ({
  user: { id: "u-owner", email: "maria@washwiz.test", aud: "authenticated", role: "authenticated" },
  staff: [{ user_id: "u-owner", email: "maria@washwiz.test", role: "owner", status: "active", shop_id: "suds", name: "Maria Santos", created_at: "2026-12-08T00:00:00Z" }],
  shops: [shop(shopExtra)],
  machines: [],
  plans: plans(),
  applications: [application({ user_id: "u-owner", status: "approved", shop_id: "suds" })]
});

const rpcCalls = (calls, name) => calls.filter(call => call.path === `rpc/${name}`);
const fnCalls = calls => calls.filter(call => call.path === "functions/send-email");
const billingText = page => page.locator("#billing").textContent();

async function noSamplePrice(page, label) {
  const text = await page.locator("body").innerText();
  assert(!/sample price/i.test(text), `no sample price text (${label})`);
}

async function open(context, data, handlers, file = "billing.html") {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const { calls } = await fakeSupabase(page, data, handlers);
  const [name, query] = file.split("?");
  await page.goto(pageUrl(name) + (query ? `?${query}` : ""));
  await ready(page);
  return { page, calls, errors };
}

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- 1 · Apply (applicant, no application) ----------
    const applications = [];
    let { page, calls, errors } = await open(context, { user: applicantUser, staff: applicantStaff(), plans: plans(), applications }, {
      "rpc/submit_application": body => {
        applications.push(application({ owner_name: body.p_owner_name, shop_name: body.p_shop_name }));
        return { status: 200, body: "app-1" };
      }
    });
    await page.locator("#billingStart").waitFor();
    assert(await page.evaluate(() => document.body.classList.contains("plan-locked")), "applicant is plan-locked");
    let text = await billingText(page);
    assert(text.includes("Laundry operations"), "apply screen explains WashWiz");
    assert(text.includes("₱1,499"), "monthly price comes from plans");
    assert(text.includes("Price coming soon"), "a plan with no price says so");
    assert(text.includes("₱0"), "free day shows ₱0");
    await noSamplePrice(page, "apply");
    const lockedLinks = await page.evaluate(() => [...document.querySelectorAll(".sidebar .nav-link")]
      .filter(link => link.dataset.pageLink !== "billing")
      .map(link => getComputedStyle(link).pointerEvents));
    assert(lockedLinks.length >= 5 && lockedLinks.every(value => value === "none"), `every other link is locked: ${lockedLinks}`);
    assert(await page.locator('.sidebar [data-page-link="billing"]').isVisible(), "applicant sees Billing");
    assert.equal(await page.locator('.sidebar [data-page-link="billing"]').evaluate(link => getComputedStyle(link).pointerEvents), "auto");

    // ---------- 2 · Questions ----------
    await page.click("#billingStart");
    await page.locator("#applyForm").waitFor();
    const submit = () => page.click("#applyForm button[type=submit]");
    const formMessage = () => page.locator("#applyMessage").innerText();
    await submit();
    assert.equal((await formMessage()).trim(), "Enter your full name.");
    await page.fill("#applyName", "Maria Santos");
    await submit();
    assert.equal((await formMessage()).trim(), "Enter your mobile number.");
    await page.fill("#applyPhone", "0917 123 4567");
    await submit();
    assert.equal((await formMessage()).trim(), "Enter your shop name.");
    await page.fill("#applyShop", "Suds & Bubbles Laundry");
    await submit();
    assert.equal((await formMessage()).trim(), "Enter your shop's street address.");
    await page.fill("#applyAddress", "123 A.C. Cortes Ave.");
    await page.fill("#applyArea", "Mandaue City");
    await submit();
    assert.equal((await formMessage()).trim(), "Agree to the WashWiz terms to send your application.");
    assert.equal(rpcCalls(calls, "submit_application").length, 0, "nothing sent until the form is complete");
    const labels = await page.locator("#applyForm").innerText();
    for (const label of ["Full name", "Mobile number", "Shop name", "City / area", "Street address", "Is your shop already running?", "Washers", "Dryers",
      "Self-service", "Drop-off wash & fold", "Ironing", "Dry cleaning", "Pickup & delivery", "Business permit / DTI number", "How did you hear about WashWiz?",
      "What do you most want WashWiz to help with?"]) {
      assert(labels.includes(label), `form has "${label}"`);
    }
    await page.fill("#applyWashers", "6");
    await page.fill("#applyDryers", "4");
    await page.check('#applyForm input[name="services"][value="Self-service"]');
    await page.selectOption("#applyHeard", "Facebook");
    // The terms are a real page, opened beside the form so nothing typed is lost.
    const termsLink = page.locator(".billing-terms a");
    assert.equal(await termsLink.getAttribute("href"), "terms.html", "terms link goes to terms.html");
    assert.equal(await termsLink.getAttribute("target"), "_blank", "terms open in a new tab");
    const termsPage = await context.newPage();
    await termsPage.goto(pageUrl("terms.html"));
    const termsText = await termsPage.locator("main").innerText();
    for (const part of ["Approval", "Plans and payment", "PHP 499", "PHP 4,990", "Your data", "Data Privacy Act"]) {
      assert(termsText.includes(part), `terms cover "${part}"`);
    }
    await termsPage.close();
    await page.check("#applyTerms");
    await submit();
    await page.locator("#billingWaiting").waitFor();
    const sent = rpcCalls(calls, "submit_application")[0].body;
    assert.equal(sent.p_owner_name, "Maria Santos");
    assert.equal(sent.p_shop_name, "Suds & Bubbles Laundry");
    assert.equal(sent.p_address, "123 A.C. Cortes Ave.");
    assert.equal(sent.p_area, "Mandaue City");
    assert.equal(sent.p_answers.washers, 6);
    assert.deepEqual(sent.p_answers.services, ["Self-service"]);
    assert.equal(sent.p_answers.heard, "Facebook");
    assert.deepEqual(errors, [], "no page errors (apply)");
    await page.close();

    // An applicant opening the dashboard ends on Billing.
    ({ page } = await open(context, { user: applicantUser, staff: applicantStaff(), plans: plans(), applications: [] }, {}, "dashboard.html"));
    await page.waitForURL(/billing\.html/, { timeout: 15000 });
    await page.close();

    // ---------- 3 · Waiting ----------
    ({ page, errors } = await open(context, { user: applicantUser, staff: applicantStaff(), plans: plans(), applications: [application()] }));
    await page.locator("#billingWaiting").waitFor();
    text = await billingText(page);
    assert(text.includes("Application sent"), "waiting banner");
    assert(text.includes("maria@washwiz.test"), "waiting shows the email we'll write to");
    assert(text.includes("6 washers, 4 dryers"), "waiting summarizes the answers");
    await noSamplePrice(page, "waiting");
    assert.deepEqual(errors, [], "no page errors (waiting)");
    await page.close();

    // ---------- 3b · Declined ----------
    ({ page, errors } = await open(context, { user: applicantUser, staff: applicantStaff(), plans: plans(),
      applications: [application({ status: "declined", decline_reason: "Please add your business permit number." })] }));
    await page.locator("#billingDeclined").waitFor();
    assert((await billingText(page)).includes("Please add your business permit number."), "declined shows the reason");
    await page.click("#billingResend");
    await page.locator("#applyForm").waitFor();
    assert.equal(await page.inputValue("#applyShop"), "Suds & Bubbles Laundry", "resend form is prefilled");
    assert.equal(await page.inputValue("#applyWashers"), "6", "resend keeps the answers");
    assert.deepEqual(errors, [], "no page errors (declined)");
    await page.close();

    // ---------- 4 · Approved, no plan yet ----------
    ({ page, calls, errors } = await open(context, ownerData({}), {
      "rpc/start_free_day": () => ({ status: 200, body: new Date(Date.now() + DAY).toISOString() }),
      "functions/create-checkout": () => ({ status: 503, body: { error: "Payments aren't set up yet." } })
    }));
    await page.locator("#billingApproved").waitFor();
    text = await billingText(page);
    assert(text.includes("You're approved, Maria!"), "approved banner uses the first name");
    assert(await page.evaluate(() => document.body.classList.contains("plan-locked")), "owner without a plan is plan-locked");
    const monthly = page.locator('[data-plan-card="monthly"] button');
    assert.equal((await monthly.innerText()).trim(), "Pay ₱1,499 with GCash / QR Ph", "monthly pays its real price");
    assert(await monthly.isEnabled(), "monthly can be bought");
    const yearly = page.locator('[data-plan-card="yearly"] button');
    assert(await yearly.isDisabled(), "yearly has no price yet");
    assert.equal((await yearly.innerText()).trim(), "Not on sale yet");
    await noSamplePrice(page, "approved");
    // Payments not set up: the owner is told, nothing is shown as paid, and the button works again.
    await monthly.click();
    await page.waitForFunction(() => document.getElementById("billingMessage")?.textContent.includes("set up"));
    assert.equal((await page.locator("#billingMessage").textContent()).trim(), "Payments aren't set up yet.");
    assert(await monthly.isEnabled(), "pay button usable again after an error");
    await page.locator("#startFreeDay").dblclick();
    await page.waitForFunction(() => document.getElementById("billingMessage")?.textContent.includes("free day"));
    await page.waitForTimeout(300);
    assert.equal(rpcCalls(calls, "start_free_day").length, 1, "double-click starts the free day once");
    assert.deepEqual(rpcCalls(calls, "start_free_day")[0].body, { p_shop: "suds" });
    assert.equal(fnCalls(calls).length, 1, "first plan sends one thank-you email");
    assert.deepEqual(fnCalls(calls)[0].body, { template: "thank_you", shop_id: "suds" });
    assert.deepEqual(errors, [], "no page errors (approved)");
    await page.close();

    // An owner without a plan opening the dashboard ends on Billing.
    ({ page } = await open(context, ownerData({}), {}, "dashboard.html"));
    await page.waitForURL(/billing\.html/, { timeout: 15000 });
    await page.close();

    // ---------- 5 · Active ----------
    const ends = new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString();
    const activeData = ownerData({ plan_id: "free_day", plan_ends_at: ends, free_day_used: true });
    activeData.machines = [{ shop_id: "suds", id: "W1", type: "washer", size: "large", label: "Washer 1", status: "available", price: 60, sort_order: 1 }];
    ({ page, calls, errors } = await open(context, activeData));
    await page.locator("#billingActive").waitFor();
    text = await billingText(page);
    assert(!(await page.evaluate(() => document.body.classList.contains("plan-locked"))), "active plan unlocks the menu");
    assert(text.includes("Current plan") && text.includes("Free day"), "current plan shown");
    assert(text.includes("No payments yet."), "payment history is honest");
    assert(text.includes("1 machine"), "checklist counts machines");
    assert(!text.includes("Start free day"), "free day can't be started twice");
    await page.click("#openShop");
    await page.waitForFunction(() => document.getElementById("billingMessage")?.textContent.length > 0);
    assert.deepEqual(rpcCalls(calls, "open_my_shop")[0].body, { p_shop: "suds" });
    await noSamplePrice(page, "active");
    assert.deepEqual(errors, [], "no page errors (active)");
    await page.close();

    // ---------- Expired ----------
    const expiredData = ownerData({ plan_id: "free_day", plan_ends_at: new Date(Date.now() - DAY).toISOString(), free_day_used: true, status: "Expired", status_before_expiry: "Active" });
    ({ page, errors } = await open(context, expiredData));
    await page.locator("#billingExpired").waitFor();
    text = await billingText(page);
    assert(text.includes("Your plan has ended. Renew to reopen your shop."), "expired banner");
    assert(!text.includes("Start free day"), "used free day isn't offered again");
    assert.deepEqual(errors, [], "no page errors (expired)");
    await page.close();

    // ---------- 6 · Pay with GCash / QR Ph, payment history ----------
    const payData = ownerData({ plan_id: "monthly", plan_ends_at: ends, free_day_used: true, status: "Active" });
    payData.payments = [
      { id: "p-test", user_id: "u-owner", shop_id: "suds", plan_id: "monthly", amount: 1499, currency: "PHP", method: "qrph", status: "paid",
        checkout_session_id: "cs_1", payment_id: "pay_1", reference: "WW-AAAA1111", livemode: false,
        paid_at: new Date(Date.now() - 2 * DAY).toISOString(), created_at: new Date(Date.now() - 2 * DAY).toISOString() },
      { id: "p-live", user_id: "u-owner", shop_id: "suds", plan_id: "monthly", amount: 1499, currency: "PHP", method: "gcash", status: "paid",
        checkout_session_id: "cs_2", payment_id: "pay_2", reference: "WW-BBBB2222", livemode: true,
        paid_at: new Date(Date.now() - DAY).toISOString(), created_at: new Date(Date.now() - DAY).toISOString() }
    ];
    ({ page, calls, errors } = await open(context, payData, {
      "functions/create-checkout": () => ({ status: 200, body: { checkout_url: "https://checkout.paymongo.com/cs_test_check", payment_id: "p-x" } })
    }));
    await page.route("https://checkout.paymongo.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>PayMongo</title><h1>PayMongo checkout</h1>" }));
    await page.locator("#paymentHistory").waitFor();
    assert.equal(await page.locator("#paymentHistory tbody tr").count(), 2, "two payments listed");
    assert.equal(await page.locator("#paymentHistory .billing-test-badge").count(), 1, "one Test badge");
    assert.equal((await page.locator("#paymentHistory .billing-test-badge").textContent()).trim(), "Test");
    const history = await page.locator("#paymentHistory").textContent();
    for (const word of ["GCash", "QR Ph", "Paid", "WW-AAAA1111", "WW-BBBB2222", "₱1,499"]) assert(history.includes(word), `history shows ${word}`);
    const firstRow = await page.locator("#paymentHistory tbody tr").first().textContent();
    assert(firstRow.includes("WW-BBBB2222"), "newest payment first");
    await page.click('[data-pay="monthly"]');
    await page.waitForURL(/checkout\.paymongo\.com/, { timeout: 15000 });
    const checkout = calls.filter(call => call.path === "functions/create-checkout");
    assert.equal(checkout.length, 1);
    assert.equal(checkout[0].body.shop_id, "suds");
    assert.equal(checkout[0].body.plan_id, "monthly");
    assert(String(checkout[0].body.return_to).endsWith("billing.html"), "return_to is the Billing page");
    assert.deepEqual(errors, [], "no page errors (pay)");
    await page.close();

    // Back from PayMongo before it confirms: waiting, never "paid"; Check again asks PayMongo.
    const pendingRow = (id, extra) => ({ id, user_id: "u-owner", shop_id: "suds", plan_id: "monthly", amount: 1499, currency: "PHP", method: null,
      status: "pending", checkout_session_id: `cs_${id}`, payment_id: null, reference: "WW-CCCC3333", livemode: null, paid_at: null,
      created_at: new Date().toISOString(), ...extra });
    const returnData = ownerData({ plan_id: "monthly", plan_ends_at: ends, free_day_used: true, status: "Active" });
    returnData.payments = [pendingRow("p-new")];
    ({ page, calls, errors } = await open(context, returnData, {
      "functions/create-checkout": body => {
        const row = returnData.payments.find(item => item.id === body.payment_id);
        Object.assign(row, { status: "paid", method: "gcash", livemode: false, payment_id: "pay_new", paid_at: new Date().toISOString() });
        return { status: 200, body: { status: "paid" } };
      }
    }, "billing.html?payment=success&id=p-new"));
    await page.locator("#paymentReturn.warn").waitFor();
    assert.equal((await page.locator("#paymentReturn b").textContent()).trim(), "Waiting for PayMongo to confirm your payment.");
    assert((await page.locator("#paymentHistory").textContent()).includes("Waiting for PayMongo"), "history says waiting");
    assert(!(await page.locator("#paymentHistory").textContent()).includes("Paid"), "nothing shown as paid");
    await page.click("#checkPayment");
    await page.locator("#paymentReturn.ok").waitFor({ timeout: 15000 });
    assert((await page.locator("#paymentReturn b").textContent()).startsWith("Payment confirmed. Your plan runs until"), "confirmed after PayMongo says paid");
    assert.deepEqual(calls.filter(call => call.path === "functions/create-checkout").at(-1).body, { payment_id: "p-new" });
    assert(!page.url().includes("payment="), "the return address is cleaned up");
    assert.deepEqual(errors, [], "no page errors (return)");
    await page.close();

    const cancelData = ownerData({ plan_id: "monthly", plan_ends_at: ends, free_day_used: true, status: "Active" });
    cancelData.payments = [pendingRow("p-gone")];
    ({ page, errors } = await open(context, cancelData, {}, "billing.html?payment=cancelled&id=p-gone"));
    await page.locator("#paymentReturn.warn").waitFor();
    assert.equal((await page.locator("#paymentReturn b").textContent()).trim(), "Payment not completed.");
    assert.deepEqual(errors, [], "no page errors (cancelled)");
    await page.close();

    // First payment ever (no plan yet): the owner lands back on the locked Billing page and still sees the waiting banner.
    const firstData = ownerData({});
    firstData.payments = [pendingRow("p-first")];
    ({ page, errors } = await open(context, firstData, {}, "billing.html?payment=success&id=p-first"));
    await page.locator("#paymentReturn.warn").waitFor();
    assert(await page.locator("#billingApproved").isVisible(), "still the approved screen until PayMongo confirms");
    assert(await page.evaluate(() => document.body.classList.contains("plan-locked")), "still locked until PayMongo confirms");
    assert(page.url().includes("payment=success"), "the return address is kept while waiting");
    assert.deepEqual(errors, [], "no page errors (first payment)");
    await page.close();

    // Free day switched off by the super admin: no Free day card.
    const noFreeDay = ownerData({});
    noFreeDay.plans = plans().map(plan => plan.id === "free_day" ? { ...plan, active: false } : plan);
    ({ page } = await open(context, noFreeDay));
    await page.locator("#billingApproved").waitFor();
    assert.equal(await page.locator('[data-plan-card="free_day"]').count(), 0, "no Free day card when it's off");
    await page.close();

    // ---------- Staff ----------
    const staffData = shopExtra => ({
      user: { id: "u-staff", email: "ana@washwiz.test", aud: "authenticated", role: "authenticated" },
      staff: [{ user_id: "u-staff", email: "ana@washwiz.test", role: "staff", status: "active", shop_id: "suds", name: "Ana", created_at: "2026-12-08T00:00:00Z" }],
      shops: [shop(shopExtra)], plans: plans()
    });
    ({ page } = await open(context, staffData({}), {}, "dashboard.html"));
    assert.equal((await page.locator("#authMessage").innerText()).trim(), "This shop's plan isn't active. Ask the owner to check Billing.");
    await page.close();

    ({ page, errors } = await open(context, staffData({ plan_id: "free_day", plan_ends_at: new Date(Date.now() - DAY).toISOString(), status: "Expired" }), {}, "dashboard.html"));
    await page.locator("#app:not(.hidden)").waitFor();
    assert((await page.locator("#planBanner").innerText()).includes("finish bookings already in progress"), "staff of an expired shop can finish work");
    assert(!(await page.locator('.sidebar [data-page-link="billing"]').isVisible()), "staff never see Billing");
    assert.deepEqual(errors, [], "no page errors (staff expired)");
    await page.close();

    ({ page } = await open(context, staffData({ plan_id: "free_day", plan_ends_at: new Date(Date.now() + DAY).toISOString(), status: "Active" }), {}, "billing.html"));
    await page.waitForURL(/dashboard\.html/, { timeout: 15000 });
    await page.close();

    console.log("PASS billing");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error("FAIL billing:", error.message); process.exit(1); });
