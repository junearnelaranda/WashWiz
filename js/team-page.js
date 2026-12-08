"use strict";

// Staff page (owners only): add counter staff, turn them off or on, remove them.
// Logins are created by the manage-staff server function; the database only lets owners see their own staff.
(() => {
  const db = window.WashWizDB;
  const esc = db.escape;
  const MAX_STAFF = 20;
  let staff = [];
  let busy = false;

  byId("team").innerHTML = `
    <section class="settings-section">
      <div class="settings-section-head">
        <div><h3>Your staff</h3><p id="teamCount">Loading staff...</p></div>
      </div>
      <div id="teamList" class="settings-store-list team-list"></div>
    </section>
    <section class="settings-section">
      <div class="settings-section-head">
        <div><h3>Add a staff member</h3><p>They sign in on the Facility login with this email and starting password. Staff handle bookings, customers and machine status. They can't change prices, machines, revenue or settings.</p></div>
      </div>
      <form id="teamForm" class="team-form" novalidate>
        <div class="settings-fields">
          <label>Full name<input id="teamName" name="teamName" maxlength="80" autocomplete="off"></label>
          <label>Email<input id="teamEmail" name="teamEmail" type="email" maxlength="120" autocomplete="off"></label>
          <label>Starting password<input id="teamPassword" name="teamPassword" type="password" autocomplete="new-password"><small>At least 8 characters. Give it to them in person.</small></label>
        </div>
        <div class="settings-actions team-form-actions"><button class="primary-btn" type="submit">${dashboardIcon("plus")}Add staff</button></div>
      </form>
    </section>
    <p id="teamMessage" class="settings-feedback" role="status" aria-live="polite"></p>`;

  function message(text, error = false) {
    byId("teamMessage").textContent = text;
    byId("teamMessage").classList.toggle("error", error);
  }

  const initials = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const joined = value => new Date(value).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

  function render() {
    byId("teamCount").textContent = `${staff.length} of ${MAX_STAFF} staff accounts`;
    byId("teamList").innerHTML = staff.length ? staff.map(person => {
      const active = person.status === "active";
      return `<article class="settings-store team-member" data-staff-id="${esc(person.user_id)}">
        <span class="settings-store-icon team-initials" aria-hidden="true">${esc(initials(person.name || person.email))}</span>
        <div class="settings-store-copy"><h4>${esc(person.name || person.email)}</h4><p>${esc(person.email)} / Added ${esc(joined(person.created_at))}</p></div>
        <span class="status-pill ${active ? "success" : "warning"}">${active ? "Active" : "Turned off"}</span>
        <div class="settings-actions">
          <button type="button" class="secondary-btn" data-team-status="${active ? "disabled" : "active"}">${active ? "Turn off" : "Turn on"}</button>
          <button type="button" class="secondary-btn team-remove" data-team-remove>Remove</button>
        </div>
      </article>`;
    }).join("") : '<p class="empty-state compact-empty">No staff yet. Add your first staff member below.</p>';
  }

  async function load() {
    const shopId = window.WashWizCurrentShop?.id;
    if (!shopId) return;
    const { data, error } = await db.client.from("staff").select("user_id,name,email,status,created_at")
      .eq("shop_id", shopId).eq("role", "staff").order("created_at");
    if (error) { message(db.errorText(error), true); return; }
    staff = data || [];
    render();
  }

  // Calls manage-staff and returns the function's own error text when it refuses.
  async function manage(body) {
    const { data, error } = await db.client.functions.invoke("manage-staff", { body });
    if (!error) return { data };
    let text = "Something went wrong. Please try again.";
    try { text = (await error.context.json()).error || text; } catch { /* keep the general text */ }
    return { error: text };
  }

  byId("teamForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    const name = byId("teamName").value.trim();
    const email = byId("teamEmail").value.trim();
    const password = byId("teamPassword").value;
    if (!name) { message("Enter the staff member's name.", true); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { message("Enter a valid email address.", true); return; }
    if (password.length < 8) { message("Use at least 8 characters for the starting password.", true); return; }
    if (staff.length >= MAX_STAFF) { message(`A shop can have up to ${MAX_STAFF} staff accounts.`, true); return; }
    busy = true;
    message("Adding staff...");
    const result = await manage({ action: "add", name, email, password });
    busy = false;
    if (result.error) { message(result.error, true); return; }
    byId("teamForm").reset();
    message(`${name} can now sign in with ${email}.`);
    await load();
  });

  byId("teamList").addEventListener("click", async event => {
    const row = event.target.closest("[data-staff-id]");
    if (!row || busy) return;
    const person = staff.find(item => item.user_id === row.dataset.staffId);
    if (!person) return;
    const label = person.name || person.email;
    const statusButton = event.target.closest("[data-team-status]");
    const removeButton = event.target.closest("[data-team-remove]");
    let result = null;
    if (statusButton) {
      const status = statusButton.dataset.teamStatus;
      busy = true;
      result = await manage({ action: "set_status", user_id: person.user_id, status });
      busy = false;
      if (!result.error) message(status === "active" ? `${label} can sign in again.` : `${label} is turned off and can't sign in.`);
    } else if (removeButton) {
      if (!confirm(`Remove ${label}? They won't be able to sign in anymore. Their bookings stay.`)) return;
      busy = true;
      result = await manage({ action: "remove", user_id: person.user_id });
      busy = false;
      if (!result.error) message(`${label} was removed.`);
    }
    if (!result) return;
    if (result.error) { message(result.error, true); return; }
    await load();
  });

  document.addEventListener("washwiz:data", load);
})();
