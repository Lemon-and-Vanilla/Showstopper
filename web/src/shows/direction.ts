/* An effect's Direction, picked in three parts: how it's measured (along the string or by position), a picture of
   the shape, and Reversed. They make up the same 14 values shows have always saved ("forward", "mid_out"...). The
   shapes that start from somewhere (the middle of the string, a line, a point) get a center on the preview to drag:
   it sets the clip's "middle" (and "middle_y" for a point), measured across the area the clip plays on. */
import { api } from "../app";
import { S } from "./state";
import type { EffectClip } from "../types";

type Shape = "along" | "mid" | "side" | "up" | "line" | "point" | "spin";
type By = "s" | "p";
interface ShapeDef { name: string; by: By; dirs: [string, string]; says: [string, string]; dot?: "string" | "line" | "point" }
export const SHAPES: Record<Shape, ShapeDef> = {
  along: { name: "Start to end", by: "s", dirs: ["forward", "reverse"], says: ["Start → end of the string", "End → start of the string"] },
  mid: { name: "From the middle", by: "s", dirs: ["mid_out", "ends_in"], says: ["Middle → both ends", "Both ends → middle"], dot: "string" },
  side: { name: "Sideways", by: "p", dirs: ["left", "right"], says: ["Left → right", "Right → left"] },
  up: { name: "Up / down", by: "p", dirs: ["up", "down"], says: ["Bottom → top", "Top → bottom"] },
  line: { name: "From a line", by: "p", dirs: ["line_out", "line_in"], says: ["Center line → both sides", "Both sides → center line"], dot: "line" },
  point: { name: "From a point", by: "p", dirs: ["center_out", "edges_in"], says: ["Center → outward in a circle", "Outside → in to the center"], dot: "point" },
  spin: { name: "Around the tree", by: "p", dirs: ["spin", "spin_rev"], says: ["Spin left → right across the front", "Spin right → left across the front"] },
};
const ORDER = Object.keys(SHAPES) as Shape[];
const FIRST: Record<By, Shape> = { s: "along", p: "side" };

export function shapeOf(dir: string): { shape: Shape; rev: boolean } {
  for (const k of ORDER) { const i = SHAPES[k].dirs.indexOf(dir); if (i >= 0) return { shape: k, rev: i === 1 }; }
  return { shape: "along", rev: false };
}
export const dirOf = (shape: Shape, rev: boolean) => SHAPES[shape].dirs[rev ? 1 : 0];

// ---- the little pictures (48 x 30); reversed turns the arrows round
function arrow(x1: number, y1: number, x2: number, y2: number, rev: boolean) {
  if (rev) [x1, y1, x2, y2] = [x2, y2, x1, y1];
  const a = Math.atan2(y2 - y1, x2 - x1), h = 6, f = (n: number) => n.toFixed(1);
  const tip = [[x2, y2], [x2 - h * Math.cos(a - 0.5), y2 - h * Math.sin(a - 0.5)], [x2 - h * Math.cos(a + 0.5), y2 - h * Math.sin(a + 0.5)]];
  return `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2 - 3 * Math.cos(a))}" y2="${f(y2 - 3 * Math.sin(a))}" stroke="currentColor" stroke-width="2.2"/>` +
    `<polygon points="${tip.map(p => p.map(f).join(",")).join(" ")}" fill="currentColor"/>`;
}
const DOT = `fill="var(--sh-center, #6fb6ff)"`;
export function icon(k: Shape, rev: boolean) {
  const faint = `stroke="currentColor" opacity=".55" fill="none"`;
  const body: Record<Shape, string> = {
    along: `<path d="M3 22Q13 4 24 15T45 9" ${faint} stroke-dasharray="2 3"/>` + arrow(7, 19, 40, 10, rev),
    mid: `<path d="M2 15H46" ${faint} stroke-dasharray="2 3"/><circle cx="24" cy="15" r="3.5" ${DOT}/>` + arrow(19, 15, 4, 15, rev) + arrow(29, 15, 44, 15, rev),
    side: arrow(5, 15, 43, 15, rev),
    up: arrow(24, 28, 24, 2, rev),
    line: `<line x1="24" y1="1" x2="24" y2="29" stroke="var(--sh-center, #6fb6ff)" stroke-width="2" stroke-dasharray="3 2"/>` + arrow(19, 15, 4, 15, rev) + arrow(29, 15, 44, 15, rev),
    point: `<circle cx="24" cy="15" r="3.5" ${DOT}/><circle cx="24" cy="15" r="13" ${faint} stroke-dasharray="2 2"/>` +
      arrow(27, 12, 36, 3, rev) + arrow(21, 18, 12, 27, rev) + arrow(28, 18, 37, 27, rev) + arrow(20, 12, 11, 3, rev),
    spin: `<polygon points="24,2 35,24 13,24" ${faint}/><path d="${rev ? "M40 20Q24 32 8 20" : "M8 20Q24 32 40 20"}" fill="none" stroke="currentColor" stroke-width="2.2"/>` +
      arrow(rev ? 11 : 37, 22.5, rev ? 8 : 40, 20, false),
  };
  return `<svg viewBox="0 0 48 30" aria-hidden="true">${body[k]}</svg>`;
}

/** The Direction controls in the side panel (in place of the old 14-item list). */
export function directionField(value: string, p: Record<string, unknown>) {
  const { shape, rev } = shapeOf(value), d = SHAPES[shape], by = d.by;
  const moved = d.dot && (num(p.middle) !== 0.5 || (d.dot === "point" && num(p.middle_y) !== 0.5));
  const tip = d.dot === "string" ? "Drag the blue dot on the preview, along the string, to move the middle."
    : d.dot === "line" ? "Drag the blue line on the preview left or right."
    : d.dot === "point" ? "Drag the blue dot on the preview to move the center, up and down too." : "";
  return `<div class="fld sh-dir"><label>Direction</label>
    <div class="sh-dir-by" role="group" aria-label="Direction measured">${(["s", "p"] as By[]).map(b =>
      `<button type="button" class="${b === by ? "on" : ""}" aria-pressed="${b === by}" data-dirby="${b}">${b === "s" ? "Along the string" : "By position"}</button>`).join("")}</div>
    <div class="sh-dir-tiles">${ORDER.filter(k => SHAPES[k].by === by).map(k =>
      `<button type="button" class="sh-dir-tile${k === shape ? " on" : ""}" aria-pressed="${k === shape}" data-dirshape="${k}" title="${SHAPES[k].says[k === shape && rev ? 1 : 0]}">${icon(k, k === shape && rev)}<span>${SHAPES[k].name}</span></button>`).join("")}</div>
    <div class="sh-dir-rev"><span>Reversed</span><label class="switch"><input type="checkbox" data-dirrev aria-label="Reversed" ${rev ? "checked" : ""}><span></span></label></div>
    <div class="sh-dir-says">Plays: <b>${d.says[rev ? 1 : 0]}</b></div>
    ${tip ? `<div class="faint sh-small">${tip}${moved ? ` <button type="button" class="linkish" data-dircenter>Back to the middle</button>` : ""}</div>` : ""}
  </div>`;
}
const num = (v: unknown) => (v == null || v === "" ? 0.5 : +v);

/** For an effect with a center but no Direction (the pinwheel): how to move it, and the way back to the middle. */
export function centerTip(p: Record<string, unknown>) {
  const moved = num(p.middle) !== 0.5 || num(p.middle_y) !== 0.5;
  return `<div class="fld sh-dir"><label>Center</label><div class="faint sh-small">Drag the blue dot on the preview to move where it turns round.${
    moved ? ` <button type="button" class="linkish" data-dircenter>Back to the middle</button>` : ""}</div></div>`;
}

/** Hooks the controls up; edit(fn) changes the clip's params with undo and a redraw. */
export function wireDirection(panel: HTMLElement, p: Record<string, unknown>, edit: (fn: () => void) => void, dflt = "forward") {
  const cur = () => shapeOf(String(p.direction ?? dflt));   // (what the panel shows for a clip with none saved: the effect's own default)
  // The panel is drawn again after every change; a control that had the keyboard focus gets it back (so Tab and Space carry on from there)
  const keep = (el: HTMLElement, sel: string, change: () => void) => {
    const had = document.activeElement === el;
    change();
    if (had) (document.querySelector(`.sh-dir ${sel}`) as HTMLElement | null)?.focus();
  };
  panel.querySelectorAll<HTMLElement>("[data-dirby]").forEach(b => b.onclick = () => {
    const by = b.dataset.dirby as By, { shape, rev } = cur();
    if (SHAPES[shape].by !== by) keep(b, `[data-dirby="${by}"]`, () => edit(() => { p.direction = dirOf(lastOf[by] || FIRST[by], rev); }));
  });
  panel.querySelectorAll<HTMLElement>("[data-dirshape]").forEach(b => b.onclick = () => {
    const k = b.dataset.dirshape as Shape;
    lastOf[SHAPES[k].by] = k;
    keep(b, `[data-dirshape="${k}"]`, () => edit(() => { p.direction = dirOf(k, cur().rev); }));
  });
  const rev = panel.querySelector<HTMLInputElement>("[data-dirrev]");
  if (rev) rev.onchange = () => keep(rev, "[data-dirrev]", () => edit(() => { p.direction = dirOf(cur().shape, rev.checked); }));
  const back = panel.querySelector<HTMLElement>("[data-dircenter]");
  if (back) back.onclick = () => edit(() => { p.middle = 0.5; p.middle_y = 0.5; });
}
const lastOf: Partial<Record<By, Shape>> = {};   // the shape last picked on each side, for switching back

// ------------------------------------------------------------ the center on the preview
interface Area { points: number[][]; box: number[] | null; offsets: Record<string, number> }
let area: Area | null = null, areaKey = "", asked = 0;
let hooks: { begin: () => void; move: () => void; done: () => void } = { begin() {}, move() {}, done() {} };
const NS = "http://www.w3.org/2000/svg";

function chosen(): { clip: EffectClip; dot: ShapeDef["dot"] } | null {
  if (S.sel.size !== 1 || !S.show) return null;
  const clip = (S.show.clips || []).find(c => c.id === S.selected) as EffectClip | undefined;
  const def = clip && "effect" in clip ? S.effectById[clip.effect] : undefined;
  const par = def?.params.find(x => x.key === "direction");
  if (clip && def && !par && def.params.some(x => x.key === "middle_y")) return { clip, dot: "point" };   // a pinwheel's center
  if (!clip || !par) return null;
  const dot = SHAPES[shapeOf(String(clip.params?.direction ?? par.default)).shape].dot;
  return dot ? { clip, dot } : null;
}

/** Draws (or takes away) the center for the selected clip; called whenever the side panel is redrawn. */
export async function refreshCenter() {
  const svg = document.getElementById("sh-svg") as SVGSVGElement | null;
  if (!svg) return;
  const n = ++asked;     // (a newer call, even one that finds nothing to draw, makes an older answer stale)
  const pick = chosen();
  if (!pick) { svg.querySelector("#sh-center")?.remove(); return; }
  const sh = S.show!, tracks = [...new Set((sh.clips || []).map(c => String(c.track)))].sort();
  const key = JSON.stringify([pick.clip.track, sh.rooms, sh.views, tracks]);
  if (key !== areaKey) {
    try {
      const got = await api("POST", "/api/shows/area", { show: sh, track: pick.clip.track }) as Area;
      if (n !== asked) return;
      area = got; areaKey = key;
    } catch { if (n === asked) svg.querySelector("#sh-center")?.remove(); return; }
  }
  drawCenter(svg, pick.clip, pick.dot);
}

function drawCenter(svg: SVGSVGElement, clip: EffectClip, dot: ShapeDef["dot"]) {
  let g = svg.querySelector<SVGGElement>("#sh-center");
  if (!area?.box || !area.points.length) { g?.remove(); return; }
  const off = area.offsets[S.session] ?? 0, [x0, y0, x1, y1] = area.box, w = x1 - x0, h = y1 - y0;
  const p = clip.params || (clip.params = {}), m = num(p.middle), my = num(p.middle_y);
  const vb = svg.viewBox.baseVal, r = Math.max(7, vb.width * 0.014);
  if (!g) {
    g = document.createElementNS(NS, "g");
    g.id = "sh-center";
    g.setAttribute("class", "sh-center");
    g.addEventListener("pointerdown", ev => startDrag(ev, svg, g!));
    g.addEventListener("dblclick", ev => ev.stopPropagation());     // (a double click on the dot isn't "show the whole house")
    svg.appendChild(g);
  } else if (svg.lastElementChild !== g) svg.appendChild(g);   // stays on top after a rebuild (moving it mid-drag would drop the drag)
  let at: [number, number];
  if (dot === "string") { const q = area.points[Math.round(Math.max(0, Math.min(1, m)) * (area.points.length - 1))]; at = [q[0], q[1]]; }
  else at = [x0 + m * w, y0 + (dot === "point" ? my : 0.5) * h];
  const x = at[0] - off, y = at[1];
  g.innerHTML = dot === "line"
    ? `<line x1="${x}" y1="-100000" x2="${x}" y2="100000" class="hit" stroke-width="${r * 3}"/><line x1="${x}" y1="-100000" x2="${x}" y2="100000" class="ln" stroke-width="${r * 0.4}" stroke-dasharray="${r} ${r * 0.7}"/><circle cx="${x}" cy="${y}" r="${r}" class="dot" stroke-width="${r * 0.3}"/>`
    : `<circle cx="${x}" cy="${y}" r="${r * 2.2}" class="hit"/><circle cx="${x}" cy="${y}" r="${r}" class="dot" stroke-width="${r * 0.3}"/>`;
  g.dataset.kind = dot;
  g.setAttribute("aria-label", dot === "line" ? "Center line: drag left or right" : "Center: drag to move");
}

function startDrag(ev: PointerEvent, svg: SVGSVGElement, g: SVGGElement) {
  if (ev.button !== 0) return;
  const pick = chosen();
  if (!pick || !area?.box) return;
  ev.preventDefault(); ev.stopPropagation();
  g.setPointerCapture(ev.pointerId);
  g.classList.add("dragging");
  hooks.begin();
  const { clip, dot } = pick, p = clip.params || (clip.params = {}), off = area.offsets[S.session] ?? 0;
  const [x0, y0, x1, y1] = area.box, r2 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
  const move = (e: PointerEvent) => {
    const ctm = svg.getScreenCTM();
    if (!ctm || !area) return;
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(ctm.inverse()), x = q.x + off, y = q.y;
    if (dot === "string") {
      let best = 0, bd = Infinity;
      area.points.forEach((s, i) => { const d = (s[0] - x) ** 2 + (s[1] - y) ** 2; if (d < bd) { bd = d; best = i; } });
      p.middle = r2(area.points.length > 1 ? best / (area.points.length - 1) : 0.5);
    } else {
      p.middle = x1 > x0 ? r2((x - x0) / (x1 - x0)) : 0.5;
      if (dot === "point") p.middle_y = y1 > y0 ? r2((y - y0) / (y1 - y0)) : 0.5;
    }
    drawCenter(svg, clip, dot);
    hooks.move();
  };
  const up = () => { g.removeEventListener("pointermove", move); g.classList.remove("dragging"); hooks.done(); };
  g.addEventListener("pointermove", move);
  g.addEventListener("pointerup", up, { once: true });
  g.addEventListener("pointercancel", up, { once: true });
  move(ev);
}

export function initCenter(h: typeof hooks) {
  hooks = h;
  document.addEventListener("lc-preview-built", () => { areaKey = ""; refreshCenter(); });
  document.addEventListener("lc-view-picked", () => refreshCenter());
  // zoomed or panned: the dot keeps its size on the screen (its size is in picture units)
  document.addEventListener("lc-zoomed", () => {
    const svg = document.getElementById("sh-svg") as SVGSVGElement | null, pick = chosen();
    if (svg && pick && area?.box && svg.querySelector("#sh-center")) drawCenter(svg, pick.clip, pick.dot);
  });
}
