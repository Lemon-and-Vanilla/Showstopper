/* The light preview (2D / 3D) and Live mode. */
import { LayoutPreview, downglow, setDownglow } from "../layout";
import { View3D } from "../view3d";
import { $, api, toast } from "../app";
import { S, laneNow } from "./state";
import { currentView } from "../views";
// ------------------------------------------------------------ preview
export async function renderFrame() {
  if (!S.show || !S.preview || !S.visible) return;
  if (S.renderBusy) { S.renderAgain = true; return; }
  S.renderBusy = true;
  try {
    const r = await api("POST", "/api/player/render", { show: S.show, t: S.playhead, repeat: repeatSpan() });   // (with the blend before a repeat)
    if (!S.playing) showFrame(r.frame);   // (a show that started meanwhile paints its own, newer frames: this one is old)
  } catch { /* ignore */ }
  S.renderBusy = false;
  if (S.renderAgain) { S.renderAgain = false; renderFrame(); }
}

export function buildPreview() {
  const hasFixtures = LayoutPreview.fixtures().length > 0;
  $("#sh-empty").classList.toggle("hidden", hasFixtures);
  S.preview = LayoutPreview.build($("#sh-svg"));
  const vb = $<SVGSVGElement>("#sh-svg").viewBox.baseVal;
  const was = zoomBase, wasView = zoomView;
  zoomBase = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
  const set = currentView(LayoutPreview.layout() as any);
  if (set !== zoomSet) { zoomSet = set; zoomView = savedZoom(set); }   // each set is zoomed as you left it last time, in this browser
  else if (wasView && (was.w !== zoomBase.w || was.h !== zoomBase.h || was.x !== zoomBase.x || was.y !== zoomBase.y)) {
    // another set has a drawing of its own size: the same share of it stays in view (not the same drawing units, which are somewhere else there)
    const b = zoomBase;
    zoomView = { x: b.x + (wasView.x - was.x) / was.w * b.w, y: b.y + (wasView.y - was.y) / was.h * b.h, w: wasView.w / was.w * b.w, h: wasView.h / was.h * b.h };
  }
  applyZoom(zoomView, false);     // a rebuild keeps the zoom
  view3d.setLayout(LayoutPreview.shown());
  document.dispatchEvent(new Event("lc-preview-built"));
  if (S.lastFrame) showFrame(S.lastFrame);
}

document.addEventListener("lc-view-picked", () => { if (S.visible) buildPreview(); });

// 3D preview: same frame colours, drawn on the 3D house
export function paced(frame: Record<string, string>) { return (S.pacer ||= LayoutPreview.pacer()).pace(frame); }
export function frameWait(started: number): number { return Math.max(0, (S.pacer ||= LayoutPreview.pacer()).interval() - (performance.now() - started)); }
export const canvas3d = $<HTMLCanvasElement>("#sh-3d");
export const view3d = new View3D(canvas3d, (f: Fixture, n: number) => LayoutPreview.bulbPositions(f, n));
export function is3D() { return !canvas3d.classList.contains("hidden"); }
export function showFrame(frame: Record<string, string> | null, live = false) {
  if (S.liveMode && !live) return;     // Live mode: only what the real lights show
  S.lastFrame = frame;
  S.preview?.update(frame, !is3D() && (S.playing || live));   // a playing show (or Live): painted the fast way (not in 3D: its canvases stay away)
  if (is3D()) view3d.request();
}
export function set3D(on: boolean) {
  canvas3d.classList.toggle("hidden", !on);
  $("#sh-svg").classList.toggle("hidden", on);
  $("#sh-zoombtns").hidden = on;     // 3D has its own camera
  document.querySelectorAll<HTMLElement>("#sh-viewmode button").forEach(b => b.classList.toggle("active", (b.dataset.mode === "3d") === on));
  localStorage.setItem("lc-shows-3d", on ? "1" : "0");
  if (on) { view3d.setLayout(LayoutPreview.shown()); view3d.request(); }
  S.preview?.update(S.lastFrame ?? null, !on && (S.playing || S.liveMode));   // 3D: the 2D painter's canvases go away; back in 2D: they return
}

// Live: paint the preview with what the real lights are showing (a playing show or playlist, or each light's color)
export function setLive(on: boolean) {
  S.liveMode = on;
  localStorage.setItem("lc-shows-live", on ? "1" : "0");
  document.querySelectorAll<HTMLElement>("#sh-livemode button").forEach(b => b.classList.toggle("active", (b.dataset.live === "1") === on));
  $("#sh-live-badge").classList.toggle("hidden", !on);
  $(".sh-preview").classList.toggle("live", on);
  if (on) liveLoop(); else renderFrame();
}
export async function liveLoop() {
  if (S.liveRunning) return;
  S.liveRunning = true;
  S.pacer?.reset();
  while (S.liveMode && S.visible) {
    const started = performance.now();
    let showing = false;
    try {
      const r = await api("GET", "/api/live");
      if (!S.liveMode) break;
      showing = r.source === "show";
      showFrame(showing ? paced(r.frame) : r.frame, true);
      const off = (r.offline || []).length;
      const mine: string | undefined = r.shows ? r.shows[laneNow()] : r.show;     // the show of the set in view (not always the front's)
      const here = r.source === "show" && !!(mine ?? (r.shows ? undefined : "show"));
      $("#sh-live-badge").textContent = here
        ? `● LIVE · ${r.playlist && S.session === "front" ? r.playlist + " · " : ""}${mine || "show"}`
        : `● LIVE · lights as they are now${off ? ` · ${off} not answering` : ""}`;
      $("#sh-live-badge").classList.toggle("playing", here);
    } catch { /* server busy; try again */ }
    await new Promise(res => setTimeout(res, showing ? frameWait(started) : 120));
  }
  S.liveRunning = false;
}

// ------------------------------------------------------------ zooming the 2D preview
// The drawing fits the whole house (zoomBase); zooming narrows the viewBox (zoomView, null = whole house).
interface Box { x: number; y: number; w: number; h: number }
let zoomBase: Box = { x: 0, y: 0, w: 1600, h: 900 }, zoomView: Box | null = null;
const MAX_ZOOM = 12;
const svgEl = () => $<SVGSVGElement>("#sh-svg");
// The zoom is remembered in this browser for each set, as shares of the whole drawing, so it still fits if the house is
// redrawn, and swapping to the other set and back finds each as you left it.
const ZOOM_KEY = "lc-shows-preview-zoom", ZOOMS_KEY = "lc-shows-preview-zooms";   // (ZOOM_KEY: the one saved before sets had their own)
let zoomSet: string | null = null, zoomSaveTimer: ReturnType<typeof setTimeout> | undefined;
type Share = { x: number; y: number; w: number };
function readZooms(): Record<string, Share> {
  try { return JSON.parse(localStorage.getItem(ZOOMS_KEY) || "{}") || {}; } catch { return {}; }
}
function savedZoom(set: string): Box | null {
  try {
    let z: Share | null = readZooms()[set] ?? null;
    if (!z && !localStorage.getItem(ZOOMS_KEY)) z = JSON.parse(localStorage.getItem(ZOOM_KEY) || "null");   // the old single one
    const b = zoomBase;
    if (!z || ![z.x, z.y, z.w].every(Number.isFinite) || z.w <= 0 || z.w >= 1) return null;
    return { x: b.x + z.x * b.w, y: b.y + z.y * b.h, w: z.w * b.w, h: z.w * b.h };
  } catch { return null; }
}
function saveZoom() {
  clearTimeout(zoomSaveTimer);
  const set = zoomSet, v = zoomView, b = zoomBase;     // (the set it was zoomed in, even if a swap comes before the timer)
  zoomSaveTimer = setTimeout(() => {
    if (set === null) return;
    const all = readZooms();
    if (!v) delete all[set]; else all[set] = { x: (v.x - b.x) / b.w, y: (v.y - b.y) / b.h, w: v.w / b.w };
    try { localStorage.setItem(ZOOMS_KEY, JSON.stringify(all)); } catch { /* full or private: just not remembered */ }
  }, 300);
}
function applyZoom(v: Box | null, remember = true) {
  const b = zoomBase;
  if (v) {   // keep it inside the house's box, no bigger than it and no smaller than 1/MAX_ZOOM of it
    const w = Math.max(b.w / MAX_ZOOM, Math.min(b.w, v.w)), h = w * (b.h / b.w);
    v = { w, h, x: Math.max(b.x, Math.min(b.x + b.w - w, v.x)), y: Math.max(b.y, Math.min(b.y + b.h - h, v.y)) };
    if (w >= b.w * 0.999) v = null;
  }
  zoomView = v;
  const z = v || b;
  svgEl().setAttribute("viewBox", `${z.x} ${z.y} ${z.w} ${z.h}`);
  svgEl().classList.toggle("zoomed", !!v);
  $("#sh-zfit").hidden = !v;
  if (remember && zoomSet !== null) saveZoom();
  if (remember) { followView(); document.dispatchEvent(new Event("lc-zoomed")); }
}
/** The picture moved: the lights painted on canvases (a playing show, Live) move with it at once, instead of waiting for
 *  the next frame. (A still picture is the browser's own drawing, and moves with the viewBox by itself.) */
function followView() {
  if (S.preview && !is3D() && (S.playing || S.liveMode)) S.preview.redraw();
}
/** A point on the screen in drawing units. */
function toSvg(clientX: number, clientY: number) {
  const ctm = svgEl().getScreenCTM();
  if (!ctm) return null;
  const pt = svgEl().createSVGPoint(); pt.x = clientX; pt.y = clientY;
  return pt.matrixTransform(ctm.inverse());
}
/** Zoom by factor k (>1 = closer) keeping the drawing point under (clientX, clientY) where it is. */
export function zoomPreview(k: number, clientX?: number, clientY?: number) {
  const r = svgEl().getBoundingClientRect();
  const p = toSvg(clientX ?? r.left + r.width / 2, clientY ?? r.top + r.height / 2);
  if (!p) return;
  const cur = zoomView || zoomBase, w = cur.w / k, h = cur.h / k;
  applyZoom({ w, h, x: p.x - (p.x - cur.x) / k, y: p.y - (p.y - cur.y) / k });
}
export const fitPreview = () => applyZoom(null);

function initZoom() {
  const svg = svgEl(), pts = new Map<number, { x: number; y: number }>();
  let pan: { x: number; y: number; v: Box; perPx: number } | null = null, pinch: { d: number; v: Box; mid: { x: number; y: number } } | null = null;
  svg.addEventListener("wheel", ev => {
    if (is3D()) return;
    ev.preventDefault();
    zoomPreview(Math.pow(1.0015, -ev.deltaY * (ev.deltaMode === 1 ? 30 : 1)), ev.clientX, ev.clientY);
  }, { passive: false });
  svg.addEventListener("pointerdown", ev => {
    // left drag moves around when zoomed in (not while painting bulbs, which uses left drag itself); middle drag always
    const painting = svg.classList.contains("painting");
    if (ev.pointerType !== "mouse") pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });   // (fingers only: a mouse button let go off the picture never reports it here)
    if (pts.size === 2 && !painting) {      // two fingers: pinch to zoom
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, v: zoomView || zoomBase, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      pan = null; return;
    }
    if (!(ev.button === 1 || (ev.button === 0 && !painting && zoomView))) return;
    ev.preventDefault();
    const ctm = svg.getScreenCTM();
    pan = { x: ev.clientX, y: ev.clientY, v: zoomView || zoomBase, perPx: ctm ? 1 / ctm.a : 1 };
    svg.setPointerCapture(ev.pointerId);
    svg.classList.add("panning");
  });
  svg.addEventListener("pointermove", ev => {
    if (pts.has(ev.pointerId)) pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()], k = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d;
      zoomView = pinch.v; zoomPreview(k, pinch.mid.x, pinch.mid.y);
      return;
    }
    if (!pan) return;
    const dx = (ev.clientX - pan.x) * pan.perPx, dy = (ev.clientY - pan.y) * pan.perPx;
    applyZoom({ ...pan.v, x: pan.v.x - dx, y: pan.v.y - dy });
  });
  const end = (ev: PointerEvent) => {
    pts.delete(ev.pointerId);
    if (pts.size < 2) pinch = null;
    if (pan) { pan = null; svg.classList.remove("panning"); }
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  // a finger lifted off the picture (the drag ended outside it) still ends its part of a pinch; or a ghost finger
  // would be left behind and the next two-finger pinch would count three
  window.addEventListener("pointerup", ev => { if (ev.pointerType !== "mouse") end(ev); });
  window.addEventListener("pointercancel", ev => { if (ev.pointerType !== "mouse") end(ev); });
  svg.addEventListener("auxclick", ev => { if (ev.button === 1) ev.preventDefault(); });   // no autoscroll
  svg.addEventListener("dblclick", ev => { if (!svg.classList.contains("painting")) { ev.preventDefault(); fitPreview(); } });
  $("#sh-zin").onclick = () => zoomPreview(1.5);
  $("#sh-zout").onclick = () => zoomPreview(1 / 1.5);
  $("#sh-zfit").onclick = fitPreview;
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initPreview() {
  initZoom();
  view3d.setColors((f: Fixture, i: number) => {
    const hex = S.lastFrame?.[f.id];
    if (!hex || i * 6 >= hex.length) return null;
    const c = hex.substr(i * 6, 6);
    return parseInt(c.slice(0, 2), 16) + parseInt(c.slice(2, 4), 16) + parseInt(c.slice(4, 6), 16) < 24 ? null : "#" + c;
  });
  document.querySelectorAll<HTMLElement>("#sh-viewmode button").forEach(b => b.onclick = () => set3D(b.dataset.mode === "3d"));
  const glow = $("#sh-downglow");
  showGlowButton();
  glow.onclick = () => {         // the glow of the set being edited (each set keeps its own)
    setDownglow(!downglow(S.session), S.session);
    showGlowButton();
    renderFrame();          // (a playing show's next frame is painted without it anyway)
    toast(downglow(S.session) ? "Glow on this set's house: on" : "Glow on this set's house: off");
  };
  document.querySelectorAll<HTMLElement>("#sh-livemode button").forEach(b => b.onclick = () => setLive(b.dataset.live === "1"));
  if (localStorage.getItem("lc-shows-3d") === "1") set3D(true);
}

/** The Glow button shows the glow of the set being edited. */
export function showGlowButton() {
  $("#sh-downglow").setAttribute("aria-pressed", String(downglow(S.session)));
}

/** What comes round when it repeats, [start, end] in song time, for the blend before it (null with Repeat off). As
 *  playback.ts's Repeat (not imported from there: that file loads this one). */
function repeatSpan(): [number, number] | null {
  const mode = ($("#sh-repeat") as HTMLSelectElement).value;
  if (mode === "off" || !S.show) return null;
  return mode === "part" && S.repeatPart ? [S.repeatPart.a, S.repeatPart.b] : [0, Math.max(1, +(S.show.duration || 0) || 60)];
}
