/* Scenes: a still picture of the lights, bulb by bulb. This file draws the scene cards on the Lights screen (pointing
   at one shows it on the house there), and the painting screen where a scene is made or changed: pick a color, paint
   on the house, tick which lights the scene controls. The server holds a scene on the lights (scenes.py). */
import {
  $, api, applyResults, applyScene, cards, deleteScene, devices, esc, saveScene, scenes, setScenes, takeOverWarning, toast,
} from "./app";
import type { Scene } from "./app";
import { favList } from "./favcolors";
import { currentView, viewsOf, viewThumbs } from "./views";
import { LayoutPreview } from "./layout";
import { lightRgb, sceneBar } from "./lightcolor";

const PAINTS = ["#ffb46b", "#f4f7ff", "#ff2a1a", "#14d24a", "#2a50ff", "#ffc400", "#b020ff"];
const OFF = "000000";

let held: Record<string, string> = {};      // device id -> the scene it is showing
const full = new Map<string, Scene>();      // scenes with their bulb colors (the lights list sends them without)
let asked = false, preview: (frame: Record<string, string> | null) => void = () => {};

const hex2 = (v: number) => Math.round(v).toString(16).padStart(2, "0");
const houseLights = () => new Set(LayoutPreview.fixtures().map(f => f.deviceId));

/** Bulbs of a fixture, as positions on the house. */
function bulbs(f: Fixture): number[][] {
  return LayoutPreview.bulbPositions(f) as unknown as number[][];
}

/** The scene as a frame: {fixture id: "rrggbb" per bulb}, only for the lights it controls. */
export function sceneFrame(s: Scene): Record<string, string> {
  const out: Record<string, string> = {};
  const data = full.get(s.id) || s;
  for (const f of LayoutPreview.fixtures()) {
    const id = f.deviceId || "";
    if (data.frame || data.colors) {
      if (!(data.ids || []).includes(id)) continue;
      const n = bulbs(f).length, h = data.frame?.[f.id] || "";
      out[f.id] = (h + OFF.repeat(n)).slice(0, n * 6);
    } else {
      const st = data.states[id];
      if (!st) continue;
      out[f.id] = st.on ? lightRgb(st).map(hex2).join("") : OFF;
    }
  }
  return out;
}

/** The bulbs of every light that is showing a scene now. */
export function heldFrame(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of new Set(Object.values(held))) {
    const s = full.get(id);
    if (!s) continue;
    const frame = sceneFrame(s);
    for (const f of LayoutPreview.fixtures()) if (held[f.deviceId || ""] === id && frame[f.id]) out[f.id] = frame[f.id];
  }
  return out;
}

// ------------------------------------------------------------ drawing a picture of the house
const photos = new Map<string, HTMLImageElement>();
const fixturesIn = (view: string) => LayoutPreview.shown(view).fixtures as unknown as Fixture[];
/** The view a scene is shown in on its card: the current one if it has lights there, else the first that does. */
function sceneView(s: Scene) {
  const ids = new Set(s.ids || Object.keys(s.states));
  const views = viewsOf(LayoutPreview.layout() as any).map(v => v.id), cur = currentView(LayoutPreview.layout() as any);
  return [cur, ...views].find(v => fixturesIn(v).some(f => ids.has(f.deviceId || ""))) || cur;
}
function photoImage(view: string, done: () => void) {
  const shownLayout = LayoutPreview.shown(view) as unknown as { background: string | null; bgOn?: boolean };
  const src = shownLayout.bgOn === false ? null : shownLayout.background;
  if (!src) return null;
  let photo = photos.get(src);
  if (!photo) {
    photo = new Image();
    photos.set(src, photo);
    photo.onload = done;
    photo.src = src;
  }
  return photo.complete && photo.naturalWidth ? photo : null;
}

/** The part of the layout to show: every bulb, with a margin, in the shape asked for. */
function viewFor(shape: number, view: string) {
  const pts = fixturesIn(view).flatMap(bulbs);
  if (!pts.length) return { x: 0, y: 0, w: 1600, h: 1600 / shape };
  let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
  for (const [x, y] of pts) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
  let w = (r - l) * 1.04 + 40, h = (b - t) * 1.15 + 40;
  if (w / h > shape) h = w / shape; else w = h * shape;
  return { x: (l + r) / 2 - w / 2, y: (t + b) / 2 - h / 2, w, h };
}

/** Draws the house with each bulb in color(fixture, bulb): "#rrggbb", null for off, undefined for left alone. */
function drawHouse(c: HTMLCanvasElement, color: (f: Fixture, i: number) => string | null | undefined, redraw: () => void, view: string) {
  const g = c.getContext("2d");
  if (!g) return;
  const v = viewFor(c.width / c.height, view), s = c.width / v.w;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = "#07090b"; g.fillRect(0, 0, c.width, c.height);
  g.setTransform(s, 0, 0, s, -v.x * s, -v.y * s);
  const img = photoImage(view, redraw);
  if (img) {                                   // the photo sits in the 1600 x 900 drawing area, whole
    const k = Math.min(1600 / img.naturalWidth, 900 / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
    g.globalAlpha = 0.45; g.drawImage(img, (1600 - w) / 2, (900 - h) / 2, w, h); g.globalAlpha = 1;
  }
  for (const f of fixturesIn(view)) {
    const tree = f.type === "tree", r = Math.max(tree ? 4 : (f.size || 7) * 0.75, 1 / s);
    bulbs(f).forEach(([x, y], i) => {
      const col = color(f, i);
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = col || (col === null ? "#4a525c" : "#1d2126");
      g.fill();
      if (col) { g.globalAlpha = 0.18; g.beginPath(); g.arc(x, y, r * 2.4, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; }
    });
  }
}

const frameColor = (frame: Record<string, string>) => (f: Fixture, i: number) => {
  const h = frame[f.id];
  if (h == null) return undefined;
  const n = h.length / 6, k = n === bulbs(f).length ? i : 0, c = h.substr(k * 6, 6);
  return c && c !== OFF ? "#" + c : null;
};

// ------------------------------------------------------------ the cards on the Lights screen
let lastPlain: string | null = null;        // an older kind of scene pressed last, lit until a light is changed by hand

export function handMade() {
  if (lastPlain === null) return;
  lastPlain = null;
  renderCards();
}

const isOn = (s: Scene) => s.id === lastPlain || Object.values(held).includes(s.id);
const isPicture = (s: Scene) => !!(s.rev || s.frame || s.colors);
let drawn = "";

export function renderCards() {
  const box = $("#pads"), house = LayoutPreview.fixtures().length > 0;
  const key = JSON.stringify([scenes.map(s => [s.id, s.name, s.rev, full.has(s.id)]), house, currentView(LayoutPreview.layout() as any)]);
  if (key !== drawn || !box.firstChild) {      // the pictures are only drawn again when a scene changed
    drawn = key;
    box.innerHTML = scenes.map(s => `<div class="pad-w">
        <button class="pad" data-scene="${esc(s.id)}">
          ${house ? `<canvas width="360" height="120"></canvas>` : ""}<i style="--g:${sceneBar(s)}"></i><span>${esc(s.name)}</span></button>
        ${isPicture(s) ? `<button class="pad-edit" data-edit="${esc(s.id)}" title="Change “${esc(s.name)}”">Edit</button>` : ""}
        <button class="pad-x" data-del="${esc(s.id)}" title="Delete scene “${esc(s.name)}”" aria-label="Delete scene ${esc(s.name)}">✕</button></div>`).join("")
      + `<div class="pad-adds"><button class="pad add" id="btn-new-scene" title="Paint a picture on your house">+ New scene</button>
        <button class="pad add" id="btn-save-scene" title="Saves the power, brightness, color and effect of every light that answers">+ Save what's on now</button></div>`
      + (scenes.length ? "" : `<p class="pad-hint">A scene is a picture your lights keep. Paint one, or set the lights how you like them and save that.</p>`);
    drawCards();
  }
  box.querySelectorAll<HTMLElement>(".pad[data-scene]").forEach(p => {
    const s = scenes.find(x => x.id === p.dataset.scene);
    if (!s) return;
    p.classList.toggle("on", isOn(s));
    p.setAttribute("aria-pressed", String(isOn(s)));
    p.title = isOn(s) && isPicture(s) ? `“${s.name}” is on. Press to turn its lights off.` : `Turn on “${s.name}”`;
  });
}

function drawCards() {
  $("#pads").querySelectorAll<HTMLElement>(".pad[data-scene]").forEach(p => {
    const s = scenes.find(x => x.id === p.dataset.scene), c = p.querySelector("canvas");
    if (s && c) drawHouse(c, frameColor(sceneFrame(s)), () => { drawn = ""; renderCards(); }, sceneView(s));
  });
}

/** Asks for the scenes with their bulb colors and which are on. */
export async function refreshScenes() {
  if (asked) return;
  asked = true;
  try {
    const r = await api("GET", "/api/scenes");
    if (!r?.scenes) return;                  // (a blocked or unexpected answer)
    const before = JSON.stringify(held);
    held = r.held || {};
    full.clear();
    for (const s of r.scenes) full.set(s.id, s);
    const changed = JSON.stringify(scenes.map(s => [s.id, s.rev])) !== JSON.stringify(r.scenes.map((s: Scene) => [s.id, s.rev]));
    if (changed) setScenes(r.scenes);        // (says "lc-scenes", which redraws the cards)
    renderCards();
    if (before !== JSON.stringify(held)) document.dispatchEvent(new Event("lc-held"));
  } catch { /* the next look tries again */ }
  finally { asked = false; }
}

/** The light look made every few seconds: what is on now. The bulb colors are only fetched when a scene changed. */
async function checkHeld() {
  try {
    const r = await api("GET", "/api/scenes/held");
    if (!r?.revs) return;
    if (JSON.stringify(r.revs) !== JSON.stringify([...full.values()].map(s => [s.id, s.rev ?? null]))) return void refreshScenes();
    if (JSON.stringify(r.held) === JSON.stringify(held)) return;
    held = r.held;
    renderCards();
    document.dispatchEvent(new Event("lc-held"));
  } catch { /* the next look tries again */ }
}

async function press(s: Scene) {
  if (!isPicture(s)) { const before = lastPlain; lastPlain = s.id; renderCards(); if (!await applyScene(s)) { lastPlain = before; renderCards(); } }
  else if (Object.values(held).includes(s.id)) {
    try { applyResults(await api("POST", `/api/scenes/${s.id}/off`)); toast(`Scene "${s.name}" off`); }
    catch (e) { toast(e.message, true); }
  } else { lastPlain = null; await applyScene(s); }
  await refreshScenes();
}

/** Hooks up the cards. `show` draws a frame on the Lights screen's house, or with null goes back to now. */
export function initScenes(show: typeof preview) {
  preview = show;
  const box = $("#pads");
  box.addEventListener("click", ev => {
    const t = ev.target as HTMLElement, find = (id?: string) => scenes.find(s => s.id === id);
    const del = t.closest<HTMLElement>("[data-del]"), edit = t.closest<HTMLElement>("[data-edit]"), pad = t.closest<HTMLElement>("[data-scene]");
    if (t.closest("#btn-new-scene")) { paint(); return; }
    if (t.closest("#btn-save-scene")) { saveScene(); return; }
    if (edit) { const s = find(edit.dataset.edit); if (s) paint(s); return; }
    if (del) { const s = find(del.dataset.del); if (s) deleteScene(s).then(refreshScenes); return; }
    const s = pad && find(pad.dataset.scene);
    if (s) press(s);
  });
  // pointing at a scene shows it on the house (a mouse only: a finger's touch turns it on)
  box.addEventListener("pointerover", ev => {
    const pad = (ev.target as HTMLElement).closest<HTMLElement>(".pad-w");
    if (ev.pointerType !== "mouse" || !pad || pad.contains(ev.relatedTarget as Node)) return;
    const s = scenes.find(x => x.id === pad.querySelector<HTMLElement>("[data-scene]")?.dataset.scene);
    if (s) preview(sceneFrame(s));
  });
  box.addEventListener("pointerout", ev => {
    const pad = (ev.target as HTMLElement).closest<HTMLElement>(".pad-w");
    if (pad && !pad.contains(ev.relatedTarget as Node)) preview(null);
  });
  document.addEventListener("lc-scenes", () => { renderCards(); refreshScenes(); });
  document.addEventListener("lc-states", () => { if (!$("#view-lights").classList.contains("hidden")) checkHeld(); });
}

// ------------------------------------------------------------ the painting screen
interface Draft { id: string | null; name: string; ids: Set<string>; pixels: Record<string, (string | null)[]>; colors: Record<string, string>; tried: boolean }
let draft: Draft | null = null, color: string | null = PAINTS[0], brush: "one" | "big" | "run" = "one", queued = false;

const canvas = () => $<HTMLCanvasElement>("#sp-canvas");

function body(d: Draft) {
  const placed = houseLights(), frame: Record<string, string> = {}, colors: Record<string, string | null> = {};
  for (const f of LayoutPreview.fixtures()) {
    if (!d.ids.has(f.deviceId || "")) continue;
    frame[f.id] = bulbs(f).map((_, i) => d.pixels[f.id]?.[i]?.slice(1) || OFF).join("");
  }
  for (const id of d.ids) if (!placed.has(id)) colors[id] = d.colors[id] || null;
  return { name: $<HTMLInputElement>("#sp-name").value, ids: [...d.ids], frame, colors };
}

/** Opens the painter on a new scene, or on one to change. */
export function paint(s?: Scene) {
  if (s && !full.has(s.id)) { toast("That scene is still loading: try again in a moment.", true); void refreshScenes(); return; }     // (without its bulb colors the painter would open empty, and Save would make it dark)
  const data = s && (full.get(s.id) || s);
  const d: Draft = { id: s?.id || null, name: s?.name || "", ids: new Set(data?.ids || []), pixels: {}, colors: {}, tried: false };
  for (const [fid, h] of Object.entries(data?.frame || {}))
    d.pixels[fid] = (h.match(/.{6}/g) || []).map(c => c === OFF ? null : "#" + c);
  for (const [id, c] of Object.entries(data?.colors || {})) if (c) d.colors[id] = c;
  draft = d;
  preview(null);
  $("#view-lights").classList.add("painting");
  $("#sc-paint").classList.remove("hidden");
  $("#sp-title").textContent = s ? "Change scene" : "New scene";
  $<HTMLInputElement>("#sp-name").value = d.name;
  $("#sp-delete").classList.toggle("hidden", !s);
  $("#sp-none").classList.toggle("hidden", LayoutPreview.fixtures().length > 0);
  $("#view-lights").closest("main")?.scrollTo(0, 0);
  renderPalette();
  renderLights();
  renderSceneViews();
  redraw();
}

const renderSceneViews = () => viewThumbs($("#sp-views"), LayoutPreview.layout() as any, f => bulbs(f));

async function close() {
  const tried = draft?.tried;
  draft = null;
  $("#view-lights").classList.remove("painting");
  $("#sc-paint").classList.add("hidden");
  if (tried) {                                  // put back what was there before it was tried
    try { await api("POST", "/api/scenes/try/stop"); } catch (e) { toast(e.message, true); }
  }
  refreshScenes();
}

function redraw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const d = draft, c = canvas();
    if (!d) return;
    const w = Math.round(c.clientWidth * (window.devicePixelRatio || 1));
    if (w && c.width !== w) { c.width = w; c.height = Math.round(w / 2.9); }
    drawHouse(c, (f, i) => d.ids.has(f.deviceId || "") ? d.pixels[f.id]?.[i] || null : undefined, redraw, currentView(LayoutPreview.layout() as any));
  });
}

function renderPalette() {
  // the two whites (they use a light's white LEDs), then the owner's favourites (their own warm white aside) and purple
  const favs = favList().map(f => f.hex).filter(h => h !== "#ffb060");
  const all = favs.length ? [...new Set([PAINTS[0], PAINTS[1], ...favs, PAINTS[6]])] : PAINTS;
  const custom = color && !all.includes(color) ? color : "#ff66cc";
  $("#sp-colors").innerHTML = all.map(c => `<button class="sw${c === color ? " sel" : ""}" data-c="${c}" style="background:${c}" title="${c}"></button>`).join("")
    + `<label class="sw rainbow${color === custom ? " sel" : ""}" title="Another color"><input type="color" id="sp-custom" value="${custom}"></label>
       <button class="sw eraser${color === null ? " sel" : ""}" data-c="" title="Off: paint bulbs dark"></button>`;
  $<HTMLInputElement>("#sp-custom").onchange = ev => { color = (ev.target as HTMLInputElement).value; renderPalette(); };
}

/** The ticks for which lights the scene controls; lights that aren't on the house get one color each. */
function renderLights() {
  const d = draft;
  if (!d) return;
  const placed = houseLights();
  const list = [...devices].sort((a, b) => Number(placed.has(b.id)) - Number(placed.has(a.id)) || a.name.localeCompare(b.name));
  $("#sp-lights").innerHTML = list.map(dev => {
    const c = d.colors[dev.id], st = cards.get(dev.id)?.state;
    return `<div class="sp-light"><label><input type="checkbox" data-dev="${esc(dev.id)}"${d.ids.has(dev.id) ? " checked" : ""}> ${esc(dev.name)}</label>
      ${placed.has(dev.id) ? "" : `<button class="sw${c ? "" : " eraser"}" data-one="${esc(dev.id)}" style="${c ? "background:" + c : ""}"
        title="${esc(dev.name)} isn't on the house: one color for the whole light. Press to give it the color you picked."></button>`}
      ${st?.online === false ? `<small class="faint">${st.needs_key ? "needs its local key" : "not answering"}</small>` : ""}</div>`;
  }).join("");
}

/** Paints what is under the pointer. */
function paintAt(ev: PointerEvent) {
  const d = draft, c = canvas();
  if (!d) return;
  const view = currentView(LayoutPreview.layout() as any), box = c.getBoundingClientRect(), v = viewFor(c.width / c.height, view);
  const x = v.x + ((ev.clientX - box.left) / box.width) * v.w, y = v.y + ((ev.clientY - box.top) / box.height) * v.h;
  const reach = v.w / box.width * (brush === "big" ? 28 : 14);
  let best: { f: Fixture; i: number; d: number } | null = null;
  const near: [Fixture, number][] = [];
  for (const f of fixturesIn(view)) bulbs(f).forEach(([bx, by], i) => {
    const dist = Math.hypot(bx - x, by - y);
    if (dist > reach) return;
    near.push([f, i]);
    if (!best || dist < best.d) best = { f, i, d: dist };
  });
  const hit = best as { f: Fixture; i: number } | null;
  if (!hit) return;
  let ticked = false;
  const set = (f: Fixture, i: number) => {
    const id = f.deviceId || "";
    if (!id) return;
    if (!d.ids.has(id)) { d.ids.add(id); ticked = true; }
    (d.pixels[f.id] ||= [])[i] = color;
  };
  // one light is as many bulbs as it has per light (a tree's bulbs are one each)
  const light = (f: Fixture, i: number) => {
    const k = f.type === "tree" ? 1 : Math.max(1, Math.round(Number(f.perLight) || 1)), from = Math.floor(i / k) * k;
    for (let j = from; j < from + k; j++) set(f, j);
  };
  if (brush === "run") bulbs(hit.f).forEach((_, i) => set(hit.f, i));
  else if (brush === "big") near.forEach(([f, i]) => light(f, i));
  else light(hit.f, hit.i);
  if (ticked) renderLights();
  redraw();
}

let saving = false;
async function save() {
  const d = draft;
  if (!d || saving) return;      // (a double click would save a new scene twice)
  if (!d.ids.size) return toast("Paint something, or tick a light for this scene", true);
  const b = body(d);
  if (!b.name.trim()) { $<HTMLInputElement>("#sp-name").focus(); return toast("Give the scene a name", true); }
  saving = true;
  try {
    const s = await api(d.id ? "PUT" : "POST", "/api/scenes" + (d.id ? "/" + d.id : ""), b);
    if (!s?.id) throw new Error("The scene was not saved. Try again.");
    full.set(s.id, s);
    setScenes([...scenes.filter(x => x.id !== s.id), s]);
    toast(`Saved "${s.name}"`);
    if (draft === d) await close();      // (not one started since)
  } catch (e) { toast(e.message, true); } finally { saving = false; }
}

function initPainter() {
  const c = canvas();
  c.addEventListener("pointerdown", ev => {
    c.setPointerCapture(ev.pointerId);
    paintAt(ev);
    c.onpointermove = paintAt;
  });
  c.onpointerup = c.onpointercancel = () => { c.onpointermove = null; };
  $("#sp-colors").addEventListener("click", ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-c]");
    if (b) { color = b.dataset.c || null; renderPalette(); }
  });
  $("#sp-brush").addEventListener("click", ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-brush]");
    if (!b) return;
    brush = b.dataset.brush as typeof brush;
    $("#sp-brush").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
  });
  $("#sp-clear").onclick = () => { if (draft) { draft.pixels = {}; redraw(); } };
  $("#sp-lights").addEventListener("change", ev => {
    const box = ev.target as HTMLInputElement, id = box.dataset.dev;
    if (!draft || !id) return;
    if (box.checked) draft.ids.add(id); else draft.ids.delete(id);
    // a light ticked with nothing on it yet takes the color picked
    if (box.checked && color && !houseLights().has(id) && !draft.colors[id]) draft.colors[id] = color;
    renderLights(); redraw();
  });
  $("#sp-lights").addEventListener("click", ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-one]"), id = b?.dataset.one;
    if (!draft || !id) return;
    if (color) draft.colors[id] = color; else delete draft.colors[id];
    draft.ids.add(id);
    renderLights();
  });
  $("#sp-try").onclick = async () => {
    const d = draft;
    if (!d) return;
    if (!d.ids.size) return toast("Paint something first", true);
    const warn = await takeOverWarning();
    if (warn && !confirm(`${warn}Try this scene on the lights anyway?`)) return;
    try { d.tried = true; applyResults(await api("POST", "/api/scenes/try", body(d))); toast("On the real lights now. Cancel puts back what was there."); }
    catch (e) { toast(e.message, true); }
  };
  $("#sp-save").onclick = save;
  $("#sp-cancel").onclick = () => close();
  $("#sp-delete").onclick = async () => {
    const s = scenes.find(x => x.id === draft?.id);
    if (!s) return;
    await deleteScene(s);
    if (!scenes.some(x => x.id === s.id)) close();
  };
  document.addEventListener("lc-view-picked", () => { if (draft) { renderSceneViews(); redraw(); } renderCards(); });
  window.addEventListener("resize", () => { if (draft) redraw(); });
  // (the Lights screen asked for again, from the sidebar or the 2 key, isn't leaving: a picture half painted stays)
  document.addEventListener("lc-view", ev => { if (draft && (ev as CustomEvent<string>).detail !== "lights") close(); });
}
initPainter();
