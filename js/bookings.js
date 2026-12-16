"use strict";

(() => {
  const pageSize = 8;
  let currentPage = 1;
  let activeStatus = "all";
  let selectedBooking = null;
  const dialog = document.createElement("dialog");
  dialog.id = "bookingDialog";
  dialog.className = "dashboard-dialog booking-dialog";
  dialog.setAttribute("aria-labelledby", "bookingDialogTitle");
  document.body.append(dialog);

  function text(value) {
    const span = document.createElement("span");
    span.textContent = String(value ?? "");
    return span.innerHTML;
  }

  function statusBadge(status) {
    const classes = { Requested: "waiting", Declined: "declined", Confirmed: "requested", Processing: "in-cycle", "In Cycle": "in-cycle", Drying: "drying", "Ready for Pickup": "completed", Completed: "completed", Paid: "paid", Cancelled: "drying" };
    return `<span class="booking-status ${classes[status] || ""}">${text(status)}</span>`;
  }

  function customerCell(booking) {
    return `<div class="booking-customer"><span class="booking-initials" aria-hidden="true">${text(supportInitials(booking.customer))}</span><div><strong>${text(booking.customer)}</strong><small>${text(booking.contact)}</small></div></div>`;
  }

  function renderPagination(totalPages) {
    const visiblePages = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
    let previous = 0;
    const numbers = [...visiblePages].filter(page => page > 0 && page <= totalPages).sort((a, b) => a - b).map(page => {
      const gap = page > previous + 1 ? '<span class="pagination-gap" aria-hidden="true">...</span>' : "";
      previous = page;
      return `${gap}<button type="button" data-booking-page="${page}" aria-label="Page ${page}" ${page === currentPage ? 'aria-current="page"' : ""}>${page}</button>`;
    }).join("");
    byId("bookingPagination").innerHTML = `<button type="button" data-booking-page="${currentPage - 1}" ${currentPage === 1 ? "disabled" : ""} aria-label="Previous page" title="Previous page">${dashboardIcon("chevron-left")}</button>${numbers}<button type="button" data-booking-page="${currentPage + 1}" ${currentPage === totalPages ? "disabled" : ""} aria-label="Next page" title="Next page">${dashboardIcon("chevron-right")}</button>`;
  }

  window.renderBookingsPage = () => {
    const query = byId("bookingSearch").value.trim().toLowerCase();
    const searched = state.bookings.map((booking, index) => ({ booking, index })).filter(({ booking }) =>
      [booking.customer, booking.contact, booking.facility, booking.machine, booking.type, booking.status, booking.time].join(" ").toLowerCase().includes(query)
    );
    document.querySelectorAll("[data-booking-status]").forEach(button => {
      const status = button.dataset.bookingStatus;
      const count = status === "all" ? searched.length : searched.filter(({ booking }) => booking.status === status).length;
      button.querySelector("[data-booking-count]").textContent = `(${count})`;
      button.classList.toggle("active", status === activeStatus);
      button.setAttribute("aria-pressed", String(status === activeStatus));
      if (status === "Paid" || status === "Declined") button.classList.toggle("hidden", !state.bookings.some(booking => booking.status === status) && activeStatus !== status);
    });
    const filtered = searched.filter(({ booking }) => activeStatus === "all" || booking.status === activeStatus);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    currentPage = Math.min(currentPage, totalPages);
    const start = (currentPage - 1) * pageSize;
    const visible = filtered.slice(start, start + pageSize);
    byId("bookingsTable").innerHTML = visible.length ? visible.map(({ booking, index }) => `
      <tr>
        <td>${customerCell(booking)}</td>
        <td><span class="booking-machine">${text(booking.machine)}</span><small>${text(booking.type)}</small></td>
        <td>${statusBadge(booking.status)}</td>
        <td class="booking-time">${text(booking.time)}</td>
        <td class="booking-total">${text(money(booking.total))}</td>
        <td><div class="booking-row-actions">${answerButtons(booking)}<button class="booking-action" type="button" data-booking-details="${index}">Details</button>${hasReceipt(booking) ? `<button class="booking-action icon-only" type="button" data-booking-receipt="${index}" aria-label="Booking receipt" title="Receipt">${dashboardIcon("receipt-text")}</button>` : ""}</div></td>
      </tr>`).join("") : `<tr><td class="booking-empty" colspan="6"><strong>${state.bookings.length ? "No matching bookings" : "No bookings yet"}</strong>${query || activeStatus !== "all" ? '<button class="booking-action" type="button" data-reset-bookings>Clear filters</button>' : '<button class="booking-action" type="button" data-route="machines">New Booking</button>'}</td></tr>`;
    byId("bookingSummary").textContent = filtered.length ? `Showing ${start + 1}-${start + visible.length} of ${filtered.length} bookings` : "Showing 0 bookings";
    byId("bookingHubStatus").textContent = `${machines.filter(machine => machine.status !== "maintenance").length} units online`;
    renderPagination(totalPages);
  };

  // ---------- Order QR on the receipt ----------
  // The QR holds the customer's order link (customer.html#verify-ORDER-ID): a phone camera opens it, and the
  // customer page's Scan QR Code reads it from a photo. Drawn with qrcode-generator, loaded the first time it is needed.
  const QR_LIBRARY = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js";
  let qrLibrary = null;
  let receiptQrReady = Promise.resolve();
  const orderLink = id => new URL(`customer.html#verify-${encodeURIComponent(id)}`, location.href).href;
  function loadQrLibrary() {
    qrLibrary ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = QR_LIBRARY;
      script.onload = () => resolve(window.qrcode);
      script.onerror = () => { qrLibrary = null; reject(new Error("QR could not load")); };
      document.head.append(script);
    });
    return qrLibrary;
  }
  async function drawReceiptQr(id) {
    const box = document.getElementById("receiptQr");
    if (!box) return;
    try {
      const qrcode = await loadQrLibrary();
      const qr = qrcode(0, "M");
      qr.addData(orderLink(id));
      qr.make();
      if (document.getElementById("receiptQr") !== box) return; // the receipt was closed or changed meanwhile
      box.innerHTML = `<img src="${qr.createDataURL(6, 12)}" alt="QR code for order ${text(id)}">`;
    } catch {
      box.innerHTML = "<small>QR could not load. Check your connection, then open the receipt again.</small>";
    }
  }

  // A customer's request waits for the shop; it only gets a receipt (and its QR) once the shop accepts it.
  const hasReceipt = booking => !["Requested", "Declined", "Cancelled"].includes(booking.status);
  const answerButtons = booking => booking.status === "Requested" && booking.id
    ? `<button class="booking-action accept" type="button" data-booking-accept="${text(booking.id)}">Accept</button><button class="booking-action decline" type="button" data-booking-decline="${text(booking.id)}">Decline</button>`
    : "";
  const DECLINE_REASONS = ["No machine available at that time", "Shop is full today", "Service isn't available right now", "Shop is closed at that time"];
  const bookingById = id => state.bookings.find(item => item.id === id);

  async function acceptBooking(button) {
    const booking = bookingById(button.dataset.bookingAccept);
    if (!booking) return;
    button.disabled = true;
    const problem = await respondToBooking(booking, true);
    if (problem) { button.disabled = false; alert(problem); return; }
    if (dialog.open) dialog.close();
  }

  function openDecline(id) {
    const booking = bookingById(id);
    if (!booking) return;
    selectedBooking = booking;
    openDialog("Decline request", `
      <div class="booking-dialog-summary">${customerCell(booking)}${statusBadge(booking.status)}</div>
      <form id="declineForm" class="decline-form" novalidate>
        <p>Tell ${text(booking.customer)} why. They see this when they check their request.</p>
        <fieldset>
          <legend>Reason</legend>
          ${DECLINE_REASONS.map(reason => `<label class="decline-choice"><input type="radio" name="reason" value="${text(reason)}"><span>${text(reason)}</span></label>`).join("")}
          <label class="decline-choice"><input type="radio" name="reason" value="other"><span>Other reason</span></label>
          <input id="declineOther" name="other" type="text" maxlength="200" placeholder="Write the reason" aria-label="Other reason">
        </fieldset>
        <p id="declineMessage" class="decline-message" role="alert"></p>
        <div class="booking-dialog-actions"><button class="booking-action" type="button" data-close-booking-dialog>Back</button><button class="primary-btn compact danger" type="submit">Decline request</button></div>
      </form>`);
  }

  async function sendDecline(form) {
    const choice = form.querySelector("input[name=reason]:checked")?.value || "";
    const reason = choice === "other" ? form.elements.other.value.trim() : choice;
    const message = form.querySelector("#declineMessage");
    if (!reason) { message.textContent = choice === "other" ? "Write the reason for the customer." : "Choose a reason for the customer."; return; }
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    const problem = await respondToBooking(selectedBooking, false, reason);
    button.disabled = false;
    if (problem) { message.textContent = problem; return; }
    dialog.close();
  }

  function openDialog(title, content, receipt = false) {
    dialog.innerHTML = `<div class="dashboard-dialog-head"><h3 id="bookingDialogTitle">${title}</h3><button class="icon-btn" type="button" data-close-booking-dialog aria-label="Close dialog" title="Close">${dashboardIcon("x")}</button></div>${content}`;
    document.body.classList.toggle("booking-receipt-print", receipt);
    if (!dialog.open) dialog.showModal();
  }

  function openBooking(index, receipt) {
    selectedBooking = state.bookings[index];
    if (!selectedBooking) return;
    const booking = selectedBooking;
    const machine = machines.find(item => item.id === booking.machine);
    openDialog(receipt ? "Booking receipt" : "Booking details", `
      <div class="booking-dialog-summary">${customerCell(booking)}${statusBadge(booking.status)}</div>
      <dl class="booking-record">
        <div><dt>Facility</dt><dd>${text(booking.facility || facility.shop?.name || "")}</dd></div>
        <div><dt>Machine</dt><dd>${text(booking.machine)} / ${text(machine?.label || booking.type)}</dd></div>
        ${machine ? `<div><dt>Capacity</dt><dd>${text(machine.load)}</dd></div>` : ""}
        <div><dt>Booking time</dt><dd>${text(booking.time)}</dd></div>
        ${booking.id ? `<div><dt>Reference</dt><dd>${text(booking.id)}</dd></div>` : ""}
        ${booking.notes ? `<div><dt>Customer notes</dt><dd>${text(booking.notes)}</dd></div>` : ""}
        ${booking.status === "Declined" && booking.declineReason ? `<div><dt>Declined because</dt><dd>${text(booking.declineReason)}</dd></div>` : ""}
        <div class="receipt-total"><dt>Total</dt><dd>${text(money(booking.total))}</dd></div>
      </dl>
      ${receipt && booking.id ? `<div class="receipt-qr"><div id="receiptQr" class="receipt-qr-code" aria-live="polite"><small>Loading QR...</small></div>
        <p><strong>Scan to check your order</strong><span>Open your phone camera, or tap Scan QR Code on the WashWiz customer page.</span><span>Order ID <b>${text(booking.id)}</b></span></p></div>` : ""}
      ${receipt ? "" : `<form class="booking-update-form" data-booking-update>
        <label>Status<select name="status">${(window.WashWizDB.STATUSES.includes(booking.status) ? window.WashWizDB.STATUSES : [booking.status, ...window.WashWizDB.STATUSES]).map(status => `<option ${status === booking.status ? "selected" : ""}>${text(status)}</option>`).join("")}</select></label>
        <label>Machine<select name="machine"><option value="Unassigned">Unassigned</option>${machines.map(item => `<option value="${text(item.id)}" ${item.id === booking.machine ? "selected" : ""}>${text(item.id)} / ${text(item.label)}${item.status !== "available" && item.id !== booking.machine ? ` (${text(item.status)})` : ""}</option>`).join("")}</select></label>
        <small id="machineStatusHint" class="booking-update-note machine-status-hint hidden" aria-live="polite"></small>
        <label>Total (PHP)<input name="total" type="number" min="0" step="1" value="${text(booking.total)}"></label>
        <button class="primary-btn compact" type="submit">Save changes</button>
        <small class="booking-update-note">The customer sees status changes on their order page right away.</small>
      </form>`}
      <div class="booking-dialog-actions">${receipt ? `<button class="booking-action" type="button" data-download-booking>${dashboardIcon("download")}Download</button><button class="booking-action" type="button" data-print-booking>${dashboardIcon("printer")}Print</button>` : `${answerButtons(booking)}${hasReceipt(booking) ? `<button class="booking-action" type="button" data-booking-receipt="${index}">${dashboardIcon("receipt-text")}Receipt</button>` : ""}`}</div>`, receipt);
    receiptQrReady = receipt && booking.id ? drawReceiptQr(booking.id) : Promise.resolve();
  }

  function downloadReceipt() {
    if (!selectedBooking) return;
    const booking = selectedBooking;
    const receipt = ["WashWiz - Booking Receipt", booking.facility || facility.shop?.name || "", "", `Customer: ${booking.customer}`, `Contact: ${booking.contact}`, `Machine: ${booking.machine} (${booking.type})`, `Status: ${booking.status}`, `Time: ${booking.time}`, "", `Total: ${money(booking.total)}`,
      ...(booking.id ? ["", `Order ID: ${booking.id}`, `Check your order: ${orderLink(booking.id)}`] : [])].join("\r\n");
    const url = URL.createObjectURL(new Blob([receipt], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${booking.machine}-receipt.txt`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function closeMenu() {
    document.querySelector(".sidebar").classList.remove("open");
    byId("menuToggle").setAttribute("aria-expanded", "false");
  }

  byId("bookingSearch").addEventListener("input", () => { currentPage = 1; window.renderBookingsPage(); });
  document.addEventListener("click", event => {
    const filter = event.target.closest("[data-booking-status]");
    if (filter) { activeStatus = filter.dataset.bookingStatus; currentPage = 1; window.renderBookingsPage(); }
    if (event.target.closest("[data-reset-bookings]")) {
      byId("bookingSearch").value = "";
      activeStatus = "all";
      currentPage = 1;
      window.renderBookingsPage();
    }
    const pageButton = event.target.closest("[data-booking-page]");
    if (pageButton && !pageButton.disabled) {
      currentPage = Number(pageButton.dataset.bookingPage);
      window.renderBookingsPage();
      byId("bookingPagination").querySelector('[aria-current="page"]').focus({ preventScroll: true });
    }
    const details = event.target.closest("[data-booking-details]");
    if (details) openBooking(Number(details.dataset.bookingDetails), false);
    const accept = event.target.closest("[data-booking-accept]");
    if (accept && !accept.disabled) acceptBooking(accept);
    const decline = event.target.closest("[data-booking-decline]");
    if (decline) openDecline(decline.dataset.bookingDecline);
    const receipt = event.target.closest("[data-booking-receipt]");
    if (receipt) openBooking(Number(receipt.dataset.bookingReceipt), true);
    if (event.target.closest("[data-close-booking-dialog]")) dialog.close();
    if (event.target.closest("[data-download-booking]")) downloadReceipt();
    if (event.target.closest("[data-print-booking]")) receiptQrReady.then(() => window.print()); // print once the QR is drawn

    const action = event.target.closest("[data-dashboard-dialog]")?.dataset.dashboardDialog;
    if (action === "search") { setRoute("bookings"); byId("bookingSearch").focus(); }
    if (action === "alerts") {
      const alerts = machines.filter(machine => machine.status === "maintenance");
      openDialog("System alerts", alerts.map(machine => `<div class="booking-alert">${dashboardIcon("triangle-alert")}<div><strong>${text(machine.id)} / ${text(machine.label)}</strong><small>${text(machine.eta)}</small></div></div>`).join("") || '<p class="dashboard-empty">No service alerts.</p>');
    }
    if (action === "profile") openDialog("Facility profile", window.WashWizSettings.profileMarkup());
    if (event.target.closest(".dashboard-menu-backdrop")) closeMenu();
    if (event.target.closest("#menuToggle, [data-route], [data-page-link], [data-dashboard-dialog]")) {
      byId("menuToggle").setAttribute("aria-expanded", String(document.querySelector(".sidebar").classList.contains("open")));
    }
  });
  dialog.addEventListener("submit", async event => {
    if (event.target.matches("#declineForm")) { event.preventDefault(); sendDecline(event.target); return; }
    if (!event.target.matches("[data-booking-update]") || !selectedBooking) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    const button = event.target.querySelector("button[type=submit]");
    button.disabled = true;
    const ok = await updateBooking(selectedBooking, { status: values.status, machine: values.machine, total: Math.max(0, Math.round(Number(values.total) || 0)) });
    button.disabled = false;
    if (ok) dialog.close();
  });
  dialog.addEventListener("close", () => document.body.classList.remove("booking-receipt-print"));
  // Picking a machine for an accepted booking starts the wash: the status moves to In Cycle (the customer sees "In Service").
  // The shop can still change the status before saving; going back to Unassigned puts it back to Confirmed.
  dialog.addEventListener("change", event => {
    const form = event.target.closest("[data-booking-update]");
    if (!form || event.target.name !== "machine" || selectedBooking?.status !== "Confirmed") return;
    const status = form.elements.status;
    const hint = form.querySelector("#machineStatusHint");
    const assigned = event.target.value !== "Unassigned";
    if (assigned && status.value === "Confirmed") status.value = "In Cycle";
    if (!assigned && status.value === "In Cycle") status.value = "Confirmed";
    const moved = assigned && status.value === "In Cycle";
    hint.textContent = moved ? "Status set to In Cycle, so the customer sees their laundry is being washed. Change it if the wash hasn't started yet." : "";
    hint.classList.toggle("hidden", !moved);
  });
  dialog.addEventListener("input", event => {
    if (event.target.id === "declineOther" && event.target.value) dialog.querySelector('#declineForm input[value="other"]').checked = true;
  });
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (dialog.open) { event.preventDefault(); dialog.close(); }
      closeMenu();
    }
  });
  byId("menuToggle").setAttribute("aria-expanded", "false");
  window.renderBookingsPage();
})();
