/* Small dependency-free 3D renderer for the light layout.
   World axes: X = layout x, Y = up (900 - layout y), Z = towards the street (house front is Z = 0).
   Closed shapes with a depth become solid blocks (a house outline becomes a gabled house),
   light strings sit on the house front (or at their own distance), trees become cones. */
/** A 3D point or direction [x, y, z] (a screen point is [x, y, depth]). */
type Vec = number[];
/** A drawn shape on the layout (house outline, roof line, rectangle, label). */
export interface LayoutShape {
  type?: string; points: number[][]; closed?: boolean; depth?: number | string; z?: number | string;
  roof?: string; roofHeight?: number | string; roofColor?: string; fill?: string; stroke?: string; width?: number;
  text?: string; size?: number; color?: string; [k: string]: unknown;
}
export interface LayoutData { shapes: LayoutShape[]; fixtures: Fixture[]; [k: string]: unknown }
/** Something to draw, sorted far to near: a face, line, bulb, tree star or label. */
interface Prim {
  k: "face" | "line" | "bulb" | "star" | "text"; pp: Vec[]; z: number; wc?: Vec[];
  fill?: Vec; shade?: number; stroke?: string | null; lw?: number; alpha?: number; n?: Vec; v0?: Vec;
  color?: string | null; r?: number; size?: number; text?: string;
}
type PointerLike = { clientX: number; clientY: number };

const LAYOUT_H = 900, FOV = (48 * Math.PI) / 180, NEAR = 20;
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec): Vec => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const hexRgb = (h: string | undefined): Vec => { h = (h || "#000000").replace("#", ""); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) || 0); };
const LIGHT = norm([-0.45, 0.75, 0.55]);

/** Default 3D depth of a shape: house outlines (5+ points) become solid, other shapes stay flat. */
const shapeDepth = (s: LayoutShape) => (s.depth != null ? +s.depth : (s.closed && s.points.length >= 5 ? 400 : 0));
const itemZ = (it: { z?: unknown; type?: string }) => (it.z != null ? +it.z : (it.type === "tree" ? 300 : 0));

export class View3D {
  static shapeDepth = shapeDepth;
  static itemZ = itemZ;
  c: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  positions: (f: Fixture, n: number) => number[][];
  layout: LayoutData;
  colorAt: (f: Fixture, i: number) => string | null;
  yaw: number; pitch: number; dist: number; target: Vec;
  hasCamera: boolean; queued: boolean;
  solids: Prim[];
  placing: "string" | "tree" | null;
  draft: { points: number[][]; cursor?: number[] | null } | null;
  onPlaceClick: ((e: PointerEvent) => void) | null;
  onPlaceHover: ((e: PointerEvent) => void) | null;
  onPlaceFinish: (() => void) | null;
  w = 0; h = 0;   // canvas size in CSS pixels at the last draw

  /** positions(fixture, n) -> [[x, y, depth, zOffset], ...] in LED order (from layout.js). */
  constructor(canvas: HTMLCanvasElement, positions: (f: Fixture, n: number) => number[][]) {
    this.c = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.positions = positions;
    this.layout = { shapes: [], fixtures: [] };
    this.colorAt = () => null;
    this.yaw = -0.5; this.pitch = 0.2; this.dist = 2000; this.target = [800, 250, -150];
    this.hasCamera = false;
    this.queued = false;
    this.solids = [];
    this.placing = null;      // "string" | "tree" while a light is being placed in 3D
    this.draft = null;        // { points: [[x, y, z], ...], cursor } in layout coordinates
    this.onPlaceClick = null; // (event) => void, a click (not a drag) while placing
    this.onPlaceHover = null;
    this.onPlaceFinish = null;
    this.bindInput();
    new ResizeObserver(() => this.request()).observe(canvas);
  }

  setLayout(layout: LayoutData) {
    const wasEmpty = !this.layout.shapes.length && !this.layout.fixtures.length;
    this.layout = layout;
    if (wasEmpty && (layout.shapes.length || layout.fixtures.length)) this.hasCamera = false;  // frame the first real scene
  }

  setColors(fn: (f: Fixture, i: number) => string | null) { this.colorAt = fn; }

  request() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.render(); });
  }

  // ---------------------------------------------------------- scene extents
  groundY() {
    let maxY = 0;
    for (const s of this.layout.shapes) if (s.closed) for (const p of s.points) maxY = Math.max(maxY, p[1]);
    for (const f of this.layout.fixtures) for (const p of f.points || []) maxY = Math.max(maxY, p[1]);
    return LAYOUT_H - (maxY || LAYOUT_H);
  }

  bounds() {
    const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
    const add = (x: number, y: number, z: number) => {
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y);
      b.y1 = Math.max(b.y1, y); b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z);
    };
    for (const s of this.layout.shapes) {
      const z = itemZ(s), d = s.closed ? shapeDepth(s) : 0;
      for (const p of s.points) { add(p[0], LAYOUT_H - p[1], z); add(p[0], LAYOUT_H - p[1], z - d); }
      if (s.closed && s.roof && d > 0) add(s.points[0][0], LAYOUT_H - Math.min(...s.points.map(p => p[1])) + (+(s.roofHeight ?? 0) || 0), z - d / 2);
    }
    for (const f of this.layout.fixtures) {
      const z = itemZ(f);
      const fp = f.points || [];
      for (const p of fp) add(p[0], LAYOUT_H - p[1], z + (p[2] || 0));
      if (f.type === "tree") {
        const r = Math.abs(fp[1][0] - fp[0][0]) / 2;
        add((fp[0][0] + fp[1][0]) / 2, this.groundY(), z + r);
        add((fp[0][0] + fp[1][0]) / 2, this.groundY(), z - r);
      }
    }
    if (b.x0 === Infinity) return { x0: 300, x1: 1300, y0: 0, y1: 600, z0: -400, z1: 0 };
    b.y0 = Math.min(b.y0, this.groundY());
    return b;
  }

  resetCamera(redraw = true) {
    const b = this.bounds();
    this.target = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2];
    const aspect = Math.max(0.4, (this.c.clientWidth || 4) / (this.c.clientHeight || 3));
    const hfov = 2 * Math.atan(Math.tan(FOV / 2) * aspect);
    const across = Math.max(Math.hypot(b.x1 - b.x0, b.z1 - b.z0), 400), tall = Math.max(b.y1 - b.y0, 200);
    this.dist = Math.max(across / 2 / Math.tan(hfov / 2), tall / 2 / Math.tan(FOV / 2)) * 1.2;
    this.yaw = -0.45; this.pitch = 0.22;
    this.hasCamera = true;
    if (redraw) this.request();
  }

  // ---------------------------------------------------------- input
  bindInput() {
    const c = this.c;
    let last: number[] | null = null, down: { x: number; y: number; button: number; moved: boolean } | null = null;
    c.addEventListener("contextmenu", e => e.preventDefault());
    c.addEventListener("pointerdown", e => {
      last = [e.clientX, e.clientY];
      down = { x: e.clientX, y: e.clientY, button: e.button, moved: false };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointerup", e => {
      const d = down;
      last = down = null;
      // while placing a light, a click without dragging drops a point; dragging still orbits
      if (this.placing && d && d.button === 0 && !d.moved && !e.shiftKey) this.onPlaceClick?.(e);
    });
    c.addEventListener("pointercancel", () => { last = down = null; });
    c.addEventListener("pointermove", e => {
      if (!last) { if (this.placing) this.onPlaceHover?.(e); return; }
      if (down && !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) return;
      if (down) down.moved = true;
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      last = [e.clientX, e.clientY];
      if (e.shiftKey || e.buttons === 2 || e.buttons === 4) {
        const { r, u } = this.basis();
        const k = this.dist / this.focal();
        this.target = this.target.map((v, i) => v - r[i] * dx * k + u[i] * dy * k);
      } else {
        this.yaw -= dx * 0.008;
        this.pitch = Math.max(0.02, Math.min(1.45, this.pitch + dy * 0.006));
      }
      this.request();
    });
    c.addEventListener("wheel", e => {
      e.preventDefault();
      this.dist = Math.max(200, Math.min(20000, this.dist * Math.exp(e.deltaY * 0.0012)));
      this.request();
    }, { passive: false });
    c.addEventListener("dblclick", () => (this.placing ? this.onPlaceFinish?.() : this.resetCamera()));
  }

  /** Where a screen point lands in the scene, in layout coordinates.
      mode "surface": the nearest house wall or roof under the cursor, else the upright plane at planeZ.
      mode "ground": the ground. Returns { p: [x, y, z], n: surface normal } or null. */
  pick(ev: PointerEvent | PointerLike, mode = "surface", planeZ = 0): { p: Vec; n: Vec } | null {
    if (!this.w) return null;
    const rect = this.c.getBoundingClientRect();
    const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
    const cam = this.camPos(), { f, r, u } = this.basis(), F = this.focal();
    const d = [0, 1, 2].map(i => f[i] * F + r[i] * (sx - this.w / 2) - u[i] * (sy - this.h / 2));
    const at = (t: number): Vec => [cam[0] + d[0] * t, cam[1] + d[1] * t, cam[2] + d[2] * t];
    const gy = this.groundY();
    const out = (P: Vec, n: Vec) => ({ p: [P[0], LAYOUT_H - Math.max(gy, P[1]), P[2]], n });
    if (mode === "ground") {
      if (Math.abs(d[1]) < 1e-9) return null;
      const t = (gy - cam[1]) / d[1];
      return t > 0 ? out(at(t), [0, 1, 0]) : null;
    }
    let best: { t: number; n: Vec } | null = null;
    for (const sf of this.solids) {
      if (!sf.n || !sf.v0) continue;
      const den = dot(sf.n, d);
      if (Math.abs(den) < 1e-9 || !inPoly([sx, sy], sf.pp)) continue;
      const t = dot(sf.n, sub(sf.v0, cam)) / den;
      if (t > 0 && (!best || t < best.t)) best = { t, n: sf.n };
    }
    if (best) return out(at(best.t), best.n);
    if (Math.abs(d[2]) < 1e-9) return null;
    const t = (planeZ - cam[2]) / d[2];
    return t > 0 ? out(at(t), [0, 0, 1]) : null;
  }

  // ---------------------------------------------------------- camera
  camPos(): Vec {
    const cp = Math.cos(this.pitch);
    return [this.target[0] + this.dist * cp * Math.sin(this.yaw), this.target[1] + this.dist * Math.sin(this.pitch),
      this.target[2] + this.dist * cp * Math.cos(this.yaw)];
  }
  basis() {
    const f = norm(sub(this.target, this.camPos()));
    const r = norm(cross(f, [0, 1, 0]));
    return { f, r, u: cross(r, f) };
  }
  focal() { return (this.h / 2) / Math.tan(FOV / 2); }

  // ---------------------------------------------------------- drawing
  render() {
    const c = this.c, dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    this.w = w; this.h = h;
    if (!this.hasCamera) this.resetCamera(false);   // framed once the panel has its real size
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0b0d10";   // the same flat night as the 2D picture (--stage)
    ctx.fillRect(0, 0, w, h);

    const cam = this.camPos(), { f, r, u } = this.basis(), F = this.focal(), cx = w / 2, cy = h / 2;
    const proj = (P: Vec): Vec | null => {
      const d = sub(P, cam), z = dot(d, f);
      if (z < NEAR) return null;
      return [cx + (dot(d, r) * F) / z, cy - (dot(d, u) * F) / z, z];
    };
    const gy = this.groundY(), b = this.bounds();

    // ground grid
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(140,160,255,0.07)";
    const step = 100, gx0 = Math.floor((b.x0 - 1200) / step) * step, gx1 = b.x1 + 1200, gz0 = Math.floor((b.z0 - 1200) / step) * step, gz1 = b.z1 + 1500;
    ctx.beginPath();
    for (let x = gx0; x <= gx1; x += step) this.segment(ctx, proj([x, gy, gz0]), proj([x, gy, gz1]), [x, gy, gz0], [x, gy, gz1], proj);
    for (let z = gz0; z <= gz1; z += step) this.segment(ctx, proj([gx0, gy, z]), proj([gx1, gy, z]), [gx0, gy, z], [gx1, gy, z], proj);
    ctx.stroke();

    const prims: Prim[] = [], solids: Prim[] = [];
    const face = (pts: Vec[], fill: Vec, stroke: string | null, lw: number, alpha = 1, solidCenter: Vec | null = null, roofFill: Vec | null = null) => {
      pts = pts.filter((p, i) => { const q = pts[(i + pts.length - 1) % pts.length]; return p[0] !== q[0] || p[1] !== q[1] || p[2] !== q[2]; });
      if (pts.length < 3 && solidCenter) return;
      const maybe = pts.map(proj);
      if (maybe.some(p => !p)) return;
      const pp = maybe as Vec[];
      let n = [0, 0, 1];
      if (pts.length >= 3) n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
      const z = pp.reduce((s2, p) => s2 + p[2], 0) / pp.length;
      if (solidCenter) {
        const c = pts.reduce((a: Vec, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length], [0, 0, 0]);
        if (dot(n, sub(c, solidCenter)) < 0) n = n.map(v => -v);
        if (dot(n, sub(cam, c)) <= 0) return;                      // facing away: hidden
        const shade = 0.45 + 0.55 * Math.max(0, dot(n, LIGHT));
        if (roofFill && n[1] > 0.35) fill = roofFill;               // sloped, upward-facing faces are roof
        solids.push({ k: "face", pp, z, fill, shade, stroke, lw, alpha, n, v0: pts[0] });
        return;
      }
      const shade = 0.5 + 0.5 * Math.abs(dot(n, LIGHT));
      prims.push({ k: "face", pp, z, fill, shade, stroke, lw, alpha, wc: pts });
    };
    const line = (a: Vec, bb: Vec, stroke: string, lw: number) => {
      const pa = proj(a), pb = proj(bb);
      if (!pa || !pb) return;
      prims.push({ k: "line", pp: [pa, pb], z: (pa[2] + pb[2]) / 2, stroke, lw, wc: [a, bb] });
    };
    const W = (p: number[]): Vec => [p[0], LAYOUT_H - p[1]];

    /** A block of walls (the shape's bounding box, extruded by its depth) with a roof on top:
        "hip" slopes on all four sides, "gable" has a left-right ridge with upright ends. */
    const building = (s: LayoutShape, z: number, depth: number, fill: Vec, roofFill: Vec, stroke: string, lw: number) => {
      const xs = s.points.map(p => p[0]), ys = s.points.map(p => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), top = LAYOUT_H - Math.min(...ys), bot = LAYOUT_H - Math.max(...ys);
      const zf = z, zb = z - depth, zm = z - depth / 2, xm = (x0 + x1) / 2, w = x1 - x0;
      const rh = Math.max(0, +(s.roofHeight ?? 0) || 0), pk = top + rh;
      const bc = [xm, (top + bot) / 2, zm], rc = [xm, top + rh * 0.3, zm];
      const wall = (q: Vec[]) => face(q, fill, stroke, lw * 0.5, 1, bc);
      wall([[x0, bot, zf], [x1, bot, zf], [x1, top, zf], [x0, top, zf]]);
      wall([[x0, bot, zb], [x0, top, zb], [x1, top, zb], [x1, bot, zb]]);
      wall([[x0, bot, zb], [x0, bot, zf], [x0, top, zf], [x0, top, zb]]);
      wall([[x1, bot, zf], [x1, bot, zb], [x1, top, zb], [x1, top, zf]]);
      const R = (q: Vec[], col = roofFill) => face(q, col, stroke, lw * 0.5, 1, rc);
      if (!rh) return R([[x0, top, zf], [x1, top, zf], [x1, top, zb], [x0, top, zb]]);
      if (s.roof === "gable") {
        R([[x0, top, zf], [x1, top, zf], [x1, pk, zm], [x0, pk, zm]]);
        R([[x1, top, zb], [x0, top, zb], [x0, pk, zm], [x1, pk, zm]]);
        R([[x0, top, zb], [x0, top, zf], [x0, pk, zm]], fill);
        R([[x1, top, zf], [x1, top, zb], [x1, pk, zm]], fill);
      } else if (w >= depth) {      // hip, ridge runs left to right
        const i = depth / 2;
        R([[x0, top, zf], [x1, top, zf], [x1 - i, pk, zm], [x0 + i, pk, zm]]);
        R([[x1, top, zb], [x0, top, zb], [x0 + i, pk, zm], [x1 - i, pk, zm]]);
        R([[x0, top, zb], [x0, top, zf], [x0 + i, pk, zm]]);
        R([[x1, top, zf], [x1, top, zb], [x1 - i, pk, zm]]);
      } else {                      // hip, ridge runs front to back
        const i = w / 2;
        R([[x0, top, zf], [x1, top, zf], [xm, pk, zf - i]]);
        R([[x1, top, zb], [x0, top, zb], [xm, pk, zb + i]]);
        R([[x0, top, zb], [x0, top, zf], [xm, pk, zf - i], [xm, pk, zb + i]]);
        R([[x1, top, zf], [x1, top, zb], [xm, pk, zb + i], [xm, pk, zf - i]]);
      }
    };

    // shapes
    for (const s of this.layout.shapes) {
      const z = itemZ(s);
      if (s.type === "text") {
        const p = proj([s.points[0][0], LAYOUT_H - s.points[0][1], z + 2]);
        if (p) prims.push({ k: "text", pp: [p], z: p[2], text: s.text || "", size: s.size || 28, color: s.color || "#e9ebf2",
          wc: [[s.points[0][0], LAYOUT_H - s.points[0][1], z + 2]] });
        continue;
      }
      const pts = s.points.map(W), stroke = s.stroke || "#c9d2e6", lw = s.width || 3;
      const depth = s.closed ? shapeDepth(s) : 0;
      if (s.closed && depth > 0) {
        const fill = hexRgb(s.fill || "#1b2232"), roofFill = s.roofColor ? hexRgb(s.roofColor) : null;
        if (s.roof) { building(s, z, depth, fill, roofFill || hexRgb("#2b2c31"), stroke, lw); continue; }
        const front = pts.map(([x, y]) => [x, y, z]), back = pts.map(([x, y]) => [x, y, z - depth]);
        const sc = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length, z - depth / 2];
        face(front, fill, stroke, lw * 0.7, 1, sc, roofFill);
        face([...back].reverse(), fill, stroke, lw * 0.5, 1, sc, roofFill);
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          face([front[i], front[j], back[j], back[i]], fill, stroke, lw * 0.5, 1, sc, roofFill);
        }
      } else if (s.closed) {
        const zz = z + 1.5;
        if (s.fill) face(pts.map(([x, y]) => [x, y, zz]), hexRgb(s.fill), stroke, lw);
        else for (let i = 0; i < pts.length; i++) {
          const a = pts[i], bb = pts[(i + 1) % pts.length];
          line([a[0], a[1], zz], [bb[0], bb[1], zz], stroke, lw);
        }
      } else {
        for (let i = 1; i < pts.length; i++) line([pts[i - 1][0], pts[i - 1][1], z + 1], [pts[i][0], pts[i][1], z + 1], stroke, lw);
      }
    }

    // lights
    for (const fx of this.layout.fixtures) {
      const perLight = fx.type === "tree" ? 1 : Math.max(1, Math.min(10, Math.round(+(fx.perLight ?? 1) || 1)));
      const z = itemZ(fx), n = Math.max(1, +(fx.count ?? 1) || 1) * perLight, shown = Math.min(n, 500);
      const size = fx.size || (fx.type === "tree" ? 5 : 7);
      const fpts = fx.points || [];
      if (fx.type === "tree") {
        const [[x1, y1], [x2, y2]] = fpts;
        const l = Math.min(x1, x2), rr = Math.max(x1, x2), t = Math.min(y1, y2), bt = Math.max(y1, y2);
        const tcx = (l + rr) / 2, rad = (rr - l) / 2, baseY = LAYOUT_H - (bt - (bt - t) * 0.06), apex = [tcx, LAYOUT_H - t, z];
        const segs = 18;
        for (let i = 0; i < segs; i++) {
          const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
          face([apex, [tcx + Math.sin(a0) * rad, baseY, z + Math.cos(a0) * rad], [tcx + Math.sin(a1) * rad, baseY, z + Math.cos(a1) * rad]],
            [14, 70, 40], null, 0, 0.42);
        }
        const sp = proj([tcx, LAYOUT_H - t + 4, z]);
        if (sp) prims.push({ k: "star", pp: [sp], z: sp[2] - 1, size: Math.max(10, rad * 0.16), wc: [[tcx, LAYOUT_H - t + 4, z]] });
      } else {
        const pts = fpts.map(p => [p[0], LAYOUT_H - p[1], z + (p[2] || 0) + 3]);
        for (let i = 1; i < pts.length; i++) line(pts[i - 1], pts[i], "#3a4260", 2);
      }
      const pos = this.positions(fx, shown), drawn = pos.length;
      pos.forEach((p, k) => {
        const P = [p[0], LAYOUT_H - p[1], z + (p[3] || 0) + (fx.type === "tree" ? 0 : 4)];
        const pp = proj(P);
        if (!pp) return;
        const src = drawn === n || drawn < 2 ? k : Math.round((k * (n - 1)) / (drawn - 1));
        prims.push({ k: "bulb", pp: [pp], z: pp[2] - 0.5, color: this.colorAt(fx, src), r: Math.max(1.2, (size * F) / pp[2]), wc: [P] });
      });
    }

    // a point is hidden if the ray from the camera hits a visible wall before reaching it
    const hidden = (P: Vec, q: Vec) => {
      const d = sub(P, cam), len = Math.hypot(d[0], d[1], d[2]);
      for (const sf of solids) {
        if (!sf.n || !sf.v0) continue;
        const den = dot(sf.n, d);
        if (Math.abs(den) < 1e-9) continue;
        const t = dot(sf.n, sub(sf.v0, cam)) / den;
        if (t > 0 && t * len < len - 2 && inPoly(q, sf.pp)) return true;
      }
      return false;
    };
    solids.sort((a, b2) => b2.z - a.z);
    for (const p of solids) this.draw(ctx, p);
    const visible = prims.filter(p => {
      if (!p.wc || !solids.length) return true;
      const wc = p.wc;
      if (p.k === "face") { const c = wc.reduce((a: Vec, v) => a.map((x, i) => x + v[i] / wc.length), [0, 0, 0]); return !hidden(c, proj(c) || p.pp[0]); }
      return wc.some((P, i) => !hidden(P, p.pp[i]));
    });
    visible.sort((a, b2) => b2.z - a.z);
    for (const p of visible) this.draw(ctx, p);
    this.solids = solids;

    // the light string being placed, drawn on top of everything
    if (this.draft) {
      const toW = (p: number[]) => proj([p[0], LAYOUT_H - p[1], (p[2] || 0) + 4]);
      const placed = this.draft.points.map(toW), cur = this.draft.cursor && toW(this.draft.cursor);
      const path = [...placed, cur].filter((q): q is Vec => !!q);
      ctx.strokeStyle = ctx.fillStyle = "#e6f6ff";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      path.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
      ctx.stroke();
      ctx.setLineDash([]);
      for (const q of placed) if (q) { ctx.beginPath(); ctx.arc(q[0], q[1], 4, 0, Math.PI * 2); ctx.fill(); }
      if (cur) { ctx.beginPath(); ctx.arc(cur[0], cur[1], 6, 0, Math.PI * 2); ctx.stroke(); }
    }
  }

  segment(ctx: CanvasRenderingContext2D, a: Vec | null, b: Vec | null, ..._rest: unknown[]) {
    if (!a || !b) return;
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
  }

  draw(ctx: CanvasRenderingContext2D, p: Prim) {
    const F = this.focal();
    if (p.k === "face") {
      ctx.beginPath();
      p.pp.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
      ctx.closePath();
      const [rr, g, b] = (p.fill || [0, 0, 0]).map(v => Math.min(255, Math.round((v * 1.6 + 14) * (p.shade ?? 1))));
      ctx.fillStyle = `rgba(${rr},${g},${b},${p.alpha})`;
      ctx.fill();
      if (p.stroke) {
        ctx.strokeStyle = p.stroke;
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = Math.max(0.6, ((p.lw ?? 1) * F) / p.z * 0.6);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    } else if (p.k === "line") {
      ctx.beginPath();
      ctx.moveTo(p.pp[0][0], p.pp[0][1]);
      ctx.lineTo(p.pp[1][0], p.pp[1][1]);
      ctx.strokeStyle = p.stroke || "#fff";
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(0.6, ((p.lw ?? 1) * F) / p.z * 0.6);
      ctx.stroke();
    } else if (p.k === "bulb") {
      const [x, y] = p.pp[0], pr = p.r ?? 2;
      if (p.color) {
        ctx.globalCompositeOperation = "lighter";
        const g = ctx.createRadialGradient(x, y, 0, x, y, pr * 4);
        g.addColorStop(0, p.color); g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = g;
        ctx.fillRect(x - pr * 4, y - pr * 4, pr * 8, pr * 8);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = p.color;
      } else {
        ctx.fillStyle = "#262b3a";
      }
      ctx.beginPath();
      ctx.arc(x, y, pr, 0, Math.PI * 2);
      ctx.fill();
      if (!p.color) { ctx.strokeStyle = "#6a7396"; ctx.lineWidth = 1; ctx.stroke(); }   // unlit bulbs stay visible on dark walls
    } else if (p.k === "star") {
      const [x, y] = p.pp[0], s = ((p.size ?? 10) * F) / p.z;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 ? s * 0.45 : s, a = -Math.PI / 2 + (i * Math.PI) / 5;
        i ? ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad) : ctx.moveTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fillStyle = "#ffd84a";
      ctx.shadowColor = "#ffd84a"; ctx.shadowBlur = 12;
      ctx.fill();
      ctx.shadowBlur = 0;
    } else if (p.k === "text") {
      const [x, y] = p.pp[0];
      ctx.font = `${Math.max(8, ((p.size ?? 28) * F) / p.z)}px Segoe UI, system-ui, sans-serif`;
      ctx.fillStyle = p.color || "#e9ebf2";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(p.text || "", x, y);
    }
  }
}

function inPoly(q: Vec, poly: Vec[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > q[1]) !== (yj > q[1]) && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}


