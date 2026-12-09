# Home page Prices section — design

Date: 2026-12-09 · Size: small change

## Why

People landing on the WashWiz home page should see what WashWiz costs a shop
before they sign up. The menu link added earlier ("Billing") pointed straight at
the facility Billing page; for a visitor it should read "Prices", show the plans,
and lead into registering.

## Goals

- The home page menu says **Prices** (replacing "Billing").
- Clicking it scrolls to a new **Prices** section on the home page, the same way
  Home, Features, About and Contact scroll to their sections.
- The section shows the three active plans with their **live** prices from the
  `plans` table (Plans & prices): today Free day ₱0, Monthly ₱499, Yearly ₱4,990.
- Every plan button opens the Billing page with the **Register** tab already selected.

## Non-goals

- No paying from the home page. Paying stays on Billing, after register → apply → approve.
- No new plans (the ₱999 Business plan is only mentioned in the deck as "next").
- No changes to Billing, Plans & prices, or the payment flow.

## Anti-goals

- The home page must never show a price that differs from Billing.
- A slow or failed price load must not break or blank the rest of the home page.

## Approaches considered

1. **Prices section on the home page, live prices — chosen.** Matches how the
   other menu items work and how the user picked option A in the mockups; prices
   always agree with Billing because both read the same table.
2. Prices section with typed-in prices — rejected: simpler, but goes stale and can
   disagree with Billing whenever a price changes.
3. "Prices" jumps straight to the Register form with a price strip — rejected in the
   mockups: visitors leave the home page before seeing the plans properly.

## Decided

- Menu: Home · Features · About · **Prices** · Contact (Prices before Contact, as in mockup A),
  linking to `#prices`, and highlighted like the others while its section is on screen.
- Section placed after About, before Contact. Eyebrow "SIMPLE PRICING", heading
  "Start free. *Pay when you're ready.*", three cards in the home page's existing style,
  Monthly highlighted.
- Card contents: plan name, price (`₱0`, `₱499 / month`, `₱4,990 / year`), one short line,
  button. Free day button "Start free"; Monthly and Yearly "Get started".
- A plan with no price shows "Price coming soon" (same wording as Billing); inactive plans are hidden.
- Buttons go to `billing.html#register`; Billing reads `#register` and selects the Register tab.
  (Signed-out visitors already see the sign-in form on Billing after today's change.)
- The home page loads the Supabase client and `js/washwiz-db.js`, like customer.html and billing.html,
  and reads `plans` with the public (anon) key — `plans` is already readable by everyone.
- If the load fails, the cards stay with "Price coming soon" and the buttons still work.
- Mobile: the cards stack in one column, like the Features cards.

## Left to the builder

- Exact card copy lines, spacing and where the price-loading code lives (`landing.js` is the natural home).
- How the Register tab is selected from `#register` inside app.js's existing tab code.
