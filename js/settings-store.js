"use strict";

window.WashWizSettings = (() => {
  const key = "washwizSettings";
  const shop = () => window.WashWizCurrentShop || null;
  // The branch shown in Settings is the signed-in facility's real shop (from Supabase).
  const shopStore = () => ({
    id: shop()?.id || "",
    name: shop()?.name || "",
    address: shop()?.address || "",
    hotline: shop()?.hotline || "",
    opens: shop()?.opens || "07:00",
    closes: shop()?.closes || "21:00",
    machines: Array.isArray(window.machines) ? window.machines.length : (typeof machines !== "undefined" ? machines.length : 0),
    status: shop()?.status || "Active"
  });
  const defaults = () => ({
    profile: { name: shop()?.name || "Your facility", email: window.WashWizCurrentUserEmail || "", phone: "", photo: "" },
    notifications: { support: true, alerts: true },
    stores: [shopStore()],
    selectedStore: shopStore().id,
    savedAt: ""
  });
  const escape = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const validPhoto = photo => typeof photo === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(photo);
  function load() {
    const result = defaults();
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (!saved || typeof saved !== "object") return result;
      if (shop()) { /* the live shop name wins over anything saved in this browser */ }
      else if (typeof saved.profile?.name === "string") result.profile.name = saved.profile.name;
      else if (typeof saved.profile?.firstName === "string" || typeof saved.profile?.lastName === "string") {
        result.profile.name = [saved.profile.firstName, saved.profile.lastName].filter(Boolean).join(" ");
      }
      for (const field of ["email", "phone"]) {
        if (field === "email" && window.WashWizCurrentUserEmail) continue; // the signed-in account's email wins
        if (typeof saved.profile?.[field] === "string" && saved.profile[field]) result.profile[field] = saved.profile[field];
      }
      if (validPhoto(saved.profile?.photo)) result.profile.photo = saved.profile.photo;
      for (const field of ["support", "alerts"]) {
        if (typeof saved.notifications?.[field] === "boolean") result.notifications[field] = saved.notifications[field];
      }
      if (shop()) { /* stores always come from the live shop, never from this browser */ }
      else if (Array.isArray(saved.stores)) {
        const stores = saved.stores.filter(store => store && ["id", "name", "address", "hotline", "opens", "closes"].every(field => typeof store[field] === "string") && Number.isInteger(store.machines) && store.machines >= 0 && ["Active", "Paused"].includes(store.status));
        if (stores.length) result.stores = stores;
      }
      if (result.stores.some(store => store.id === saved.selectedStore)) result.selectedStore = saved.selectedStore;
      else result.selectedStore = result.stores[0].id;
      if (typeof saved.savedAt === "string" && Number.isFinite(Date.parse(saved.savedAt))) result.savedAt = saved.savedAt;
    } catch { /* Unavailable or invalid browser storage uses the standard facility. */ }
    return result;
  }
  const initials = profile => profile.name.split(/\s+/).filter(Boolean).map(part => part[0]).join("").slice(0, 2).toUpperCase() || "WW";
  function avatar(profile) {
    return validPhoto(profile.photo) ? `<img class="facility-profile-photo" src="${profile.photo}" alt="">` : escape(initials(profile));
  }
  function apply() {
    const data = load();
    document.querySelectorAll(".topbar .avatar, .dashboard-facility .facility-initials").forEach(node => { node.innerHTML = avatar(data.profile); });
    const facilityProfile = document.querySelector(".dashboard-facility");
    if (facilityProfile) {
      facilityProfile.setAttribute("aria-label", "View facility profile");
      facilityProfile.querySelector("strong").textContent = data.profile.name;
    }
    document.querySelectorAll(".hub-initials").forEach(node => { node.textContent = initials(data.profile); });
    document.querySelectorAll(".hub-name").forEach(node => { node.textContent = data.profile.name; });
    document.body.classList.toggle("hide-support-count", !data.notifications.support);
    document.body.classList.toggle("hide-alert-indicator", !data.notifications.alerts);
  }
  function profileMarkup() {
    const { profile } = load();
    return `<div class="dashboard-profile"><span class="facility-initials">${avatar(profile)}</span><div><strong>${escape(profile.name)}</strong><small>Facility account</small></div></div><dl class="dashboard-profile-details"><div><dt>Email</dt><dd>${escape(profile.email)}</dd></div><div><dt>Access</dt><dd>Facility dashboard</dd></div></dl>`;
  }
  function save(data) {
    const next = { ...data, savedAt: new Date().toISOString() };
    localStorage.setItem(key, JSON.stringify(next));
    apply();
    return next;
  }
  window.addEventListener("storage", event => { if (event.key === key || event.key === null) apply(); });
  return { load, save, escape, initials, avatar, apply, profileMarkup };
})();
