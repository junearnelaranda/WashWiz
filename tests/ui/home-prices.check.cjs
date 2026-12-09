// Home page Prices section with live plan prices. Run: $env:NODE_PATH = ".preview-tools/node_modules"; node tests/ui/home-prices.check.cjs
const assert = require("node:assert/strict");
const { launch, fakeSupabase, pageUrl } = require("./fake-supabase.cjs");

const live = () => [
  { id: "free_day", name: "Free day", price: "0.00", active: true, sort_order: 1 },
  { id: "monthly", name: "Monthly", price: "499.00", active: true, sort_order: 2 },
  { id: "yearly", name: "Yearly", price: "4990.00", active: true, sort_order: 3 }
];
const FALLBACK = "Price coming soon";

async function open(context, plans, { viewport, failPlans = false, blockCdn = false } = {}) {
  const page = await context.newPage();
  if (viewport) await page.setViewportSize(viewport);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await fakeSupabase(page, { plans });
  if (failPlans) await page.route(/rest\/v1\/plans/, route => route.fulfill({ status: 500, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" }));
  if (blockCdn) await page.route(/supabase-js/, route => route.abort());
  await page.goto(pageUrl("index.html"));
  await page.waitForSelector("#prices .price-card", { timeout: 10000 });
  return { page, errors };
}

const amountsOf = page => page.locator("#prices .price-amount").allTextContents().then(list => list.map(text => text.trim()));
const plansOf = page => page.locator("#prices .price-card").evaluateAll(cards => cards.map(card => card.dataset.plan));

// Waits until the live prices have replaced the fallback cards.
async function liveAmounts(page) {
  await page.waitForFunction(() => document.querySelector("#prices .price-grid")?.dataset.loaded === "live", null, { timeout: 8000 });
  return amountsOf(page);
}

(async () => {
  const { browser, context } = await launch();
  try {
    // ---------- 1 · Menu, live prices, buttons ----------
    let { page, errors } = await open(context, live());
    assert.deepEqual((await page.locator(".links a").allTextContents()).map(text => text.trim()), ["Home", "Features", "About", "Prices", "Contact"], "menu order");
    assert.equal(await page.locator('.links a:has-text("Prices")').getAttribute("href"), "#prices", "Prices links to #prices");
    assert.equal(await page.locator('.links a[href="billing.html"]').count(), 0, "no Billing link in the menu");
    assert.deepEqual(await liveAmounts(page), ["₱0", "₱499 / month", "₱4,990 / year"], "live amounts");
    assert.deepEqual((await page.locator("#prices .price-name").allTextContents()).map(text => text.trim()), ["Free day", "Monthly", "Yearly"], "plan names");
    assert(await page.locator('#prices .price-card[data-plan="monthly"]').evaluate(el => el.classList.contains("popular")), "Monthly highlighted");
    assert.deepEqual((await page.locator("#prices .price-btn").allTextContents()).map(text => text.trim()), ["Start free", "Get started", "Get started"], "button labels");
    for (const href of await page.locator("#prices .price-btn").evaluateAll(links => links.map(link => link.getAttribute("href")))) assert.equal(href, "billing.html#register", "button target");
    const order = await page.evaluate(() => [...document.querySelectorAll("main > section, body > section, section[id]")].map(section => section.id).filter(Boolean));
    assert(order.indexOf("about") < order.indexOf("prices") && order.indexOf("prices") < order.indexOf("contact"), `section order ${order}`);
    assert.deepEqual(errors, [], "no page errors (live)");
    await page.close();

    // ---------- 2 · A price change shows up (not typed in) ----------
    const changed = live(); changed[1].price = "599.00";
    ({ page, errors } = await open(context, changed));
    assert.equal((await liveAmounts(page))[1], "₱599 / month", "changed price shows");
    assert.deepEqual(errors, [], "no page errors (changed)");
    await page.close();

    // ---------- 3 · A plan turned off disappears ----------
    const off = live(); off[2].active = false;
    ({ page, errors } = await open(context, off));
    await liveAmounts(page);
    assert.deepEqual(await plansOf(page), ["free_day", "monthly"], "inactive plan hidden");
    assert.deepEqual(errors, [], "no page errors (inactive)");
    await page.close();

    // ---------- 4 · A plan with no price ----------
    const noPrice = live(); noPrice[2].price = null;
    ({ page, errors } = await open(context, noPrice));
    assert.equal((await liveAmounts(page))[2], FALLBACK, "no price says coming soon");
    assert.deepEqual(errors, [], "no page errors (no price)");
    await page.close();

    // ---------- 5 · Plans request fails ----------
    for (const [label, options] of [["plans request fails", { failPlans: true }], ["CDN blocked", { blockCdn: true }]]) {
      ({ page, errors } = await open(context, live(), options));
      await page.waitForTimeout(1500);
      assert.deepEqual(await plansOf(page), ["free_day", "monthly", "yearly"], `fallback cards (${label})`);
      assert.deepEqual(await amountsOf(page), [FALLBACK, FALLBACK, FALLBACK], `fallback amounts (${label})`);
      assert(await page.locator("#features").isVisible() && await page.locator("#contact").isVisible(), `other sections still shown (${label})`);
      for (const href of await page.locator("#prices .price-btn").evaluateAll(links => links.map(link => link.getAttribute("href")))) assert.equal(href, "billing.html#register", `button target (${label})`);
      assert.deepEqual(errors, [], `no page errors (${label})`);
      await page.close();
    }

    // ---------- 6 · Phone: cards stack, menu lists Prices ----------
    ({ page, errors } = await open(context, live(), { viewport: { width: 375, height: 800 } }));
    await liveAmounts(page);
    const boxes = await page.locator("#prices .price-card").evaluateAll(cards => cards.map(card => card.getBoundingClientRect()).map(box => ({ top: box.top, bottom: box.bottom })));
    assert(boxes[1].top >= boxes[0].bottom - 1, "cards stack on a phone");
    await page.click(".menu");
    assert(await page.locator('.links a:has-text("Prices")').isVisible(), "phone menu lists Prices");
    assert.deepEqual(errors, [], "no page errors (phone)");
    await page.close();

    console.log("home prices: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
