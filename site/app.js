// Schiffe versenken — browser host for the Blood WebAssembly engine.
// The engine owns all game state; this file only renders JSON views and forwards clicks.

const SHIPS = [
  { id: 0, name: "Flugzeugträger", size: 5 },
  { id: 1, name: "Schlachtschiff", size: 4 },
  { id: 2, name: "Kreuzer", size: 3 },
  { id: 3, name: "U-Boot", size: 3 },
  { id: 4, name: "Zerstörer", size: 2 },
];

const COLS = "ABCDEFGHIJ";
const PHASE_PLACING = 0;
const PHASE_BATTLE = 1;
const PHASE_WON = 2;
const PHASE_LOST = 3;

const ACTION = { PLACE: 1, REMOVE: 2, CLEAR: 3, RANDOM: 4, START: 5, SHOOT: 6 };

const ERRORS = {
  [-1]: "Ungültige Eingabe.",
  [-2]: "Das Schiff ragt über den Rand hinaus.",
  [-3]: "Schiffe dürfen sich nicht überlappen.",
  [-4]: "Schiffe dürfen sich nicht berühren – auch nicht diagonal.",
  [-5]: "Das geht in dieser Phase nicht.",
  [-6]: "Zuerst müssen alle fünf Schiffe stehen.",
  [-7]: "Auf dieses Feld wurde schon geschossen.",
  [-8]: "Der Spielstand konnte nicht gelesen werden.",
};

const STATE_CAP = 8192;
const VIEW_CAP = 131072;
const IN_CAP = 8192;

const $ = (id) => document.getElementById(id);
const els = {
  engine: $("engine-state"),
  status: $("status"),
  newGame: $("new-game"),
  fullscreen: $("fullscreen"),
  ownBoard: $("own-board"),
  enemyBoard: $("enemy-board"),
  ownLock: $("own-lock"),
  enemyLock: $("enemy-lock"),
  ownBadge: $("own-badge"),
  enemyBadge: $("enemy-badge"),
  fleetTitle: $("fleet-title"),
  dock: $("dock"),
  placementActions: $("placement-actions"),
  rotate: $("rotate"),
  randomPlace: $("random-place"),
  clearFleet: $("clear-fleet"),
  startBattle: $("start-battle"),
  hint: $("hint"),
  log: $("log"),
  toast: $("toast"),
  overlay: $("overlay"),
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let wasm = null;
let ptrState = 0;
let ptrView = 0;
let ptrIn = 0;

let state = "";
let view = null;
let selected = 0; // ship id chosen for placement, -1 for none
let orientation = 0; // 0 = horizontal, 1 = vertical
let busy = false;
let animate = false;
let preview = null;
let stats = { shots: 0, hits: 0 };
let log = [];
let statusLine = "";
let overlayPhase = 0;
let toastTimer = 0;
let lastShotCell = null;

// ── Wasm bridge ─────────────────────────────────────────────────────────────

function readCString(ptr, cap) {
  const bytes = new Uint8Array(wasm.memory.buffer, ptr, cap);
  const end = bytes.indexOf(0);
  return decoder.decode(bytes.subarray(0, end === -1 ? cap : end));
}

function writeInput(text) {
  const bytes = encoder.encode(text);
  if (bytes.length > IN_CAP) throw new Error("state too large");
  new Uint8Array(wasm.memory.buffer, ptrIn, bytes.length).set(bytes);
  return bytes.length;
}

function send(action, a = 0, b = 0) {
  let n = 0;
  try {
    n = writeInput(state);
  } catch {
    return -8;
  }
  const rc = wasm.g_action(ptrIn, n, action, a, b, ptrState, STATE_CAP, ptrView, VIEW_CAP);
  if (rc !== 0) return rc;
  state = readCString(ptrState, STATE_CAP);
  view = JSON.parse(readCString(ptrView, VIEW_CAP));
  return 0;
}

async function boot() {
  try {
    const res = await fetch("game.wasm", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
    wasm = instance.exports;
    if (typeof wasm.__wasm_call_ctors === "function") wasm.__wasm_call_ctors();
    ptrState = wasm.blood_alloc(STATE_CAP, 16) >>> 0;
    ptrView = wasm.blood_alloc(VIEW_CAP, 16) >>> 0;
    ptrIn = wasm.blood_alloc(IN_CAP, 16) >>> 0;
    if (!ptrState || !ptrView || !ptrIn) throw new Error("out of memory");
    els.engine.textContent = "bereit";
    newGame();
  } catch (err) {
    console.error(err);
    els.engine.textContent = "nicht geladen";
    els.status.textContent = "Das WebAssembly-Modul konnte nicht geladen werden. Bitte über einen Webserver öffnen (nicht per file://).";
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const cellName = (i) => `${COLS[Math.floor(i / 10)]}${(i % 10) + 1}`;
const allPlaced = () => view && view.player_ships.every((s) => s.placed);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function shipCellsAt(cell, dir, size) {
  const x = cell % 10;
  const y = Math.floor(cell / 10);
  if (dir === 0 ? x + size > 10 : y + size > 10) return null;
  const cells = [];
  for (let k = 0; k < size; k++) cells.push(cell + (dir === 0 ? k : k * 10));
  return cells;
}

/** Client-side preview validation, mirroring the engine rule: ships never touch, not even diagonally. */
function previewAt(cell) {
  if (!view || view.phase !== PHASE_PLACING || selected < 0) return null;
  const ship = SHIPS[selected];
  const cells = shipCellsAt(cell, orientation, ship.size);
  if (!cells) return { cells: [], ok: false };
  const blocked = [];
  for (const s of view.player_ships) {
    if (s.id === selected || !s.placed) continue;
    for (const o of s.cells) blocked.push(o);
  }
  let ok = true;
  for (const c of cells) {
    for (const o of blocked) {
      if (Math.abs((c % 10) - (o % 10)) <= 1 && Math.abs(Math.floor(c / 10) - Math.floor(o / 10)) <= 1) {
        ok = false;
        break;
      }
    }
    if (!ok) break;
  }
  return { cells, ok };
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => els.toast.classList.remove("show"), 2200);
}

function addLog(cls, text) {
  log.unshift({ cls, text });
  if (log.length > 40) log.length = 40;
}

// ── Fullscreen and screen wake lock ─────────────────────────────────────────

let wakeLock = null;

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function fullscreenSupported() {
  const el = document.documentElement;
  return typeof el.requestFullscreen === "function" || typeof el.webkitRequestFullscreen === "function";
}

async function toggleFullscreen() {
  if (!fullscreenSupported()) return;
  try {
    if (fullscreenElement()) {
      if (typeof document.exitFullscreen === "function") await document.exitFullscreen();
      else document.webkitExitFullscreen();
    } else {
      const el = document.documentElement;
      if (typeof el.requestFullscreen === "function") await el.requestFullscreen({ navigationUI: "hide" });
      else el.webkitRequestFullscreen();
    }
  } catch {
    showToast("Vollbild wurde vom Browser nicht erlaubt.");
  }
}

async function acquireWakeLock() {
  try {
    if (!navigator.wakeLock || wakeLock) return;
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
  } catch {
    wakeLock = null;
  }
}

async function releaseWakeLock() {
  try {
    if (wakeLock) await wakeLock.release();
  } catch {}
  wakeLock = null;
}

function updateFullscreenUi() {
  const active = !!fullscreenElement();
  if (!fullscreenSupported()) {
    els.fullscreen.hidden = true;
    return;
  }
  els.fullscreen.hidden = false;
  document.body.classList.toggle("fs-active", active);
  els.fullscreen.innerHTML = active ? "Vollbild beenden <kbd>F</kbd>" : "Vollbild <kbd>F</kbd>";
  els.fullscreen.setAttribute("aria-pressed", active ? "true" : "false");
}

async function handleFullscreenChange() {
  const active = !!fullscreenElement();
  updateFullscreenUi();
  if (active) {
    // Phones rotate to landscape in fullscreen; desktops reject the lock and keep their layout.
    try {
      const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
      if (coarse && screen.orientation && typeof screen.orientation.lock === "function") {
        await screen.orientation.lock("landscape");
      }
    } catch {}
    await acquireWakeLock();
  } else {
    try {
      if (screen.orientation && typeof screen.orientation.unlock === "function") screen.orientation.unlock();
    } catch {}
    await releaseWakeLock();
  }
}

// ── Game flow ───────────────────────────────────────────────────────────────

function newGame() {
  if (!wasm) return;
  const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const rc = wasm.g_new(BigInt(seed), ptrState, STATE_CAP, ptrView, VIEW_CAP);
  if (rc !== 0) {
    showToast("Ein neues Spiel konnte nicht gestartet werden.");
    return;
  }
  state = readCString(ptrState, STATE_CAP);
  try {
    view = JSON.parse(readCString(ptrView, VIEW_CAP));
  } catch {
    showToast("Der Spielstand konnte nicht gelesen werden.");
    return;
  }
  selected = 0;
  orientation = 0;
  busy = false;
  animate = false;
  preview = null;
  stats = { shots: 0, hits: 0 };
  overlayPhase = 0;
  lastShotCell = null;
  log = [];
  addLog("info", "Neue Aufstellung. Platziere deine fünf Schiffe.");
  statusLine = "Schiff Flugzeugträger (5 Felder) platzieren – Ausrichtung waagerecht.";
  els.overlay.hidden = true;
  els.overlay.innerHTML = "";
  render();
}

function startBattle() {
  const rc = send(ACTION.START);
  if (rc !== 0) {
    showToast(ERRORS[rc] ?? "Die Schlacht kann noch nicht beginnen.");
    return;
  }
  selected = -1;
  preview = null;
  busy = false;
  stats = { shots: 0, hits: 0 };
  overlayPhase = 0;
  lastShotCell = null;
  log = [];
  addLog("info", "Schlacht begonnen – du schießt zuerst.");
  statusLine = "Die Schlacht beginnt – du schießt zuerst.";
  render();
}

function rotate() {
  if (!view || view.phase !== PHASE_PLACING) return;
  orientation = 1 - orientation;
  preview = null;
  statusLine = placementStatus();
  render();
}

function placementStatus() {
  if (!view || view.phase !== PHASE_PLACING) return statusLine;
  const orientationText = orientation === 0 ? "waagerecht" : "senkrecht";
  if (selected >= 0) {
    const ship = SHIPS[selected];
    return `Schiff ${ship.name} (${ship.size} Felder) platzieren – Ausrichtung ${orientationText}.`;
  }
  if (allPlaced()) return "Alle Schiffe stehen. Starte die Schlacht!";
  return "Wähle ein Schiff aus deiner Flotte.";
}

function onOwnClick(ev) {
  const btn = ev.target.closest("button.cell");
  if (!btn || !view || view.phase !== PHASE_PLACING || busy) return;
  const cell = Number(btn.dataset.i);

  const placedShip = view.player_ships.find((s) => s.placed && s.cells.includes(cell));
  if (placedShip) {
    // Pick the ship up again: remove it from the board and select it in the current orientation.
    if (placedShip.cells.length > 1 && placedShip.cells[1] - placedShip.cells[0] === 10) orientation = 1;
    else orientation = 0;
    const rc = send(ACTION.REMOVE, placedShip.id);
    if (rc !== 0) {
      showToast(ERRORS[rc] ?? "Schiff konnte nicht entfernt werden.");
      return;
    }
    selected = placedShip.id;
    preview = null;
    statusLine = placementStatus();
    render();
    return;
  }

  if (selected < 0) {
    showToast("Wähle zuerst ein Schiff aus deiner Flotte.");
    return;
  }
  const rc = send(ACTION.PLACE, selected, cell | (orientation << 8));
  if (rc !== 0) {
    showToast(ERRORS[rc] ?? "Platzierung nicht möglich.");
    return;
  }
  const next = view.player_ships.find((s) => !s.placed);
  selected = next ? next.id : -1;
  preview = null;
  statusLine = placementStatus();
  render();
}

function onDockClick(ev) {
  const card = ev.target.closest(".ship-card[data-ship]");
  if (!card || !view || view.phase !== PHASE_PLACING || busy) return;
  const id = Number(card.dataset.ship);
  const ship = view.player_ships[id];
  preview = null;
  if (ship.placed) {
    if (ship.cells.length > 1 && ship.cells[1] - ship.cells[0] === 10) orientation = 1;
    else orientation = 0;
    const rc = send(ACTION.REMOVE, id);
    if (rc !== 0) {
      showToast(ERRORS[rc] ?? "Schiff konnte nicht entfernt werden.");
      return;
    }
    selected = id;
  } else {
    selected = id;
  }
  statusLine = placementStatus();
  render();
}

function onEnemyClick(ev) {
  const btn = ev.target.closest("button.cell");
  if (!btn || !view || view.phase !== PHASE_BATTLE || busy) return;
  const cell = Number(btn.dataset.i);
  if (view.enemy_board[cell] !== 0) return;
  const label = cellName(cell);
  const rc = send(ACTION.SHOOT, cell);
  if (rc !== 0) {
    showToast(ERRORS[rc] ?? "Schuss nicht möglich.");
    return;
  }

  busy = true;
  animate = true;
  stats.shots += 1;
  if (view.player_hit >= 2) stats.hits += 1;

  const parts = [];
  if (view.player_hit === 1) {
    parts.push(`Du schießt auf ${label}: Fehlschuss.`);
    addLog("you miss", `Du schießt auf ${label}: Fehlschuss.`);
  } else if (view.player_hit === 2) {
    parts.push(`Treffer auf ${label}!`);
    addLog("you hit", `Treffer auf ${label}!`);
  } else if (view.player_hit === 3) {
    const name = SHIPS[view.sunk_enemy]?.name ?? "Schiff";
    parts.push(`Treffer auf ${label} – ${name} versenkt!`);
    addLog("you sunk", `Treffer auf ${label} – ${name} versenkt!`);
  }

  if (view.phase === PHASE_WON) {
    parts.push("Alle gegnerischen Schiffe sind versenkt.");
    addLog("win", "Sieg! Alle gegnerischen Schiffe sind versenkt.");
  } else {
    const aiLabel = cellName(view.ai_last);
    if (view.enemy_hit === 1) {
      parts.push(`Gegner schießt auf ${aiLabel}: Fehlschuss.`);
      addLog("enemy miss", `Gegner schießt auf ${aiLabel}: Fehlschuss.`);
    } else if (view.enemy_hit === 2) {
      parts.push(`Gegner trifft ${aiLabel}!`);
      addLog("enemy hit", `Gegner trifft ${aiLabel}!`);
    } else if (view.enemy_hit === 3) {
      const name = SHIPS[view.sunk_player]?.name ?? "Schiff";
      parts.push(`Gegner versenkt dein ${name} auf ${aiLabel}!`);
      addLog("enemy sunk", `Gegner versenkt dein ${name} auf ${aiLabel}!`);
    }
    if (view.phase === PHASE_LOST) {
      parts.push("Deine Flotte ist gesunken.");
      addLog("lose", "Niederlage – deine Flotte ist gesunken.");
    }
  }
  statusLine = parts.join(" ");
  render();

  window.setTimeout(() => {
    busy = false;
    animate = false;
    if (!view) return;
    if (view.phase === PHASE_BATTLE) statusLine = "Du bist am Zug.";
    else if (view.phase === PHASE_WON) statusLine = "Sieg! Alle gegnerischen Schiffe sind versenkt.";
    else if (view.phase === PHASE_LOST) statusLine = "Niederlage – deine Flotte ist gesunken.";
    render();
  }, view.phase === PHASE_BATTLE ? 900 : 1250);
}

// ── Rendering ───────────────────────────────────────────────────────────────

function labelCells() {
  let html = `<span class="grid-label" aria-hidden="true"></span>`;
  for (let x = 0; x < 10; x++) html += `<span class="grid-label" aria-hidden="true">${x + 1}</span>`;
  return html;
}

function renderOwnBoard() {
  const ships = new Map(); // cell -> descriptor
  for (const s of view.player_ships) {
    if (!s.placed) continue;
    const len = s.cells.length;
    const vertical = len > 1 && s.cells[1] - s.cells[0] === 10;
    s.cells.forEach((c, k) => {
      let pos = "mid";
      if (len === 1) pos = "single";
      else if (k === 0) pos = "start";
      else if (k === len - 1) pos = "end";
      ships.set(c, { id: s.id, name: SHIPS[s.id].name, dir: vertical ? "v" : "h", pos });
    });
  }
  const sunkCells = new Map();
  if (view.phase !== PHASE_PLACING && view.sunk_player !== 255) {
    const sunkShip = view.player_ships[view.sunk_player];
    if (sunkShip) for (const c of sunkShip.cells) sunkCells.set(c, sunkShip.id);
  }
  const interactive = view.phase === PHASE_PLACING && !busy;
  let html = labelCells();
  for (let y = 0; y < 10; y++) {
    html += `<span class="grid-label row" aria-hidden="true">${COLS[y]}</span>`;
    for (let x = 0; x < 10; x++) {
      const i = y * 10 + x;
      const cls = ["cell"];
      const labelParts = [cellName(i)];
      const code = view.phase === PHASE_PLACING ? 0 : view.player_board[i];
      const ship = ships.get(i);
      if (ship) {
        cls.push("ship", `s${ship.id}`, `seg-${ship.pos}`, `seg-${ship.dir}`);
        labelParts.push(`dein ${ship.name}`);
      }
      if (code === 2) { cls.push("hit"); labelParts.push("getroffen"); }
      if (code === 3) { cls.push("sunk"); labelParts.push("versenkt"); }
      if (code === 4) { cls.push("miss"); labelParts.push("Fehlschuss des Gegners"); }
      if (!ship && code === 0) labelParts.push("Wasser");
      if (busy && animate && view.phase !== PHASE_PLACING) {
        if (i === view.ai_last) cls.push("pop-ai", "last-ai");
        if (view.enemy_hit === 3 && sunkCells.get(i) === view.sunk_player && i !== view.ai_last) cls.push("pop-sunk");
      }
      const disabled = interactive ? "" : " disabled";
      html += `<button type="button" class="${cls.join(" ")}" data-i="${i}" aria-label="${labelParts.join(", ")}"${disabled}></button>`;
    }
  }
  els.ownBoard.innerHTML = html;
  if (preview !== null && view.phase === PHASE_PLACING) applyPreviewClasses();
}

function applyPreviewClasses() {
  const cells = els.ownBoard.querySelectorAll("button.cell");
  for (const c of cells) c.classList.remove("preview-ok", "preview-bad");
  if (preview === null || !view || view.phase !== PHASE_PLACING) return;
  const res = previewAt(preview);
  if (!res) return;
  for (const idx of res.cells) {
    const btn = els.ownBoard.querySelector(`button.cell[data-i="${idx}"]`);
    if (btn) btn.classList.add(res.ok ? "preview-ok" : "preview-bad");
  }
}

function renderEnemyBoard() {
  const sunkCells = new Map();
  for (const s of view.enemy_ships) {
    if (s.sunk) for (const c of s.cells) sunkCells.set(c, s.id);
  }
  const canShoot = view.phase === PHASE_BATTLE && !busy;
  const showState = view.phase !== PHASE_PLACING;
  let html = labelCells();
  for (let y = 0; y < 10; y++) {
    html += `<span class="grid-label row" aria-hidden="true">${COLS[y]}</span>`;
    for (let x = 0; x < 10; x++) {
      const i = y * 10 + x;
      const cls = ["cell"];
      const code = showState ? view.enemy_board[i] : 0;
      const labelParts = [cellName(i)];
      let disabled = true;
      if (code === 0) {
        labelParts.push("unbekannt");
        if (view.phase === PHASE_PLACING) {
          cls.push("idle");
        } else if (canShoot) {
          cls.push("open");
          disabled = false;
        }
      } else if (code === 1) {
        cls.push("miss");
        labelParts.push("Fehlschuss");
      } else if (code === 2) {
        cls.push("hit");
        labelParts.push("Treffer");
      } else if (code === 3) {
        const id = sunkCells.get(i);
        cls.push("sunk");
        if (id !== undefined) cls.push(`s${id}`);
        labelParts.push("versenkt");
      }
      if (busy && animate) {
        if (i === lastShotCell) cls.push("last-player");
        if (i === lastShotCell) cls.push("pop");
        if (view.player_hit === 3 && sunkCells.get(i) === view.sunk_enemy && i !== lastShotCell) cls.push("pop-sunk");
      }
      html += `<button type="button" class="${cls.join(" ")}" data-i="${i}" aria-label="${labelParts.join(", ")}"${disabled ? " disabled" : ""}></button>`;
    }
  }
  els.enemyBoard.innerHTML = html;
}

function shipArt(size) {
  let art = "";
  for (let k = 0; k < size; k++) art += `<span class="seg"></span>`;
  return `<span class="ship-art" aria-hidden="true">${art}</span>`;
}

function pips(hits, size) {
  let html = `<span class="pips" aria-hidden="true">`;
  for (let k = 0; k < size; k++) html += `<span class="pip${k < hits ? " on" : ""}"></span>`;
  return `${html}</span>`;
}

function renderSide() {
  const placing = view.phase === PHASE_PLACING;
  els.fleetTitle.textContent = placing ? "Aufstellung" : "Flotten";
  els.placementActions.hidden = !placing;

  if (placing) {
    let html = "";
    for (const ship of SHIPS) {
      const sv = view.player_ships[ship.id];
      const isSel = selected === ship.id;
      const cls = ["ship-card", `s${ship.id}`];
      if (isSel) cls.push("selected");
      if (sv.placed) cls.push("placed");
      const meta = sv.placed ? `${ship.size} Felder · platziert` : `${ship.size} Felder · wählen`;
      html += `<button type="button" class="${cls.join(" ")}" data-ship="${ship.id}" aria-pressed="${isSel ? "true" : "false"}">
        <span class="ship-name">${ship.name}</span>
        <span class="ship-meta">${meta}</span>
        ${shipArt(ship.size)}
      </button>`;
    }
    els.dock.innerHTML = html;
    els.startBattle.disabled = !allPlaced();
    els.hint.textContent = "Schiff wählen, dann auf dein Feld klicken. Erneut klicken hebt es wieder auf. Schiffe dürfen sich nicht berühren.";
  } else {
    let own = "";
    for (const ship of SHIPS) {
      const sv = view.player_ships[ship.id];
      const cls = ["ship-card", "static", `s${ship.id}`];
      if (sv.sunk) cls.push("sunk");
      const meta = sv.sunk ? "versenkt" : `${sv.hits}/${ship.size} Treffer${pips(sv.hits, ship.size)}`;
      own += `<div class="${cls.join(" ")}">
        <span class="ship-name">${ship.name}</span>
        <span class="ship-meta">${meta}</span>
        ${shipArt(ship.size)}
      </div>`;
    }
    let enemy = "";
    for (const ship of SHIPS) {
      const sv = view.enemy_ships[ship.id];
      const cls = ["ship-card", "static", `s${ship.id}`];
      if (sv.sunk) cls.push("sunk");
      else cls.push("dim");
      const meta = sv.sunk ? "versenkt" : "auf See";
      enemy += `<div class="${cls.join(" ")}">
        <span class="ship-name">${ship.name}</span>
        <span class="ship-meta">${meta}</span>
        ${shipArt(ship.size)}
      </div>`;
    }
    els.dock.innerHTML = `<div class="fleet-groups">
      <div class="fleet-group"><h3 class="fleet-group-title">Deine Flotte</h3>${own}</div>
      <div class="fleet-group"><h3 class="fleet-group-title">Gegnerische Flotte</h3>${enemy}</div>
    </div>`;
    if (view.phase === PHASE_BATTLE) {
      els.hint.textContent = "Klicke auf ein offenes Feld im gegnerischen Gewässer, um zu schießen.";
    } else {
      els.hint.textContent = "Noch eine Runde? Starte ein neues Spiel.";
    }
  }
}

function renderBadges() {
  if (view.phase === PHASE_PLACING) {
    const placed = view.player_ships.filter((s) => s.placed).length;
    els.ownBadge.textContent = `${placed} / 5`;
    els.ownBadge.className = "badge";
    els.enemyBadge.textContent = "gesperrt";
    els.enemyBadge.className = "badge";
  } else {
    els.ownBadge.textContent = `${view.player_remaining} / 5`;
    els.ownBadge.className = "badge" + (view.player_remaining < 5 ? " down" : "");
    els.enemyBadge.textContent = `${view.enemy_remaining} / 5`;
    els.enemyBadge.className = "badge" + (view.phase === PHASE_WON ? " down" : view.enemy_remaining < 5 ? " hot" : "");
  }
  els.ownLock.hidden = true;
  els.enemyLock.hidden = view.phase !== PHASE_PLACING;
}

function renderLog() {
  if (log.length === 0) {
    els.log.innerHTML = `<li class="empty">Noch keine Meldungen.</li>`;
    return;
  }
  els.log.innerHTML = log.slice(0, 10).map((e) => `<li class="${e.cls}">${escapeHtml(e.text)}</li>`).join("");
}

function renderOverlay() {
  if (view.phase !== PHASE_WON && view.phase !== PHASE_LOST) {
    if (overlayPhase !== 0) {
      overlayPhase = 0;
      els.overlay.hidden = true;
      els.overlay.innerHTML = "";
    }
    return;
  }
  if (overlayPhase === view.phase) return; // keep the running entrance animation intact
  overlayPhase = view.phase;
  const won = view.phase === PHASE_WON;
  const accuracy = stats.shots > 0 ? Math.round((stats.hits / stats.shots) * 100) : 0;
  els.overlay.dataset.result = won ? "win" : "lose";
  els.overlay.innerHTML = `<div class="overlay-card" role="dialog" aria-modal="true" aria-labelledby="overlay-title">
    <p class="overlay-kicker">${won ? "Sieg" : "Niederlage"}</p>
    <h2 id="overlay-title">${won ? "Alle Schiffe versenkt!" : "Deine Flotte ist gesunken."}</h2>
    <p>${won
      ? `Du hast die gegnerische Flotte in ${stats.shots} Schüssen besiegt.`
      : `Der Gegner hat deine Flotte nach ${stats.shots} Schüssen versenkt.`}</p>
    <div class="overlay-stats">
      <div><strong>${stats.shots}</strong><span>Schüsse</span></div>
      <div><strong>${stats.hits}</strong><span>Treffer</span></div>
      <div><strong>${accuracy}&nbsp;%</strong><span>Trefferquote</span></div>
    </div>
    <button class="btn btn-primary" id="again" type="button">Nochmal spielen</button>
  </div>`;
  els.overlay.hidden = false;
}

function render() {
  if (!view) return;
  renderOwnBoard();
  renderEnemyBoard();
  renderSide();
  renderBadges();
  renderLog();
  renderOverlay();
  els.status.textContent = view.phase === PHASE_PLACING ? placementStatus() : statusLine;
  els.rotate.innerHTML = `Drehen <kbd>R</kbd>`;
}

// ── Events ──────────────────────────────────────────────────────────────────

els.ownBoard.addEventListener("click", onOwnClick);
els.enemyBoard.addEventListener("click", onEnemyClick);
els.dock.addEventListener("click", onDockClick);

els.ownBoard.addEventListener("mouseover", (ev) => {
  if (!view || view.phase !== PHASE_PLACING || busy) return;
  const btn = ev.target.closest("button.cell");
  if (!btn) return;
  const i = Number(btn.dataset.i);
  if (i === preview) return;
  preview = i;
  applyPreviewClasses();
});
els.ownBoard.addEventListener("mouseleave", () => {
  if (preview === null && !els.ownBoard.querySelector(".preview-ok, .preview-bad")) return;
  preview = null;
  applyPreviewClasses();
});

els.rotate.addEventListener("click", rotate);
els.randomPlace.addEventListener("click", () => {
  if (!view || view.phase !== PHASE_PLACING || busy) return;
  const rc = send(ACTION.RANDOM);
  if (rc !== 0) {
    showToast(ERRORS[rc] ?? "Zufällige Aufstellung nicht möglich.");
    return;
  }
  selected = -1;
  preview = null;
  statusLine = placementStatus();
  render();
});
els.clearFleet.addEventListener("click", () => {
  if (!view || view.phase !== PHASE_PLACING || busy) return;
  const rc = send(ACTION.CLEAR);
  if (rc !== 0) {
    showToast(ERRORS[rc] ?? "Aufstellung konnte nicht geleert werden.");
    return;
  }
  selected = 0;
  preview = null;
  statusLine = placementStatus();
  render();
});
els.startBattle.addEventListener("click", startBattle);
els.newGame.addEventListener("click", newGame);
els.overlay.addEventListener("click", (ev) => {
  if (ev.target.closest("#again")) newGame();
});

els.fullscreen.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", handleFullscreenChange);
document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && fullscreenElement()) acquireWakeLock();
});

window.addEventListener("keydown", (ev) => {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === "f" || ev.key === "F") {
    if (!fullscreenSupported()) return;
    ev.preventDefault();
    toggleFullscreen();
  } else if (ev.key === "r" || ev.key === "R") {
    ev.preventDefault();
    rotate();
  }
});

// Track the player's shot cell in the capture phase, before onEnemyClick renders the result.
els.enemyBoard.addEventListener("click", (ev) => {
  const btn = ev.target.closest("button.cell");
  if (!btn || !view || view.phase !== PHASE_BATTLE || busy) return;
  lastShotCell = Number(btn.dataset.i);
}, true);

updateFullscreenUi();
boot();
