const menu = document.querySelector('.menu');
const links = document.querySelector('.links');
menu?.addEventListener('click', () => {
  const open = links.classList.toggle('open');
  menu.setAttribute('aria-expanded', String(open));
});
const navItems = [...document.querySelectorAll('.links a')];
const setActiveNav = id => navItems.forEach(link => link.classList.toggle('active', link.getAttribute('href') === `#${id}`));

navItems.forEach(link => link.addEventListener('click', () => {
  links.classList.remove('open');
  setActiveNav(link.getAttribute('href').slice(1));
}));

const navSections = navItems
  .map(link => document.querySelector(link.getAttribute('href')))
  .filter(Boolean);

const sectionObserver = new IntersectionObserver(entries => {
  const visibleSection = entries
    .filter(entry => entry.isIntersecting)
    .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
  if (visibleSection) setActiveNav(visibleSection.target.id);
}, { rootMargin: '-25% 0px -60% 0px', threshold: [0.05, 0.2, 0.5] });

navSections.forEach(section => sectionObserver.observe(section));
document.querySelector('.contact form')?.addEventListener('submit', event => {
  event.preventDefault();
  event.currentTarget.querySelector('output').textContent = 'Thanks! Your message is ready to be sent to the WashWiz team.';
  event.currentTarget.reset();
});
const landingFavicon = document.createElement("link");
landingFavicon.rel = "icon";
landingFavicon.type = "image/png";
landingFavicon.href = "logo-transparent.png";
document.head.appendChild(landingFavicon);

// Prices: the cards in index.html are the fallback ("Price coming soon"); here they are replaced with the live
// plans the super admin sets on Plans & prices. Any failure leaves the fallback cards, so the page always works.
const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
const PRICE_PERIOD = { monthly: " / month", yearly: " / year" };
const PRICE_LINE = {
  free_day: "24 hours to try everything, once per shop",
  monthly: "Every feature, paid monthly with GCash or QR Ph",
  yearly: "Every feature for 12 months, one payment"
};
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    document.body.appendChild(script);
  });
}

function priceText(plan) {
  const amount = plan.price === null || plan.price === undefined || plan.price === "" ? NaN : Number(plan.price);
  if (!Number.isFinite(amount)) return "Price coming soon";
  return `₱${amount.toLocaleString("en-PH", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}${PRICE_PERIOD[plan.id] || ""}`;
}

function priceCard(plan) {
  const popular = plan.id === "monthly";
  const line = PRICE_LINE[plan.id] ? `<p class="price-line">${PRICE_LINE[plan.id]}</p>` : "";
  return `<article class="price-card${popular ? " popular" : ""}" data-plan="${escapeHtml(plan.id)}"><h3 class="price-name">${escapeHtml(plan.name)}</h3>`
    + `<p class="price-amount">${escapeHtml(priceText(plan))}</p>${line}`
    + `<a class="btn ${popular ? "primary" : "soft"} price-btn" href="billing.html#register">${plan.id === "free_day" ? "Start free" : "Get started"}</a></article>`;
}

async function loadPrices() {
  const grid = document.querySelector("#prices .price-grid");
  if (!grid) return;
  try {
    if (!window.supabase) await loadScript(SUPABASE_JS);
    if (!window.WashWizDB) await loadScript("js/washwiz-db.js");
    const { data, error } = await window.WashWizDB.client.from("plans").select("id,name,price,active,sort_order").order("sort_order");
    if (error || !Array.isArray(data)) return;
    const shown = data.filter(plan => plan.active !== false);
    if (!shown.length) return;
    grid.innerHTML = shown.map(priceCard).join("");
    grid.dataset.loaded = "live";
  } catch {
    // Offline or blocked: the fallback cards stay.
  }
}
loadPrices();
