const staleMinutes = {
  "Staged": null,
  "Enroute": 15,
  "On Scene": 30,
  "Transporting to Location": 20,
  "At Location": 30,
  "Returning to Staging": 20,
};

const typeColors = {
  "Carts": "#f56600",
  "Ambulances": "#2fbf71",
  "Brush Trucks": "#c0392b",
  "Engines": "#ff5f57",
  "Ladders": "#ffd166",
  "Battalion": "#6f45a8",
  "QRV": "#52b7ff",
  "Supervisor Unit": "#b8f7ff",
  "Squad Vehicles": "#f7a8ff",
  "Other Vehicle/Equipment": "#aeb9c4",
};

const stateKey = "apparatus-board-state";
const operatorKey = "apparatus-board-operator";
let state = null;
let viewOnly = location.pathname === "/view";
let presentation = location.pathname === "/present";
let dragContext = null;
let pointerDrag = null;
let suppressCardClick = false;
let pendingMove = null;

const board = document.querySelector("#board");
const connectionState = document.querySelector("#connectionState");
const operatorBadge = document.querySelector("#operatorBadge");
const eventName = document.querySelector("#eventName");
const drawer = document.querySelector("#drawer");
const drawerTitle = document.querySelector("#drawerTitle");
const drawerBody = document.querySelector("#drawerBody");
const operatorDialog = document.querySelector("#operatorDialog");
const operatorForm = document.querySelector("#operatorForm");
const operatorInput = document.querySelector("#operatorInput");
const moveDialog = document.querySelector("#moveDialog");
const moveForm = document.querySelector("#moveForm");
const moveDestination = document.querySelector("#moveDestination");
const moveNote = document.querySelector("#moveNote");

document.body.classList.toggle("view-only", viewOnly);
document.body.classList.toggle("presentation", presentation);

function nowIso() {
  return new Date().toISOString();
}

function uid(prefix) {
  return `${prefix}-${Math.random().toString(16).slice(2)}-${Date.now()}`;
}

function operatorName() {
  return sessionStorage.getItem(operatorKey) || "";
}

function setOperator(name) {
  sessionStorage.setItem(operatorKey, name);
  operatorBadge.textContent = name ? `Operator: ${name}` : "Operator Required";
  operatorBadge.classList.toggle("good", Boolean(name));
}

function saveLocal() {
  if (state) localStorage.setItem(stateKey, JSON.stringify(state));
}

async function fetchState() {
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error("State request failed");
    state = await response.json();
    saveLocal();
    setConnection("Live", "good");
  } catch {
    const cached = localStorage.getItem(stateKey);
    state = cached ? JSON.parse(cached) : makeDefaultState();
    setConnection("Offline", "warn");
  }
  render();
}

function makeDefaultState() {
  return {
    revision: 1,
    activeEvent: { id: "offline-event", name: "Active Event", startedAt: nowIso(), closedAt: null },
    statuses: Object.keys(staleMinutes),
    apparatusTypes: Object.keys(typeColors),
    commonDestinations: [
      "TX RM 1 - GATE 13", "TX RM 2 - GATE 16", "TX RM 3 - GATE 6", "TX RM 4 - GATE 6", "OMH",
      "GHS", "EASLEY", "ANMED", "FABS", "TRANSIT HUB", "TX RM 5 - GATE 12",
    ],
    units: [],
    movements: [],
  };
}

async function persist() {
  state.revision = (state.revision || 0) + 1;
  saveLocal();
  render();
  try {
    const response = await fetch("/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state),
    });
    if (!response.ok) throw new Error("Save failed");
    state = await response.json();
    saveLocal();
    setConnection("Live", "good");
  } catch {
    setConnection("Offline - saved here", "warn");
  }
}

function setConnection(text, tone) {
  connectionState.textContent = text;
  connectionState.className = `pill ${tone || ""}`;
}

function connectEvents() {
  if (!window.EventSource) return;
  const events = new EventSource("/api/events");
  events.onmessage = (message) => {
    const payload = JSON.parse(message.data);
    if (payload.type === "state") {
      state = payload.state;
      saveLocal();
      setConnection("Live", "good");
      render();
    }
  };
  events.onerror = () => setConnection("Reconnecting", "warn");
}

function minutesSince(iso) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
}

function formatTime(iso) {
  return new Intl.DateTimeFormat([], {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(iso));
}

function timeInStatus(unit) {
  const mins = Math.max(0, minutesSince(unit.updatedAt || unit.createdAt || nowIso()));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

function render() {
  if (!state) return;
  eventName.textContent = state.activeEvent?.name || "Active Event";
  document.querySelector("#editModeBtn").textContent = viewOnly ? "View Only" : "Edit";
  document.querySelector("#presentBtn").textContent = presentation ? "Board" : "Present";
  document.querySelector("#destinationList").innerHTML = state.commonDestinations
    .map((destination) => `<option value="${escapeHtml(destination)}"></option>`)
    .join("");
  renderBoard();
}

function renderBoard() {
  board.innerHTML = "";
  for (const status of state.statuses) {
    const units = state.units
      .filter((unit) => unit.status === status && (!unit.archived || status === "Staged"))
      .sort((a, b) => a.callSign.localeCompare(b.callSign));
    const column = document.createElement("section");
    column.className = "column";
    column.dataset.status = status;
    column.innerHTML = `
      <div class="column-head">
        <h2>${escapeHtml(status)}</h2>
        <span class="column-count">${units.length} unit${units.length === 1 ? "" : "s"}</span>
      </div>
      <div class="unit-list" data-status="${escapeHtml(status)}"></div>
    `;
    const list = column.querySelector(".unit-list");
    list.addEventListener("dragover", onDragOver);
    list.addEventListener("dragleave", () => column.classList.remove("drop-target"));
    list.addEventListener("drop", onDrop);
    for (const unit of units) list.appendChild(unitCard(unit));
    if (!units.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No units";
      list.appendChild(empty);
    }
    board.appendChild(column);
  }
}

function unitCard(unit) {
  const threshold = staleMinutes[unit.status];
  const stale = threshold && minutesSince(unit.updatedAt) >= threshold;
  const card = document.createElement("article");
  card.className = `unit-card${unit.archived ? " archived" : ""}${stale ? " stale" : ""}`;
  card.draggable = !viewOnly && !unit.archived;
  card.dataset.unitId = unit.id;
  card.style.borderLeftColor = typeColors[unit.type] || "#aeb9c4";
  card.innerHTML = `
    <div class="unit-top">
      <div>
        <div class="call-sign">${escapeHtml(unit.callSign)}</div>
        <div class="unit-type">${escapeHtml(unit.type)}</div>
      </div>
      <span class="time-chip">${timeInStatus(unit)}</span>
    </div>
    ${unit.destination ? `<div class="unit-destination">${escapeHtml(unit.destination)}</div>` : ""}
    <div class="meta-row" style="margin-top:8px">
      ${stale ? `<span class="pill warn">Stale</span>` : ""}
      ${unit.crew?.filter(Boolean).length ? `<span class="pill">${escapeHtml(unit.crew.filter(Boolean).join(" / "))}</span>` : ""}
    </div>
  `;
  card.addEventListener("dragstart", (event) => {
    dragContext = { unitId: unit.id, status: unit.status, updatedAt: unit.updatedAt };
    event.dataTransfer.setData("text/plain", unit.id);
  });
  card.addEventListener("pointerdown", (event) => {
    if (viewOnly || unit.archived || event.button !== 0) return;
    pointerDrag = {
      unitId: unit.id,
      status: unit.status,
      updatedAt: unit.updatedAt,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  });
  card.addEventListener("pointermove", (event) => {
    if (!pointerDrag || pointerDrag.unitId !== unit.id) return;
    const distance = Math.hypot(event.clientX - pointerDrag.startX, event.clientY - pointerDrag.startY);
    if (distance > 10) {
      pointerDrag.moved = true;
      suppressCardClick = true;
      card.classList.add("dragging");
    }
  });
  card.addEventListener("pointerup", (event) => {
    if (!pointerDrag || pointerDrag.unitId !== unit.id) return;
    card.classList.remove("dragging");
    if (pointerDrag.moved) {
      const dropTarget = document.elementFromPoint(event.clientX, event.clientY)?.closest(".unit-list");
      if (dropTarget) requestMove(pointerDrag, dropTarget.dataset.status);
    }
    pointerDrag = null;
    setTimeout(() => { suppressCardClick = false; }, 0);
  });
  card.addEventListener("click", () => {
    if (!suppressCardClick) showUnitDetail(unit.id);
  });
  return card;
}

function onDragOver(event) {
  if (viewOnly || !dragContext) return;
  event.preventDefault();
  event.currentTarget.closest(".column").classList.add("drop-target");
}

function onDrop(event) {
  event.preventDefault();
  event.currentTarget.closest(".column").classList.remove("drop-target");
  if (viewOnly || !dragContext) return;
  const targetStatus = event.currentTarget.dataset.status;
  requestMove(dragContext, targetStatus);
}

function requestMove(context, targetStatus) {
  const unit = state.units.find((item) => item.id === context.unitId);
  if (!unit || unit.status === targetStatus) return;
  if (unit.updatedAt !== context.updatedAt) {
    alert(`${unit.callSign} changed after you started moving it. Review the current board before moving it again.`);
    return;
  }
  pendingMove = { unitId: unit.id, fromStatus: unit.status, toStatus: targetStatus };
  document.querySelector("#moveTitle").textContent = `Move ${unit.callSign}`;
  document.querySelector("#moveSubtitle").textContent = `${unit.status} to ${targetStatus}`;
  moveDestination.value = unit.destination || "";
  moveNote.value = "";
  moveDestination.required = targetStatus === "Transporting to Location" || targetStatus === "At Location";
  moveDialog.showModal();
}

moveForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingMove) return;
  if (!operatorName()) {
    operatorDialog.showModal();
    return;
  }
  const unit = state.units.find((item) => item.id === pendingMove.unitId);
  const timestamp = nowIso();
  const destination = moveDestination.value.trim();
  const note = moveNote.value.trim();
  const previousStatus = unit.status;
  unit.status = pendingMove.toStatus;
  unit.destination = ["Transporting to Location", "At Location"].includes(unit.status) ? destination : "";
  unit.updatedAt = timestamp;
  state.movements.unshift({
    id: uid("move"),
    eventId: state.activeEvent.id,
    eventName: state.activeEvent.name,
    unitId: unit.id,
    unitName: unit.callSign,
    unitType: unit.type,
    fromStatus: previousStatus,
    toStatus: unit.status,
    timestamp,
    operator: operatorName(),
    destination,
    note,
  });
  if (destination && !state.commonDestinations.includes(destination)) state.commonDestinations.push(destination);
  pendingMove = null;
  moveDialog.close();
  await persist();
});

document.querySelector("#cancelMove").addEventListener("click", () => moveDialog.close());

function showUnitDetail(unitId) {
  const unit = state.units.find((item) => item.id === unitId);
  if (!unit) return;
  openDrawer(unit.callSign, `
    <div class="meta-row" style="margin-bottom:12px">
      <span class="pill">${escapeHtml(unit.type)}</span>
      <span class="pill">${escapeHtml(unit.status)}</span>
      ${unit.archived ? `<span class="pill warn">Archived</span>` : ""}
    </div>
    <p><strong>Vehicle:</strong> ${escapeHtml(unit.vehicleNumber || "Not set")}</p>
    <p><strong>Crew:</strong> ${escapeHtml((unit.crew || []).filter(Boolean).join(", ") || "Not set")}</p>
    <p><strong>Last update:</strong> ${formatTime(unit.updatedAt)}</p>
    <h3>Unit Timeline</h3>
    ${timelineTable(state.movements.filter((move) => move.unitId === unit.id))}
  `);
}

function openDrawer(title, html) {
  drawerTitle.textContent = title;
  drawerBody.innerHTML = html;
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
}

function closeDrawer() {
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
}

document.querySelector("#drawerClose").addEventListener("click", closeDrawer);
drawer.addEventListener("click", (event) => {
  if (event.target === drawer) closeDrawer();
});

document.querySelector("#unitBtn").addEventListener("click", showUnitsPanel);
document.querySelector("#logBtn").addEventListener("click", showLogPanel);
document.querySelector("#eventBtn").addEventListener("click", showEventPanel);
document.querySelector("#editModeBtn").addEventListener("click", () => {
  viewOnly = !viewOnly;
  document.body.classList.toggle("view-only", viewOnly);
  render();
});
document.querySelector("#presentBtn").addEventListener("click", () => {
  presentation = !presentation;
  document.body.classList.toggle("presentation", presentation);
  render();
});
document.querySelector("#exportCsvBtn").addEventListener("click", exportCsv);
document.querySelector("#exportPdfBtn").addEventListener("click", exportPdf);

function showUnitsPanel() {
  openDrawer("Apparatus", `
    <form id="unitForm" class="form-grid">
      <label>Call sign <input name="callSign" required></label>
      <label>Type <select name="type">${state.apparatusTypes.map((type) => `<option>${escapeHtml(type)}</option>`).join("")}</select></label>
      <label>Vehicle number <input name="vehicleNumber"></label>
      <label>Crew / assigned team <input name="team"></label>
      <label>Personnel 1 <input name="person1"></label>
      <label>Personnel 2 <input name="person2"></label>
      <button class="primary" type="submit">Add Apparatus</button>
    </form>
    <div class="table-wrap">${unitsTable()}</div>
  `);
  document.querySelector("#unitForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const timestamp = nowIso();
    state.units.push({
      id: uid("unit"),
      callSign: form.get("callSign").trim(),
      type: form.get("type"),
      vehicleNumber: form.get("vehicleNumber").trim(),
      team: form.get("team").trim(),
      crew: [form.get("person1").trim(), form.get("person2").trim()].filter(Boolean),
      status: "Staged",
      destination: "",
      archived: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await persist();
    showUnitsPanel();
  });
  drawerBody.querySelectorAll("[data-archive]").forEach((button) => {
    button.addEventListener("click", async () => {
      const unit = state.units.find((item) => item.id === button.dataset.archive);
      unit.archived = !unit.archived;
      unit.updatedAt = nowIso();
      await persist();
      showUnitsPanel();
    });
  });
  drawerBody.querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => showEditUnit(button.dataset.edit));
  });
}

function unitsTable() {
  const rows = state.units.map((unit) => `
    <tr class="${unit.archived ? "archived" : ""}">
      <td>${escapeHtml(unit.callSign)}</td>
      <td>${escapeHtml(unit.type)}</td>
      <td>${escapeHtml(unit.status)}</td>
      <td>${escapeHtml(unit.crew?.join(", ") || "")}</td>
      <td class="unit-actions">
        <button class="ghost" data-edit="${unit.id}">Edit</button>
        <button class="ghost" data-archive="${unit.id}">${unit.archived ? "Restore" : "Archive"}</button>
      </td>
    </tr>
  `).join("");
  return `<table><thead><tr><th>Call Sign</th><th>Type</th><th>Status</th><th>Crew</th><th>Actions</th></tr></thead><tbody>${rows || `<tr><td colspan="5">No apparatus added yet.</td></tr>`}</tbody></table>`;
}

function showEditUnit(unitId) {
  const unit = state.units.find((item) => item.id === unitId);
  openDrawer(`Edit ${unit.callSign}`, `
    <form id="editUnitForm" class="form-grid">
      <label>Call sign <input name="callSign" required value="${escapeAttr(unit.callSign)}"></label>
      <label>Type <select name="type">${state.apparatusTypes.map((type) => `<option ${type === unit.type ? "selected" : ""}>${escapeHtml(type)}</option>`).join("")}</select></label>
      <label>Vehicle number <input name="vehicleNumber" value="${escapeAttr(unit.vehicleNumber || "")}"></label>
      <label>Crew / assigned team <input name="team" value="${escapeAttr(unit.team || "")}"></label>
      <label>Personnel 1 <input name="person1" value="${escapeAttr(unit.crew?.[0] || "")}"></label>
      <label>Personnel 2 <input name="person2" value="${escapeAttr(unit.crew?.[1] || "")}"></label>
      <button class="primary" type="submit">Save Apparatus</button>
    </form>
  `);
  document.querySelector("#editUnitForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    unit.callSign = form.get("callSign").trim();
    unit.type = form.get("type");
    unit.vehicleNumber = form.get("vehicleNumber").trim();
    unit.team = form.get("team").trim();
    unit.crew = [form.get("person1").trim(), form.get("person2").trim()].filter(Boolean);
    unit.updatedAt = nowIso();
    await persist();
    showUnitsPanel();
  });
}

function showLogPanel() {
  openDrawer("Movement Log", `
    <div class="filters">
      <input id="filterDate" type="date" title="Date">
      <input id="filterUnit" placeholder="Unit">
      <input id="filterEvent" placeholder="Incident / event">
      <input id="filterDestination" placeholder="Destination">
    </div>
    <div id="logTable"></div>
  `);
  const inputs = drawerBody.querySelectorAll("input");
  inputs.forEach((input) => input.addEventListener("input", updateLogTable));
  updateLogTable();
}

function filteredMovements() {
  const date = document.querySelector("#filterDate")?.value || "";
  const unit = (document.querySelector("#filterUnit")?.value || "").toLowerCase();
  const event = (document.querySelector("#filterEvent")?.value || "").toLowerCase();
  const destination = (document.querySelector("#filterDestination")?.value || "").toLowerCase();
  return state.movements.filter((move) => {
    return (!date || move.timestamp.startsWith(date))
      && (!unit || move.unitName.toLowerCase().includes(unit))
      && (!event || (move.eventName || "").toLowerCase().includes(event))
      && (!destination || (move.destination || "").toLowerCase().includes(destination));
  });
}

function updateLogTable() {
  const target = document.querySelector("#logTable");
  if (target) target.innerHTML = timelineTable(filteredMovements());
}

function timelineTable(movements) {
  const rows = movements.map((move) => `
    <tr class="${state.units.find((unit) => unit.id === move.unitId)?.archived ? "archived" : ""}">
      <td>${escapeHtml(formatTime(move.timestamp))}</td>
      <td>${escapeHtml(move.unitName)}</td>
      <td>${escapeHtml(move.fromStatus)} -> ${escapeHtml(move.toStatus)}</td>
      <td>${escapeHtml(move.destination || "")}</td>
      <td>${escapeHtml(move.operator || "")}</td>
      <td>${escapeHtml(move.note || "")}</td>
    </tr>
  `).join("");
  return `<div class="table-wrap"><table><thead><tr><th>Time</th><th>Unit</th><th>Movement</th><th>Destination</th><th>Operator</th><th>Note</th></tr></thead><tbody>${rows || `<tr><td colspan="6">No movements found.</td></tr>`}</tbody></table></div>`;
}

function showEventPanel() {
  openDrawer("Event Setup", `
    <form id="eventForm" class="form-grid">
      <label>Active event name <input name="eventName" required value="${escapeAttr(state.activeEvent.name)}"></label>
      <button class="primary" type="submit">Save Event Name</button>
      <button class="ghost" type="button" id="newEventBtn">Start New Event</button>
    </form>
    <p class="pill">Starting a new event returns active units to Staged and keeps the movement log for historical review.</p>
  `);
  document.querySelector("#eventForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    state.activeEvent.name = new FormData(event.currentTarget).get("eventName").trim();
    await persist();
    closeDrawer();
  });
  document.querySelector("#newEventBtn").addEventListener("click", async () => {
    const name = prompt("New event name", "Active Event");
    if (!name) return;
    state.activeEvent = { id: uid("event"), name, startedAt: nowIso(), closedAt: null };
    for (const unit of state.units.filter((item) => !item.archived)) {
      unit.status = "Staged";
      unit.destination = "";
      unit.updatedAt = nowIso();
    }
    await persist();
    closeDrawer();
  });
}

function exportCsv() {
  const rows = [["Timestamp", "Event", "Unit", "Previous Status", "New Status", "Destination", "Operator", "Note"]];
  for (const move of state.movements) {
    rows.push([move.timestamp, move.eventName, move.unitName, move.fromStatus, move.toStatus, move.destination || "", move.operator, move.note || ""]);
  }
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
  download("apparatus-movement-log.csv", "text/csv", csv);
}

function exportPdf() {
  const lines = [`Apparatus Movement Log - ${state.activeEvent.name}`, ""];
  for (const move of state.movements.slice(0, 180)) {
    lines.push(`${formatTime(move.timestamp)} | ${move.unitName} | ${move.fromStatus} -> ${move.toStatus} | ${move.destination || ""} | ${move.operator || ""}`);
    if (move.note) lines.push(`  Note: ${move.note}`);
  }
  const pdf = makeSimplePdf(lines);
  download("apparatus-movement-log.pdf", "application/pdf", pdf, true);
}

function makeSimplePdf(lines) {
  const pages = [];
  for (let index = 0; index < lines.length; index += 54) {
    pages.push(lines.slice(index, index + 54));
  }
  const fontId = 3 + pages.length * 2;
  const pageRefs = pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>`];
  pages.forEach((pageLines, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    let y = 760;
    const chunks = pageLines.map((line) => {
      const chunk = `BT /F1 9 Tf 42 ${y} Td (${pdfEscape(line.slice(0, 110))}) Tj ET`;
      y -= 13;
      return chunk;
    });
    const stream = chunks.join("\n");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}

function download(filename, type, content, binary = false) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function pdfEscape(value) {
  return String(value).replace(/[()\\]/g, "\\$&");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}

operatorForm.addEventListener("submit", () => {
  setOperator(operatorInput.value.trim());
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

setOperator(operatorName());
if (!operatorName() && !viewOnly) operatorDialog.showModal();
fetchState();
connectEvents();
setInterval(render, 60000);
