/* Automation lanes and the list of timeline tracks. */
import { LayoutPreview } from "../layout";
import { devices, toast } from "../app";
import { AUTO_KINDS, autoShape } from "./automation";
import type { AutomationKindInfo } from "./automation";
import { S } from "./state";
import { snap } from "./editing";
import { FOLDER } from "./core";
import { FRONT } from "../views";
import type { Clip, AutomationClip, AutomationKind, AutomationPoint, Show } from "../types";

// ---- automation clips (FL Studio style): a drawn curve that steers brightness, color, speed... over time.
// Every track has one automation lane: "auto:all" (Whole display), "auto:group:<id>" or "auto:light:<id>".
// Each clip on a lane says what it controls in clip.kind (master = brightness, hue, sat, speed), so one lane
// can hold any mix of them. Points are [{t: 0..1 of the clip, v: 0..1, k: bend}].

/** A row on the timeline: the Whole display, a group, a light, the House lights folder, or an automation lane. */
export interface Track {
  id: string;
  name: string;
  sub: string;
  group?: boolean;
  light?: boolean;
  part?: boolean;          // a part of a light (a tree's pole): its own track, listed under that light
  folder?: boolean;
  auto?: boolean;
  divider?: boolean;       // a slim heading row ("GROUPS", "SINGLE LIGHTS"): holds no clips
  open?: boolean;          // folder / automation lanes unfolded
  kids?: number;           // lights in the folder, or automation lanes under this track
  parent?: string;         // automation lanes: the track they sit under
  scopeName?: string;      // automation lanes: whose lane it is
}

export const LEGACY_AUTO = new Set<string>(["master", "hue", "sat", "speed"]);   // old one-lane-per-setting whole-show lanes
/** The lane's scope ("all", "group:<id>", "light:<id>") for an automation track id, else null. */
export function autoTarget(track: string | undefined | null) { return typeof track === "string" && track.startsWith("auto:") ? track.slice(5) : null; }
export function isAuto(c: Clip | null | undefined): c is AutomationClip { return !!autoTarget(c?.track); }
export function autoKind(c: Clip | null | undefined): AutomationKind {
  const k = (c as AutomationClip | undefined)?.kind;
  return k && AUTO_KINDS[k] ? k : "master";
}
export function kindInfo(c: Clip | null | undefined): AutomationKindInfo { return AUTO_KINDS[autoKind(c)]; }

interface LaneInfo { name: string; short: string; sub: string; color: string }
/** The lane for a scope: whose lane it is (null if that group / light is gone). */
export function autoInfo(scope: string | null): LaneInfo | null {
  if (!scope) return null;
  if (scope === "all") return { name: "Whole display", short: "the whole show", sub: "Automation · the whole show", color: "#b48cff" };
  const i = scope.indexOf(":"), kind = scope.slice(0, i), id = scope.slice(i + 1);
  const g = kind === "group" ? S.groups.find(x => x.id === id) : undefined;
  const f = kind === "light" ? LayoutPreview.fixtures().find(x => x.id === id) : undefined;
  const name = g ? "◆ " + g.name : f?.name;
  if (!name) return null;
  return { name, short: name, sub: `Automation · only this ${g ? "group" : "light"}`, color: "#b48cff" };
}
export function allAutoTargets() { return ["all", ...S.groups.map(g => "group:" + g.id), ...LayoutPreview.fixtures().map(f => "light:" + f.id)]; }
export function autoTracks(): Track[] {
  if (!S.show) return [];
  const on = new Set(S.show.autoLanes || []);
  for (const c of S.show.clips) { const t = autoTarget(c.track); if (t) on.add(t); }
  const out: Track[] = [];
  for (const t of allAutoTargets()) {
    const info = on.has(t) && autoInfo(t);
    if (info) out.push({ id: "auto:" + t, name: "⟿ Automation", scopeName: info.name,
                         sub: `Brightness · color · speed for ${info.short}`, auto: true, parent: autoParent(t) });
  }
  return out;
}
/** Older shows: whole-show lanes per setting become clips on the Whole display lane; group / light lanes were brightness. */
export function migrateAutomation(sh: Show) {
  for (const c of sh.clips || []) {
    const t = autoTarget(c.track);
    if (!t) continue;
    const a = c as AutomationClip;
    if (LEGACY_AUTO.has(t)) { a.track = "auto:all"; a.kind = t as AutomationKind; }
    else if (!a.kind) a.kind = "master";
  }
  if (sh.autoLanes) sh.autoLanes = [...new Set(sh.autoLanes.map(t => (LEGACY_AUTO.has(t) ? "all" : t)))];
}
// Automation lanes sit under the track they steer (whole-show ones under Whole display), folded away until
// you open them with the ▸ on that track. Which tracks are open is remembered in this browser.
export function autoParent(target: string) { return target === "all" ? "all" : target.slice(target.indexOf(":") + 1); }
export const autoOpen = new Set<string>((() => { try { return JSON.parse(localStorage.getItem("lc-auto-open") || "[]"); } catch { return []; } })());
export function setAutoOpen(trackId: string, on = !autoOpen.has(trackId)) {
  on ? autoOpen.add(trackId) : autoOpen.delete(trackId);
  localStorage.setItem("lc-auto-open", JSON.stringify([...autoOpen]));
}
/** The clip's points, sorted by time (a flat line at 100% if it has none). */
export function autoPoints(c: AutomationClip): AutomationPoint[] { return (c.points ||= [{ t: 0, v: 1 }, { t: 1, v: 1 }]).sort((a, b) => a.t - b.t); }
/** The curve as SVG in a 100x100 box (stretched to the clip). */
export function autoSvg(pts: AutomationPoint[]) {
  if (!pts.length) return "";
  const P = (t: number, v: number) => `${(t * 100).toFixed(2)} ${((1 - v) * 100).toFixed(2)}`;
  let d = "M" + P(0, pts[0].v) + "L" + P(pts[0].t, pts[0].v);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], N = a.k ? 24 : 1;
    for (let j = 1; j <= N; j++) { const x = j / N; d += "L" + P(a.t + (b.t - a.t) * x, a.v + (b.v - a.v) * autoShape(x, a.k || 0)); }
  }
  d += "L" + P(1, pts[pts.length - 1].v);
  return `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path class="af" d="${d}L100 100L0 100Z"/><path class="al" d="${d}"/></svg>`;
}
/** Draggable dots for the points, small diamonds to bend each sloped line, and a value label while dragging. */
export function autoHandles(clip: AutomationClip, labelI?: number | null) {
  const pts = autoPoints(clip), info = kindInfo(clip);
  let h = pts.map((p, i) => `<div class="ap" data-i="${i}" style="left:${p.t * 100}%;top:${(1 - p.v) * 100}%" title="${info.show(p.v)}"></div>`).join("");
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(b.v - a.v) < 0.02 || b.t - a.t < 0.01) continue;
    const my = a.v + (b.v - a.v) * autoShape(0.5, a.k || 0);
    h += `<div class="at" data-i="${i}" style="left:${(a.t + b.t) * 50}%;top:${(1 - my) * 100}%" title="Drag to bend · double-click to straighten"></div>`;
  }
  if (labelI != null && pts[labelI]) h += `<div class="av" style="left:${pts[labelI].t * 100}%;top:${(1 - pts[labelI].v) * 100}%">${info.show(pts[labelI].v)}</div>`;
  return h;
}
type PointerLike = Pick<MouseEvent, "clientX" | "clientY" | "altKey" | "shiftKey">;
/** Pointer position inside a curve box -> a point (time snaps like clips do; Alt = free). */
export function autoFrac(clip: AutomationClip, rect: DOMRect, ev: PointerLike) {
  const abs = snap(clip.start + (ev.clientX - rect.left) / rect.width * clip.dur, ev, clip.id, rect.width / clip.dur);
  return { t: +Math.max(0, Math.min(1, (abs - clip.start) / clip.dur)).toFixed(4),
           v: +Math.max(0, Math.min(1, 1 - (ev.clientY - rect.top) / rect.height)).toFixed(3) };
}
export function autoMovePoint(clip: AutomationClip, i: number, ev: PointerLike, rect: DOMRect) {
  const pts = autoPoints(clip), p = pts[i], f = autoFrac(clip, rect, ev);
  if (!p) return;
  if (!ev.shiftKey) p.t = Math.max(i ? pts[i - 1].t : 0, Math.min(i < pts.length - 1 ? pts[i + 1].t : 1, f.t));
  p.v = f.v;
}
export function autoBend(clip: AutomationClip, i: number, ev: PointerLike, rect: DOMRect) {
  const pts = autoPoints(clip), a = pts[i], b = pts[i + 1];
  if (!b || Math.abs(b.v - a.v) < 0.02) return;
  const vm = 1 - (ev.clientY - rect.top) / rect.height;
  const y = Math.max(0.01, Math.min(0.99, (vm - a.v) / (b.v - a.v)));   // where the middle of the line should sit
  a.k = +Math.max(-1, Math.min(1, Math.log2(Math.log(y) / Math.log(0.5)) / 3)).toFixed(3);
  if (Math.abs(a.k) < 0.02) delete a.k;
}
export function autoAddPoint(clip: AutomationClip, ev: PointerLike, rect: DOMRect) {
  const f = autoFrac(clip, rect, ev), pts = autoPoints(clip);
  const p: AutomationPoint = { t: f.t, v: f.v };
  const seg = pts.findIndex((q, i) => i < pts.length - 1 && q.t <= p.t && pts[i + 1].t >= p.t);
  if (seg >= 0 && pts[seg].k) p.k = pts[seg].k;   // keep the bend on both halves
  pts.push(p);
  autoPoints(clip);
  return clip.points.indexOf(p);
}
/** Beat times between a and b: the song's detected beats, else your M markers, else the BPM grid. */
export function beatsIn(a: number, b: number, every: number | "bar") {
  let list = S.analysis?.beats?.length ? S.analysis.beats : S.show?.markers?.length ? S.show.markers : null;
  let n = every === "bar" ? 4 : every;
  if (every === "bar" && S.analysis?.downbeats?.length) { list = S.analysis.downbeats; n = 1; }
  if (!list) { list = []; const per = 60 / (S.analysis?.bpm || 120); for (let t = a; t < b - 1e-6; t += per) list.push(t); }
  else list = list.filter(t => t >= a - 1e-3 && t < b - 1e-3);
  return list.filter((_, i) => i % n === 0);
}
/** The Shapes buttons: rebuild the points (using the clip's current low / high values when it has a range). */
export function autoShapePreset(clip: AutomationClip, shape: string) {
  const pts = autoPoints(clip);
  let lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v));
  if (hi - lo < 0.05) [lo, hi] = autoKind(clip) === "speed" ? [0.5, 1] : [0, 1];
  const P = (t: number, v: number, k?: number): AutomationPoint => (k ? { t: +t.toFixed(4), v: +v.toFixed(3), k } : { t: +t.toFixed(4), v: +v.toFixed(3) });
  const F = (t: number) => (t - clip.start) / clip.dur;
  let out: AutomationPoint[];
  if (shape === "up") out = [P(0, lo), P(1, hi)];
  else if (shape === "down") out = [P(0, hi), P(1, lo)];
  else if (shape === "swell") out = [P(0, lo, -0.35), P(0.5, hi, 0.35), P(1, lo)];
  else if (shape === "dip") out = [P(0, hi, -0.35), P(0.5, lo, 0.35), P(1, hi)];
  else if (shape === "flat") out = [P(0, hi), P(1, hi)];
  else if (shape === "invert") out = pts.map(p => ({ ...p, v: +(lo + hi - p.v).toFixed(3) }));
  else if (shape === "reverse") out = pts.map((p, i) => P(1 - p.t, p.v, -(pts[i - 1]?.k || 0) || 0)).reverse();
  else {   // beat-synced: pulse / build on the beats inside the clip
    const every = shape === "beat2" ? 2 : shape === "bar" ? "bar" : 1;
    const beats = beatsIn(clip.start, clip.start + clip.dur, every);
    if (!beats.length) { toast("No beats inside this clip", true); return false; }
    const o: AutomationPoint[] = [];
    if (F(beats[0]) > 0.001) o.push(P(0, lo));
    beats.forEach((b, i) => {
      const next = beats[i + 1] ?? clip.start + clip.dur, f0 = Math.max(0, F(b)), f1 = Math.min(1, F(b + (next - b) * 0.85));
      if (shape === "build") o.push(P(f0, lo, 0.4), P(Math.min(1, F(next) - 0.0005), hi));
      else o.push(P(f0, hi, -0.6), P(f1, lo));
    });
    if (o[o.length - 1].t < 1) o.push(P(1, o[o.length - 1].v));
    out = o;
  }
  clip.points = out;
  return true;
}

export const roomOf = (deviceId?: string) => devices.find(d => d.id === deviceId)?.room || "Other";
/** The placed lights the open show takes over, as the server works it out (show.py show_lights): the lights in its
 *  ticked rooms, else those in its sets (the front unless said otherwise); and any light it has an effect on directly. */
export function coveredLights(): Set<string> {
  const fx = LayoutPreview.fixtures() as (ReturnType<typeof LayoutPreview.fixtures>[number] & { view?: string })[];
  const sh = S.show;
  if (!sh) return new Set(fx.map(f => f.id));
  const tracks = new Set((sh.clips || []).map(c => String(c.track || "").split(":")[0]));
  for (const g of S.groups) if (tracks.has(g.id)) g.members.forEach(m => tracks.add(m));
  let mine: string[];
  if (sh.rooms?.length) mine = fx.filter(f => sh.rooms!.includes(roomOf(f.deviceId))).map(f => f.id);
  else {
    const views = new Set(sh.views?.length ? sh.views : [FRONT]);
    for (const f of fx) if (tracks.has(f.id)) views.add(f.view || FRONT);
    mine = fx.filter(f => views.has(f.view || FRONT)).map(f => f.id);
  }
  return new Set([...mine, ...fx.filter(f => tracks.has(f.id)).map(f => f.id)]);
}
export function fixtureName(id: string) { return LayoutPreview.fixtures().find(f => f.id === id)?.name || "?"; }
/** The tracks effects can play on: the Whole display, each group, each light (whether or not the lights are folded). */
export function baseTracks(): Track[] {
  const mine = coveredLights();      // (lights in rooms the show doesn't play in get no row)
  const used = new Set((S.show?.clips || []).map(c => String(c.track || "").split(":")[0]));
  return [{ id: "all", name: "Whole display", sub: "Every light at once" },
    ...S.groups.filter(g => used.has(g.id) || g.members.some(m => mine.has(m))).map(g => ({ id: g.id, name: g.name, group: true,
      sub: g.members.map(fixtureName).join(", ") })),
    ...LayoutPreview.fixtures().filter(f => mine.has(f.id)).flatMap(f => {
      const dev = devices.find(d => d.id === f.deviceId);
      const own: Track = { id: f.id, name: f.name, light: true, sub: dev ? `${dev.kind === "wled" ? "WLED" : "Govee"} · ${f.type === "tree" ? `${f.count} LEDs` : `${f.count} lights${+(f.perLight ?? 1) > 1 ? ` × ${f.perLight} bulbs` : ""}`}` : "Not linked to a light" };
      return [own, ...lightParts(f)];
    })];
}

/** Parts of a light with their own track (show.py Geometry.parts): a tree hung in runs that ends up a centre pole. */
export function lightParts(f: { id: string; name: string; type?: string; runs?: number; pole?: number }): Track[] {
  if (f.type !== "tree" || !(+(f.runs ?? 0) >= 2) || !(+(f.pole ?? 0) > 0)) return [];
  return [{ id: `${f.id}:cone`, name: `${f.name} · tree only`, light: true, part: true, sub: "Its runs, without the pole" },
          { id: `${f.id}:pole`, name: `${f.name} · pole only`, light: true, part: true, sub: `The ${f.pole} bulbs up the centre pole` }];
}
export const DIV_GROUPS = "div:groups", DIV_LIGHTS = "div:lights";
/** Every row on the timeline, top to bottom (folded automation lanes left out). The groups and the single lights each
 *  start under a slim heading row; with more than one light, that heading folds the lights into one row of strips. */
export function tracks(): Track[] {
  const base = baseTracks();
  const autos = autoTracks(), out: Track[] = [], nLights = base.filter(t => t.light && !t.part).length;
  for (const t of base) {
    if (t.group && !out.some(x => x.id === DIV_GROUPS)) out.push({ id: DIV_GROUPS, name: "Groups", sub: "", divider: true });
    if (t.light && !out.some(x => x.id === DIV_LIGHTS))
      out.push({ id: DIV_LIGHTS, name: "Single lights", sub: "", divider: true, open: nLights < 2 || S.folderOpen, kids: nLights });
    if (t.light && nLights > 1 && !S.folderOpen) {
      if (!out.some(x => x.folder)) out.push({ id: FOLDER, name: `All ${nLights} lights`, folder: true, open: false, kids: nLights,
        sub: "Folded · click to show each light" });
      continue;
    }
    const kids = autos.filter(a => a.parent === t.id);
    if (!kids.length) { out.push(t); continue; }
    const open = autoOpen.has(t.id);
    out.push({ ...t, kids: kids.length, open });
    if (open) out.push(...kids);
  }
  return out;
}
