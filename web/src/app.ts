/* The helpers every part of the page uses ($, api, toast, esc, colors), the lights and scenes the page knows (loaded
   from the server, polled every 8 s, changed through Card.send), the light dialogs (add, rename / move, scene) and
   Settings. The Lights screen itself is lights.ts: it redraws on the document events "lc-devices", "lc-light" and
   "lc-scenes" fired here. */
import { addCommands, addCommandSource } from "./commands";
import { favRow } from "./favcolors";
/** querySelector that also looks in the popped-out timeline window. Callers expect the element to exist;
 *  name the element type when it matters, e.g. $<HTMLInputElement>("#sh-zoom"). */
export const $ = <T extends Element = HTMLElement>(s: string, el: ParentNode = document): T =>
  (el.querySelector(s) || (el === document && window.__popDoc ? window.__popDoc.querySelector(s) : null)) as T;
/** A color as [r, g, b], 0..255 each. */
export type RGB = number[];
export const SWATCHES: RGB[] = [[255, 0, 0], [255, 90, 0], [255, 190, 0], [0, 255, 40], [0, 255, 200], [0, 140, 255],
  [60, 0, 255], [190, 0, 255], [255, 0, 130], [255, 255, 255]];

/** A light the app controls (GET /api/devices). */
export interface Device { id: string; name: string; kind: string; [k: string]: any }
export let devices: Device[] = [];
/** What a light reports: power, brightness (0-100 %), color or white temperature, WLED effect settings, errors. */
export interface LightState {
  on?: boolean; brightness?: number; kelvin?: number | null; color?: RGB | null; online?: boolean; error?: string; scene?: string;
  /** a Tuya light with no local key saved: there, but nothing can be said to it yet (not "not answering") */
  needs_key?: boolean;
  /** a PC's own light, as the house server sees it: the name of its PC, null while that PC is off or away */
  pc?: string | null;
  effect?: number; palette?: number; speed?: number; intensity?: number;
}
/** A light that should answer and doesn't (one still waiting for its local key isn't counted: it can't be asked; nor
 *  is one whose PC is off). */
export const gone = (st: LightState | undefined) => st?.online === false && !st.needs_key && st.pc !== null;
/** What a light that can't be reached is called: why, when that is known. */
export const deadText = (st: LightState) => (st.needs_key ? "Needs its local key" : st.pc === null ? "PC is off" : "Not answering");
/** A saved scene: every light's state at the time. A picture scene also has the lights it controls, a color per bulb
 *  ("rrggbb" runs, per fixture) and one color per light that isn't on the house (scenes.py). */
export interface Scene { id: string; name: string; states: Record<string, LightState>;
  ids?: string[]; frame?: Record<string, string>; colors?: Record<string, string | null>; rev?: number }
/** One light as the page knows it: its last state, and how to change it. Screens draw from `state` and redraw when
 *  the document event "lc-light" (detail: the light's id) says it changed. */
export interface Card {
  dev: Device; busyUntil: number; state: LightState;
  /** Changes the light: the state here changes at once (so faders and the house follow the hand), and the command
   *  goes to the light, slider drags coalesced. */
  send: (cmd: Command) => void;
  /** Takes a state the server reported. While the owner is changing the light (busy) only online / error are taken,
   *  so a slow answer doesn't pull a fader back; `force` takes it all. */
  update: (st: LightState | undefined, force?: boolean) => void;
  /** A Govee light with no LAN control: changed through the Govee cloud, which says "done" whether the light
   *  changed or not (a light that dropped off Wi-Fi still reads as online there). Set once a change was sent. */
  sentByCloud?: boolean;
}
type Command = Record<string, any>;
export let scenes: Scene[] = [];
export const cards = new Map<string, Card>();   // id -> the light
export let hasGoveeKey = false;

// ---------------------------------------------------------------- utilities
/** Call Showstopper's JSON API; throws an Error with the server's message on failure. */
export async function api(method: string, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(path, {
      method, headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Can't reach Showstopper. Check that the server is on and that this device is on your home network or Tailscale.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

/** Something was saved from another device since it was opened here: which one to keep? true = the newer one.
    Asked in the page, and it waits: a browser answers confirm() by itself ("Cancel") on a page that isn't in front. */
export function askNewer(what: string): Promise<boolean> {
  const d = document.createElement("dialog");
  d.className = "dlg-newer";
  d.innerHTML = `<h3 tabindex="-1" autofocus>${esc(what)} was changed somewhere else</h3>
    <p class="sub">Another window or device saved it after you opened it here. Keeping yours replaces theirs.
      Loading the newer one drops your last changes here.</p>
    <div class="dlg-actions"><button class="btn" data-keep="mine">Keep mine</button>
      <button class="btn primary" data-keep="newer">Load the newer one</button></div>`;
  document.body.append(d);
  d.oncancel = e => e.preventDefault();
  return new Promise(res => {
    let newer: boolean | null = null;
    d.querySelectorAll<HTMLElement>("[data-keep]").forEach(b => b.onclick = () => { newer = b.dataset.keep === "newer"; d.close(); });
    d.onclose = () => { if (newer === null) return d.showModal(); document.body.append($("#toast")); d.remove(); res(newer); };     // (a second Esc closes it anyway)
    d.showModal();
  });
}

export let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string, isError = false): void {
  const t = $("#toast");
  // an open modal dialog (Settings, a rule, a show list) is drawn above the whole page, so a toast in the page would
  // be hidden behind it: shown inside that dialog instead, and back in the page once none is open
  const host = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter(d => d.matches(":modal")).pop() ?? document.body;
  if (t.parentElement !== host) host.append(t);
  t.textContent = msg;
  t.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = "toast"), isError ? 5000 : 2500);
}

/** Something playing on the real lights that a button about to be pressed would stop: "" if nothing, else the sentence
 *  to put in front of the question (a show, a show list between two songs, or another set's show). */
export async function takeOverWarning(): Promise<string> {
  try {
    const st = await api("GET", "/api/player");
    const sets = [st, ...(st?.others || [])].filter(x => x?.playing && x.output).length;
    if (sets) return "A show is playing on the lights right now, and this stops it. ";
    if (st?.playlist) return `The show list “${st.playlist.name}” is running (between songs), and this stops it. `;
  } catch { /* the server will say what it can't do */ }
  return "";
}

export { esc } from "./text";   // where every other file gets it from
import { esc, plural } from "./text";
export const rgbCss = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;
export const toHex = (c: RGB) => "#" + c.map(v => v.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string): RGB => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

/** A white color temperature (kelvin) as RGB. */
export function kelvinToRgb(k: number): RGB {
  const t = Math.min(40000, Math.max(1000, k)) / 100;
  let r: number, g: number, b: number;
  if (t <= 66) { r = 255; g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
  else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); b = 255; }
  return [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))));
}

/** Coalesces rapid commands (slider drags) into at most one request per `interval` ms. */
export function makeSender(send: (cmd: Command) => Promise<unknown>, interval: number) {
  let pending: Command | null = null, timer: ReturnType<typeof setTimeout> | null = null, last = 0, inflight = false;
  async function flush() {
    if (!pending) return;
    if (inflight) { timer = setTimeout(() => { timer = null; flush(); }, 40); return; }
    const cmd = pending; pending = null; inflight = true; last = Date.now();
    try { await send(cmd); } catch (e) { toast(e.message, true); } finally { inflight = false; }
  }
  return (cmd: Command) => {
    pending = Object.assign(pending || {}, cmd);
    if (cmd.color) delete pending.kelvin;
    if (cmd.kelvin) delete pending.color;
    if (timer) return;
    timer = setTimeout(() => { timer = null; flush(); }, Math.max(0, interval - (Date.now() - last)));
  };
}

export function swatchRow(container: HTMLElement, onPick: (c: RGB) => void) {
  container.innerHTML = "";
  for (const c of SWATCHES) {
    const b = document.createElement("button");
    b.className = "sw"; b.style.background = rgbCss(c); b.title = toHex(c);
    b.onclick = () => onPick(c);
    container.appendChild(b);
  }
  const custom = document.createElement("label");
  custom.className = "sw rainbow"; custom.title = "Custom color";
  const input = document.createElement("input");
  input.type = "color"; input.value = "#7c5cff";
  input.oninput = () => onPick(fromHex(input.value));
  custom.appendChild(input);
  container.appendChild(custom);
  // the owner's own colours on a line underneath; + saves the colour in the custom picker
  const favs = document.createElement("div");
  container.appendChild(favs);
  favRow(favs, hex => { input.value = hex; onPick(fromHex(hex)); }, () => input.value);
  return input;
}

// ---------------------------------------------------------------- lights
/** Brightness is 0-100 % everywhere in the page, whatever a light or the cloud reported. */
export const pct = (v: unknown): number => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));

/** What a command does to a light's state, as the server assumes it too (Govee LAN has no acknowledgement). */
function withCommand(st: LightState, cmd: Command): LightState {
  const n: LightState = { ...st };
  if ("on" in cmd) n.on = !!cmd.on;
  if ("brightness" in cmd) { n.brightness = pct(cmd.brightness); n.on = true; }
  if (cmd.color) { n.color = cmd.color; n.kelvin = null; n.on = true; delete n.scene; }
  else if (cmd.kelvin) { n.kelvin = cmd.kelvin; n.on = true; delete n.scene; }
  for (const k of ["effect", "palette", "speed", "intensity"] as const) if (k in cmd) n[k] = +cmd[k];
  return n;
}

const changed = (id: string) => {
  window.onLightState?.(id);
  document.dispatchEvent(new CustomEvent<string>("lc-light", { detail: id }));
};

export function makeLight(dev: Device): Card {
  const card: Card = { dev, busyUntil: 0, state: {}, send: () => {}, update: () => {} };
  const cloudOnly = dev.kind === "govee" && !dev.lan;
  const post = makeSender(async (cmd: Command) => card.update(await api("POST", `/api/devices/${dev.id}/control`, cmd)),
    cloudOnly ? 700 : 120);
  card.send = cmd => { if (cloudOnly) card.sentByCloud = true; local(card, cmd); post(cmd); };
  card.update = (st, force = false) => {
    if (!st || !Object.keys(st).length) return;          // nothing reported (e.g. a blocked request in the tests)
    if (st.brightness != null) st = { ...st, brightness: pct(st.brightness) };
    const busy = !force && Date.now() < card.busyUntil;
    const next = busy ? { ...card.state, online: st.online, error: st.error } : st;
    // the same as before (most polls): don't redraw every screen that shows this light (House rebuilds its picture)
    if (!force && JSON.stringify(next) === JSON.stringify(card.state)) return;
    card.state = next;
    changed(dev.id);
  };
  card.update(dev.state || {}, true);
  return card;
}

/** The owner changed a light here: show it at once, and keep the next few polls from undoing it. */
function local(card: Card, cmd: Command) {
  card.busyUntil = Date.now() + 2500;
  card.state = withCommand(card.state, cmd);
  changed(card.dev.id);
}

/** Asks one light for its state now. */
export async function refreshLight(dev: Device) {
  try { cards.get(dev.id)?.update(await api("GET", `/api/devices/${dev.id}/state`), true); toast(`${dev.name} refreshed`); }
  catch (e) { toast(e.message, true); }
}

export async function removeDevice(dev: Device) {
  if (!confirm(`Remove "${dev.name}" from the controller? (It can be found again with Find lights.)`)) return;
  try { await api("DELETE", `/api/devices/${dev.id}`); await loadDevices(); }
  catch (e) { toast(e.message, true); }
}

/** Removes a light and keeps Find lights from adding it again (it can be taken off the list in Settings). */
export async function ignoreDevice(dev: Device) {
  if (!confirm(`Ignore "${dev.name}"? It is removed from the controller and Find lights will skip it from now on. (Settings lists ignored lights, and you can bring one back there.)`)) return;
  try { await api("POST", `/api/devices/${dev.id}/ignore`, {}); await loadDevices(); toast(`${dev.name} is ignored`); }
  catch (e) { toast(e.message, true); }
}

/** Settings: the ignored lights, each with a button to stop ignoring it. The section shows only when there are any. */
async function showIgnored() {
  const sec = $("#st-ignored-sec"), box = $("#st-ignored");
  const list: { id: string; name: string; kind: string }[] = (await api("GET", "/api/ignored").catch(() => ({ ignored: [] }))).ignored || [];
  sec.classList.toggle("hidden", !list.length);
  box.innerHTML = list.map(d => `<div class="st-ign"><span>${esc(d.name)} <span class="sub">(${esc(d.kind)})</span></span>
    <button class="btn small" data-unignore="${esc(d.id)}">Stop ignoring</button></div>`).join("");
  box.querySelectorAll<HTMLElement>("[data-unignore]").forEach(b => b.onclick = async () => {
    try { await api("DELETE", `/api/ignored/${b.dataset.unignore}`); toast("It will be found next time you search"); await showIgnored(); }
    catch (e) { toast(e.message, true); }
  });
}

/** Applies a scene; false when the owner chose not to because a show is playing and it would be stopped. */
export async function applyScene(s: Scene): Promise<boolean> {
  const warn = await takeOverWarning();
  if (warn && !confirm(`${warn}Apply the scene "${s.name}" anyway?`)) return false;
  try {
    const res = await api("POST", `/api/scenes/${s.id}/apply`);
    applyResults(res);
    toast(`Scene "${s.name}" applied`);
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

export async function deleteScene(s: Scene) {
  let used: string[] = [];          // the schedule's rules that turn it on: they would do nothing without it
  try {
    const autos: { name: string; actions?: { type: string; scene_id?: string }[] }[] = (await api("GET", "/api/automations")).automations || [];
    used = autos.filter(a => a.actions?.some(x => x.type === "scene" && x.scene_id === s.id)).map(a => a.name);
  } catch { /* asked without the warning */ }
  const warn = used.length ? `\n\nThe schedule uses it (${used.join(", ")}). Those rules will stop working.` : "";
  if (!confirm(`Delete scene "${s.name}"?${warn}`)) return;
  try {
    await api("DELETE", `/api/scenes/${s.id}`);
    scenes = scenes.filter(x => x.id !== s.id);
    document.dispatchEvent(new Event("lc-scenes"));
  } catch (e) { toast(e.message, true); }
}

/** A new list of scenes (scenes.ts asked for them again, or saved one). */
export function setScenes(list: Scene[]) {
  scenes = list;
  document.dispatchEvent(new Event("lc-scenes"));
}

export function applyResults(res: Record<string, LightState>, force = true) {
  const errors: string[] = [];
  for (const [id, st] of Object.entries(res || {})) {
    const c = cards.get(id);
    if (st.error) errors.push(`${c ? c.dev.name : id}: ${st.error}`);
    else if (c) c.update(st, force);
  }
  if (errors.length) toast(errors.join(" · "), true);
  document.dispatchEvent(new Event("lc-states"));
}

/** Sends one command to several lights (a room, everything). */
export async function controlMany(ids: string[], cmd: Command) {
  ids.forEach(id => { const c = cards.get(id); if (c) local(c, cmd); });
  try { applyResults(await api("POST", "/api/control", { ids, ...cmd })); }
  catch (e) { toast(e.message, true); }
}

/** Every light at once, for faders and swatches that change while dragged: shown at once, sent at most 4 times a second. */
const allPost = makeSender(cmd => api("POST", "/api/control", { ids: allIds(), ...cmd }).then(r => applyResults(r, false)), 250);   // (not forced: a reply to an older level must not pull a fader being dragged back)
export function sendAll(cmd: Command) {
  cards.forEach(c => local(c, cmd));
  allPost(cmd);
}

// ---------------------------------------------------------------- data loading
export async function loadDevices() {
  const data = await api("GET", "/api/devices");
  devices = data.devices;
  scenes = data.scenes;
  hasGoveeKey = data.has_govee_key;
  const banner = $("#banner");
  banner.textContent = data.govee_lan_error || "";
  banner.classList.toggle("hidden", !data.govee_lan_error);
  const known = new Map(cards);
  cards.clear();
  for (const d of devices) {
    const c = known.get(d.id);
    if (c) { c.dev = d; c.update(d.state, true); cards.set(d.id, c); } else cards.set(d.id, makeLight(d));
  }
  document.dispatchEvent(new Event("lc-devices"));    // the Lights screen redraws
  window.onDevicesLoaded?.();
  document.dispatchEvent(new Event("lc-states"));   // the sidebar's lights-reachable card
  refreshStates();
}

export let refreshing = false;
let lastRelist = -Infinity;
let missed = 0;   // polls in a row that got no answer (one alone is often just a restart after an update)
export const serverLost = () => missed >= 2;
const SILENT = 45_000;
export async function refreshStates() {
  if (refreshing) return;   // (also with no lights yet: it is how the page knows the server is there)
  refreshing = true;
  try {
    // A switched-off server often doesn't refuse, it just never answers. Slow lights can hold a real answer for many
    // seconds, so only a long silence gives up, and that one counts as lost by itself.
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const states = await Promise.race([api("GET", "/api/states"), new Promise<never>((_, no) => { giveUp = setTimeout(() => no(new Error("no answer")), SILENT); })])
      .finally(() => clearTimeout(giveUp));
    for (const [id, st] of Object.entries(states as Record<string, LightState>)) cards.get(id)?.update(st);
    missed = 0;
    // lights the page doesn't have yet (it was opened while the server was restarting, so the first list failed):
    // ask for the list again, at most once in half a minute
    if (Object.keys(states).some(id => !cards.has(id)) && performance.now() - lastRelist > 30_000) {
      lastRelist = performance.now();
      loadDevices().catch(() => { /* the next poll tries again */ });
    }
  } catch (e) { missed += (e as Error).message === "no answer" ? 2 : 1; /* server unreachable; try again next tick */ }
  finally { refreshing = false; document.dispatchEvent(new Event("lc-states")); }
}

// ---------------------------------------------------------------- dialogs & header
// Enter in a box's text field means Save / Add. Left to itself the browser presses the first button, which is
// Cancel, so what was typed was thrown away.
document.addEventListener("keydown", e => {
  const t = e.target;
  if (e.key !== "Enter" || e.defaultPrevented || !(t instanceof HTMLInputElement) || ["checkbox", "radio", "button", "submit", "file"].includes(t.type)) return;
  const form = t.closest<HTMLFormElement>('dialog form[method="dialog"]');
  const ok = form?.querySelector<HTMLButtonElement>('button[value="ok"]');
  if (!form || !ok) return;
  e.preventDefault();
  form.requestSubmit(ok);
});
/** A dialog's form, with its named fields reachable by name: form.name.value is the field named "name"
 *  (in a form, named fields take the place of the form's own properties). */
type Fields = Record<string, any> & { reset(): void };
export function openDialog(id: string, setup?: (form: Fields) => void) {
  return new Promise<{ action: string; form: Fields } | null>(resolve => {
    const dlg = $<HTMLDialogElement>(id), form = $<HTMLFormElement>("form", dlg) as unknown as Fields;
    form.reset();
    setup?.(form);
    // only the Save / Add button goes ahead: Escape leaves returnValue empty in some browsers, not "cancel"
    dlg.onclose = () => resolve(dlg.returnValue === "ok" ? { action: dlg.returnValue, form } : null);
    dlg.returnValue = "cancel";
    dlg.showModal();
  });
}

/** "WLED", "Tuya", "PC" or "Govee": what kind of light, in a word. */
export const kindName = (d: Device | undefined) => d?.kind === "wled" ? "WLED" : d?.kind === "tuya" ? "Tuya" : d?.kind === "pc" ? "PC" : "Govee";

/** Shows a dialog's Tuya-only fields (local key …) when `on`, and makes the key required only then. */
function tuyaFields(form: HTMLElement, on: boolean, keyRequired: boolean) {
  $(".tuya-only", form).classList.toggle("hidden", !on);
  const key = $<HTMLInputElement>("input[type=password]", form);
  key.required = on && keyRequired;
  if (!on) key.value = "";
}

const rooms = () => [...new Set(devices.map(d => d.room).filter((r): r is string => !!r))].sort();
export async function editDevice(dev: Device) {
  const tuya = dev.kind === "tuya";
  const r = await openDialog("#dlg-edit", f => {
    f.name.value = dev.name; f.room.value = dev.room || "";
    $("#room-list").innerHTML = rooms().map(r => `<option value="${esc(r)}">`).join("");   // the rooms there are
    tuyaFields($("#dlg-edit form"), tuya, false);
    $(".tuya-key-hint").textContent = dev.has_key ? "A key is saved. Leave this blank to keep it." : "No key yet: the light can't be used until it has one.";
  });
  if (!r) return;
  try {
    // "living room" for an existing "Living Room" is that room, not a second one
    const typed = r.form.room.value.trim(), room = rooms().find(x => x.toLowerCase() === typed.toLowerCase()) || typed;
    const body: Record<string, string> = { name: r.form.name.value, room };
    if (tuya && r.form.tuya_key.value.trim()) { body.tuya_key = r.form.tuya_key.value.trim(); toast("Checking the key with the light…"); }
    await api("PATCH", `/api/devices/${dev.id}`, body);
    if (body.tuya_key) toast("Key saved: the light answered");
    await loadDevices();
  } catch (e) { toast(e.message, true); }
}

let failedAdd: { kind: string; ip: string } | null = null;   // an address that didn't work is still there next time
export async function addByIp() {
  const form = $("#dlg-add form");
  const r = await openDialog("#dlg-add", f => {
    if (failedAdd) { f.kind.value = failedAdd.kind; f.ip.value = failedAdd.ip; }
    tuyaFields(form, f.kind.value === "tuya", true);
    f.kind.onchange = () => tuyaFields(form, f.kind.value === "tuya", true);
  });
  if (!r) return;
  try {
    failedAdd = { kind: r.form.kind.value, ip: r.form.ip.value.trim() };
    toast("Looking for the light…");
    const body: Record<string, string> = { kind: r.form.kind.value, ip: r.form.ip.value.trim() };
    if (body.kind === "tuya") { body.key = r.form.key.value.trim(); body.tuya_id = r.form.tuya_id.value.trim(); }
    const d = await api("POST", "/api/devices", body);
    failedAdd = null;
    toast(`Added ${d.name}`);
    await loadDevices();
  } catch (e) { toast(e.message, true); }
}
$("#btn-add").onclick = addByIp;

/** Searches the network for lights (WLED, Govee LAN, and Govee cloud with a key) and adds what it finds. */
export async function findLights() {
  const b = $<HTMLButtonElement>("#btn-discover");
  if (b.disabled) return toast("Already looking for lights…");
  b.disabled = true;
  b.innerHTML = `<span class="spin"></span>Searching…`;
  try {
    // start the scan, then check on it with short requests (long-held requests get cut off by some browsers/VPNs)
    let st = await api("POST", "/api/find-lights"), misses = 0;
    const until = Date.now() + 120000;
    while (st.running && Date.now() < until) {
      await new Promise(r => setTimeout(r, 700));
      try { st = await api("GET", "/api/find-lights"); misses = 0; }
      catch (e) { if (++misses >= 5) throw e; }
    }
    if (st.running) throw new Error("The search is taking too long. Try again in a moment.");
    const r = st.result;
    const parts = [r.wled && `${r.wled} WLED`, r.govee_lan && `${r.govee_lan} Govee on your network`,
      hasGoveeKey && r.govee_cloud && `${r.govee_cloud} Govee through your account`,
      r.tuya && `${r.tuya} Tuya (Edit each to add its local key)`].filter(Boolean);
    toast((parts.length ? `Found ${parts.join(", ")}` : "No lights answered. Check they have power and are on the same Wi-Fi, or use Add by IP.")
      + (r.errors.length ? ` — ${r.errors.join("; ")}` : ""), r.errors.length > 0);
    await loadDevices();
  } catch (e) { toast(e.message, true); }
  finally { b.disabled = false; b.innerHTML = `<svg class="ic"><use href="#i-search"/></svg>Find lights`; }
}
$("#btn-discover").onclick = findLights;

// ------------------------------------------------------------ settings
export const settingsDlg = $<HTMLDialogElement>("#dlg-settings");
export function openSettings(focus?: string) {
  $("[data-close]", settingsDlg).onclick = () => settingsDlg.close();
  if (!settingsDlg.open) settingsDlg.showModal();
  renderSettings();
  if (focus) $(focus, settingsDlg)?.scrollIntoView({ block: "center" });
}
window.openSettings = openSettings;

export async function renderSettings() {
  // light show speed, per controller in the layout
  const box = $("#st-ctl"), ctls = window.LayoutSettings?.controllers() || [];
  box.innerHTML = ctls.length ? ctls.map(c => `<div class="st-ctl" data-id="${esc(c.id)}">
      <div><b>${esc(c.name)}</b><div class="sub">${esc(c.note)}</div></div>
      ${c.editable ? `<input type="number" data-fps min="1" max="${c.max || 60}" step="1" value="${c.fps || ""}" placeholder="${c.dflt || 10}"><span class="sub">/ sec</span>`
                   : `<span class="st-fixed">${c.rate} / sec</span>`}
      <input type="number" data-delay min="0" max="1000" step="10" value="${c.delay || ""}" placeholder="0"
        aria-label="${esc(c.name)}: hold back by" title="Hold this light back to match slower ones"><span class="sub">ms later</span></div>`).join("")
    : `<p class="sub">Place lights on the Sets screen first.</p>`;
  box.querySelectorAll<HTMLInputElement>(".st-ctl input[data-delay]").forEach(inp => inp.onchange = () => {
    const v = Math.max(0, Math.min(1000, Math.round(+inp.value || 0)));
    window.LayoutSettings?.setDelay(inp.closest<HTMLElement>(".st-ctl")?.dataset.id || "", v);
    inp.value = v > 0 ? String(v) : "";
    toast(v > 0 ? `Held back ${v} ms in shows` : "No delay in shows");
  });
  box.querySelectorAll<HTMLInputElement>(".st-ctl input[data-fps]").forEach(inp => inp.onchange = () => {
    const max = +inp.max || 60, v = Math.min(max, Math.floor(+inp.value || 0));
    window.LayoutSettings?.setFps(inp.closest<HTMLElement>(".st-ctl")?.dataset.id || "", v);
    inp.value = v > 0 ? String(v) : "";
    toast(v > 0 ? `Shows update at ${v} per second` : `Back to the default, ${inp.placeholder} per second`);
  });
  // the rest comes from the server
  const [s, au, audio, stats, found] = await Promise.all([api("GET", "/api/settings"), api("GET", "/api/automations").catch(() => ({})),
    api("GET", "/api/audio").catch(() => null), api("GET", "/api/stats").catch(() => null),
    api("GET", "/api/devices").catch(() => null)]);
  showIgnored();
  // A brand's settings show only once Showstopper has found a light of that brand. Kept visible while a key is
  // saved (so it can be removed), and on a fresh setup with no lights at all (a cloud-only light can't be found without it).
  const kinds = new Set<string>(((found?.devices ?? []) as { kind: string }[]).map(d => d.kind));
  const fresh = found ? kinds.size === 0 : true;
  document.querySelectorAll<HTMLElement>("#dlg-settings [data-brand]").forEach(sec => {
    const brand = sec.dataset.brand || "";
    sec.classList.toggle("hidden", !(fresh || kinds.has(brand) || (brand === "govee" && s.govee_api_key_set)));
  });
  $("#st-stats").innerHTML = statsHtml(stats);
  $("#key-hint").textContent = s.govee_api_key_set ? `(key saved: ${s.govee_api_key_hint})` : "(no key)";
  $("#st-key-clear").classList.toggle("hidden", !s.govee_api_key_set);
  if (au.location && document.activeElement !== $("#st-lat") && document.activeElement !== $("#st-lon")) {
    $<HTMLInputElement>("#st-lat").value = au.location.lat; $<HTMLInputElement>("#st-lon").value = au.location.lon;
  }
  const t = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  $("#st-sun").innerHTML = au.sun ? `Sunrise ${t(au.sun.sunrise)} &nbsp; Sunset ${t(au.sun.sunset)} today` : "Not set yet.";
  if (audio) {
    const ms = Math.round(audio.offset * 1000);
    $("#st-sync-val").textContent = `${ms > 0 ? "+" : ""}${ms} ms${audio.enabled ? "" : " (server music is off)"}`;
    if (document.activeElement !== $("#st-volume")) showServerVolume(Math.round((audio.volume ?? 1) * 100));
  }
}

/** Settings → How it's running: the playing (or last) show's frame timing and today's Govee cloud requests. */
export function statsHtml(st: { engine?: Record<string, any>; govee_cloud?: Record<string, any> | null } | null): string {
  if (!st) return "Not available.";
  const e = st.engine || {}, g = st.govee_cloud, out: string[] = [];
  if (!e.frames) out.push("No show has played since the server started.");
  else {
    const late = e.late ? `<b class="warn-text">${plural(e.late, "frame")} reached the lights late</b>` : "none reached the lights late";
    out.push(`${e.playing ? "Playing" : "Last show"}: <b>${esc(e.show)}</b>${e.on_lights ? "" : " (preview)"}. ` +
      `${e.frames.toLocaleString()} frames drawn in ${e.avg_ms} ms on average, the slowest in ${e.worst_ms} ms` +
      `${e.slow ? ` (${plural(e.slow, "frame")} over ${e.budget_ms} ms)` : ""}; ${late}.`);
  }
  if (g) {
    const lim = Object.entries(g.limits || {}).map(([k, v]) => `${esc(k)}: ${esc(String(v))}`).join(", ");
    out.push(`Govee cloud today: ${plural(g.requests, "request")}${g.failed ? `, ${g.failed} couldn't reach it` : ""}` +
      `${lim ? ` (Govee says ${lim})` : ""}. Counted since the server last started.`);
  }
  return out.map(x => `<p>${x}</p>`).join("");
}

export async function saveLocation() {
  try {
    await api("PUT", "/api/location", { lat: $<HTMLInputElement>("#st-lat").value, lon: $<HTMLInputElement>("#st-lon").value });
    toast("Location saved");
    renderSettings();
    window.onLocationSaved?.();
  } catch (e) { toast(e.message, true); }
}
$("#st-loc-save").onclick = saveLocation;
$("#st-geo").onclick = () => {
  if (!navigator.geolocation) return toast("This browser can't share its location", true);
  navigator.geolocation.getCurrentPosition(
    p => { $<HTMLInputElement>("#st-lat").value = p.coords.latitude.toFixed(4); $<HTMLInputElement>("#st-lon").value = p.coords.longitude.toFixed(4); saveLocation(); },
    e => toast("Location unavailable (" + e.message + "). Browsers only share it over https or localhost – type it in instead.", true),
    { timeout: 10000 });
};

// server music volume: saved when you let go (changing it restarts the song where it is, so not on every step)
export function showServerVolume(v: number) { $<HTMLInputElement>("#st-volume").value = String(v); $("#st-volume-val").textContent = v + "%"; }
$("#st-volume").oninput = e => showServerVolume(+(e.target as HTMLInputElement).value);
$("#st-volume").onchange = async e => {
  try { await api("PUT", "/api/audio", { volume: +(e.target as HTMLInputElement).value / 100 }); toast(`Server music volume ${(e.target as HTMLInputElement).value}%`); }
  catch (err) { toast(err.message, true); }
};

// music sync and backups open their own windows (they live with the Shows code)
$("#st-sync").onclick = () => { settingsDlg.close(); window.ShowsSettings?.sync(); };
$("#st-backups").onclick = () => { settingsDlg.close(); window.ShowsSettings?.backups(); };

export async function saveKey(key: string) {
  try {
    await api("POST", "/api/settings", { govee_api_key: key });
    $<HTMLInputElement>("#st-key").value = "";
    toast(key ? "Govee API key saved — click Find lights to add your cloud devices" : "Govee API key removed");
    renderSettings();
    await loadDevices();
  } catch (e) { toast(e.message, true); }
}
$("#st-key-save").onclick = () => { const k = $<HTMLInputElement>("#st-key").value.trim(); if (k) saveKey(k); else toast("Paste a key first", true); };
$("#st-key-clear").onclick = () => { if (confirm("Remove the saved Govee API key?")) saveKey(""); };

export async function saveScene() {
  if (!devices.length) return toast("Add some lights first", true);
  const r = await openDialog("#dlg-scene");
  if (!r) return;
  try {
    const s = await api("POST", "/api/scenes", { name: r.form.name.value });
    if (!s?.id || !s.states) throw new Error("The scene was not saved. Try again.");
    scenes.push(s);
    document.dispatchEvent(new Event("lc-scenes"));
    toast(`Saved "${s.name}" (${Object.keys(s.states).length} lights)`);
  } catch (e) { toast(e.message, true); }
}
export const allIds = () => devices.map(d => d.id);

loadDevices().catch(e => toast("Cannot reach the Showstopper server: " + e.message, true));
setInterval(() => { if (!document.hidden) refreshStates(); }, 8000);   // a tab in the background asks nothing
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshStates(); });

// ------------------------------------------------------------ "Showstopper was updated": checks now and then whether the
// server runs a newer version than this page (after a deploy) and offers a reload. It never reloads by itself, so a
// show being edited or played isn't cut off; "Later" hides it until the next update.
let pageBuild = "", dismissedBuild = "";
async function checkVersion() {
  try {
    const { build, beta, rebuild, pc } = await api("GET", "/api/version");
    $("#btn-pc").classList.toggle("hidden", !pc);     // (only the PC program says it's one)
    showBeta(beta || []);
    showRebuild(rebuild);
    if (!build) return;
    if (!pageBuild) pageBuild = build;
    $("#update-bar").classList.toggle("hidden", build === pageBuild || build === dismissedBuild);
    $("#update-bar").dataset.build = build;
  } catch { /* the server is restarting: try again later */ }
}
/** The bar saying which sets the beta has borrowed (their lights are left alone here until they come back). */
function showBeta(sets: { set: string; name: string }[]) {
  const names = sets.map(s => s.name);
  const list = names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0] || "";
  $("#beta-text").textContent = sets.length
    ? `The beta is in control of ${list}. ${sets.length > 1 ? "Their" : "Its"} lights are paused here.` : "";
  $("#beta-bar").classList.toggle("hidden", !sets.length);
}
$("#beta-back").onclick = async () => {
  try { showBeta((await api("POST", "/api/handoff/give-back", { all: true })).sets || []); toast("Taken back: the lights are this version's again"); }
  catch (e) { toast(e.message, true); }
};
/** The beta's own panel (PLAN-REBUILD.md stage 3): which sets it has taken from today's version. Only the beta's
 * server reports "rebuild", so on today's version this stays hidden. */
type Rebuild = { copied: number | null; connected: boolean; can_refresh: boolean; sets: { set: string; name: string; taken: boolean }[]; notice: string | null };
let lastNotice = "";
function showRebuild(r?: Rebuild) {
  $("#rebuild-bar").classList.toggle("hidden", !r);
  if (!r) return;
  if (r.notice && r.notice !== lastNotice) toast(r.notice, true);
  lastNotice = r.notice || lastNotice;
  const taken = r.sets.filter(s => s.taken).map(s => s.name);
  $("#rebuild-sum").textContent = taken.length ? `Beta: it has ${taken.join(", ")}` : "Beta";
  const when = r.copied ? new Date(r.copied * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  $("#rebuild-text").textContent = `This is the beta, working on a copy of your data${when ? ` from ${when}` : ""}. Changes here stay in the copy. `
    + (r.connected ? "Taking a set pauses it on today's version until you give it back. The beta doesn't light anything yet."
      : "It isn't connected to today's version, so it can't take a set.");
  $("#rebuild-refresh").classList.toggle("hidden", !r.can_refresh);
  $("#rebuild-sets").replaceChildren(...r.sets.flatMap(s => {
    const name = document.createElement("span");
    name.textContent = s.name[0].toUpperCase() + s.name.slice(1);
    const b = document.createElement("button");
    b.className = "btn small" + (s.taken ? " primary" : "");
    b.textContent = s.taken ? "Give control back" : "Take this set";
    b.disabled = !r.connected;
    b.onclick = async () => {
      b.disabled = true;
      try {
        showRebuild(await api("POST", s.taken ? "/api/beta/give-back" : "/api/beta/take", { set: s.set }));
        toast(s.taken ? `Gave ${s.name} back to today's version` : `The beta has ${s.name} now: today's version leaves its lights alone`);
      } catch (e) { toast(e.message, true); b.disabled = false; }
    };
    return [name, b];
  }));
}
$("#rebuild-refresh").onclick = async () => {
  if (!confirm("Start over from today's data? Everything changed in the beta is replaced by a fresh copy of today's "
    + "shows, lights and layout. (The beta's copy as it was is kept in its backups.)")) return;
  try { await api("POST", "/api/beta/refresh"); location.reload(); }   // (every screen then shows the fresh copy)
  catch (e) { toast(e.message, true); }
};
$("#update-reload").onclick = () => location.reload();
$("#update-later").onclick = () => { dismissedBuild = $("#update-bar").dataset.build || ""; $("#update-bar").classList.add("hidden"); };
checkVersion();
setInterval(checkVersion, 30_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });

// ------------------------------------------------------------ Lights actions for Ctrl+K
const toLights = () => window.showView?.("lights");
addCommands([
  { id: "lights-find", group: "Lights", label: "Find lights on the network", keywords: "discover search scan add wled govee not working offline missing unreachable wifi wi-fi network", run: findLights },
  { id: "lights-add-ip", group: "Lights", label: "Add a light by IP address", keywords: "new manual", run: addByIp },
  { id: "lights-all-on", group: "Lights", label: "Turn all lights on", keywords: "everything power", when: () => devices.length > 0,
    run: () => controlMany(allIds(), { on: true }) },
  { id: "lights-all-off", group: "Lights", label: "Turn all lights off", keywords: "everything power", when: () => devices.length > 0,
    run: () => controlMany(allIds(), { on: false }) },
  { id: "lights-save-scene", group: "Lights", label: "Save how the lights look now as a scene", keywords: "scene look preset",
    run: () => { toLights(); return saveScene(); } },
  { id: "lights-refresh", group: "Lights", label: "Refresh the lights list", keywords: "reload states", run: () => loadDevices() },
]);
addCommandSource(() => scenes.map(s => ({ id: "scene-" + s.id, group: "Lights", label: `Apply scene: ${s.name}`, keywords: "look", run: () => applyScene(s) })));
addCommandSource(() => devices.map(d => ({ id: "light-edit-" + d.id, group: "Lights", label: `Rename or move ${d.name}`, keywords: "edit room",
  run: () => editDevice(d) })));
