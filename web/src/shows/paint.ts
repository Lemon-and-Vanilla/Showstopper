/* Custom paint: coloring bulbs one by one on the preview. */
import { LayoutPreview } from "../layout";
import { $ } from "../app";
import { favRow } from "../favcolors";
import { S } from "./state";
import { changed, clipById, pushUndo, serialize, sidePanel } from "./core";
import { is3D } from "./preview";
import { renderSide } from "./sidepanel";
import { pause } from "./playback";
import { updatePlayhead } from "./timeline";
import { isAuto } from "./lanes";
import type { Color, EffectClip } from "../types";
// ------------------------------------------------------------ custom paint: color bulbs one by one on the preview
/** A paint clip's settings: the painted bulbs of each light (null = unpainted), and the unpainted color. */
interface PaintParams { pixels?: Record<string, (Color | null)[]>; background?: Color }
const paintParams = (clip: EffectClip) => clip.params as unknown as PaintParams;

export const PAINT_SWATCHES = ["#ff0000", "#0020ff", "#ff3c00", "#00ff10", "#ffa000", "#ffffff", "#ff00b4", "#9000ff", "#00e5ff"];
/** The selected clip, if it's a single Custom paint clip. */
export function paintClip(): EffectClip | null {
  const c = S.sel.size === 1 ? clipById(S.selected) : undefined;
  return c && !isAuto(c) && c.effect === "paint" ? c : null;
}
export function paintableFixtures(clip: EffectClip) {
  return LayoutPreview.fixtures().filter(f => clip.track === "all" || f.id === clip.track ||
    S.groups.find(g => g.id === clip.track)?.members.includes(f.id));
}
export function paintedCount(clip: EffectClip) {
  return Object.values(paintParams(clip).pixels || {}).reduce((n, a) => n + a.filter(Boolean).length, 0);
}

export function paintPanel(clip: EffectClip) {
  return `<div class="lt-title" style="margin:10px 0 6px">Paint bulbs</div>
    <p class="sub">Click or drag over the bulbs in the preview${clip.track === "all" ? "" : " (this clip's track only)"}.
      Right-drag or <b>Eraser</b> clears bulbs.</p>
    ${is3D() ? `<p class="sub" style="color:#ffb74d">Switch the preview to 2D to paint.</p>` : ""}
    <div class="sh-paint">${PAINT_SWATCHES.map(c => `<button class="sw ${!S.paintErase && c === S.paintColor ? "on" : ""}"
        data-pcolor="${c}" style="background:${c}" title="${c}"></button>`).join("")}
      <input type="color" data-pcustom value="${S.paintColor}" title="Any color">
      <button class="btn small ${S.paintErase ? "primary" : ""}" data-perase>Eraser</button></div>
    <div data-pfavs></div>
    <div class="lt-row" style="margin-top:6px;gap:6px">
      <button class="btn small" data-pfill title="Paint every bulb with the current color">Fill all</button>
      <button class="btn small" data-pclear>Clear</button>
      <span class="sub">${paintedCount(clip)} painted</span></div>`;
}

export function bindPaintPanel(clip: EffectClip) {
  const swatches = () => sidePanel.querySelectorAll<HTMLElement>("[data-pcolor]");
  const mark = () => swatches().forEach(b => b.classList.toggle("on", !S.paintErase && b.dataset.pcolor === S.paintColor));
  swatches().forEach(b => b.onclick = () => { S.paintColor = b.dataset.pcolor || S.paintColor; S.paintErase = false; renderSide(); });
  const custom = $<HTMLInputElement>("[data-pcustom]", sidePanel);
  custom.oninput = () => { S.paintColor = custom.value; S.paintErase = false; mark(); };
  favRow($("[data-pfavs]", sidePanel), hex => { S.paintColor = hex; S.paintErase = false; renderSide(); }, () => S.paintErase ? "" : S.paintColor);
  $("[data-perase]", sidePanel).onclick = () => { S.paintErase = !S.paintErase; renderSide(); };
  $("[data-pfill]", sidePanel).onclick = () => {
    pushUndo(serialize());
    const px = (paintParams(clip).pixels ||= {});
    for (const f of paintableFixtures(clip)) px[f.id] = Array(S.preview.pixelCount(f)).fill(S.paintErase ? null : S.paintColor);
    showPaintedFrame(clip);
    changed(true);
  };
  $("[data-pclear]", sidePanel).onclick = () => { pushUndo(serialize()); paintParams(clip).pixels = {}; changed(true); };
}

interface BulbHit { f: Fixture; idx: number; circle: SVGCircleElement }
/** The bulb nearest the pointer among the lights this clip can paint. */
export function bulbAt(ev: MouseEvent, clip: EffectClip): BulbHit | null {
  const svgEl = $<SVGSVGElement>("#sh-svg"), pt = svgEl.createSVGPoint(), ctm = svgEl.getScreenCTM();
  if (!ctm) return null;
  pt.x = ev.clientX; pt.y = ev.clientY;
  const p = pt.matrixTransform(ctm.inverse());
  const tol = 18 * (svgEl.viewBox.baseVal.width / 1600);
  let best: BulbHit | null = null, bd = tol;
  for (const f of paintableFixtures(clip)) ((S.preview?.bulbs[f.id] || []) as SVGCircleElement[]).forEach((circle, idx) => {
    const d = Math.hypot(+(circle.getAttribute("cx") ?? 0) - p.x, +(circle.getAttribute("cy") ?? 0) - p.y);
    if (d < bd) { bd = d; best = { f, idx, circle }; }
  });
  return best;
}

export function paintAt(ev: MouseEvent) {
  const clip = paintClip(), hit = clip && bulbAt(ev, clip);
  if (!clip || !hit || !S.painting) return;
  const params = paintParams(clip), px = (params.pixels ||= {}), n = S.preview.pixelCount(hit.f);
  const arr = px[hit.f.id] ||= Array(n).fill(null);
  while (arr.length < n) arr.push(null);
  const color = S.painting.erase || S.paintErase ? null : S.paintColor;
  if (arr[hit.idx] === color) return;
  arr[hit.idx] = color;
  hit.circle.setAttribute("fill", color || params.background || "#1b1f2b");
  delete hit.circle.dataset.lcFill;     // the preview's next update must repaint it (it skips colours it already set)
  S.painting.dirty = true;
}

/** Draw the clip's painted bulbs straight onto the preview (no round trip to the app). */
export function showPaintedFrame(clip: EffectClip) {
  const params = paintParams(clip);
  for (const f of paintableFixtures(clip)) {
    const arr = params.pixels?.[f.id] || [];
    ((S.preview?.bulbs[f.id] || []) as SVGCircleElement[]).forEach((c, i) => { c.setAttribute("fill", arr[i] || params.background || "#1b1f2b"); delete c.dataset.lcFill; });
  }
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initPaint() {
  
  {
    const svgEl = $<SVGSVGElement>("#sh-svg");
    svgEl.addEventListener("contextmenu", ev => { if (paintClip()) ev.preventDefault(); });
    svgEl.addEventListener("pointerdown", ev => {
      const clip = paintClip();
      if (!clip || is3D() || (ev.button !== 0 && ev.button !== 2)) return;
      ev.preventDefault();
      if (S.playing) pause();
      if (S.playhead < clip.start || S.playhead >= clip.start + clip.dur) { S.playhead = clip.start; updatePlayhead(); }   // show the clip being painted
      const redo = S.redoStack;          // kept, in case this click paints nothing
      pushUndo(serialize());
      S.painting = { erase: ev.button === 2, dirty: false, undo: S.undoStack.length, redo };
      svgEl.setPointerCapture(ev.pointerId);
      showPaintedFrame(clip);
      paintAt(ev);
    });
    svgEl.addEventListener("pointermove", ev => { if (S.painting) paintAt(ev); });
    const end = () => {
      if (!S.painting) return;
      const p = S.painting;
      S.painting = null;
      if (!p.dirty && S.undoStack.length === p.undo) { S.undoStack.pop(); S.redoStack = p.redo; }   // nothing changed: as if never clicked
      if (p.dirty) changed(true);
    };
    svgEl.addEventListener("pointerup", end);
    svgEl.addEventListener("pointercancel", end);
  }
}

