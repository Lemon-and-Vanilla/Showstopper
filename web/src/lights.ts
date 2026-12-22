/* The Lights screen, laid out like a mixing desk: an "Everything" fader in front, then a fader and an On button per
   light, banked by room (each bank with the room's On / Off). Scene pads sit above the desk, and above those the
   owner's house (their photo and traced lights from the House screen) lit the way the lights are now, or live while a
   show plays. Clicking a light, or Everything, fills the right-hand panel: colors, white tone, WLED effects / palettes /
   presets or Govee scenes, and the light's own actions. On a phone the strips become rows and the panel a bottom sheet.
   Everything here draws from the lights in app.ts and redraws on its "lc-devices", "lc-light" and "lc-scenes" events. */
import { plural } from "./text";
import {
  $, addByIp, allIds, api, cards, controlMany, devices, editDevice, esc, findLights,
  ignoreDevice, kindName, openSettings, pct, refreshLight, removeDevice, rgbCss, sendAll, swatchRow, toast,
} from "./app";
import type { Card, Device } from "./app";
import { addCommandSource, addCommands } from "./commands";
import { appInspector } from "./inspector";
import { LayoutPreview } from "./layout";
import { followLive, lightRgb, lightsFrame, lit, withLight } from "./lightcolor";
import { deadText, gone } from "./app";
import { viewThumbs } from "./views";
import { handMade, heldFrame, initScenes, refreshScenes, renderCards } from "./scenes";

const ALL = "all";
let selected = ALL;                       // what the right-hand panel shows: Everything, or one light's id
let looking: Record<string, string> | null = null;   // the scene pointed at, shown on the house
const visible = () => !$("#view-lights").classList.contains("hidden");

const byName = (a: Device, b: Device) => a.name.localeCompare(b.name);

// ------------------------------------------------------------ the desk: banks of faders
let roomIds: string[][] = [];             // bank index -> the ids of its lights, for the room's On / Off

function strip(d: Device | null): string {
  const id = d ? d.id : ALL, nm = d ? d.name : "Everything";
  return `<div class="strip${d ? "" : " master"}${id === selected ? " sel" : ""}" data-id="${esc(id)}">
    <button class="nm" title="${d ? `${esc(nm)}: color, white tone, scenes and more` : "Everything: color every light at once"}"><span>${esc(nm)}</span></button>
    <span class="cchip"></span>
    <div class="fader" role="slider" tabindex="0" aria-label="${esc(nm)} brightness" aria-valuemin="1" aria-valuemax="100"><i></i><b></b></div>
    <span class="val"></span>
    <button class="onb" aria-pressed="false" title="${d ? `Turn ${esc(nm)} on or off` : "Turn every light on or off"}">Off</button></div>`;
}

function renderDesk() {
  const desk = $("#desk");
  $("#empty").classList.toggle("hidden", devices.length > 0);
  $("#view-lights").classList.toggle("no-lights", !devices.length);   // nothing to show the house, scenes or colors for yet
  desk.classList.toggle("hidden", !devices.length);
  const byRoom: Record<string, Device[]> = {};
  for (const d of devices) (byRoom[d.room || "Other"] ||= []).push(d);
  const rooms = Object.entries(byRoom).sort(([a], [b]) => a.localeCompare(b));
  roomIds = rooms.map(([, list]) => list.map(d => d.id));
  desk.innerHTML = !devices.length ? "" :
    `<section class="bank bank-all"><header><span class="eyebrow">All</span></header><div class="strips">${strip(null)}</div></section>`
    + rooms.map(([room, list], i) => `<section class="bank" style="flex:${list.length} 1 ${list.length * 64}px">
        <header><span class="eyebrow">${esc(room)}</span><span class="spacer"></span>
          <div class="seg"><button data-room="${i}" data-on="1" title="Turn on every light in ${esc(room)}">On</button><button data-room="${i}" data-on="0" title="Turn off every light in ${esc(room)}">Off</button></div></header>
        <div class="strips">${list.sort(byName).map(strip).join("")}</div></section>`).join("");
  desk.querySelectorAll<HTMLElement>(".strip").forEach(syncStrip);
  fitNames();
}

/** Upright strips are narrow: names wrap between words only (three lines at most). A single word too long for the
 *  strip ("BACKLIGHT") is shrunk to fit, down to 9 px, and cut with "…" past that. The full name is in the tooltip.
 *  The phone's rows have room, and their CSS keeps one line with "…". */
function fitNames() {
  desk.querySelectorAll<HTMLElement>(".strip .nm > span").forEach(sp => {
    sp.style.fontSize = ""; sp.classList.remove("cut");
    if (!sp.clientWidth || getComputedStyle(sp).whiteSpace === "nowrap") return;   // hidden, or a phone row
    let size = parseFloat(getComputedStyle(sp).fontSize);
    while (sp.scrollWidth > sp.clientWidth + 0.5 && size > 9) sp.style.fontSize = (size -= 0.5) + "px";
    if (sp.scrollWidth > sp.clientWidth + 0.5) sp.classList.add("cut");
  });
}
let fitTimer = 0;
window.addEventListener("resize", () => { clearTimeout(fitTimer); fitTimer = window.setTimeout(() => visible() && fitNames(), 150); });
document.fonts?.addEventListener("loadingdone", () => visible() && fitNames());   // Montserrat arrives after the first paint and is wider

/** Puts a strip in step with its light (or, for Everything, with all of them). */
function syncStrip(el: HTMLElement) {
  const id = el.dataset.id || "";
  let on: boolean, v: number, dead = false, color = "#f2efe8", text: string, tip = "";
  if (id === ALL) {
    const live = [...cards.values()].filter(c => c.state.online !== false);
    on = live.some(c => !!c.state.on);
    v = live.length ? Math.max(...live.map(c => pct(c.state.brightness))) : 0;   // the brightest light
    text = v + "%";
  } else {
    const st = cards.get(id)?.state;
    if (!st) return;
    dead = st.online === false; on = lit(st); v = pct(st.brightness); color = rgbCss(lightRgb(st));
    text = dead ? (st.needs_key ? "No key" : "No answer") : v + "%";
    tip = dead ? (st.needs_key ? "Needs its local key: Edit the light to add it" : st.error ? `Not answering: ${st.error}` : "Not answering") : st.scene ? `Scene: ${st.scene}` : "";
  }
  el.classList.toggle("lit", on);
  el.classList.toggle("dead", dead);
  el.classList.toggle("sel", id === selected);
  el.style.setProperty("--c", color);
  el.style.setProperty("--v", String(v / 100));
  el.title = tip;
  $(".val", el).textContent = text;
  const f = $(".fader", el), b = $(".onb", el);
  f.setAttribute("aria-valuenow", String(v));
  f.setAttribute("aria-valuetext", text);
  b.textContent = on ? "On" : "Off";
  b.setAttribute("aria-pressed", String(on));
}

/** Sets a fader's brightness: one light, or every light for Everything. */
function setLevel(f: HTMLElement, v: number) {
  v = Math.max(1, Math.min(100, Math.round(v)));
  if (+(f.getAttribute("aria-valuenow") || 0) === v) return;
  const id = f.closest<HTMLElement>(".strip")?.dataset.id;
  handMade();
  if (id === ALL) sendAll({ brightness: v });
  else if (id) cards.get(id)?.send({ brightness: v });
}

/** The level under the pointer. Upright faders on a wide screen, sideways ones (rows) on a phone. */
function levelAt(f: HTMLElement, ev: PointerEvent) {
  const r = f.getBoundingClientRect();
  const u = r.height > r.width ? (r.bottom - 6 - ev.clientY) / (r.height - 12) : (ev.clientX - r.left - 7) / (r.width - 14);
  return Math.max(0.01, Math.min(1, u)) * 100;
}

const desk = $("#desk");
desk.addEventListener("pointerdown", ev => {
  const f = (ev.target as HTMLElement).closest<HTMLElement>(".fader");
  if (!f || ev.button) return;
  const end = () => { f.onpointermove = f.onpointerup = f.onpointercancel = null; };
  const r = f.getBoundingClientRect();
  if (ev.pointerType === "touch" && r.width > r.height) {
    // a phone's sideways fader: a swipe up or down over it scrolls the list (it used to change that real light's
    // brightness). The level follows only once the finger moves sideways, or on a tap.
    const x0 = ev.clientX, y0 = ev.clientY;
    let live = false;
    f.onpointermove = e => {
      if (!live) {
        const dx = Math.abs(e.clientX - x0);
        if (dx < 8 || dx < Math.abs(e.clientY - y0)) return;
        live = true;
        f.setPointerCapture?.(e.pointerId);
      }
      setLevel(f, levelAt(f, e));
    };
    f.onpointerup = e => { if (!live) setLevel(f, levelAt(f, e)); end(); };
    f.onpointercancel = end;      // (the browser took the swipe for scrolling)
    return;
  }
  ev.preventDefault();
  f.focus();
  f.setPointerCapture?.(ev.pointerId);
  setLevel(f, levelAt(f, ev));
  f.onpointermove = e => setLevel(f, levelAt(f, e));
  f.onpointerup = f.onpointercancel = end;
});
desk.addEventListener("keydown", ev => {
  const f = (ev.target as HTMLElement).closest<HTMLElement>(".fader");
  if (!f) return;
  const now = +(f.getAttribute("aria-valuenow") || 0);
  const to = ({ ArrowUp: now + 5, ArrowRight: now + 5, ArrowDown: now - 5, ArrowLeft: now - 5, PageUp: now + 20,
    PageDown: now - 20, Home: 1, End: 100 } as Record<string, number>)[ev.key];
  if (to == null) return;
  ev.preventDefault();
  setLevel(f, to);
});
desk.addEventListener("click", ev => {
  const t = ev.target as HTMLElement, el = t.closest<HTMLElement>(".strip"), id = el?.dataset.id;
  const room = t.closest<HTMLElement>("[data-room]");
  if (room) { handMade(); controlMany(roomIds[+(room.dataset.room || 0)] || [], { on: room.dataset.on === "1" }); return; }
  if (!el || !id || t.closest(".fader")) return;
  if (t.closest(".onb")) {
    handMade();
    if (id === ALL) controlMany(allIds(), { on: !el.classList.contains("lit") });
    else { const c = cards.get(id); c?.send({ on: !lit(c.state) }); }
    return;
  }
  select(id);
});

/** Shows a light (or Everything) in the right-hand panel; on a phone the panel slides up as a sheet. */
addCommands([{ id: "lights-level", group: "Lights", label: "Change the brightness or color of all lights", keywords: "brighter dimmer dim brightness color colour white warm everything red green blue orange",
  when: () => cards.size > 0, run: () => { window.showView?.("lights"); select(ALL); } }]);

export function select(id: string) {
  selected = cards.has(id) ? id : ALL;
  desk.querySelectorAll<HTMLElement>(".strip").forEach(s => s.classList.toggle("sel", s.dataset.id === selected));
  renderInspector();
  appInspector.open();
}

// ------------------------------------------------------------ the right-hand panel
const I = appInspector;
const meta = new Map<string, any>();      // light id -> its effects, palettes and presets (WLED) or scenes (Govee)

function renderInspector() {
  if (!visible()) return;
  if (selected !== ALL && !cards.has(selected)) selected = ALL;
  I.clear();
  if (selected === ALL) inspectAll(); else inspectLight(cards.get(selected)!);
}

function allControls() {
  const a = I.section();
  a.insertAdjacentHTML("beforeend", `<p class="muted">Click a light to change its color, white tone and scenes here. These color every light at once.</p>
    <div class="swatches"></div>
    <label class="fld">White: warm to cool<input type="range" class="kelvin" id="all-kelvin" min="2000" max="9000" step="100" value="4000"></label>`);
  swatchRow($(".swatches", a), c => { handMade(); sendAll({ color: c, solid: true }); });
  $<HTMLInputElement>("#all-kelvin", a).oninput = e => { handMade(); sendAll({ kelvin: +(e.target as HTMLInputElement).value, solid: true }); };
  const b = I.section("Right now");
  b.insertAdjacentHTML("beforeend", `<div class="kv"><span>On</span><b id="all-n-on"></b></div><div class="kv"><span>Off</span><b id="all-n-off"></b></div>
    <div class="kv"><span>Not answering</span><b id="all-n-dead"></b></div>
    <div class="btns"><button class="btn small" data-all="1">All on</button><button class="btn small" data-all="0">All off</button></div>`);
  b.querySelectorAll<HTMLElement>("[data-all]").forEach(x => x.onclick = () => { handMade(); controlMany(allIds(), { on: x.dataset.all === "1" }); });
}

function inspectAll() {
  I.head("Lights", "Everything");
  if (cards.size) allControls();   // nothing to color or switch before the first light is added
  const c = I.section("Set up");
  c.insertAdjacentHTML("beforeend", `<button class="btn wide" data-do="find"><svg class="ic"><use href="#i-search"/></svg>Find lights</button>
    <button class="btn wide" data-do="add"><svg class="ic"><use href="#i-plus"/></svg>Add a light by IP address</button>
    <button class="btn wide" data-do="settings"><svg class="ic"><use href="#i-gear"/></svg>Settings</button>`);
  const acts: Record<string, () => unknown> = { find: findLights, add: addByIp, settings: () => openSettings() };
  c.querySelectorAll<HTMLElement>("[data-do]").forEach(x => x.onclick = () => acts[x.dataset.do || ""]?.());
  syncAll();
}

function syncAll() {
  if (!I.body.querySelector("#all-n-on")) return;
  const st = [...cards.values()].map(c => c.state);
  $("#all-n-on").textContent = String(st.filter(lit).length);
  $("#all-n-off").textContent = String(st.filter(s => !s.on && s.online !== false).length);
  $("#all-n-dead").textContent = String(st.filter(s => gone(s)).length);
}

function inspectLight(card: Card) {
  const d = card.dev, wled = d.kind === "wled", cloudOnly = d.kind === "govee" && !d.lan;
  I.head(`${d.room || "Other"} · ${kindName(d)}`, d.name);
  const a = I.section();
  a.insertAdjacentHTML("beforeend", `<div class="bigsw"></div>
    <div class="kv"><b class="li-state"></b><label class="switch" title="On / off"><input type="checkbox" class="li-on"><span></span></label></div>
    <label class="fld"><span class="kv">Brightness <b class="li-pct"></b></span><input type="range" class="li-bri" min="1" max="100"></label>`);
  const on = $<HTMLInputElement>(".li-on", a), bri = $<HTMLInputElement>(".li-bri", a);
  on.onchange = () => { handMade(); card.send({ on: on.checked }); };
  bri.oninput = () => { handMade(); card.send({ brightness: +bri.value }); };

  const b = I.section("Color");
  b.insertAdjacentHTML("beforeend", `<div class="swatches"></div>
    <label class="fld">White: warm to cool<input type="range" class="kelvin li-k" min="2000" max="9000" step="100" value="4000"></label>`);
  const custom = swatchRow($(".swatches", b), c => { handMade(); card.send({ color: c }); });
  if (card.state.color && !card.state.kelvin && card.state.color.some(v => v)) custom.value = "#" + card.state.color.map(v => v.toString(16).padStart(2, "0")).join("");
  const k = $<HTMLInputElement>(".li-k", b);
  k.oninput = () => { handMade(); card.send({ kelvin: +k.value }); };

  if (d.kind !== "pc") fillEffects(card, I.section(wled ? "Effects and presets" : "Govee scenes"));

  const via = d.kind === "pc" ? "The PC" : wled ? `Wi-Fi, ${d.ip}` : [d.lan ? `LAN${d.ip ? ", " + d.ip : ""}` : null, d.cloud ? "Govee cloud" : null].filter(Boolean).join(" + ");
  const c = I.section("About this light");
  c.insertAdjacentHTML("beforeend", `<div class="kv"><span>Kind</span><span>${d.kind === "govee" ? `Govee ${esc(d.sku || "")}` : kindName(d)}</span></div>
    <div class="kv"><span>Connected by</span><span>${esc(via || "–")}</span></div>
    <div class="kv"><span>Room</span><span>${esc(d.room || "Other")}</span></div>
    <div class="kv"><span>Status</span><span class="tag li-status"></span></div>
    <p class="sub li-err"></p>
    <div class="btns"><button class="btn small" data-do="refresh" title="Ask the light how it is right now">Refresh</button>
      <button class="btn small" data-do="edit">Rename or move…</button>
      <button class="btn small danger" data-do="remove">Remove</button>
      <button class="btn small danger" data-do="ignore" title="Remove it and never add it again when searching">Ignore…</button></div>
    <p class="faint">${cloudOnly
      ? "This light is changed through the Govee cloud: it takes a second or two, and the cloud can't tell whether the light really changed. If it doesn't, check in the Govee app that the light is on Wi-Fi (not just Bluetooth)."
      : "Colors and faders change the real light right away."} A playing show takes over the house lights until it stops.</p>`);
  const acts: Record<string, () => unknown> = { refresh: () => refreshLight(d), edit: () => editDevice(d), remove: () => removeDevice(d), ignore: () => ignoreDevice(d) };
  c.querySelectorAll<HTMLElement>("[data-do]").forEach(x => x.onclick = () => acts[x.dataset.do || ""]?.());
  syncLight(card, true);
}

/** Puts the panel in step with the light, leaving alone whatever the owner is dragging right now. */
function syncLight(card: Card, all = false) {
  const st = card.state, body = I.body, dead = st.online === false;
  const cloudOnly = card.dev.kind === "govee" && !card.dev.lan;
  const busy = (el: Element | null) => !all && el === document.activeElement;
  const big = body.querySelector<HTMLElement>(".bigsw");
  if (!big) return;
  big.style.setProperty("--c", lit(st) ? rgbCss(lightRgb(st)) : "var(--line2)");
  big.style.opacity = String(lit(st) ? 0.35 + pct(st.brightness) / 154 : 1);
  $(".li-state", body).textContent = dead ? deadText(st) : st.on ? "On" : "Off";
  const on = $<HTMLInputElement>(".li-on", body), bri = $<HTMLInputElement>(".li-bri", body), k = $<HTMLInputElement>(".li-k", body);
  on.checked = !!st.on;
  if (!busy(bri)) bri.value = String(Math.max(1, pct(st.brightness)));
  $(".li-pct", body).textContent = pct(st.brightness) + "%";
  if (st.kelvin && !busy(k)) k.value = String(st.kelvin);
  const tag = $(".li-status", body);
  tag.textContent = dead ? deadText(st) : cloudOnly ? "Online, says the Govee cloud" : "Reachable";
  tag.className = "tag li-status " + (dead ? "warn" : "ok");
  $(".li-err", body).title = (dead && st.error) || "";   // (the technical reason, for whoever wants it)
  $(".li-err", body).textContent = dead ? (st.pc === null ? "It comes back when the PC is on and Showstopper is running there."
    : /local key|Govee cloud/.test(st.error || "") ? st.error!   // (a key or the cloud is the trouble, not power or Wi-Fi)
    : "Check that it has power and is on the Wi-Fi, then press Refresh. If its address has changed, Find lights will pick it up.") : st.scene ? `Scene: ${st.scene}`
    : card.sentByCloud ? "Sent through the Govee cloud. It can't confirm the light changed." : "";
  const fx = (sel: string, v: number | undefined) => {
    const el = body.querySelector<HTMLInputElement>(sel);
    if (el && v != null && !busy(el)) el.value = String(v);
  };
  fx(".fx-effect", st.effect); fx(".fx-pal", st.palette); fx(".fx-sx", st.speed); fx(".fx-ix", st.intensity);
}

/** WLED: effect, palette, speed, intensity and the light's saved presets. Govee: its built-in and DIY scenes (they
 *  come from the Govee cloud, so they need the API key). Loaded when the light is first picked. */
async function fillEffects(card: Card, box: HTMLElement) {
  const id = card.dev.id;
  const body = document.createElement("div");
  body.className = "fx-body";
  body.innerHTML = `<span class="sub"><span class="spin"></span>Loading…</span>`;
  box.appendChild(body);
  let m = meta.get(id);
  if (!m) {
    try { m = await api("GET", `/api/devices/${id}/meta`); meta.set(id, m); }
    catch (e) { body.innerHTML = `<span class="sub">Could not load: ${esc(e.message)}</span>`; return; }
  }
  if (!body.isConnected) return;
  if (card.dev.kind === "wled") {
    const opts = (list: { id: number; name: string }[]) => list.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    body.innerHTML = `
      <label class="fld">Effect <select class="fx-effect">${opts(m.effects || [])}</select></label>
      <label class="fld">Palette <select class="fx-pal">${opts(m.palettes || [])}</select></label>
      <label class="fld">Speed <input type="range" class="knob fx-sx" min="0" max="255"></label>
      <label class="fld">Intensity <input type="range" class="knob fx-ix" min="0" max="255"></label>
      ${m.presets?.length ? `<div class="eyebrow">WLED presets</div><div class="presets">${m.presets.map((p: { id: number; name: string }) =>
        `<button class="btn small" data-ps="${p.id}">${esc(p.name)}</button>`).join("")}</div>` : ""}`;
    const val = (sel: string) => +$<HTMLInputElement>(sel, body).value;
    const send = (cmd: Record<string, number>) => { handMade(); card.send(cmd); };
    $(".fx-effect", body).onchange = () => send({ effect: val(".fx-effect") });
    $(".fx-pal", body).onchange = () => send({ palette: val(".fx-pal") });
    $(".fx-sx", body).oninput = () => send({ speed: val(".fx-sx") });
    $(".fx-ix", body).oninput = () => send({ intensity: val(".fx-ix") });
    body.querySelectorAll<HTMLElement>("[data-ps]").forEach(b => b.onclick = () => send({ preset: +(b.dataset.ps ?? 0) }));
    syncLight(card, true);
    return;
  }
  if (!m.scenes?.length) { body.innerHTML = `<span class="sub">${esc(m.note || "No scenes reported for this light.")}</span>`; return; }
  const groups: Record<string, string[]> = {};
  m.scenes.forEach((s: { group: string; name: string }, i: number) => (groups[s.group] ||= []).push(`<option value="${i}">${esc(s.name)}</option>`));
  body.innerHTML = `<label class="fld">Scene <select class="scene"><option value="">Choose a scene…</option>${
    Object.entries(groups).map(([g, o]) => `<optgroup label="${esc(g)}">${o.join("")}</optgroup>`).join("")}</select></label>`;
  const sel = $<HTMLSelectElement>(".scene", body);
  sel.onchange = async () => {
    if (sel.value === "") return;
    const s = m.scenes[+sel.value];
    handMade();
    try {
      card.update(await api("POST", `/api/devices/${id}/control`, { scene: s }), true);
      toast(`${card.dev.name}: ${s.name}`);
    } catch (e) { toast(e.message, true); }
  };
}

// ------------------------------------------------------------ the house picture
let house: { update(frame: Record<string, string> | null, fastFrame?: boolean): void } | null = null;
let showFrame: Record<string, string> | null = null, showName = "";
let nowFrame: Record<string, string> | null = null;      // no show: the lights as the server sees them, bulb by bulb

function buildHouse() {
  const has = LayoutPreview.fixtures().length > 0;
  $("#lp-none").classList.toggle("hidden", has);
  if (has) house = LayoutPreview.build($("#lp-svg"), "lp-glow");
  else { house = null; $("#lp-svg").innerHTML = ""; }
  viewThumbs($("#lp-views"), LayoutPreview.layout() as any, f => LayoutPreview.bulbPositions(f));
  paintHouse();
}

/** Each placed light in its light's color; while a show plays on the lights, the show's frame instead. */
function paintHouse() {
  caption();
  const frame = showFrame || nowFrame;    // the same picture as Live in the show editor
  if (frame && !looking) { house?.update(frame, true); return; }
  // with a scene pointed at laid over it
  house?.update({ ...(frame || { ...lightsFrame(), ...heldFrame() }), ...looking });
}

function caption() {
  const cap = $("#lp-cap");
  cap.classList.toggle("live", !!showFrame);
  if (showFrame) { cap.textContent = `● Live · ${showName}`; return; }
  const n = [...cards.values()].filter(c => lit(c.state)).length;
  cap.textContent = devices.length ? `Lights right now · ${n} of ${plural(devices.length, "light")} on` : "Lights right now";
}

/** While the screen is open, follow what the lights show: a show frame by frame, else each light bulb by bulb. */
const liveLoop = followLive(visible, live => {
  const show = live.source === "show";
  showFrame = show ? live.frame : null;
  nowFrame = show ? null : live.frame;
  showName = show ? (live.playlist ? live.playlist + " · " : "") + live.show : "";
  paintHouse();
});

// ------------------------------------------------------------ keeping it all in step
// Many lights change at once (Everything, a scene, a poll): redraw once per frame.
const changedIds = new Set<string>();
let queued = false;
function flush() {
  queued = false;
  if (!visible()) { changedIds.clear(); return; }
  for (const id of changedIds) { const el = desk.querySelector<HTMLElement>(`.strip[data-id="${CSS.escape(id)}"]`); if (el) syncStrip(el); }
  const master = desk.querySelector<HTMLElement>(".strip.master");
  if (master) syncStrip(master);
  if (selected === ALL) syncAll();
  else if (changedIds.has(selected)) { const c = cards.get(selected); if (c) syncLight(c); }
  changedIds.clear();
  paintHouse();
}
document.addEventListener("lc-light", ev => {
  const id = (ev as CustomEvent<string>).detail;
  changedIds.add(id);
  if (nowFrame && visible()) { nowFrame = withLight(nowFrame, id); liveLoop(); }   // shows at once; the server confirms
  if (!queued) { queued = true; requestAnimationFrame(flush); }
});
document.addEventListener("lc-devices", () => {
  renderDesk();
  renderCards();
  renderInspector();
  paintHouse();
});
document.addEventListener("lc-view-picked", () => { if (visible()) buildHouse(); });
document.addEventListener("lc-held", () => { if (visible()) paintHouse(); });
document.addEventListener("lc-view", ev => {
  if ((ev as CustomEvent<string>).detail !== "lights") return;
  I.show();
  renderDesk();
  renderInspector();
  buildHouse();                  // the House screen may have changed the layout
  renderCards();
  refreshScenes();
  liveLoop();
});
initScenes(frame => { looking = frame; if (visible()) paintHouse(); });
renderCards();

// Ctrl+K: open any light's panel
addCommandSource(() => devices.map(d => ({
  id: "light-pick-" + d.id, group: "Lights", label: `Colors and scenes for ${d.name}`, keywords: "light pick select color effect",
  run: () => { window.showView?.("lights"); select(d.id); },
})));
