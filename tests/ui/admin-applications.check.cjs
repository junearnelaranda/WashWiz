// Super admin Applications page. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/admin-applications.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const now = Date.now();
const app = (id, extra) => ({
  id, user_id: `u-${id}`, email: `${id}@washwiz.test`, owner_name: "Maria Santos", phone: "0917 123 4567",
  shop_name: "Suds & Bubbles Laundry", address: "123 A.C. Cortes Ave.", area: "Mandaue City",
  answers: { running: "Yes, it's open now", washers: 6, dryers: 4, services: ["Self-service", "Pickup & delivery"], permit: "", heard: "Facebook", help: "Customers keep calling to ask." },
  status: "submitted", decline_reason: null, shop_id: null,
  created_at: new Date(now - 60000).toISOString(), updated_at: new Date(now - 60000).toISOString(), ...extra
});
const data = () => ({
  user: { id: "u-admin", email: "admin@washwiz.test" },
  staff: [{ user_id: "u-admin", email: "admin@washwiz.test", role: "admin", status: "active", shop_id: null, created_at: "2026-11-01T00:00:00Z" }],
  shops: [{ id: "bluewater", name: "Bluewater Laundry", status: "Active", sort_order: 1, services: [], addons: [], plan_id: null, plan_ends_at: "2099-12-31T00:00:00Z" }],
  plans: [{ id: "free_day", name: "Free day", price: 0, sort_order: 1 }],
  applications: [
    app("a-new"),
    app("a-old", { shop_name: "FreshPress Laundromat", owner_name: "Jose Reyes", created_at: new Date(now - 86400000).toISOString(), updated_at: new Date(now - 86400000).toISOString() }),
    app("a-yes", { shop_name: "Approved Wash", status: "approved", shop_id: "bluewater" }),
    app("a-no", { shop_name: "Declined Wash", status: "declined", decline_reason: "Please add your permit." })
  ]
});

const APPROVED_MAIL_FAILED = "Approved, but the email couldn't be sent. You can resend it from the application.";

(async () => {
  const { browser, context } = await launch();
  try {
    let emailStatus = 200;
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const { calls } = await fakeSupabase(page, data(), {
      "rpc/review_application": body => ({ status: 200, body: { application_id: body.p_id, status: body.p_approve ? "approved" : "declined", shop_id: body.p_approve ? "suds-bubbles-laundry" : null } }),
      "functions/send-email": () => emailStatus === 200 ? { status: 200, body: { ok: true } } : { status: 502, body: { error: "Email could not be sent" } }
    });
    await page.goto(pageUrl("superadmin.html"));
    await page.locator("#adminApp:not(.hidden)").waitFor({ timeout: 15000 });
    await page.locator(".admin-stats").waitFor();

    const nav = page.locator('[data-admin-view="applications"]');
    assert.equal((await page.locator("#adminAppBadge").innerText()).trim(), "2", "badge counts waiting applications");
    const order = await page.locator(".admin-nav").evaluateAll(buttons => buttons.map(button => button.dataset.adminView));
    assert.equal(order[1], "applications", "Applications comes right after Overview");

    await nav.click();
    assert.equal((await page.locator("#adminTitle").textContent()).trim(), "Applications");
    assert.equal((await page.locator('[data-app-tab="submitted"]').innerText()).trim(), "Waiting (2)");
    assert.equal((await page.locator('[data-app-tab="approved"]').innerText()).trim(), "Approved (1)");
    assert.equal((await page.locator('[data-app-tab="declined"]').innerText()).trim(), "Declined (1)");
    assert.equal(await page.locator("[data-app]").count(), 2, "waiting tab lists two");

    const detail = await page.locator("#appDetail").textContent();
    for (const label of ["Owner", "Email / mobile", "Address", "Running now?", "Machines", "Services", "Permit / DTI", "Heard about us", "Wants help with"]) {
      assert(detail.includes(label), `detail shows "${label}"`);
    }
    assert(detail.includes("6 washers, 4 dryers"), "machines summarized");
    assert(detail.includes("Not given"), "empty permit says Not given");
    assert(detail.includes("Customers keep calling to ask."), "free text shown");

    // Decline needs a reason; nothing is called without one.
    await page.click("#appDecline");
    await page.waitForFunction(() => document.getElementById("adminToast").textContent.length > 0);
    assert.equal((await page.locator("#adminToast").textContent()).trim(), "Write a reason. It's emailed to the applicant.");
    assert.equal(calls.filter(call => call.path === "rpc/review_application").length, 0, "no review without a reason");

    // Approve: review first, then the approved email.
    await page.click("#appApprove");
    await page.waitForFunction(() => document.getElementById("adminToast").textContent.includes("Approved"));
    const review = calls.filter(call => call.path === "rpc/review_application");
    assert.equal(review.length, 1);
    assert.equal(review[0].body.p_id, "a-new");
    assert.equal(review[0].body.p_approve, true);
    const mails = calls.filter(call => call.path === "functions/send-email");
    assert.deepEqual(mails.at(-1).body, { template: "approved", application_id: "a-new" });
    assert(calls.indexOf(review[0]) < calls.indexOf(mails.at(-1)), "email is sent after the review");

    // Approve again on the other one, with email failing.
    emailStatus = 502;
    await page.locator('[data-app="a-old"]').click();
    await page.click("#appApprove");
    await page.waitForFunction(text => document.getElementById("adminToast").textContent.trim() === text, APPROVED_MAIL_FAILED);
    await page.locator("#appResend").waitFor();
    emailStatus = 200;
    await page.click("#appResend");
    await page.waitForFunction(() => document.getElementById("adminToast").textContent.includes("Email sent"));
    assert.deepEqual(calls.filter(call => call.path === "functions/send-email").at(-1).body, { template: "approved", application_id: "a-old" });

    // Declined tab: the reason is there and the email can be resent.
    await page.click('[data-app-tab="declined"]');
    assert((await page.locator("#appDetail").textContent()).includes("Please add your permit."), "declined shows its reason");
    assert(await page.locator("#appResend").isVisible(), "declined email can be resent");

    // Shops table shows each shop's plan.
    await page.click('[data-admin-view="shops"]');
    const headers = await page.locator("#adminView thead th").allTextContents();
    assert(headers.includes("Plan") && headers.includes("Ends"), "shops table has Plan and Ends columns");

    assert.deepEqual(errors, [], "no page errors");
    console.log("PASS admin-applications");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error("FAIL admin-applications:", error.message); process.exit(1); });
