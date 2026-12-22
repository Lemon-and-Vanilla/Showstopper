/* House screen, drawing core: the photo, the traced light strings and trees, the drawn shapes, zoom / pan, the 3D view,
   undo and saving. Bulb positions are stored in order (index 0 = first bulb) so light shows can use them later.
   The screen's other parts build on the House API at the bottom: housetest.ts (tests on the real lights),
   houseguide.ts (the set-up steps / "Your house" list and the drawing tools), houseprops.ts (the right-hand panel)
   and housestrip.ts (each controller's lights laid flat). */
import { currentView, FRONT, inView, pickView, viewsOf, viewThumbs } from "./views";
import type { ViewDef } from "./views";
import { View3D } from "./view3d";
import { $, api, askNewer, cards, devices, esc, kelvinToRgb, kindName, rgbCss, toast } from "./app";
import type { Device } from "./app";
import { showView, viewFromHash } from "./shell";
import { addCommands } from "./commands";
import type { LayoutData } from "./view3d";

/** A point on the drawing: [x, y], or [x, y, z] for lights placed in 3D (z = distance from the house front). */
export type Pt = number[];
/** Anything on the drawing: a shape (house, line, rectangle, label) or a light. The designer edits their settings
 *  in place by name, so beyond id, points and type they're open records. A light that someone saw blink on the house
 *  and said "Yes, that is it" to carries confirmed: true (cleared when its real light or range changes). */
export interface Item { id: string; points: Pt[]; type?: string; name?: string; [k: string]: any }
/** Per-controller settings: how many lights it really has, which of them this fixture is, show speed… */
export interface ControllerCfg { lights?: number | string; fps?: number | string; goveeMode?: string; [k: string]: any }
/** The whole layout as the server stores it. */
export interface Layout {
  views?: ViewDef[];      // the views besides the front (views.ts)
  shapes: Item[]; fixtures: Item[]; background: string | null; bgOpacity: number; bgOn?: boolean;
  rev?: number;           // goes up by one on every save; a save says which one it started from
  controllers?: Record<string, ControllerCfg>; [k: string]: unknown;
}
/** A shape or light being drawn: drag tools keep start / cursor, click tools collect points.
 *  id: tracing an existing light string again (its new points replace the old ones). */
interface Draft { type: string; points?: Pt[]; start?: Pt; cursor?: Pt | null; id?: string }
/** A pointer gesture in progress on the drawing. */
type Drag = { mode: string; [k: string]: any };
/** A problem with how a controller's lights are shared out: a sentence, and the lights (fixture ids) it is about. */
export interface RangeProblem { text: string; ids: string[] }

/** Each light string's own colour in the lists and the light strip (not its real colour: that's on the photo). */
export const RUN_COLORS = ["#e0683c", "#d9a21b", "#5fae4e", "#2fa59a", "#3b82d6", "#8b62d9", "#d1589f", "#8a8f98", "#b08a5a"];

/** One bulb of a tree hung in runs, from treeWire(). */
export type WireBulb = { a: number; u: number; ground: boolean; r: number; down: boolean; pole: boolean };

/** What the House screen's other modules use. Set up below, once the drawing exists. */
export interface HouseApi {
  layout(): Layout;
  item(id: string | null | undefined): Item | undefined;
  isFixture(id: string | null | undefined): boolean;
  /** Light strings and trees with at least two points (an untraced one has none yet). */
  traced(f: Item): boolean;
  runColor(f: Item): string;
  deviceById(id: string | undefined): Device | undefined;
  selected(): string | null;
  /** Several runs picked at once (box select, or Ctrl-click): their ids, empty when it is one or none. */
  multi(): string[];
  toggleMulti(id: string): void;
  setMulti(ids: string[]): void;
  /** Runs a change on every picked run (one undo step). */
  editMulti(fn: (f: Item) => void): void;
  /** Select (null = nothing). focus: zoom the photo to it. */
  select(id: string | null, focus?: boolean): void;
  tool(): string;
  setTool(t: string): void;
  /** Start tracing: a new light string (null) or an existing one again. */
  startTrace(id: string | null): void;
  draft(): { type: string; points: number; id?: string } | null;
  finishDraft(): void;
  cancelDraft(): void;
  popPoint(): void;
  /** Called after a light string was traced (new or again). */
  afterTrace: ((f: Item, isNew: boolean) => void) | null;
  // editing: snapshot before a change, then commit; edited() after a field typed into the right-hand panel
  serialize(): string;
  pushUndo(snapshot: string): void;
  beginEdit(): void;
  edited(): void;
  commit(refreshProps?: boolean): void;
  undo(): void; redo(): void; canUndo(): boolean; canRedo(): boolean;
  deleteSelected(): void;
  duplicate(): void;
  /** For each light of a string, in path order: which side (corner i to i+1) it is on. Null when it has none. */
  lightSides(f: Item): number[] | null;
  /** Splits a string at two corners into up to three strings (before, the run between them, after), each with its own
      start and count on the same controller. Returns the new run's id, or null with a reason in `why`. */
  splitRun(id: string, from: number, to: number): { id: string | null; why?: string };
  /** Numbers the corners of this string on the photo while a run is being picked (null: off). */
  numberCorners(id: string | null): void;
  order(front: boolean): void;
  nudge(dx: number, dy: number): void;
  saveNow(): Promise<void>;
  // the picture
  render(): void;
  fit(): void;
  focus(f: Item): void;
  is3D(): boolean;
  set3D(on: boolean): void;
  setFade(dim: number): void;
  setPhoto(on: boolean): void;
  removePhoto(): Promise<void>;
  pickPhoto(): void;
  // lights on a controller
  pixelCount(f: Item): number;
  perLight(f: Item): number;
  /** A tree wired in straight runs, bulb by bulb in wiring order (null: its lights spiral around it). */
  treeWire(f: Item): WireBulb[] | null;
  /** Bulbs in each run of such a tree. */
  runLengths(f: Item): number[];
  runsOn(devId: string): Item[];
  sectionEnd(f: Item): number;
  controllerTotal(devId: string): number;
  rangeProblems(devId: string): RangeProblem[];
  controllers(): string[];
  nextFree(devId: string): number;
  defaultCount(dev: Device | undefined, type: string): number;
  lightLook(deviceId: string | undefined): { lit: boolean; color: string; alpha: number };
  /** Set-up steps (houseguide.ts): "setup" shows the four steps, "tidy" the after-setup list. */
  mode: "setup" | "tidy";
  step: number;
  /** Redraw the screen's panels (left column, strip, top bar; the right-hand panel too unless props is false). */
  refresh(props?: boolean): void;
  onRefresh(fn: (props: boolean) => void): void;
}
export let House: HouseApi;

/** Read-only drawing of the display for the Shows tab, plus the layout data it uses (set up below). */
/** The light the strings cast onto the house in the pictures ("downglow"): on or off for each set (saved in this
 *  browser; the front's under the name it had when there was one switch for every set). Each house picture follows
 *  the set it shows: its <svg> says which (data-glow-view) and has the class no-downglow while that set's is off. */
const glowKey = (view: string) => (view === FRONT ? "lc-downglow" : `lc-downglow:${view}`);
export const downglow = (view: string = FRONT) => localStorage.getItem(glowKey(view)) !== "0";
export function setDownglow(on: boolean, view: string = FRONT) {
  localStorage.setItem(glowKey(view), on ? "1" : "0");
  document.querySelectorAll(`svg[data-glow-view="${CSS.escape(view)}"]`).forEach(s => s.classList.toggle("no-downglow", !on));
  document.dispatchEvent(new Event("lc-downglow"));
}
/** Marks a house picture with the set it shows, and its glow on or off. */
function markGlow(target: Element, view: string) {
  target.setAttribute("data-glow-view", view);
  target.classList.toggle("no-downglow", !downglow(view));
}

export let LayoutPreview: {
  pacer: () => { interval(): number; pace(frame: Record<string, string> | null, now?: number): Record<string, string> | null; reset(): void };
  lightRate: (f: any) => number;
  fixtures: () => Fixture[];
  layout: () => LayoutData;
  bulbPositions: (f: Fixture, n?: number) => number[][];
  /** Draws the house into an <svg>. `glow` names its glow filter: an id unique in the page (each house picture has its own). */
  build: (target: Element, glow?: string, view?: string) => any;
  /** The layout as one view shows it: its photo, and only what is drawn there. */
  shown: (view?: string) => LayoutData;
};

(() => {
  const SVGNS = "http://www.w3.org/2000/svg";
  const W = 1600, H = 900, GRID = 10, MAX_DRAWN_BULBS = 500;
  /** Previews, the light each bulb throws on the wall: the cone's full angle (degrees); how far it reaches, in gaps
      between lights; its strength at the light (it falls in a straight line to nothing at full reach); and how
      soft its edges are: each edge is blurred over +-BEAM_FEATHER degrees, in BEAM_FEATHER_STEPS steps a side. */
  const BEAM_ANGLE = 90, BEAM_REACH = 1.6, BEAM_ALPHA = 0.6, BEAM_FEATHER = 7, BEAM_FEATHER_STEPS = 4;
  // The photo / original drawing area is 0..W x 0..H; zooming out gives room around it up to these limits.
  const LIM = { x0: -2 * W, x1: 3 * W, y0: -2 * H, y1: 3 * H };
  const clampX = (x: number) => Math.max(LIM.x0, Math.min(LIM.x1, x)), clampY = (y: number) => Math.max(LIM.y0, Math.min(LIM.y1, y));
  // the part of the drawing on screen (the SVG viewBox); always W:H shaped
  let savedView = true;
  let view = (() => {
    try { const v = JSON.parse(localStorage.getItem("lc-layout-view") || "null"); if (v && v.w > 0) return v; } catch { /* default */ }
    savedView = false;      // first visit: fit the whole house once it has loaded
    return { x: 0, y: 0, w: W, h: H };
  })();
  const zoomK = () => view.w / W;     // >1 when zoomed out: grows handles so they stay grabbable
  const svg = $<SVGSVGElement>("#lt-svg");
  const phone = () => matchMedia("(max-width: 760px)").matches;

  const whole = (l: Partial<Layout>): Layout => ({ shapes: [], fixtures: [], background: null, bgOpacity: 60, controllers: {}, ...l });
  let layout: Layout = whole({});
  let tool = "select", selected: string | null = null, draft: Draft | null = null, drag: Drag | null = null;
  let undoStack: string[] = [], redoStack: string[] = [], pendingUndo: string | null = null;
  let lastClick = { t: 0, x: 0, y: 0 };
  const refreshers: ((props: boolean) => void)[] = [];

  const HINTS: Record<string, string> = {
    select: "Click a string to select it, then drag it or its white dots.",
    house: "Drag a box the size of the house front, then drag its corners to match your house.",
    line: "Click the corners of a roof line. Double-click or press Enter to finish. Esc cancels.",
    rect: "Drag a box: a window, door or garage.",
    text: "Click where the label should go.",
    string: "Click along the lights, one click per corner, starting at the plug end. Double-click or Enter to finish.",
    tree: "Drag a box where your light tree stands.",
    single: "Click where the light goes: a floodlight, spotlight or one bulb.",
  };

  // ------------------------------------------------------------ helpers
  const uid = () => Math.random().toString(36).slice(2, 9);
  const isLayoutVisible = () => !$("#view-layout").classList.contains("hidden");
  const findItem = (id: string | null | undefined): Item | undefined => layout.shapes.find(s => s.id === id) || layout.fixtures.find(f => f.id === id);
  const isFixture = (id: string | null | undefined) => layout.fixtures.some(f => f.id === id);
  const deviceById = (id: string | undefined) => devices.find(d => d.id === id);
  const traced = (f: Item) => (f.points?.length || 0) >= 2;
  const runColor = (f: Item) => RUN_COLORS[Math.max(0, layout.fixtures.indexOf(f)) % RUN_COLORS.length];

  function el(tag: string, attrs: Record<string, unknown> = {}, parent?: Element | null): SVGElement & HTMLElement {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
    parent?.appendChild(e);
    return e as SVGElement & HTMLElement;
  }

  function svgPoint(ev: { clientX: number; clientY: number; altKey?: boolean }, snap = true): Pt {
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    let x = clampX(p.x), y = clampY(p.y);
    if (snap && $<HTMLInputElement>("#lt-snap").checked && !ev.altKey) { x = Math.round(x / GRID) * GRID; y = Math.round(y / GRID) * GRID; }
    return [Math.round(x), Math.round(y)];
  }
  /** Drawing units per screen pixel, so labels and handles keep their size on screen whatever the zoom. */
  function pxUnit() {
    const r = svg.getBoundingClientRect();
    return r.width && r.height ? Math.max(view.w / r.width, view.h / r.height) : zoomK() * 1.4;
  }

  const pathD = (pts: Pt[], closed?: boolean) => pts.length ? "M" + pts.map(p => p[0] + "," + p[1]).join(" L") + (closed ? " Z" : "") : "";

  /** Lights placed by side: counts[i] lights on the side from corner i to corner i+1, the first of them on corner i
      (the last side also ends on the last corner). Same shape as pointsAlong. null when the list doesn't fit. */
  function pointsBySide(pts: Pt[], counts: unknown, n: number): Pt[] | null {
    if (!Array.isArray(counts) || counts.length !== pts.length - 1 || counts.length < 1) return null;
    if (!counts.every(c => Number.isInteger(c) && c >= 1) || counts.reduce((a: number, b: number) => a + b, 0) !== n) return null;
    const out: Pt[] = [];
    counts.forEach((c: number, i: number) => {
      const a = pts[i], b = pts[i + 1], last = i === counts.length - 1, L = dist3(b, a) || 1;
      const za = a[2] || 0, zb = b[2] || 0, dx = b[0] - a[0], dy = b[1] - a[1];
      for (let j = 0; j < c; j++) {
        const t = last ? (c === 1 ? 0 : j / (c - 1)) : j / c;
        out.push([a[0] + dx * t, a[1] + dy * t, za + (zb - za) * t, dx / L, dy / L, (zb - za) / L]);
      }
    });
    return out;
  }

  function pointsAlong(pts: Pt[], n: number): Pt[] {
    if (pts.length < 2 || n < 1) return pts.slice(0, 1);
    const seg: number[] = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const len = dist3(pts[i], pts[i - 1]);
      seg.push(len); total += len;
    }
    const out: Pt[] = [];
    for (let k = 0; k < n; k++) {
      let d = n === 1 ? total / 2 : (total * k) / (n - 1), i = 0;
      while (i < seg.length - 1 && d > seg[i]) { d -= seg[i]; i++; }
      const t = seg[i] ? Math.min(1, d / seg[i]) : 0;
      const za = pts[i][2] || 0, zb = pts[i + 1][2] || 0, L = seg[i] || 1;
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
      // [x, y, z, then the direction the string runs here (used to lay out the bulbs inside one light)]
      out.push([pts[i][0] + dx * t, pts[i][1] + dy * t, za + (zb - za) * t, dx / L, dy / L, (zb - za) / L]);
    }
    return out;
  }
  const pathLength = (pts: Pt[]) => pts.reduce((n, p, i) => i ? n + dist3(p, pts[i - 1]) : 0, 0);

  /** Points are [x, y] or, for lights placed in 3D, [x, y, z] (z = distance from the house front). */
  const dist3 = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1], (a[2] || 0) - (b[2] || 0));
  const withZ = (xy: Pt, z: number | undefined) => (z ? [xy[0], xy[1], z] : [xy[0], xy[1]]);

  function treeBox(f: Item) {
    const [[x1, y1], [x2, y2]] = f.points || [];
    return { l: Math.min(x1, x2), r: Math.max(x1, x2), t: Math.min(y1, y2), b: Math.max(y1, y2) };
  }

  /** Lights such as Govee Prism hold several separately controlled bulbs (3 per light).
      Shows and the map work per bulb: count × perLight. Trees are always one LED per position. */
  const perLight = (f: Item) => (f.type === "tree" ? 1 : Math.max(1, Math.min(10, Math.round(+f.perLight || 1))));
  const pixelCount = (f: Item) => Math.max(1, +f.count || 1) * perLight(f);

  /** How many bulbs each run of a tree hung in runs has: its own list (runBulbs) when it gives one number per run,
      else perRun for every run. show.py run_lengths() is the same. */
  function runLengths(f: Item): number[] {
    const runs = Math.floor(+f.runs || 0), own = f.runBulbs;
    if (Array.isArray(own) && own.length === runs && own.every((n: unknown) => Number.isFinite(+(n as number))))
      return own.map((n: number) => Math.max(1, Math.min(500, Math.trunc(+n))));
    return Array(Math.max(0, runs)).fill(Math.max(1, Math.floor(+f.perRun || 1)));
  }

  /** A tree wired in straight runs (down, across the ground, up...), bulb by bulb in wiring order: its angle (0 =
      towards the street), its height (0 top .. 1 bottom), whether it lies on the ground, how far out it is (1 = the
      tree's edge at the bottom) and whether it is on the centre pole. After the last run the wire may cross the ground
      to the pole (toPole bulbs) and wind up it (pole bulbs). null: the lights spiral around.
      show.py tree_wire() works out the same list for the real lights: change both together. */
  function treeWire(f: Item): WireBulb[] | null {
    const runs = Math.floor(+f.runs || 0);
    if (f.type !== "tree" || runs < 2) return null;
    const ground = Math.max(0, Math.floor(+f.ground || 0));
    const first = ({ front: 0, right: 0.25, back: 0.5, left: 0.75 } as Record<string, number>)[f.firstSide] ?? 0.5;
    const step = (f.ccw ? 1 : -1) / runs, out: WireBulb[] = [];
    runLengths(f).forEach((per, r) => {
      const down = (r % 2 === 0) === !!f.reverse;      // reverse = the wire starts at the top
      for (let j = 0; j < per; j++) {
        let u = per === 1 ? 0.5 : j / (per - 1);
        u = down ? u : 1 - u;
        out.push({ a: (first + r * step) * 2 * Math.PI, u, ground: false, r: 0.04 + 0.96 * u, down, pole: false });
      }
      if (down && r < runs - 1)
        for (let g = 0; g < ground; g++) out.push({ a: (first + (r + (g + 1) / (ground + 1)) * step) * 2 * Math.PI, u: 1, ground: true, r: 1, down, pole: false });
    });
    const a = out[out.length - 1].a;
    const toPole = Math.max(0, Math.floor(+f.toPole || 0)), pole = Math.max(0, Math.floor(+f.pole || 0));
    if (toPole || pole) {        // from the last stake in to the pole, then winding up it from the ground to the top
      for (let g = 0; g < toPole; g++) out.push({ a, u: 1, ground: true, r: 1 - ((g + 1) / (toPole + 1)) * 0.94, down: false, pole: false });
      const turns = Math.max(1, pole / 6);
      for (let k = 0; k < pole; k++)
        out.push({ a: a + ((k + 1) / pole) * turns * 2 * Math.PI * (f.ccw ? 1 : -1), u: 1 - (k + 1) / pole, ground: false, r: 0.06, down: false, pole: true });
    }
    return out;
  }

  /** Bulb positions in LED order: [x, y, depth, distance in front]. A tree's lights run up and down (treeWire) or
      spiral from the bottom (LED 0) up to the top. */
  function bulbPositions(f: Item, n = pixelCount(f)): Pt[] {
    let pos: Pt[];
    if (!traced(f)) return [];
    if (f.type === "tree") {
      const { l, r, t, b } = treeBox(f);
      const cx = (l + r) / 2, w = r - l, h = (b - t) * 0.88, top = t + (b - t) * 0.06;
      const wire = treeWire(f);
      if (wire) {
        const all = pixelCount(f);
        return Array.from({ length: n }, (_, k) => {       // fewer than all of them: evenly spread, as the pictures expect
          const { a, u, r } = wire[Math.min(wire.length - 1, n === all || n < 2 ? k : Math.round((k * (all - 1)) / (n - 1)))];
          const hw = (w / 2) * r;
          return [cx + Math.sin(a) * hw, top + h * u, Math.cos(a), Math.cos(a) * hw];
        });
      }
      const turns = Math.max(3, Math.round(h / 55));
      pos = [];
      for (let i = 0; i < n; i++) {
        const u = n === 1 ? 0.5 : 1 - i / (n - 1);          // 1 = bottom, 0 = top
        const ang = u * turns * Math.PI * 2;
        const hw = (w / 2) * (0.04 + 0.96 * u);
        pos.push([cx + Math.sin(ang) * hw, top + h * u, Math.cos(ang), Math.cos(ang) * hw]);
      }
    } else {
      const k = perLight(f), gap = (f.size || 7) * 1.6;
      pos = [];
      const lights = Math.max(1, Math.floor(n / k));
      for (const p of pointsBySide(f.points || [], f.segCounts, lights) || pointsAlong(f.points || [], lights)) {
        for (let j = 0; j < k; j++) {          // the bulbs of one light sit side by side along the string
          const o = (j - (k - 1) / 2) * gap;
          pos.push([p[0] + (p[3] || 0) * o, p[1] + (p[4] || 0) * o, 1, (p[2] || 0) + (p[5] || 0) * o]);
        }
      }
    }
    return f.reverse ? pos.reverse() : pos;
  }

  // Live show frames: while a show or playlist (or a test from this screen) plays on the real lights, the drawing
  // follows it bulb by bulb
  let liveFrame: Record<string, string> | null = null, liveRunning = false;
  let liveBulbs: Record<string, (SVGElement | undefined)[]> = {}, liveGroups: Record<string, SVGElement> = {};
  function paintLive() {
    for (const f of layout.fixtures) {
      const circles = liveBulbs[f.id], hex = liveFrame?.[f.id];
      if (!circles?.length) continue;
      liveGroups[f.id]?.setAttribute("filter", "url(#lt-glow)");
      const n = hex ? hex.length / 6 : 0, shown = circles.length;
      for (let k = 0; k < shown; k++) {
        const c = circles[k];
        if (!c) continue;
        const src = shown === n || shown < 2 ? k : Math.round(k * (n - 1) / (shown - 1));
        const col = hex && src < n ? hex.substr(src * 6, 6) : "000000";
        const dark = parseInt(col.slice(0, 2), 16) + parseInt(col.slice(2, 4), 16) + parseInt(col.slice(4, 6), 16) < 24;
        c.setAttribute("fill", dark ? "#262b3a" : "#" + col);
        c.setAttribute("opacity", dark ? "0.6" : "1");
        c.removeAttribute("stroke");
      }
    }
    if (is3D()) view3d.request();
  }
  async function liveLoop() {
    if (liveRunning) return;
    liveRunning = true;
    const badge = $("#lt-live-badge");
    while (isLayoutVisible()) {
      const started = performance.now();
      try {
        const r = await api("GET", "/api/live");
        if (r.source === "show") {
          liveFrame = livePacer.pace(r.frame);
          paintLive();
          // this screen's own light tests say so in their own banner
          badge.textContent = `● LIVE · ${r.playlist ? r.playlist + " · " : ""}${r.show || "show"}`;
          badge.classList.toggle("hidden", /^Test:/.test(r.show || ""));
        } else if (liveFrame) {      // show ended: back to each light's own color
          liveFrame = null;
          livePacer.reset();
          badge.classList.add("hidden");
          if (!drag) render();
          if (is3D()) view3d.request();
        }
      } catch { /* try again */ }
      // during a show, poll as fast as the fastest light updates (pacing holds the slower ones)
      await new Promise(res => setTimeout(res, liveFrame ? Math.max(0, livePacer.interval() - (performance.now() - started)) : 1000));
    }
    liveRunning = false;
  }

  function lightLook(deviceId: string | undefined) {
    const s = (deviceId && cards.get(deviceId)?.state) || {};
    const lit = !!s.on && s.online !== false;
    const rgb = s.kelvin ? kelvinToRgb(s.kelvin) : (s.color && s.color.some(v => v) ? s.color : [255, 255, 255]);
    return { lit, color: rgbCss(rgb), alpha: lit ? 0.45 + 0.55 * (s.brightness ?? 100) / 100 : 1 };
  }

  // ------------------------------------------------------------ views
  const shown = (view = currentView(layout)) => ({ ...layout, background: viewsOf(layout).find(v => v.id === view)?.background || null,
    shapes: layout.shapes.filter(s => inView(s as { view?: string }, view)), fixtures: layout.fixtures.filter(f => inView(f as { view?: string }, view)) });
  /** The view's own record (the front's photo is the layout's). */
  const viewRecord = (id: string) => (layout.views || []).find(v => v.id === id) || (id === FRONT ? layout : null);
  function renderViews() {
    viewThumbs($("#lt-views"), layout as any, f => bulbPositions(f as Item), addView);
    const cur = (layout.views || []).find(v => v.id === currentView(layout)), here = shown();
    if (cur && !here.fixtures.length && !here.shapes.length) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "btn small ghost"; b.textContent = `Remove the “${cur.name}” set`;
      b.onclick = () => {
        if (!confirm(`Remove the “${cur.name}” set?`)) return;
        layout.views = (layout.views || []).filter(v => v.id !== cur.id);
        undoStack = []; redoStack = [];     // (an undo would bring back lights of a set that is gone: they would never show)
        pickView(FRONT);
        scheduleSave();
      };
      $("#lt-views").append(b);
    }
  }
  async function addView() {
    const name = prompt("Name this set", (layout.views || []).length ? "Side yard" : "Back porch")?.trim();
    if (!name) return;
    const id = "v" + uid().replace(/\W/g, "").slice(0, 8);
    (layout.views ||= []).push({ id, name: [...name].slice(0, 30).join(""), background: null });
    dirty = true;
    await save();               // (the server takes a photo only for a view it knows)
    pickView(id);
  }

  // ------------------------------------------------------------ rendering
  function render() {
    const here = shown();
    svg.innerHTML = "";
    svg.setAttribute("class", "tool-" + tool);
    markGlow(svg, currentView(layout));
    el("defs", {}, svg).innerHTML = `
      <pattern id="lt-grid" width="40" height="40" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1.3" fill="#ffffff18"/></pattern>
      <filter id="lt-glow" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>`;
    el("rect", { x: LIM.x0, y: LIM.y0, width: LIM.x1 - LIM.x0, height: LIM.y1 - LIM.y0, fill: "url(#lt-grid)" }, svg);
    el("rect", { x: 0, y: 0, width: W, height: H, fill: "none", stroke: "#ffffff1a", "stroke-dasharray": "12 8",
      "vector-effect": "non-scaling-stroke", "pointer-events": "none" }, svg);   // the photo / original drawing area
    if (here.background && layout.bgOn !== false) {      // (the photo can be switched off, for every screen: bgOn)
      el("image", { href: here.background, x: 0, y: 0, width: W, height: H, preserveAspectRatio: "xMidYMid meet",
        opacity: (layout.bgOpacity ?? 60) / 100 }, svg);
    }
    const gs = el("g", {}, svg);
    here.shapes.forEach(s => drawShape(s, gs));
    const gf = el("g", {}, svg);
    here.fixtures.forEach(f => drawFixture(f, gf));
    drawTags();
    drawSelection();
    drawDraft();
    if (liveFrame) paintLive();    // (a show is playing: the new drawing, from a zoom say, wears its colors at once, not a poll later)
    if (is3D()) { view3d.setLayout(here as unknown as LayoutData); view3d.draft = draft?.points ? { points: draft.points, cursor: draft.cursor } : null; view3d.request(); }
    $("#hg-empty").hidden = !!(here.background || here.shapes.length || here.fixtures.some(traced) || draft || tool !== "select");
  }

  function drawShape(s: Item, parent: Element) {
    const g = el("g", { class: "item", "data-id": s.id }, parent);
    if (s.type === "text") {
      el("text", { x: s.points[0][0], y: s.points[0][1], fill: s.color || "#e9ebf2", "font-size": s.size || 28,
        "text-anchor": "middle", "dominant-baseline": "middle" }, g).textContent = s.text;
      return;
    }
    const d = pathD(s.points, s.closed);
    const fillOpacity = layout.background ? 0.35 : null;   // keep the traced photo visible through filled shapes
    const roof = roofOutline(s);
    if (roof) {
      const rd = pathD(roof, true);
      el("path", { d: rd, fill: s.roofColor || "#2b2c31", "fill-opacity": fillOpacity, stroke: s.stroke || "#c9d2e6",
        "stroke-width": s.width || 3, "stroke-linejoin": "round", "stroke-dasharray": "10 6" }, g);
      el("path", { d: rd, class: "hit", fill: "transparent" }, g);
    }
    el("path", { d, fill: s.closed && s.fill ? s.fill : "none", "fill-opacity": fillOpacity, stroke: s.stroke || "#c9d2e6",
      "stroke-width": s.width || 3, "stroke-linejoin": "round", "stroke-linecap": "round" }, g);
    el("path", { d, class: "hit", fill: s.closed ? "transparent" : "none" }, g);
  }

  /** Front view of a shape's roof (see View3D's building()): hip = trapezoid or triangle, gable = its front slope. */
  function roofOutline(s: Item): Pt[] | null {
    if (!s.closed || !s.roof || !(+s.roofHeight > 0)) return null;
    const xs = s.points.map((p: Pt) => p[0]), ys = s.points.map((p: Pt) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), top = Math.min(...ys), rh = +s.roofHeight, d = View3D.shapeDepth(s as any);
    if (s.roof === "gable") return [[x0, top], [x0, top - rh], [x1, top - rh], [x1, top]];
    if (x1 - x0 >= d) return [[x0, top], [x0 + d / 2, top - rh], [x1 - d / 2, top - rh], [x1, top]];
    return [[x0, top], [(x0 + x1) / 2, top - rh], [x1, top]];
  }

  /** preview: drawing a light in a side preview (its own glow filter, and where its bulbs' circles go). */
  function drawFixture(f: Item, parent: Element, preview: { glow: string; bulbs: Record<string, SVGElement[]>; beams: Record<string, SVGElement[]> } | null = null) {
    if (!traced(f)) { if (!preview) liveBulbs[f.id] = []; return; }   // not on the photo yet
    const g = el("g", { class: "item", "data-id": f.id }, parent);
    const look = preview ? { lit: true, color: "#1b1f2b", alpha: 1 } : lightLook(f.deviceId);
    const glowId = preview ? preview.glow : "lt-glow";
    const shown = Math.min(pixelCount(f), MAX_DRAWN_BULBS);
    const size = f.size || (f.type === "tree" ? 5 : f.jump ? 5.5 : 7);   // (jumps have smaller bulbs)

    if (f.type === "tree") {
      const { l, r, t, b } = treeBox(f), cx = (l + r) / 2;
      const tri = `${cx},${t} ${r},${b - (b - t) * 0.06} ${l},${b - (b - t) * 0.06}`;
      el("polygon", { points: tri, fill: "#0e3320", "fill-opacity": 0.55, stroke: "#1f6b3d", "stroke-width": 2 }, g);
      el("rect", { x: cx - (r - l) * 0.06, y: b - (b - t) * 0.06, width: (r - l) * 0.12, height: (b - t) * 0.06, fill: "#4a3424" }, g);
      el("polygon", { points: tri, class: "hit", fill: "transparent" }, g);
    } else if (f.single) {     // a floodlight's housing behind its bulb, and a bigger target to grab
      const [x, y] = pointsAlong(f.points, 1)[0], s = size * 1.7;
      el("rect", { x: x - s, y: y - s * 0.7, width: s * 2, height: s * 1.4, rx: s * 0.25, fill: "#1b1f2b", stroke: "#3a4260", "stroke-width": 2 }, g);
      el("circle", { cx: x, cy: y, r: s * 1.3, class: "hit", fill: "transparent" }, g);
    } else {
      const d = pathD(f.points, false);
      el("path", { d, fill: "none", stroke: "#3a4260", "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-dasharray": f.jump ? "7 6" : null }, g);   // a jump is dashed
      el("path", { d, class: "hit", fill: "none" }, g);
    }

    const pos = bulbPositions(f, shown).map((p, i) => [p[0], p[1], p[2], i]).sort((a, b) => a[2] - b[2]);  // draw back of tree first
    // previews: each light shines a 90-degree cone out from the string, at right angles to it (straight down at a
    // peak), split into a wedge per bulb. Edges are sharp at the light and soften with distance: every wedge edge is
    // feathered by angle (thin slices of falling strength), so the soft band widens the further the light travels.
    // Brightness falls in a straight line from BEAM_ALPHA at the light to nothing at BEAM_REACH. All of it adds up
    // like real light (CSS plus-lighter): wedges, neighbouring cones, other strings.
    if (preview && f.type !== "tree") {
      const beamG = el("g", { class: "beams", "pointer-events": "none" }, g);
      const beams: SVGElement[] = preview.beams[f.id] = [];
      const k = shown === pixelCount(f) ? perLight(f) : 1, lights = Math.max(1, Math.floor(shown / k));
      const spacing = lights > 1 ? pathLength(f.points || []) / (lights - 1) : 40;
      const L = Math.max(20, Math.min(200, spacing * BEAM_REACH));
      const byIdx = pos.slice().sort((p, q) => p[3] - q[3]);
      const groups = [...Array(lights)].map((_, i) => byIdx.slice(i * k, i * k + k));
      const centres = groups.map(gr => [gr.reduce((n, p) => n + p[0], 0) / gr.length, gr.reduce((n, p) => n + p[1], 0) / gr.length]);
      const safe = (preview.glow + "-" + f.id).replace(/[^\w-]/g, "");
      const rad = Math.PI / 180, half = BEAM_ANGLE / 2;
      groups.forEach((group, i) => {
        // the string's direction here (from the neighbouring lights), and the side the light shines to
        const a = centres[Math.max(0, i - 1)], b = centres[Math.min(lights - 1, i + 1)];
        let tx = b[0] - a[0], ty = b[1] - a[1];
        if (lights < 2 || Math.hypot(tx, ty) < 1e-6) { const pts = f.points || []; tx = pts[pts.length - 1][0] - pts[0][0]; ty = pts[pts.length - 1][1] - pts[0][1]; }
        const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        let nx = -ty, ny = tx;
        if (ny < 0 || (Math.abs(ny) < 1e-6 && nx < 0)) { nx = -nx; ny = -ny; }
        const [cx, cy] = centres[i];
        const along = (p: number[]) => (p[0] - cx) * tx + (p[1] - cy) * ty;
        const sorted = group.slice().sort((p, q) => along(p) - along(q));
        const maskId = `${safe}-m${i}`;
        const mask = el("mask", { id: maskId, maskUnits: "userSpaceOnUse", x: cx - L * 1.1, y: cy - L * 1.1, width: L * 2.2, height: L * 2.2 }, beamG);
        el("circle", { cx: cx.toFixed(1), cy: cy.toFixed(1), r: L.toFixed(1), fill: `url(#${preview.glow}-beam-fade)` }, mask);
        const cone = el("g", { mask: `url(#${maskId})` }, beamG);
        // a slice of the cone between two angles (degrees from straight out, positive along the string)
        const slice = (parent: Element, a0: number, a1: number, weight: number) => {
          const R = (L * 1.03) / Math.cos(((a1 - a0) / 2) * rad);
          const at = (deg: number) => { const s = Math.sin(deg * rad), c = Math.cos(deg * rad); return [cx + (nx * c + tx * s) * R, cy + (ny * c + ty * s) * R]; };
          const [p0, p1] = [at(a0), at(a1)];
          el("polygon", { points: `${cx.toFixed(1)},${cy.toFixed(1)} ${p0[0].toFixed(1)},${p0[1].toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)}`, "fill-opacity": weight.toFixed(3) }, parent);
        };
        const n = sorted.length, feather = Math.min(BEAM_FEATHER, BEAM_ANGLE / n / 2), step = (2 * feather) / BEAM_FEATHER_STEPS;
        sorted.forEach((p, j) => {
          const a0 = -half + (j * BEAM_ANGLE) / n, a1 = -half + ((j + 1) * BEAM_ANGLE) / n;
          const wedge = beams[p[3]] = el("g", { fill: "#000", opacity: 0 }, cone);     // update() sets its colour
          slice(wedge, a0 + feather, a1 - feather, 1);
          for (let q = 0; q < BEAM_FEATHER_STEPS; q++) {      // strength falls across each edge, from inside to outside
            const w = 1 - (q + 0.5) / BEAM_FEATHER_STEPS;
            slice(wedge, a0 + feather - (q + 1) * step, a0 + feather - q * step, w);
            slice(wedge, a1 - feather + q * step, a1 - feather + (q + 1) * step, w);
          }
        });
      });
    }
    const bulbs = el("g", look.lit ? { class: "bulbs", filter: `url(#${glowId})` } : { class: "bulbs" }, g);
    const collected: (SVGElement | undefined)[] = preview ? (preview.bulbs[f.id] = []) : (liveBulbs[f.id] = []);
    if (!preview) liveGroups[f.id] = bulbs;
    for (const [x, y, depth, idx] of pos) {
      const back = depth < 0;
      const circle = el("circle", {
        cx: x.toFixed(1), cy: y.toFixed(1), r: back ? size * 0.75 : size,
        fill: look.lit ? look.color : "#262b3a", stroke: look.lit ? null : "#4a5170", "stroke-width": look.lit ? null : 1,
        opacity: look.lit ? (back ? look.alpha * 0.45 : look.alpha) : (back ? 0.5 : 1),
      }, bulbs);
      if (collected) collected[idx] = circle;
    }
    if (f.type === "tree") {
      const { l, r, t } = treeBox(f), cx = (l + r) / 2, s = Math.max(10, (r - l) * 0.08);
      const star = [...Array(10)].map((_, i) => {
        const rad = i % 2 ? s * 0.45 : s, a = -Math.PI / 2 + (i * Math.PI) / 5;
        return `${(cx + Math.cos(a) * rad).toFixed(1)},${(t + Math.sin(a) * rad).toFixed(1)}`;
      }).join(" ");
      el("polygon", { points: star, fill: look.lit && !preview ? "#ffd84a" : "#5a5230", filter: look.lit && !preview ? `url(#${glowId})` : null }, g);
    }
  }

  /** Each light's name on the photo, above its run (under a tree), the same size on screen whatever the zoom. */
  function drawTags() {
    const px = pxUnit(), g = el("g", { class: "rtags", "pointer-events": "none" }, svg);
    const all = shown().fixtures.filter(f => traced(f) && f.name);
    // runs of one light named alike ("Back porch 1 run 1", "Back porch 1 jump 2"): the photo shows only the part
    // after the words they share ("run 1"); the list keeps the whole name
    const words = (f: Item) => String(f.name).trim().split(/\s+/);
    const shared = new Map<string, number>();
    for (const dev of new Set(all.map(f => f.deviceId).filter(Boolean))) {
      const ws = all.filter(f => f.deviceId === dev).map(words);
      if (ws.length < 2) continue;
      let n = 0;
      while (ws.every(w => w.length > n + 1 && w[n] === ws[0][n])) n++;
      if (n) shared.set(dev, n);
    }
    const tagText = (f: Item) => { const n = shared.get(f.deviceId) || 0; return n ? words(f).slice(n).join(" ") : String(f.name); };
    // a label that would cover one already placed is left out (the picked ones first, then runs; a jump is labelled
    // only when picked, it is too small to need it)
    const picked = (f: Item) => f.id === selected || multi.includes(f.id);
    const order = [...all.filter(picked), ...all.filter(f => !picked(f) && !f.jump)];
    const placed: { l: number; r: number; t: number; b: number }[] = [];
    for (const f of order) {
      let x: number, y: number;
      if (f.type === "tree") { const b = treeBox(f); x = (b.l + b.r) / 2; y = b.b + 20 * px; }
      else {
        const mid = pointsAlong(f.points, 3)[1] || f.points[0];
        x = mid[0]; y = (f.points.length > 2 ? Math.min(...f.points.map(p => p[1])) : mid[1]) - 14 * px;
      }
      const text = tagText(f), w = (text.length * 6.6 + 6) * px, h = 14 * px;
      const box = { l: x - w / 2, r: x + w / 2, t: y - h, b: y + 3 * px };
      if (placed.some(o => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)) continue;
      placed.push(box);
      el("text", { x: x.toFixed(1), y: y.toFixed(1), class: "rtag" + (picked(f) ? " s" : ""), "font-size": (11.5 * px).toFixed(1),
        "stroke-width": (3 * px).toFixed(1), "text-anchor": "middle" }, g).textContent = text;
    }
  }

  function drawSelection() {
    if (multi.length) {
      for (const id of multi) {
        const node = $<SVGGraphicsElement>(`[data-id="${id}"]`, svg);
        if (!node) continue;
        const bb = node.getBBox();
        el("rect", { x: bb.x - 6, y: bb.y - 6, width: bb.width + 12, height: bb.height + 12, rx: 6, class: "sel-outline" }, svg);
      }
      return;
    }
    if (!selected) return;
    const item = findItem(selected);
    const node = $<SVGGraphicsElement>(`[data-id="${selected}"]`, svg);
    if (!item || !node) return;
    const bb = node.getBBox();
    el("rect", { x: bb.x - 6, y: bb.y - 6, width: bb.width + 12, height: bb.height + 12, rx: 6, class: "sel-outline" }, svg);
    const k = pxUnit();
    if (isFixture(selected) && item.type !== "tree" && !item.single && traced(item))   // the run itself, dashed, so it stands out from its neighbours
      el("path", { d: pathD(item.points), fill: "none", stroke: "#fff", "stroke-width": 1.6 * k, "stroke-dasharray": `${5 * k} ${4 * k}`, "pointer-events": "none" }, svg);
    if (isFixture(selected) && item.type === "tree") {  // show where LED #1 is
      const first = bulbPositions(item, Math.min(pixelCount(item), MAX_DRAWN_BULBS))[0];
      if (first) {
        el("circle", { cx: first[0], cy: first[1], r: 13 * k, fill: "none", stroke: "#fff", "stroke-width": 2 * k, "pointer-events": "none" }, svg);
        const t = el("text", { x: first[0], y: first[1] - 20 * k, fill: "#fff", "font-size": 14 * k, "text-anchor": "middle", "pointer-events": "none" }, svg);
        t.textContent = "start";
      }
    } else if (isFixture(selected) && traced(item) && !item.single) {
      // the real light numbers at each end: which end light 1 of this run is, and its last light
      const pts = item.points, a = item.reverse ? pts[pts.length - 1] : pts[0], b = item.reverse ? pts[0] : pts[pts.length - 1];
      const first = (+item.offset || 0) + 1, last = (+item.offset || 0) + Math.max(1, +item.count || 1);
      const pill = (p: Pt, n: number, isFirst: boolean) => {
        const g = el("g", { transform: `translate(${p[0]},${p[1] + 22 * k})`, "pointer-events": "none", class: "endpill" }, svg);
        const w = (String(n).length * 7 + 16) * k;
        el("rect", { x: -w / 2, y: -9 * k, width: w, height: 18 * k, rx: 9 * k, fill: isFirst ? "#fff" : "#14151a", stroke: "#fff", "stroke-width": k }, g);
        el("text", { y: 4 * k, "text-anchor": "middle", "font-size": 11 * k, "font-weight": 700, fill: isFirst ? "#111" : "#fff" }, g).textContent = String(n);
      };
      pill(a, first, true); pill(b, last, false);
    }
    if (item.type !== "text" && !item.single) {
      item.points.forEach((p: Pt, i: number) => el("circle", { cx: p[0], cy: p[1], r: 7 * zoomK(), class: picked.has(i) ? "handle picked" : "handle", "data-handle": i }, svg));
      if (marquee) {
        const l = Math.min(marquee.a[0], marquee.b[0]), t = Math.min(marquee.a[1], marquee.b[1]);
        el("rect", { x: l, y: t, width: Math.abs(marquee.a[0] - marquee.b[0]), height: Math.abs(marquee.a[1] - marquee.b[1]), class: "marquee", "pointer-events": "none" }, svg);
      }
      if (numbered === item.id) item.points.forEach((p: Pt, i: number) => {       // while a run is being picked
        const k = zoomK(), g = el("g", { transform: `translate(${p[0]},${p[1] - 16 * k})`, "pointer-events": "none" }, svg);
        el("rect", { x: -9 * k, y: -9 * k, width: 18 * k, height: 18 * k, rx: 4 * k, fill: "#fff" }, g);
        el("text", { y: 4 * k, "text-anchor": "middle", "font-size": 11 * k, "font-weight": 700, fill: "#111" }, g).textContent = String(i + 1);
      });
    }
  }

  /** How many bulbs a light string being traced gets: the one traced again keeps its own; a new one about one
   *  light every 40 units of the drawing (about what a permanent light string has on a photo of a house). */
  const estimateCount = (pts: Pt[]) => Math.max(2, Math.round(pathLength(pts) / 40));
  function drawDraft() {
    if (!draft) return;
    const style = { fill: "none", stroke: draft.type === "string" ? "#e6f6ff" : "#597f88", "stroke-width": 3, "stroke-dasharray": "8 6" };
    if (draft.points) {
      const pts = [...draft.points, ...(draft.cursor ? [draft.cursor] : [])];
      el("path", { d: pathD(pts, false), ...style }, svg);
      if (draft.type === "string" && pts.length > 1) {      // bulbs appear as you go
        const it = draft.id ? findItem(draft.id) : undefined;
        const n = it ? Math.max(1, +it.count || 1) : estimateCount(pts), k = pxUnit();
        const g = el("g", { "pointer-events": "none" }, svg);
        for (const b of pointsAlong(pts, Math.min(n, MAX_DRAWN_BULBS))) {
          el("circle", { cx: b[0].toFixed(1), cy: b[1].toFixed(1), r: 9 * k, fill: "#ffd28a", opacity: 0.25 }, g);
          el("circle", { cx: b[0].toFixed(1), cy: b[1].toFixed(1), r: 3.4 * k, fill: "#ffe2ae" }, g);
        }
      }
      draft.points.forEach((p, i) => el("circle", { cx: p[0], cy: p[1], r: 5 * pxUnit(), fill: i ? "#fff" : "#ffb53d", stroke: "#111", "stroke-width": pxUnit() }, svg));
    } else {
      const [x1, y1] = draft.start || [0, 0], [x2, y2] = draft.cursor || draft.start || [0, 0];
      const pts = dragShapePoints(draft.type, Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2));
      el("path", { d: pathD(pts, true), ...style }, svg);
    }
  }

  function dragShapePoints(type: string, l: number, t: number, r: number, b: number): Pt[] {
    if (type === "house") {
      const wall = t + (b - t) * 0.4;
      return [[l, wall], [Math.round((l + r) / 2 / GRID) * GRID, t], [r, wall], [r, b], [l, b]];
    }
    if (type === "tree") return [[(l + r) / 2, t], [r, b], [l, b]];
    return [[l, t], [r, t], [r, b], [l, b]];
  }

  // ------------------------------------------------------------ editing / history
  // (with each controller's light total, set on the House screen; its other settings live in Settings, not undone here)
  const serialize = () => JSON.stringify({ shapes: layout.shapes, fixtures: layout.fixtures,
    totals: Object.fromEntries(Object.entries(layout.controllers || {}).map(([id, c]) => [id, c.lights ?? null])) });
  function pushUndo(snapshot: string) {
    undoStack.push(snapshot);
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
  }
  function restore(json: string | undefined) {
    if (!json) return;
    const d = JSON.parse(json);
    picked = new Set();
    layout.shapes = d.shapes; layout.fixtures = d.fixtures;
    if (d.totals) {
      const ctls = layout.controllers ||= {};
      for (const id of new Set([...Object.keys(ctls), ...Object.keys(d.totals)])) {
        const v = d.totals[id];
        if (v) (ctls[id] ||= {}).lights = v; else if (ctls[id]) delete ctls[id].lights;
      }
    }
    if (selected && !findItem(selected)) selected = null;
    multi = multi.filter(id => !!findItem(id));
    commit(true);
  }
  function undo() {
    if (draft?.points?.length) { draft.points.pop(); if (!draft.points.length) draft.cursor = null; render(); refresh(false); return; }
    if (undoStack.length) { redoStack.push(serialize()); restore(undoStack.pop()); }
  }
  function redo() { if (redoStack.length) { undoStack.push(serialize()); restore(redoStack.pop()); } }

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let loaded = false;   // the saved house arrived: until then a save would write an empty house over it
  // Saves, and the photo's own requests, go one at a time, so each knows the revision the one before produced.
  // mine: "Keep mine" was chosen, and stays chosen until that save has worked.
  let dirty = false, mine = false, busy = 0, failedBefore = false, sending: Promise<void> = Promise.resolve();
  function queue<T>(job: () => Promise<T>): Promise<T> {
    busy++;
    const p = sending.then(job).finally(() => { busy--; });
    sending = p.then(() => {}, () => {});
    return p;
  }
  function scheduleSave() {
    dirty = true;
    $("#lt-saved").textContent = "Saving…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 600);
  }
  /** Saves the house now, if anything changed (a page only looking must not put its older copy back). */
  function save(): Promise<void> {
    clearTimeout(saveTimer);
    return queue(put);
  }
  async function put(): Promise<void> {
    if (!loaded) {
      $("#lt-saved").textContent = "Not saved";
      return toast("Your house didn't load, so nothing is saved (that would replace it). Reload the page.", true);
    }
    if (!dirty) return;
    dirty = false;
    try {
      const r = await api("PUT", "/api/layout", { ...layout, base: mine ? undefined : layout.rev });
      if (r.rev != null) layout.rev = r.rev;
      failedBefore = mine = false;
      if (!dirty) $("#lt-saved").textContent = "All changes saved";
    } catch (e) {
      dirty = true;
      $("#lt-saved").textContent = "Not saved";
      if (e.status === 409) {
        if (!await askNewer("The house")) { mine = true; return put(); }
        try { use(await api("GET", "/api/layout")); dirty = false; $("#lt-saved").textContent = "All changes saved"; toast("Loaded the newer version of the house"); }
        catch (e2) { toast("Could not load the newer version: " + e2.message, true); }
        return;
      }
      // unreachable or restarting: try again shortly (refused: the next change tries again)
      const retry = !e.status || e.status >= 500;
      if (retry) { clearTimeout(saveTimer); saveTimer = setTimeout(save, 5000); }
      if (!failedBefore || !retry) toast("Could not save layout: " + e.message + (retry ? " (trying again)" : ""), true);
      failedBefore = true;
    }
  }
  /** The house as the server has it, in place of the one on this screen. */
  function use(l: Layout) {
    layout = whole(l);
    undoStack = []; redoStack = [];      // (they hold the older house)
    if (selected && !findItem(selected)) selected = null;
    multi = multi.filter(id => !!findItem(id));
    document.dispatchEvent(new Event("lc-house-changed"));
    render(); refresh();
  }
  // back on this page after working on another device: show that work before anything is edited on top of an older copy
  const untouched = () => loaded && !document.hidden && !dirty && !busy && !drag && !draft && !document.activeElement?.matches("input, select, textarea");
  async function freshen() {
    if (!untouched()) return;
    const had = layout.rev, l = await api("GET", "/api/layout").catch(() => null);
    if (l && l.rev !== had && layout.rev === had && untouched()) use(l);
  }
  window.addEventListener("focus", freshen);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) freshen(); else if (dirty && loaded) save(); });
  window.addEventListener("beforeunload", e => { if (loaded && (dirty || busy)) { save(); e.preventDefault(); } });

  /** Redraws the panels around the photo: the left column, the strip, the top bar, and (props) the right-hand panel. */
  function refresh(props = true) {
    renderTop();
    for (const fn of refreshers) { try { fn(props); } catch (e) { console.error(e); } }
  }

  function commit(refreshProps = false) {
    render();
    refresh(refreshProps);
    scheduleSave();
  }

  function select(id: string | null, focus = false) {
    const other = findItem(id) as { view?: string } | undefined;     // picked in a list, drawn in another view
    if (other && !inView(other, currentView(layout))) pickView(other.view || FRONT);
    if (selected !== id) picked = new Set();
    multi = [];
    selected = id;
    const it = id ? findItem(id) : undefined;
    if (focus && it && !is3D()) focusItem(it);
    else render();
    refresh();
  }

  const PLACE_3D = ["string", "tree"];   // tools that also work in the 3D view
  const HINTS_3D: Record<string, string> = {
    string: "Click on the house where the lights run, starting at the plug end. Drag to turn the view. Double-click or Enter to finish.",
    tree: "Click the ground where your light tree stands. Drag to turn the view.",
  };
  function syncPlacing() {
    const on = is3D() && PLACE_3D.includes(tool);
    view3d.placing = on ? (tool as "string" | "tree") : null;
    canvas3d.classList.toggle("placing", on);
    $("#lt-hint").textContent = is3D() && !on ? "3D: drag to turn the house, Shift+drag to move it, scroll to zoom." : (on && HINTS_3D[tool]) || HINTS[tool] || "";
  }

  function setTool(t: string) {
    if (t !== "select" && !PLACE_3D.includes(t) && is3D()) set3D(false);
    tool = t;
    draft = null;
    document.querySelectorAll<HTMLElement>(".tool[data-tool]").forEach(b => b.classList.toggle("active", b.dataset.tool === t));
    syncPlacing();
    if (t !== "select") selected = null;
    render();
    refresh();
  }

  /** Trace a light string: a new one (id null) or an existing one again, by clicking along it on the photo. */
  function startTrace(id: string | null) {
    if (is3D() && id) set3D(false);
    setTool("string");
    if (id) { draft = { type: "string", points: [], id }; render(); refresh(); }
  }

  function deleteSelected() {
    if (multi.length) {
      const n = multi.length, gone = new Set(multi);
      pushUndo(serialize());
      layout.fixtures = layout.fixtures.filter(f => !gone.has(f.id));
      multi = []; selected = null;
      commit(true);
      toast(`${n} runs removed. Undo brings them back.`);
      return;
    }
    if (!selected) return;
    const it = findItem(selected);
    pushUndo(serialize());
    layout.shapes = layout.shapes.filter(s => s.id !== selected);
    layout.fixtures = layout.fixtures.filter(f => f.id !== selected);
    selected = null;
    commit(true);
    toast(`${it?.name || it?.text || "It"} removed. Undo brings it back.`);
  }

  function lightSides(f: Item): number[] | null {
    const pts: Pt[] = f.points || [];
    if (pts.length < 2) return null;
    const lights = Math.max(1, Math.floor(pixelCount(f) / perLight(f)));
    const own = pointsBySide(pts, f.segCounts, lights);
    if (own) return (f.segCounts as number[]).flatMap((c: number, i: number) => Array(c).fill(i));
    const seg: number[] = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) { const len = dist3(pts[i], pts[i - 1]); seg.push(len); total += len; }
    return Array.from({ length: lights }, (_, k) => {          // as pointsAlong picks the side of each light
      let d = lights === 1 ? total / 2 : (total * k) / (lights - 1), i = 0;
      while (i < seg.length - 1 && d > seg[i]) { d -= seg[i]; i++; }
      return i;
    });
  }

  // corners picked with a selection box (Shift or Ctrl + drag, or Ctrl-click on a dot): moved together
  let picked = new Set<number>();
  let multi: string[] = [];             // several runs picked together (box select, Ctrl-click): moved and edited as one
  const multiItems = () => multi.map(id => layout.fixtures.find(f => f.id === id)).filter(Boolean) as Item[];
  let marquee: { a: Pt; b: Pt } | null = null;
  /** Moves the picked corners of the item by (dx, dy) from where they were (orig). */
  const movePicked = (item: Item, orig: Pt[], dx: number, dy: number) =>
    item.points = orig.map((q: Pt, i: number) => picked.has(i) ? withZ([q[0] + dx, q[1] + dy], q[2]) : q.slice());

  /** Several runs picked at once. One run is just selected; none lets go. */
  function setMulti(ids: string[]) {
    if (ids.length < 2) { select(ids[0] || null); return; }
    const other = findItem(ids[0]) as { view?: string } | undefined;
    if (other && !inView(other, currentView(layout))) pickView(other.view || FRONT);
    multi = ids.slice(); selected = null; picked = new Set();
    render(); refresh();
  }
  function toggleMulti(id: string) {
    const base = multi.length ? multi : selected && isFixture(selected) ? [selected] : [];
    setMulti(base.includes(id) ? base.filter(x => x !== id) : [...base, id]);
  }
  function editMulti(fn: (f: Item) => void) {
    if (!multi.length) return;
    pushUndo(serialize());
    multiItems().forEach(fn);
    commit(true);
  }

  let numbered: string | null = null;
  function numberCorners(id: string | null) { numbered = id; render(); }

  function splitRun(id: string, from: number, to: number): { id: string | null; why?: string } {
    const f = layout.fixtures.find(x => x.id === id);
    const m = f ? f.points.length - 1 : 0;                      // sides
    if (!f || !traced(f) || f.type === "tree" || f.single) return { id: null, why: "Only a light string can be split into runs." };
    if (!(from >= 0 && to <= m && from < to)) return { id: null, why: "Pick a first corner and a later last corner." };
    const sides = lightSides(f)!, L = sides.length, off = Math.max(0, +f.offset || 0);
    const parts = ([[0, from], [from, to], [to, m]] as [number, number][]).filter(([a, b]) => b > a);
    const made = parts.map(([a, b]) => {
      const ks = sides.map((s, k) => (s >= a && s < b ? k : -1)).filter(k => k >= 0);
      return { a, b, k0: ks[0], k1: ks[ks.length - 1], n: ks.length };
    });
    if (made.some(p => p.n < 1)) return { id: null, why: "A side in between has no lights on it, so it can't be cut there. Give it a light first (Lights on each side)." };
    pushUndo(serialize());
    const base: Item = JSON.parse(JSON.stringify(f));            // the string as it was: every piece is cut from this
    const runIdx = made.findIndex(p => p.a === from && p.b === to);
    let runId: string | null = null;
    made.forEach((p, i) => {
      const lo = f.reverse ? L - 1 - p.k1 : p.k0, piece: Item = i === 0 ? f : JSON.parse(JSON.stringify(base));
      if (i > 0) { piece.id = uid(); layout.fixtures.push(piece); }
      const counts = Array.from({ length: p.b - p.a }, (_, j) => sides.filter(s => s === p.a + j).length);
      piece.points = base.points.slice(p.a, p.b + 1).map((q: Pt) => q.slice() as Pt);
      piece.offset = off + lo; piece.count = p.n; piece.confirmed = false;
      if (counts.length >= 2 && counts.every(c => c >= 1)) piece.segCounts = counts; else delete piece.segCounts;
      delete piece.segCountsText;
      piece.name = i === 0 ? base.name : `${base.name || "Lights"} ${i === runIdx ? "run" : "rest"}`;
      if (i === runIdx) runId = piece.id;
    });
    if (made.length > 1 && runIdx === 0) f.name = `${base.name || "Lights"} run`;
    selected = runId;
    commit(true);
    return { id: runId };
  }

  function duplicate() {
    const it = selected ? findItem(selected) : undefined;
    if (!it) return;
    pushUndo(serialize());
    const c: Item = JSON.parse(JSON.stringify(it));
    c.id = uid();
    c.points = c.points.map((p: Pt) => withZ([p[0] + 30, p[1] + 30], p[2]));
    if (isFixture(it.id)) {
      c.name = (it.name || "Light") + " copy";
      c.confirmed = false;
      if (c.deviceId && it.type !== "tree") c.offset = nextFree(c.deviceId);
      layout.fixtures.push(c);
    } else layout.shapes.push(c);
    selected = c.id;
    commit(true);
  }

  function order(front: boolean) {
    const it = selected ? findItem(selected) : undefined;
    if (!it || isFixture(it.id)) return;
    pushUndo(serialize());
    const list = layout.shapes, i = list.indexOf(it);
    list.splice(i, 1);
    front ? list.push(it) : list.unshift(it);
    commit();
  }

  let nudged = { t: 0, id: "" };
  /** Moves the selected thing; presses close together are one undo step (the nudge pad, arrow keys). */
  function nudge(dx: number, dy: number) {
    if (multi.length) {
      const now = performance.now(), key = multi.join(",");
      if (now - nudged.t > 900 || nudged.id !== key) pushUndo(serialize());
      nudged = { t: now, id: key };
      for (const f of multiItems()) f.points = f.points.map(([x, y, z]: Pt) => withZ([x + dx, y + dy], z));
      render(); refresh(false); scheduleSave();
      return;
    }
    const it = selected ? findItem(selected) : undefined;
    if (!it) return;
    const now = performance.now();
    if (now - nudged.t > 900 || nudged.id !== it.id) pushUndo(serialize());
    nudged = { t: now, id: it.id };
    if (picked.size) movePicked(it, it.points, dx, dy);
    else it.points = it.points.map(([x, y, z]: Pt) => withZ([x + dx, y + dy], z));
    render();
    refresh(false);
    scheduleSave();
  }

  function defaultCount(dev: Device | undefined, type: string) {
    if (dev?.kind === "wled" && dev.leds) return dev.leds;
    return type === "tree" ? 100 : 20;
  }

  /** The light a new string or tree belongs to: the one picked in the drawing tools. */
  function newFixture(type: string, points: Pt[]): Item {
    let dev = deviceById($<HTMLInputElement>("#lt-device").value);
    // a controller whose number of lights is known and already used up takes no new run: it would point at lights
    // that don't exist. The run starts unlinked, and the panel asks which real light it is.
    let room = Infinity;
    const known = dev && type !== "tree" ? +(layout.controllers?.[dev.id]?.lights ?? 0) : 0;
    if (dev && known > 0 && runsOn(dev.id).length) { room = known - nextFree(dev.id); if (room <= 0) dev = undefined; }
    const shared = !!dev && runsOn(dev.id).length > 0 && type !== "tree";   // a second run on a controller: the next lights
    const n = layout.fixtures.filter(f => f.type !== "tree").length + 1;
    return { id: uid(), type, points, deviceId: dev?.id || null,
      name: type === "tree" ? "Light tree" : shared || !dev ? `Light string ${n}` : dev.name,
      count: shared ? Math.min(estimateCount(points), room) : defaultCount(dev, type), reverse: false,
      ...(shared && dev ? { offset: nextFree(dev.id), perLight: runsOn(dev.id)[0].perLight, size: runsOn(dev.id)[0].size,
        goveeMode: runsOn(dev.id).find(f => f.goveeMode)?.goveeMode } : {}) };
  }

  /** A single light (a floodlight, spotlight or one bulb): a one-light string with no wire to draw. Its two points
      sit 1 apart so everything that works on strings (shows, tests, the strip) works on it unchanged. */
  function newSingle(p: Pt): Item {
    // belongs to a one-colour light (a Tuya floodlight) not on the house yet, else to the picked one if that is a
    // one-colour light too; never tacked onto the end of a string's controller (it would run past its last light)
    const picked = deviceById($<HTMLInputElement>("#lt-device").value);
    const free = devices.find(d => d.kind === "tuya" && !runsOn(d.id).length);
    const dev = free || (picked?.kind === "tuya" ? picked : undefined);
    const { perLight: _pl, goveeMode: _gm, ...base } = newFixture("string", [[p[0] - 0.5, p[1]], [p[0] + 0.5, p[1]]]) as Item & { perLight?: number; goveeMode?: string };
    const f: Item = { ...base, deviceId: dev?.id || null, offset: 0 };
    const n = layout.fixtures.filter(x => x.single).length + 1;
    return { ...f, single: true, count: 1, size: 11, name: dev && !runsOn(dev.id).length ? dev.name : `Single light ${n}` };
  }

  function finishCreate(item: Item, list: Item[]) {
    pushUndo(serialize());
    const view = currentView(layout);
    if (view !== FRONT) item.view = view;
    list.push(item);
    draft = null;
    tool = "select";
    setTool("select");
    select(item.id);
    scheduleSave();
  }

  function finishDraft() {
    if (!draft?.points) return;
    const pts = draft.points.filter((p, i, a) => i === 0 || dist3(p, a[i - 1]) > 3);
    if (pts.length < 2) {
      if (draft.type === "string") toast("Click at least two points: one at each end of the lights.");
      else { draft = null; render(); }
      return;
    }
    if (draft.type === "string" && draft.id && findItem(draft.id)) {
      const it = findItem(draft.id)!;
      pushUndo(serialize());
      it.points = pts;
      draft = null;
      setTool("select");
      select(it.id);
      scheduleSave();
      House.afterTrace?.(it, false);
      return;
    }
    if (draft.type === "string") {
      const f = newFixture("string", pts);
      finishCreate(f, layout.fixtures);
      House.afterTrace?.(f, true);
    } else finishCreate({ id: uid(), type: "poly", points: pts, closed: false, stroke: "#c9d2e6", width: 4 }, layout.shapes);
  }
  function cancelDraft() { draft = null; if (tool !== "select") setTool("select"); else { render(); refresh(false); } }

  function insertVertex(item: Item, p: Pt) {
    picked = new Set();
    let best = -1, bestD = Infinity, bestZ = 0;
    const pts = item.points, n = item.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
      const d = Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
      if (d < bestD) { bestD = d; best = i; bestZ = (a[2] || 0) + ((b[2] || 0) - (a[2] || 0)) * t; }
    }
    if (best < 0) return;
    pushUndo(serialize());
    pts.splice(best + 1, 0, withZ(p, Math.round(bestZ)));
    commit();
  }

  // ------------------------------------------------------------ pointer input
  svg.addEventListener("pointerdown", ev => {
    if (ev.button !== 0) return;
    const p = svgPoint(ev);
    const now = Date.now();
    const isDouble = now - lastClick.t < 350 && Math.hypot(ev.clientX - lastClick.x, ev.clientY - lastClick.y) < 8;
    lastClick = { t: isDouble ? 0 : now, x: ev.clientX, y: ev.clientY };

    if (tool === "select") {
      const h = (ev.target as HTMLElement).closest<HTMLElement>("[data-handle]");
      const item = selected && findItem(selected);
      const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
      if (h && item && additive) {                       // Ctrl- or Shift-click on a dot: pick it, or let it go
        const i = +(h.dataset.handle ?? 0);
        picked.has(i) ? picked.delete(i) : picked.add(i);
        render();
        return;
      }
      const hitNode = (ev.target as HTMLElement).closest<HTMLElement>(".item"), hit = hitNode ? findItem(hitNode.dataset.id) : undefined;
      if (additive && hit && isFixture(hit.id) && hit.id !== selected) { toggleMulti(hit.id); return; }       // Ctrl-click another run: add it
      if (additive && !h && (!item || multi.length)) {                              // a selection box over runs
        marquee = { a: svgPoint(ev, false), b: svgPoint(ev, false) };
        drag = { mode: "marqueeRuns", moved: false };
        svg.setPointerCapture(ev.pointerId);
        return;
      }
      if (additive && item && item.type !== "text" && !item.single && !h) {     // a selection box over the corners
        marquee = { a: svgPoint(ev, false), b: svgPoint(ev, false) };
        drag = { mode: "marquee", item, moved: false };
        svg.setPointerCapture(ev.pointerId);
        return;
      }
      if (h && item) {
        const i = +(h.dataset.handle ?? 0);
        if (picked.has(i) && picked.size > 1 && !ev.altKey) {       // a dot that is picked: all picked dots move with it
          drag = { mode: "vertices", item, start: svgPoint(ev, false), orig: item.points.map((q: Pt) => [...q]), before: serialize(), moved: false };
          svg.setPointerCapture(ev.pointerId);
          return;
        }
        if (picked.size) { picked = new Set(); render(); }
        if (ev.altKey && item.type !== "tree" && item.points.length > 2) {
          pushUndo(serialize()); item.points.splice(i, 1); picked = new Set(); commit(); return;
        }
        drag = { mode: "vertex", item, index: i, before: serialize(), moved: false };
        svg.setPointerCapture(ev.pointerId);
        return;
      }
      const node = (ev.target as HTMLElement).closest<HTMLElement>(".item");
      const target = node ? findItem(node.dataset.id) : undefined;
      if (!target) {
        // empty photo: drag to move around, a plain click lets go of the selection
        drag = { mode: "bgpan", x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y, moved: false };
        svg.setPointerCapture(ev.pointerId);
        return;
      }
      if (isDouble && selected === target.id && target.type !== "text" && target.type !== "tree" && !target.single) {
        insertVertex(target, p);
        return;
      }
      if (multi.includes(target.id)) {            // one of several picked runs: they all move together
        drag = { mode: "moveMany", start: svgPoint(ev, false), origs: multiItems().map(f => ({ f, pts: f.points.map((q: Pt) => [...q]) })), before: serialize(), moved: false };
        svg.setPointerCapture(ev.pointerId);
        return;
      }
      if (selected !== target.id) select(target.id, phone());
      drag = { mode: "move", item: target, start: svgPoint(ev, false), orig: target.points.map((q: Pt) => [...q]), before: serialize(), moved: false };
      svg.setPointerCapture(ev.pointerId);
      return;
    }

    if (tool === "line" || tool === "string") {
      if (draft && isDouble && (draft.points?.length || 0) > 1) { finishDraft(); return; }
      if (!draft?.points) draft = { type: tool, points: [p], cursor: p };
      else draft.points.push(p);
      render();
      refresh(false);
      return;
    }

    if (tool === "single") {
      finishCreate(newSingle(p), layout.fixtures);
      return;
    }

    if (tool === "text") {
      const text = prompt("Label text", "");
      if (text) finishCreate({ id: uid(), type: "text", points: [p], text, size: 28, color: "#e9ebf2" }, layout.shapes);
      return;
    }

    draft = { type: tool, start: p, cursor: p };   // drag tools: house, rect, tree
    svg.setPointerCapture(ev.pointerId);
    render();
  });

  svg.addEventListener("pointermove", ev => {
    if (drag?.mode === "bgpan") {
      if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) return;
      drag.moved = true;
      const r = svg.getBoundingClientRect(), k = Math.max(view.w / r.width, view.h / r.height);
      view.x = drag.vx - (ev.clientX - drag.x) * k;
      view.y = drag.vy - (ev.clientY - drag.y) * k;
      applyView(false);
      return;
    }
    if (drag?.mode === "marqueeRuns") {
      marquee = { a: marquee!.a, b: svgPoint(ev, false) };
      drag.moved = true;
      render();
      return;
    }
    if (drag?.mode === "marquee") {
      marquee = { a: marquee!.a, b: svgPoint(ev, false) };
      drag.moved = true;
      render();
      return;
    }
    if (drag) {
      if (!drag.moved) { pushUndo(drag.before); drag.moved = true; }
      if (drag.mode === "moveMany") {
        const q = svgPoint(ev, false);
        let dx = q[0] - drag.start[0], dy = q[1] - drag.start[1];
        if ($<HTMLInputElement>("#lt-snap").checked && !ev.altKey) { dx = Math.round(dx / GRID) * GRID; dy = Math.round(dy / GRID) * GRID; }
        for (const { f, pts } of drag.origs) f.points = pts.map(([x, y, z]: Pt) => withZ([x + dx, y + dy], z));
      } else if (drag.mode === "vertices") {
        const q = svgPoint(ev, false);
        let dx = q[0] - drag.start[0], dy = q[1] - drag.start[1];
        if ($<HTMLInputElement>("#lt-snap").checked && !ev.altKey) { dx = Math.round(dx / GRID) * GRID; dy = Math.round(dy / GRID) * GRID; }
        movePicked(drag.item, drag.orig, dx, dy);
      } else if (drag.mode === "vertex") {
        drag.item.points[drag.index] = withZ(svgPoint(ev), drag.item.points[drag.index][2]);
      } else {
        const q = svgPoint(ev, false);
        let dx = q[0] - drag.start[0], dy = q[1] - drag.start[1];
        if ($<HTMLInputElement>("#lt-snap").checked && !ev.altKey) { dx = Math.round(dx / GRID) * GRID; dy = Math.round(dy / GRID) * GRID; }
        drag.item.points = drag.orig.map(([x, y, z]: Pt) => withZ([x + dx, y + dy], z));
      }
      render();
      return;
    }
    if (draft) { draft.cursor = svgPoint(ev); render(); }
  });

  // the system took the finger over (a swipe between apps, a second hand): what was moved so far counts
  svg.addEventListener("pointercancel", () => {
    if (draft?.start) draft = null; else if (!drag) return;
    const edited = drag?.moved && !["bgpan", "marquee", "marqueeRuns"].includes(drag.mode);
    drag = null; marquee = null;
    if (edited) commit(); else render();
  });

  svg.addEventListener("pointerup", () => {
    if (drag?.mode === "marqueeRuns") {
      const box = marquee;
      drag = null; marquee = null;
      if (box && Math.hypot(box.a[0] - box.b[0], box.a[1] - box.b[1]) > 6 * zoomK()) {
        const l = Math.min(box.a[0], box.b[0]), r = Math.max(box.a[0], box.b[0]), t = Math.min(box.a[1], box.b[1]), b = Math.max(box.a[1], box.b[1]);
        const inside = (p: number[]) => p[0] >= l && p[0] <= r && p[1] >= t && p[1] <= b;
        const ids = shown().fixtures.filter(f => traced(f) && (f.points.some(inside) || bulbPositions(f, Math.min(pixelCount(f), 200)).some(inside))).map(f => f.id);
        setMulti(ids);
      } else select(null);
      return;
    }
    if (drag?.mode === "marquee") {
      const box = marquee, it = drag.item;
      drag = null; marquee = null;
      if (box && Math.hypot(box.a[0] - box.b[0], box.a[1] - box.b[1]) > 6 * zoomK()) {
        const l = Math.min(box.a[0], box.b[0]), r = Math.max(box.a[0], box.b[0]), t = Math.min(box.a[1], box.b[1]), b = Math.max(box.a[1], box.b[1]);
        picked = new Set(it.points.map((p: Pt, i: number) => p[0] >= l && p[0] <= r && p[1] >= t && p[1] <= b ? i : -1).filter((i: number) => i >= 0));
      } else picked = new Set();
      render();
      return;
    }
    if (drag) {
      const { moved, mode } = drag;
      drag = null;
      if (mode === "bgpan") { if (moved) render(); else if (selected) select(null); return; }
      if (moved) commit();
      return;
    }
    if (draft && draft.start) {
      const [x1, y1] = draft.start, [x2, y2] = draft.cursor || draft.start;
      const l = Math.min(x1, x2), r = Math.max(x1, x2), t = Math.min(y1, y2), b = Math.max(y1, y2);
      const type = draft.type;
      if (r - l < 15 || b - t < 15) { draft = null; render(); return; }
      if (type === "tree") finishCreate(newFixture("tree", [[l, t], [r, b]]), layout.fixtures);
      else if (type === "house")
        finishCreate({ id: uid(), type: "poly", points: dragShapePoints("house", l, t, r, b), closed: true,
          stroke: "#c9d2e6", width: 4, depth: 400, fill: layout.background ? null : "#161b2a" }, layout.shapes);
      else
        finishCreate({ id: uid(), type: "poly", points: dragShapePoints("rect", l, t, r, b), closed: true, depth: 0,
          stroke: "#9aa5bf", width: 3, fill: null }, layout.shapes);
    }
  });

  document.addEventListener("keydown", ev => {
    if (!isLayoutVisible() || (ev.target as HTMLElement).closest<HTMLElement>("input, select, textarea, dialog")) return;
    const k = ev.key.toLowerCase();
    if ((ev.ctrlKey || ev.metaKey) && k === "z") { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
    if ((ev.ctrlKey || ev.metaKey) && k === "y") { ev.preventDefault(); redo(); return; }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (k === "escape") {
      if (multi.length) { select(null); return; }
      if (picked.size) { picked = new Set(); render(); return; }
      if (draft) cancelDraft();
      else if (tool !== "select") setTool("select");
      else if (selected) select(null);
      else document.dispatchEvent(new CustomEvent("lc-house-esc"));   // housetest.ts: stop a running test
      return;
    }
    if (k === "enter") { finishDraft(); return; }
    if (k === "backspace" && draft?.points) { ev.preventDefault(); undo(); return; }
    if (k === "delete" || k === "backspace") { ev.preventDefault(); deleteSelected(); return; }
    const arrows: Record<string, number[]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    if (arrows[k] && multi.length) {
      ev.preventDefault();
      const step = ev.shiftKey ? GRID * 5 : GRID;
      pushUndo(serialize());
      for (const f of multiItems()) f.points = f.points.map(([x, y, z]: Pt) => withZ([x + arrows[k][0] * step, y + arrows[k][1] * step], z));
      commit();
      return;
    }
    const item = selected ? findItem(selected) : undefined;
    if (arrows[k] && item) {
      ev.preventDefault();
      const step = ev.shiftKey ? GRID * 5 : GRID;
      pushUndo(serialize());
      if (picked.size) movePicked(item, item.points, arrows[k][0] * step, arrows[k][1] * step);   // only the picked corners
      else item.points = item.points.map(([x, y, z]: Pt) => withZ([x + arrows[k][0] * step, y + arrows[k][1] * step], z));
      commit();
      return;
    }
    if (!is3D()) {
      if (k === "f") { fitView(); return; }
      if (k === "+" || k === "=") { zoomAt(1 / 1.25); return; }
      if (k === "-" || k === "_") { zoomAt(1.25); return; }
      if (k === "0") { view = { x: 0, y: 0, w: W, h: H }; applyView(); return; }
    }
    const keys: Record<string, string> = { v: "select", h: "house", l: "line", r: "rect", t: "text", s: "string", e: "tree", p: "single" };
    if (keys[k]) setTool(keys[k]);
  });

  document.querySelectorAll<HTMLElement>(".tool[data-tool]").forEach(b => b.onclick = () => setTool(b.dataset.tool || "select"));
  $("#lt-undo").onclick = undo;
  $("#lt-redo").onclick = redo;

  // ------------------------------------------------------------ the right-hand panel's edits (houseprops.ts)
  function beginEdit() { pendingUndo = serialize(); }
  function edited() {
    if (pendingUndo) { pushUndo(pendingUndo); pendingUndo = null; }
    render();
    refresh(false);
    scheduleSave();
  }

  // ------------------------------------------------------------ the lights on one controller
  // A Govee controller spreads whatever colors it gets over its whole run, so each section owns a fixed
  // range of its lights: offset = index of its first light (0-based), count = how many. The controller
  // always gets (total lights x bulbs per light) colors, and lights outside every section stay dark.
  // A WLED controller is the same, counted in LEDs (offset = its first LED).
  const runsOn = (devId: string) => layout.fixtures.filter(f => f.deviceId === devId && (f.type !== "tree" || deviceById(devId)?.kind === "wled"));
  const sectionsOf = (devId: string) => layout.fixtures.filter(f => f.deviceId === devId && f.type !== "tree");
  const sectionEnd = (f: Item) => (+f.offset || 0) + Math.max(1, +f.count || 1);
  function controllerTotal(devId: string) {
    const set = +(layout.controllers?.[devId]?.lights ?? 0);
    return set > 0 ? set : Math.max(0, ...runsOn(devId).map(sectionEnd));
  }
  const nextFree = (devId: string) => Math.max(0, ...runsOn(devId).map(sectionEnd));
  /** Controllers that have lights on the house, the one with the most runs first. */
  const controllers = () => [...new Set(layout.fixtures.map(f => f.deviceId as string).filter(id => id && deviceById(id)))]
    .sort((a, b) => runsOn(b).length - runsOn(a).length);

  /** Overlaps, runs past the end, and lights no run covers, as short sentences. */
  function rangeProblems(devId: string): RangeProblem[] {
    const total = controllerTotal(devId), owner: (Item | null)[] = new Array(total).fill(null), out = new Map<string, string[]>();
    const unit = deviceById(devId)?.kind === "wled" ? "LED" : "light";
    for (const f of [...runsOn(devId)].sort((a, b) => (+a.offset || 0) - (+b.offset || 0))) {
      if (sectionEnd(f) > total) out.set(`“${f.name}” runs past ${unit} ${total}.`, [f.id]);
      for (let i = +f.offset || 0; i < Math.min(sectionEnd(f), total); i++) {
        const o = owner[i];
        if (o && o !== f) { const t = `“${o.name}” and “${f.name}” both use ${unit} ${i + 1}.`; if (!out.has(t)) out.set(t, [o.id, f.id]); }
        else owner[i] = f;
      }
    }
    for (let i = 0; i < total; i++) {
      if (owner[i]) continue;
      let j = i;
      while (j + 1 < total && !owner[j + 1]) j++;
      out.set(j > i ? `${unit[0].toUpperCase() + unit.slice(1)}s ${i + 1} to ${j + 1} are not on any run.` : `${unit[0].toUpperCase() + unit.slice(1)} ${i + 1} is not on any run.`, []);
      i = j;
    }
    return [...out].map(([text, ids]) => ({ text, ids }));
  }

  /** Older layouts chained a controller's sections one after another; give them explicit ranges once. */
  function migrateSections() {
    let changed = false;
    for (const devId of new Set(layout.fixtures.map(f => f.deviceId).filter(id => deviceById(id)?.kind === "govee"))) {
      const secs = sectionsOf(devId).sort((a, b) => (+a.offset || 0) - (+b.offset || 0));
      if (secs.length < 2 || secs.every((f, i) => i === 0 || (+f.offset || 0) >= sectionEnd(secs[i - 1]))) continue;
      let at = 0;
      for (const f of secs) { f.offset = at; at += Math.max(1, +f.count || 1); }
      changed = true;
    }
    return changed;
  }

  // ------------------------------------------------------------ background photo
  $("#lt-bg-file").onchange = async e => {
    const file = (e.target as HTMLInputElement).files?.[0];
    (e.target as HTMLInputElement).value = "";
    if (!file) return;
    const view = currentView(layout);        // (another set may be picked before it is uploaded)
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image();
        i.onload = () => res(i); i.onerror = () => rej(new Error("Could not read that image"));
        i.src = URL.createObjectURL(file);
      });
      const scale = Math.min(1, 1920 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      await save();
      await queue(async () => photoSaved(view, await api("POST", "/api/layout/background", { data: c.toDataURL("image/jpeg", 0.85), view })));
      renderViews();
      render();
      refresh();
      toast("Photo added. Trace your lights over it.");
    } catch (err) { toast(err.message, true); }
  };
  /** The server stored a set's photo (or took it off): the page's copy follows. If someone else saved the house since it
      was opened here, the page keeps its old revision, so its next save asks instead of replacing theirs. */
  function photoSaved(view: string, r: { background?: string; rev?: number }) {
    const rec = viewRecord(view);
    if (rec) rec.background = r.background || null;
    if (r.rev === (layout.rev ?? 0) + 1) layout.rev = r.rev;
  }
  /** The photo on or off, on every screen (saved with the house). */
  function setPhoto(on: boolean) {
    layout.bgOn = on; syncPhotoButton(); render(); scheduleSave();
    document.dispatchEvent(new Event("lc-house-changed"));
  }
  function syncPhotoButton() {
    const b = $<HTMLButtonElement>("#lt-photo"), has = !!shown().background, on = layout.bgOn !== false;
    b.disabled = !has; b.setAttribute("aria-pressed", String(on && has)); b.classList.toggle("on", on && has);
    b.title = !has ? "No photo yet" : on ? "Hide the house photo, on every screen" : "Show the house photo, on every screen";
  }
  $("#lt-photo").onclick = () => setPhoto(layout.bgOn === false);
  /** dim: 0 = the photo as taken, 100 = hidden, so the lights stand out. */
  function setFade(dim: number) { layout.bgOpacity = Math.max(0, Math.min(100, 100 - dim)); render(); scheduleSave(); }
  async function removePhoto() {
    if (!shown().background || !confirm("Remove the house photo? Your traced lights stay where they are.")) return;
    const view = currentView(layout);
    try {
      await save();
      await queue(async () => photoSaved(view, await api("DELETE", "/api/layout/background" + (view === FRONT ? "" : "/" + view))));
    }
    catch (err) { toast(`Couldn't remove the photo: ${(err as Error).message}`, true); return; }
    renderViews();
    render();
    refresh();
    toast("Photo removed. Your traced lights stay where they are.");
  }

  // ------------------------------------------------------------ 2D zoom & pan
  /** Bounding box of everything drawn (plus the photo area when there's a photo), or null if empty. */
  function contentBounds(withPhoto = true, view?: string) {
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const add = (x: number, y: number) => { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); };
    const here = shown(view);
    for (const s of here.shapes) for (const p of s.points) add(p[0], p[1]);
    for (const f of here.fixtures) for (const p of f.points || []) add(p[0], p[1]);
    if (withPhoto && here.background) { add(0, 0); add(W, H); }
    return b.x0 === Infinity ? null : b;
  }

  /** The W:H-shaped box that shows bounds b with a margin. */
  function boxAround(b: { x0: number; y0: number; x1: number; y1: number }, margin = 0.06) {
    let w = (b.x1 - b.x0) * (1 + 2 * margin) || W, h = (b.y1 - b.y0) * (1 + 2 * margin) || H;
    if (w / h > W / H) h = w * H / W; else w = h * W / H;
    w = Math.max(w, W / 10); h = w * H / W;
    return { x: (b.x0 + b.x1) / 2 - w / 2, y: (b.y0 + b.y1) / 2 - h / 2, w, h };
  }

  function applyView(redraw = true) {
    if (![view.x, view.y, view.w].every(Number.isFinite)) view = { x: 0, y: 0, w: W, h: H };
    view.w = Math.max(W / 10, Math.min(W * 5, view.w));
    view.h = view.w * H / W;
    svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    $("#lt-zoom").textContent = Math.round((W / view.w) * 100) + "%";
    localStorage.setItem("lc-layout-view", JSON.stringify(view));
    rememberViewFor(currentView(layout));
    if (redraw) render();   // handles are sized to the zoom
  }

  /** Zoom by factor (>1 = zoom out) keeping the drawing point (cx, cy) under the same spot on screen. */
  function zoomAt(factor: number, cx = view.x + view.w / 2, cy = view.y + view.h / 2) {
    const w = Math.max(W / 10, Math.min(W * 5, view.w * factor)), k = w / view.w;
    view = { x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, w, h: w * H / W };
    applyView();
  }

  // Each set remembers where you zoomed to, so swapping sets and coming back keeps it (this browser only).
  const VIEWS_KEY = "lc-layout-views";
  const savedViews = (): Record<string, typeof view> => { try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || "{}") || {}; } catch { return {}; } };
  function rememberViewFor(id: string) {
    const all = savedViews(); all[id] = view;
    try { localStorage.setItem(VIEWS_KEY, JSON.stringify(all)); } catch { /* full or private: just not remembered */ }
  }
  /** Back to where this set was left; false when it has no saved place yet. */
  function restoreViewFor(id: string) {
    const v = savedViews()[id];
    if (!v || ![v.x, v.y, v.w].every(Number.isFinite) || !(v.w > 0)) return false;
    view = { x: v.x, y: v.y, w: v.w, h: v.w * H / W }; applyView(); return true;
  }

  function fitView() {
    const b = contentBounds();
    view = b ? boxAround(b) : { x: 0, y: 0, w: W, h: H };
    applyView();
  }

  /** Zoom to one light (or shape) with room around it, so it's easy to see which part of the house it is. */
  function focusItem(it: Item) {
    if (!it.points?.length) return;
    const xs = it.points.map(p => p[0]), ys = it.points.map(p => p[1]), pad = phone() ? 90 : 230;
    view = boxAround({ x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad }, 0);
    applyView();
  }

  svg.addEventListener("wheel", ev => {
    ev.preventDefault();
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    zoomAt(Math.exp(ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0015)), p.x, p.y);
  }, { passive: false });

  // pan: right or middle mouse button, or hold Space and drag. Runs before the drawing tools see the press.
  let spaceHeld = false, pan: { x: number; y: number; vx: number; vy: number } | null = null;
  svg.addEventListener("contextmenu", ev => ev.preventDefault());
  svg.addEventListener("pointerdown", ev => {
    if (!(ev.button === 1 || ev.button === 2 || (ev.button === 0 && spaceHeld))) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    pan = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y };
    svg.setPointerCapture(ev.pointerId);
    svg.classList.add("panning");
  }, true);
  svg.addEventListener("pointermove", ev => {
    if (!pan) return;
    ev.stopImmediatePropagation();
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const k = Math.max(view.w / r.width, view.h / r.height);   // drawing units per screen px
    view.x = pan.vx - (ev.clientX - pan.x) * k;
    view.y = pan.vy - (ev.clientY - pan.y) * k;
    applyView(false);
  }, true);
  const endPan = (ev: PointerEvent) => { if (!pan) return; ev.stopImmediatePropagation(); pan = null; svg.classList.remove("panning"); };
  svg.addEventListener("pointerup", endPan, true);
  svg.addEventListener("pointercancel", endPan, true);
  document.addEventListener("keydown", ev => {
    if (ev.key !== " " || !isLayoutVisible() || is3D() || (ev.target as HTMLElement).closest?.<HTMLElement>("input, select, textarea, dialog, button")) return;
    ev.preventDefault();
    if (!spaceHeld) { spaceHeld = true; svg.classList.add("can-pan"); }
  });
  document.addEventListener("keyup", ev => { if (ev.key === " ") { spaceHeld = false; svg.classList.remove("can-pan"); } });

  document.querySelectorAll<HTMLElement>("#lt-zoomctl [data-z]").forEach(b => b.onclick = () => {
    const z = b.dataset.z;
    if (z === "fit") fitView(); else if (z === "reset") { view = { x: 0, y: 0, w: W, h: H }; applyView(); } else zoomAt(z === "in" ? 1 / 1.25 : 1.25);
  });

  // ------------------------------------------------------------ 3D view
  const canvas3d = $<HTMLCanvasElement>("#lt-3d");
  const view3d = new View3D(canvas3d, (f, n) => bulbPositions(f as unknown as Item, n));
  view3d.setColors((f, i) => {
    if (liveFrame) {
      const hex = liveFrame[f.id];
      if (!hex || i * 6 >= hex.length) return null;
      const c = hex.substr(i * 6, 6);
      return parseInt(c.slice(0, 2), 16) + parseInt(c.slice(2, 4), 16) + parseInt(c.slice(4, 6), 16) < 24 ? null : "#" + c;
    }
    const look = lightLook(f.deviceId); return look.lit ? look.color : null;
  });
  const is3D = () => !canvas3d.classList.contains("hidden");

  function set3D(on: boolean) {
    canvas3d.classList.toggle("hidden", !on);
    svg.classList.toggle("hidden", on);
    $("#lt-zoomctl").classList.toggle("off", on);
    $("#lt-3d-hint").classList.toggle("hidden", !on);
    document.querySelectorAll<HTMLElement>("#lt-viewmode button").forEach(b => b.classList.toggle("active", (b.dataset.mode === "3d") === on));
    localStorage.setItem("lc-layout-3d", on ? "1" : "0");
    draft = null;
    view3d.draft = null;
    if (on) {
      if (tool !== "select" && !PLACE_3D.includes(tool)) { tool = "select"; document.querySelectorAll<HTMLElement>(".tool[data-tool]").forEach(b => b.classList.toggle("active", b.dataset.tool === "select")); }
      view3d.setLayout(layout as unknown as LayoutData);
      view3d.request();
    } else {
      render();
    }
    syncPlacing();
    refresh(false);
  }

  // ---- placing lights in the 3D view: clicks land on the house walls / roof (strings) or the ground (trees)
  /** Where a click lands for the light string being placed: on a house wall or roof (or the upright plane it's on). */
  function pick3D(ev: PointerEvent): Pt | null {
    const lastZ = draft?.points?.length ? draft.points[draft.points.length - 1][2] || 0 : 0;
    const hit = view3d.pick(ev, "surface", lastZ);
    if (!hit) return null;
    let [x, y, z] = hit.p;
    const n = hit.n, front = Math.abs(n[2]) > 0.9;
    if (!front) { x += n[0] * 3; y -= n[1] * 3; z += n[2] * 3; }     // sit just off side walls and roofs
    if ($<HTMLInputElement>("#lt-snap").checked && !ev.altKey) {
      const g = (v: number) => Math.round(v / GRID) * GRID;
      if (front) { x = g(x); y = g(y); } else z = g(z);              // snap only along the surface
    }
    return withZ([Math.round(clampX(x)), Math.round(clampY(y))], Math.round(z));
  }
  view3d.onPlaceHover = ev => {
    if (tool !== "string" || !draft) return;
    const p = pick3D(ev);
    if (p) { draft.cursor = p; view3d.request(); }
  };
  view3d.onPlaceClick = ev => {
    if (tool === "tree") {
      const hit = view3d.pick(ev, "ground");
      if (!hit) return toast("Click on the ground to place the tree.", true);
      const [gx, gyv, gz] = hit.p, x = Math.round(Math.max(LIM.x0 + 110, Math.min(LIM.x1 - 110, gx))), b = Math.round(clampY(gyv));
      const f = newFixture("tree", [[x - 100, Math.max(0, b - 380)], [x + 100, b]]);
      f.z = Math.round(gz);
      finishCreate(f, layout.fixtures);
      return;
    }
    const p = pick3D(ev);
    if (!p) return;
    if (!draft?.points) draft = { type: "string", points: [p], cursor: p };
    else draft.points.push(p);
    render();
    refresh(false);
  };
  view3d.onPlaceFinish = () => finishDraft();
  document.querySelectorAll<HTMLElement>("#lt-viewmode button").forEach(b => b.onclick = () => set3D(b.dataset.mode === "3d"));

  // ------------------------------------------------------------ the top bar: what's on the photo, undo / redo
  function renderTop() {
    const runs = layout.fixtures.filter(traced), bulbs = runs.reduce((n, f) => n + pixelCount(f), 0);
    $("#hg-sub").textContent = runs.length
      ? `${runs.length} light ${runs.length === 1 ? "string" : "strings"} on the photo · ${bulbs} bulbs` : "No lights on the photo yet";
    $<HTMLButtonElement>("#lt-undo").disabled = !undoStack.length && !draft?.points?.length;
    $<HTMLButtonElement>("#lt-redo").disabled = !redoStack.length;
  }

  // ------------------------------------------------------------ screen switching & app hooks
  document.addEventListener("lc-view", ev => {
    if ((ev as CustomEvent<string>).detail === "layout") { render(); refresh(); liveLoop(); }
  });
  // Settings (⚙) edits each controller's show speed here, so the layout in memory and on the server stay the same
  window.LayoutSettings = {
    controllers() {
      return [...new Set(layout.fixtures.map(f => f.deviceId as string).filter(Boolean))].map(deviceById)
        .filter((d): d is Device => !!d && d.kind !== "pc").map(d => {
        const whole = (layout.fixtures.find(x => x.deviceId === d.id && x.goveeMode)?.goveeMode || "segments") !== "segments";
        const delay = Number(layout.controllers?.[d.id]?.delay) || undefined;
        if (d.kind === "tuya") return { id: d.id, name: d.name, note: "Tuya: one color, 1–30 (blank = 8)", editable: true,
          fps: Number(layout.controllers?.[d.id]?.fps) || undefined, delay, max: 30, dflt: TUYA_FPS };
        return d.kind === "wled" ? { id: d.id, name: d.name, note: "WLED: 30 a second, drawn once each", editable: false, rate: WLED_FPS, delay }
          : whole ? { id: d.id, name: d.name, note: "Govee, whole-light mode", editable: false, rate: GOVEE_WHOLE_FPS, delay }
          : { id: d.id, name: d.name, note: "Govee, 1–60 (blank = 10). An H707C Prism handles 60.", editable: true,
              fps: Number(layout.controllers?.[d.id]?.fps) || undefined, delay };
      });
    },
    setFps(devId, v) {
      const c = (layout.controllers ||= {})[devId] ||= {};
      if (v > 0) c.fps = Math.min(60, v); else delete c.fps;
      scheduleSave();
    },
    setDelay(devId, ms) {
      const c = (layout.controllers ||= {})[devId] ||= {};
      if (ms > 0) c.delay = Math.min(1000, ms); else delete c.delay;
      scheduleSave();
    },
  };

  // ---- preview pacing: each light on screen changes only as often as the real light does
  // (mirrors show.py: WLED 30 a second, Govee segments its "updates per second", Govee whole-light 4/s, Tuya its own or 8/s)
  const WLED_FPS = 30, GOVEE_DEFAULT_FPS = 10, GOVEE_WHOLE_FPS = 4, TUYA_FPS = 8;
  function lightRate(f: Item | undefined) {
    const dev = f && devices.find(d => d.id === f.deviceId);
    if (!dev || dev.kind === "wled" || dev.kind === "pc") return WLED_FPS;
    if (dev.kind === "tuya") {
      const fps = parseInt(String(layout.controllers?.[dev.id]?.fps ?? ""), 10);
      return fps > 0 && fps <= 30 ? fps : TUYA_FPS;
    }
    const mode = layout.fixtures.find(x => x.deviceId === dev.id && x.goveeMode)?.goveeMode || "segments";
    if (mode !== "segments") return GOVEE_WHOLE_FPS;
    const fps = parseInt(String(layout.controllers?.[dev.id]?.fps ?? ""), 10);
    return fps > 0 && fps <= 60 ? fps : GOVEE_DEFAULT_FPS;
  }
  function makePacer() {
    let held: Record<string, string> = {}, last: Record<string, number> = {};
    return {
      /** How often to ask the server for frames: the fastest light's rate. */
      interval: () => 1000 / Math.max(1, ...layout.fixtures.map(lightRate)),
      /** The frame as the real lights would show it now: a light keeps its old colors until its next update is due. */
      pace(frame: Record<string, string> | null, now = performance.now()) {
        if (!frame) return frame;
        const out: Record<string, string> = {};
        for (const [fid, hex] of Object.entries(frame)) {
          const iv = 1000 / lightRate(layout.fixtures.find(x => x.id === fid));
          // like the engine: unchanged colors aren't sent, and 0.8 allows for timing jitter
          if (!(fid in held) || (hex !== held[fid] && now - last[fid] >= iv * 0.8)) { held[fid] = hex; last[fid] = now; }
          out[fid] = held[fid];
        }
        return out;
      },
      reset() { held = {}; last = {}; },
    };
  }
  const livePacer = makePacer();

  /** Paints a playing show's frames on two canvases over a house picture (the light cones, adding up like light, and
   *  the bulbs over them) and hides the picture's own bulbs and cones meanwhile. The picture itself is kept as it is
   *  (painting bulbs and clicking use it); stop() shows it again. At most one frame per screen refresh is drawn. */
  const paintStats = (window.lcPaintStats = { drawn: 0, skipped: 0 });
  function fastPainter(svgEl: SVGSVGElement, preview: { bulbs: Record<string, SVGElement[]>; beams: Record<string, SVGElement[]> }) {
    type Bulb = { x: number; y: number; r: number; op: number };
    type Wedge = { cx: number; cy: number; L: number; polys: { w: number; path: Path2D }[] } | null;
    let geo: { bulbs: Record<string, Bulb[]>; wedges: Record<string, Wedge[]> } | null = null;
    let cones: HTMLCanvasElement | null = null, dots: HTMLCanvasElement | null = null;
    let pending: Record<string, string> | null = null, raf = 0, on = false;
    let drawn: Record<string, string> | null | undefined, drawnSig = "";   // what is on the canvases now (see draw())
    const sameFrame = (a: Record<string, string> | null | undefined, b: Record<string, string> | null | undefined) => {
      if (a === b) return true;
      if (!a || !b) return false;
      const ka = Object.keys(a);
      if (ka.length !== Object.keys(b).length) return false;
      for (const k of ka) if (a[k] !== b[k]) return false;
      return true;
    };
    const num = (e: Element, a: string) => +(e.getAttribute(a) || 0);
    function wedgePath(pts: number[]) {   // a weight's polygons (NaN pairs between them) as one shape, built once
      const path = new Path2D();
      let start = true;
      for (let i = 0; i < pts.length; i += 2) {
        if (Number.isNaN(pts[i])) { path.closePath(); start = true; continue; }
        if (start) { path.moveTo(pts[i], pts[i + 1]); start = false; } else path.lineTo(pts[i], pts[i + 1]);
      }
      return path;
    }
    function measure() {   // where everything is, read once from the picture
      const bulbs: Record<string, Bulb[]> = {}, wedges: Record<string, Wedge[]> = {};
      for (const [id, cs] of Object.entries(preview.bulbs)) {
        bulbs[id] = cs.map(c => c ? { x: num(c, "cx"), y: num(c, "cy"), r: num(c, "r"), op: c.hasAttribute("opacity") ? num(c, "opacity") : 1 } : { x: 0, y: 0, r: 0, op: 0 });
      }
      for (const [id, ws] of Object.entries(preview.beams)) {
        wedges[id] = ws.map(w => {
          if (!w) return null;
          const mid = (w.parentElement?.getAttribute("mask") || "").match(/#([^)]+)/)?.[1];
          const m = mid ? svgEl.querySelector(`#${CSS.escape(mid)} circle`) : null;
          if (!m) return null;
          const byW = new Map<number, number[]>();
          for (const pg of w.querySelectorAll("polygon")) {
            const wt = pg.hasAttribute("fill-opacity") ? num(pg, "fill-opacity") : 1;
            const pts = (pg.getAttribute("points") || "").trim().split(/[\s,]+/).map(Number);
            (byW.get(wt) || byW.set(wt, []).get(wt)!).push(...pts, NaN, NaN);   // NaN: the next polygon starts
          }
          return { cx: num(m, "cx"), cy: num(m, "cy"), L: num(m, "r"), polys: [...byW].map(([w, pts]) => ({ w, path: wedgePath(pts) })) };
        });
      }
      return { bulbs, wedges };
    }
    function canvasFor(blend: string) {
      const cv = document.createElement("canvas");
      cv.className = "fast-preview";
      cv.style.cssText = `position:absolute;pointer-events:none;mix-blend-mode:${blend}`;
      svgEl.insertAdjacentElement("afterend", cv);
      return cv;
    }
    function place(cv: HTMLCanvasElement, w: number, h: number, dpr: number, x: number, y: number) {
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const st = cv.style, l = x + "px", t = y + "px";
      if (st.left !== l) st.left = l;
      if (st.top !== t) st.top = t;
      if (st.width !== w + "px") { st.width = w + "px"; st.height = h + "px"; }
    }
    function draw() {
      raf = 0;
      if (!on || !svgEl.isConnected) return;
      const frame = pending;
      geo ||= measure();
      if (!cones) { cones = canvasFor("plus-lighter"); dots = canvasFor("normal"); }
      const m = svgEl.getScreenCTM(), r = svgEl.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      if (!m || !r.width) return;
      // The same frame in the same place as the last one painted (Home and Lights ask every 0.4 s while nothing
      // moves, and a held frame comes round again): nothing to do, and the canvases stay as they are.
      const glowOn = !svgEl.classList.contains("no-downglow");     // (the picture's own set: see markGlow)
      const sig = `${m.a},${m.b},${m.c},${m.d},${m.e},${m.f},${r.left},${r.top},${r.width},${r.height},${dpr},${glowOn}`;
      if (sig === drawnSig && sameFrame(frame, drawn) && !cones.hidden) { paintStats.skipped++; return; }
      paintStats.drawn++;
      drawn = frame; drawnSig = sig;
      const parent = svgEl.parentElement;
      if (parent && getComputedStyle(parent).position === "static") parent.style.position = "relative";
      const W = r.width, H = r.height, pr = parent?.getBoundingClientRect();
      const x = pr ? r.left - pr.left - (parent!.clientLeft || 0) + parent!.scrollLeft : 0;
      const y = pr ? r.top - pr.top - (parent!.clientTop || 0) + parent!.scrollTop : 0;
      for (const cv of [cones, dots!]) place(cv, W, H, dpr, x, y);
      const cc = cones.getContext("2d")!, dc = dots!.getContext("2d")!;
      for (const c of [cc, dc]) {
        c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W * dpr, H * dpr);
        c.setTransform(dpr * m.a, dpr * m.b, dpr * m.c, dpr * m.d, dpr * (m.e - r.left), dpr * (m.f - r.top));
      }
      cc.globalCompositeOperation = "lighter";
      dc.globalCompositeOperation = "source-over";
      for (const f of layout.fixtures) {
        const bs = geo.bulbs[f.id];
        if (!bs) continue;
        const hex = frame?.[f.id], n = hex ? hex.length / 6 : 0, shown = bs.length, ws = glowOn ? geo.wedges[f.id] : undefined;
        for (let k = 0; k < shown; k++) {
          const b = bs[k];
          if (!b.r) continue;
          const src = shown === n || shown < 2 ? k : Math.round(k * (n - 1) / (shown - 1));
          const c = hex && src < n ? hex.substr(src * 6, 6) : "000000";
          const R = parseInt(c.slice(0, 2), 16), G = parseInt(c.slice(2, 4), 16), B = parseInt(c.slice(4, 6), 16);
          const dark = R + G + B < 24, w = ws?.[k];
          if (!dark && w) {   // its slice of the light cone: strongest at the light, gone at the cone's reach
            const grad = cc.createRadialGradient(w.cx, w.cy, 0, w.cx, w.cy, w.L);
            grad.addColorStop(0, `rgba(${R},${G},${B},${BEAM_ALPHA})`); grad.addColorStop(1, `rgba(${R},${G},${B},0)`);
            cc.fillStyle = grad;
            for (const { w: wt, path } of w.polys) { cc.globalAlpha = wt; cc.fill(path); }
          }
          dc.beginPath(); dc.arc(b.x, b.y, b.r, 0, Math.PI * 2);
          if (dark) { dc.globalAlpha = b.op; dc.fillStyle = "#1b1f2b"; dc.fill(); continue; }
          const col = "#" + c;
          dc.fillStyle = col;
          dc.globalAlpha = b.op; dc.fill();
          dc.globalCompositeOperation = "lighter";   // a soft glow round a lit bulb (the picture uses a blur filter)
          dc.globalAlpha = b.op * 0.22; dc.beginPath(); dc.arc(b.x, b.y, b.r * 2.1, 0, Math.PI * 2); dc.fill();
          dc.globalAlpha = b.op * 0.12; dc.beginPath(); dc.arc(b.x, b.y, b.r * 3.4, 0, Math.PI * 2); dc.fill();
          dc.globalCompositeOperation = "source-over";
        }
      }
      cc.globalAlpha = dc.globalAlpha = 1;
    }
    return {
      show(frame: Record<string, string> | null) {
        pending = frame;
        if (!on) { on = true; svgEl.classList.add("fast-on"); if (cones) cones.hidden = dots!.hidden = false; }
        if (!raf) raf = requestAnimationFrame(draw);
      },
      /** The picture moved or changed size (zoom, pan): paint the last frame again in its new place. */
      redraw() { if (on && !raf) raf = requestAnimationFrame(draw); },
      stop() {
        if (!on) return;
        on = false;
        drawn = undefined; drawnSig = "";
        svgEl.classList.remove("fast-on");
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (cones) cones.hidden = dots!.hidden = true;
      },
    };
  }

  /** Read-only drawing of the display for the Shows tab; update() paints a frame of bulb colours. */
  LayoutPreview = {
    pacer: makePacer,
    lightRate,
    fixtures: () => layout.fixtures as unknown as Fixture[],
    layout: () => layout as unknown as LayoutData,
    bulbPositions: (f: Fixture, n?: number) => bulbPositions(f as unknown as Item, n),
    shown: (view?: string) => shown(view) as unknown as LayoutData,
    build(target: Element, glow = "sh-glow", view?: string) {
      const here = shown(view);
      target.innerHTML = "";
      markGlow(target, view || currentView(layout));
      target.classList.remove("fast-on");     // (the old painter's: the new one starts off)
      target.parentElement?.querySelectorAll(":scope > canvas.fast-preview").forEach(c => c.remove());   // a rebuild's old ones
      const b = contentBounds(true, view);       // show everything, including lights placed outside the photo area
      const v = b ? boxAround(b, 0.04) : { x: 0, y: 0, w: W, h: H };
      target.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`);
      el("defs", {}, target).innerHTML = `
        <filter id="${glow}" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        <radialGradient id="${glow}-beam-fade" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stop-color="#fff" stop-opacity="${BEAM_ALPHA}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
        </radialGradient>`;
      if (here.background && layout.bgOn !== false) {
        el("image", { href: here.background, x: 0, y: 0, width: W, height: H, preserveAspectRatio: "xMidYMid meet",
          opacity: ((layout.bgOpacity ?? 60) / 100) * 0.6 }, target);
      }
      const gs = el("g", { opacity: 0.7 }, target);
      here.shapes.forEach(s => drawShape(s, gs));
      const preview: { glow: string; bulbs: Record<string, SVGElement[]>; beams: Record<string, SVGElement[]> } = { glow, bulbs: {}, beams: {} };
      const gf = el("g", {}, target);
      here.fixtures.forEach(f => drawFixture(f, gf, preview));
      const fast = fastPainter(target as SVGSVGElement, preview);
      return {
        bulbs: preview.bulbs,        // {light id: [circle per bulb, in bulb order]}, for painting
        pixelCount,
        redraw: () => fast.redraw(),   // the picture was zoomed or panned: the fast painter paints its last frame again
        /** fast: a frame of a playing show, many a second. Painted on canvases instead (see fastPainter): recolouring
         *  hundreds of SVG bulbs and thousands of cone slices made the browser repaint the whole picture every frame. */
        update(frame: Record<string, string> | null, fastFrame = false) {
          if (fastFrame) { fast.show(frame); return; }
          fast.stop();
          // Only touch the bulbs and beams whose colour changed. A beam's colour goes on each of its shapes, not on its
          // group: a colour the shapes inherit made Chrome's style work slower with every new colour (a fading show
          // has thousands), so playback got choppier and choppier until the browser tidied up, over and over.
          const set = (e: SVGElement, name: string, v: string) => { const key = name === "fill" ? "lcFill" : "lcOp";
            if (e.dataset[key] === v) return;
            e.dataset[key] = v;
            if (name === "fill" && e.tagName === "g") for (const s of e.children) s.setAttribute("fill", v);
            else e.setAttribute(name, v);
          };
          for (const f of layout.fixtures) {
            const circles = preview.bulbs[f.id], hex = frame?.[f.id];
            if (!circles) continue;
            const n = hex ? hex.length / 6 : 0, shown = circles.length;
            for (let k = 0; k < shown; k++) {
              const src = shown === n || shown < 2 ? k : Math.round(k * (n - 1) / (shown - 1));
              const c = hex && src < n ? hex.substr(src * 6, 6) : "000000";
              const dark = parseInt(c.slice(0, 2), 16) + parseInt(c.slice(2, 4), 16) + parseInt(c.slice(4, 6), 16) < 24;
              set(circles[k], "fill", dark ? "#1b1f2b" : "#" + c);
              const beam = preview.beams[f.id]?.[k];
              if (beam) { set(beam, "opacity", dark ? "0" : "1"); if (!dark) set(beam, "fill", "#" + c); }
            }
          }
        },
      };
    },
  };

  /** The light new strings and trees belong to: kept when the list reloads, else the one most of the house uses. */
  function fillDevicePicker() {
    const sel = $<HTMLSelectElement>("#lt-device"), prev = sel.value;
    sel.innerHTML = devices.length
      ? devices.map(d => `<option value="${d.id}">${esc(d.name)} (${kindName(d)})</option>`).join("")
      : `<option value="">No lights yet – add some on the Lights screen</option>`;
    const main = controllers()[0];
    if (sel.dataset.picked && devices.some(d => d.id === prev)) sel.value = prev; else if (main) sel.value = main;
  }
  $<HTMLSelectElement>("#lt-device").addEventListener("change", e => { (e.target as HTMLElement).dataset.picked = "1"; });

  window.onDevicesLoaded = () => {
    fillDevicePicker();
    if (migrateSections()) scheduleSave();
    if (isLayoutVisible()) { render(); refresh(); }
  };

  let rafPending = false;
  window.onLightState = () => {
    if (rafPending || !isLayoutVisible() || drag) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      render();
    });
  };

  // ------------------------------------------------------------ the House API for the screen's other parts
  House = {
    layout: () => layout,
    item: findItem, isFixture, traced, runColor, deviceById,
    selected: () => selected,
    multi: () => multi.slice(), toggleMulti, setMulti, editMulti,
    select, tool: () => tool, setTool, startTrace,
    draft: () => draft && draft.points ? { type: draft.type, points: draft.points.length, id: draft.id } : draft ? { type: draft.type, points: 0 } : null,
    finishDraft, cancelDraft, popPoint: undo,
    afterTrace: null,
    serialize, pushUndo, beginEdit, edited, commit,
    undo, redo, canUndo: () => undoStack.length > 0, canRedo: () => redoStack.length > 0,
    deleteSelected, duplicate, lightSides, splitRun, numberCorners, order, nudge,
    saveNow: save,
    render, fit: fitView, focus: focusItem, is3D, set3D, setFade, removePhoto, setPhoto, pickPhoto: () => $("#lt-bg-file").click(),
    pixelCount, perLight, treeWire, runLengths, runsOn, sectionEnd, controllerTotal, rangeProblems, controllers, nextFree, defaultCount, lightLook,
    mode: "tidy", step: 1,
    refresh, onRefresh: fn => { refreshers.push(fn); },
  };

  api("GET", "/api/layout").then(l => {
    layout = whole(l);
    loaded = true;
    if (migrateSections()) scheduleSave();
    fillDevicePicker();
    renderViews();
    syncPhotoButton();
    if (savedView) applyView(false); else { const b = contentBounds(); if (b) view = boxAround(b, 0.03); applyView(false); }
    $("#lt-hint").textContent = HINTS.select;
    if (localStorage.getItem("lc-layout-3d") === "1") set3D(true);
    document.dispatchEvent(new CustomEvent("lc-house-loaded"));
    // the screens that draw the house wait for it; now open the one the address asks for (…/#house, …/#shows)
    const v = viewFromHash();
    showView(v);
    if (v !== "layout") render();
  }).catch(e => { toast("Could not load layout: " + e.message, true); showView(viewFromHash()); });

  document.addEventListener("lc-view-picked", () => {
    selected = null; draft = null;
    setTool("select");
    renderViews();
    if (!restoreViewFor(currentView(layout))) fitView();
    render();
    refresh();
  });
  document.addEventListener("lc-house-changed", () => { renderViews(); syncPhotoButton(); });

  // ------------------------------------------------------------ House actions for Ctrl+K
  const toHouse = () => { if (!isLayoutVisible()) showView("layout"); };
  const useTool = (t: string) => () => { toHouse(); setTool(t); };
  addCommands([
    { id: "house-select", group: "Sets", label: "Select and move things", hint: "V", keywords: "tool pointer", run: useTool("select") },
    { id: "house-string", group: "Sets", label: "Add a light string (trace it on the photo)", hint: "S", keywords: "tool roofline lights trace place new", run: useTool("string") },
    { id: "house-tree", group: "Sets", label: "Add a light tree", hint: "E", keywords: "tool place new", run: useTool("tree") },
    { id: "house-single", group: "Sets", label: "Add a single light", hint: "P", keywords: "tool place new floodlight spotlight flood spot bulb", run: useTool("single") },
    { id: "house-house", group: "Sets", label: "Draw a house outline", hint: "H", keywords: "tool shape", run: useTool("house") },
    { id: "house-line", group: "Sets", label: "Draw a line or roof", hint: "L", keywords: "tool shape", run: useTool("line") },
    { id: "house-rect", group: "Sets", label: "Draw a rectangle (window, door, garage)", hint: "R", keywords: "tool shape", run: useTool("rect") },
    { id: "house-text", group: "Sets", label: "Add a label", hint: "T", keywords: "tool text", run: useTool("text") },
    { id: "house-photo", group: "Sets", label: "Change the house photo", keywords: "picture background image upload trace", run: () => { toHouse(); $("#lt-bg-file").click(); } },
    { id: "house-photo-toggle", group: "Sets", label: "Show or hide the house photo", keywords: "picture background", when: () => !!shown().background, run: () => { toHouse(); setPhoto(layout.bgOn === false); } },
    { id: "house-3d", group: "Sets", label: "Switch the house between 2D and 3D", keywords: "view three", run: () => { toHouse(); set3D(!is3D()); } },
    { id: "house-fit", group: "Sets", label: "Fit everything in view", hint: "F", keywords: "zoom", when: () => !is3D(), run: () => { toHouse(); fitView(); } },
    { id: "house-undo", group: "Sets", label: "Undo the last change to the house", hint: "Ctrl Z", run: () => { toHouse(); undo(); } },
    { id: "house-redo", group: "Sets", label: "Redo", hint: "Ctrl Y", keywords: "house", run: () => { toHouse(); redo(); } },
  ]);
})();

export {};
