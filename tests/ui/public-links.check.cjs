// The sign-in card leads back to the public site and can show the password; the home page has the team photos and Facebook.
// Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/public-links.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- sign-in card ----------
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await fakeSupabase(page, { user: null, adminUser: null });
    await page.goto(pageUrl("dashboard.html"));
    await page.waitForSelector("#auth:not(.hidden)", { timeout: 15000 });
    const back = page.locator('#auth a.auth-back');
    assert(await back.isVisible(), "Back to home shows on the sign-in card");
    assert.equal(await back.getAttribute("href"), "index.html");
    assert(/back to home/i.test(await back.innerText()), "it says where it goes");
    assert.equal(await back.evaluate(node => Boolean(node.closest(".auth-card"))), false, "it sits outside the card");
    const [link, card] = [await back.boundingBox(), await page.locator(".auth-card").boundingBox()];
    assert(link.y + link.height <= card.y && link.x >= card.x + card.width / 2, "it sits above the card, toward the top right");

    for (const [tab, input] of [["login", "#facilityLoginPassword"], ["register", "#facilityPassword"]]) {
      await page.click(`[data-auth-tab="${tab}"]`);
      const toggle = page.locator(`${input} + [data-toggle-password]`);
      assert(await toggle.isVisible(), `eye shows on the ${tab} password`);
      await page.fill(input, "secret-123");
      assert.equal(await page.getAttribute(input, "type"), "password", "hidden at first");
      assert.equal(await toggle.getAttribute("aria-label"), "Show password");
      await toggle.click();
      assert.equal(await page.getAttribute(input, "type"), "text", `shown after the eye (${tab})`);
      assert.equal(await toggle.getAttribute("aria-label"), "Hide password");
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
      assert.equal(await page.inputValue(input), "secret-123", "the typed password is kept");
      await toggle.click();
      assert.equal(await page.getAttribute(input, "type"), "password", `hidden again (${tab})`);
    }
    assert.deepEqual(errors, [], "no page errors (sign-in)");
    await page.close();

    // ---------- home page ----------
    const home = await context.newPage();
    await home.goto(pageUrl("index.html"));
    const photos = home.locator(".team-grid img.team-photo");
    assert.equal(await photos.count(), 5, "five team photos");
    await photos.last().scrollIntoViewIfNeeded();
    await home.waitForFunction(() => [...document.querySelectorAll(".team-grid img.team-photo")].every(img => img.complete && img.naturalWidth > 0), null, { timeout: 10000 });
    assert.equal(await home.getAttribute('.footer-socials a[aria-label*="Facebook"]', "href"), "https://www.facebook.com/people/WashWiz-Cebu/61597342602790/");
    await home.close();
    console.log("public links: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
