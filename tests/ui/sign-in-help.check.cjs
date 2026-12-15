// The facility sign-in explains what went wrong and how to get in: expired email links, unconfirmed emails,
// wrong passwords, emails that already have an account, and a forgotten password.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/sign-in-help.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const applicant = { id: "u-new", email: "new@washwiz.test", aud: "authenticated", role: "authenticated" };
const staff = [{ user_id: "u-new", email: "new@washwiz.test", role: "staff", status: "pending", shop_id: null, created_at: "2026-12-15T00:00:00Z" }];
const plans = [{ id: "free_day", name: "Free day", price: 0, period: "1 day", active: true, sort_order: 1 }];
const authError = (code, msg) => () => ({ status: 400, body: { code: 400, error_code: code, msg } });
const authShown = page => page.waitForSelector("#auth:not(.hidden)", { timeout: 15000 });
const message = page => page.locator("#authMessage").innerText();
const settled = page => page.waitForFunction(() => {
  const text = document.getElementById("authMessage")?.textContent || "";
  return text && !/^(Signing in|Sending|Creating|Saving)/.test(text);
}, null, { timeout: 10000 });

async function open(context, file, handlers = {}, user = null) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const fake = await fakeSupabase(page, { user, staff, plans, applications: [] }, handlers);
  const [name, hash = ""] = file.split("#");
  await page.goto(pageUrl(name) + (hash ? `#${hash}` : ""));
  return { page, errors, calls: fake.calls };
}

async function logIn(page, email = "new@washwiz.test", password = "secret123") {
  await page.fill("#facilityLoginEmail", email);
  await page.fill("#facilityLoginPassword", password);
  await page.click('#loginForm button[type="submit"]');
  await settled(page);
}

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- 1 · An expired or used email link says so ----------
    let { page, errors } = await open(context, "billing.html#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    await authShown(page);
    assert(/expired or was already used/i.test(await message(page)), `expired link explained (got "${await message(page)}")`);
    assert.deepEqual(errors, [], "no page errors (expired link)");
    await page.close();

    // ---------- 2 · Unconfirmed email: explains, and sends a new confirmation link ----------
    let calls;
    ({ page, calls } = await open(context, "dashboard.html", { "auth/token": authError("email_not_confirmed", "Email not confirmed") }));
    await authShown(page);
    await logIn(page);
    assert(/confirm/i.test(await message(page)) && (await message(page)).includes("new@washwiz.test"), `unconfirmed explained (got "${await message(page)}")`);
    await page.click("#resendConfirmation");
    await page.waitForFunction(() => /new confirmation link/i.test(document.getElementById("authMessage").textContent), null, { timeout: 10000 });
    const resend = calls.find(call => call.path === "auth/resend");
    assert(resend, "asks Supabase to resend the confirmation email");
    assert.equal(resend.body.email, "new@washwiz.test", "resends to the typed email");
    assert.equal(resend.body.type, "signup", "resends the sign-up confirmation");
    await page.close();

    // ---------- 3 · Wrong email or password: plain words, and the forgot-password way out ----------
    ({ page } = await open(context, "dashboard.html", { "auth/token": authError("invalid_credentials", "Invalid login credentials") }));
    await authShown(page);
    await logIn(page);
    assert(/email or password is incorrect/i.test(await message(page)), `wrong password explained (got "${await message(page)}")`);
    assert(await page.locator("#forgotPassword").isVisible(), "Forgot password? is on the login form");
    await page.close();

    // ---------- 4 · Registering an email that already has an account ----------
    ({ page } = await open(context, "billing.html#register", {
      "auth/signup": () => ({ status: 200, body: { ...applicant, identities: [] } })
    }));
    await authShown(page);
    await page.fill("#facilityEmail", "new@washwiz.test");
    await page.fill("#facilityPassword", "secret123");
    await page.click('#registerForm button[type="submit"]');
    await settled(page);
    assert(/already has an account/i.test(await message(page)), `repeat sign-up explained (got "${await message(page)}")`);
    await page.close();

    // ---------- 5 · Forgot password sends a reset link back to this site ----------
    ({ page, calls } = await open(context, "dashboard.html", { "auth/recover": () => ({ status: 200, body: {} }) }));
    await authShown(page);
    await page.click("#forgotPassword");
    assert(/type your email/i.test(await message(page)), "asks for the email first");
    await page.fill("#facilityLoginEmail", "new@washwiz.test");
    await page.click("#forgotPassword");
    await page.waitForFunction(() => /reset your password/i.test(document.getElementById("authMessage").textContent), null, { timeout: 10000 });
    const recover = calls.find(call => call.path === "auth/recover");
    assert(recover, "asks Supabase for a reset email");
    assert.equal(recover.body.email, "new@washwiz.test", "reset email goes to the typed address");
    assert(/redirect_to=.*dashboard\.html/.test(decodeURIComponent(recover.query)), `reset link returns to this site (${recover.query})`);
    await page.close();

    // ---------- 6 · The reset link opens a "set a new password" form, then the account ----------
    const hash = `#access_token=reset-token&expires_at=${Math.floor(Date.now() / 1000) + 3600}&expires_in=3600&refresh_token=reset-refresh&token_type=bearer&type=recovery`;
    ({ page, calls, errors } = await open(context, `dashboard.html${hash}`, {
      "auth/user": body => ({ status: 200, body: applicant })
    }));
    await page.waitForSelector("#newPasswordForm:not(.hidden)", { timeout: 15000 });
    assert(await page.locator("#loginForm").evaluate(form => form.classList.contains("hidden")), "login form hidden while setting a new password");
    await page.fill("#newPassword", "brand-new-pass");
    await page.click('#newPasswordForm button[type="submit"]');
    await page.waitForSelector("#app:not(.hidden)", { timeout: 15000 });
    const update = calls.find(call => call.method === "PUT" && call.path === "auth/user");
    assert(update && update.body.password === "brand-new-pass", "saves the new password");
    assert.deepEqual(errors, [], "no page errors (reset)");
    await page.close();

    console.log("sign-in help: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
