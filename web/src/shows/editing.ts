/* Editing actions on clips (select, place, copy, split, nudge…) and snapping. */
import { ShowsUI } from "../showsui";
import { api, toast } from "../app";
import { S } from "./state";
import { MIN_DUR, canvas, changed, sideInsp, clipById, cur, duration, pushUndo, selectedClips, serialize } from "./core";
import { autoKind, autoPoints, autoTarget, isAuto, tracks } from "./lanes";
import { barAt, barBeat, barsOf, beatMode, nearestGridLine, renderClips } from "./timeline";
import { fromBeat, toBeat } from "./grid";
import { renderSide, shiftClips } from "./sidepanel";
import { fmt, uid } from "./format";
import { autoDefaultPoints, autoValue } from "./automation";
import type { AutomationClip, Clip, EffectClip, EffectParams } from "../types";

/** An effect clip's look: its effect, settings and layer options, without where it is. */
export type Look = Partial<Pick<EffectClip, "effect" | "params" | "blend" | "level" | "curve" | "dur" | "fadeIn" | "fadeOut">>;
const LAYER_KEYS = ["blend", "level", "curve"] as const;

// ------------------------------------------------------------ editing actions
/** how: "only" = just this clip, "toggle" = Ctrl+click, "add" = keep the rest selected too. */
export function select(id: string | null, how: "only" | "toggle" | "add" = "only") {
  if (how === "only") S.sel = new Set(id ? [id] : []);
  else if (how === "toggle" && id) S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
  else if (id) S.sel.add(id);
  S.selected = id && S.sel.has(id) ? id : [...S.sel].pop() ?? null;
  const one = S.sel.size === 1 ? clipById(S.selected) : undefined;
  if (isAuto(one)) { S.autoBrushId = S.selected; S.autoBrushKind = autoKind(one); }
  else if (one) { S.brushId = S.selected; S.brush = one.effect; }
  renderClips();
  renderSide();
  if (S.sel.size) sideInsp.open(); else sideInsp.close();   // on a phone the panel is a sheet: up with a pick, down without
}

/** What a click on empty space stamps: the brush clip as it is now, else a fresh clip of the chosen effect. */
export function brushTemplate(): Look | null {
  const c = S.brushId ? clipById(S.brushId) : undefined;
  if (c && !isAuto(c) && c.effect === S.brush)
    S.brushTpl = { effect: c.effect, params: structuredClone(c.params || {}), dur: c.dur, fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0,
                   blend: c.blend, level: c.level, curve: c.curve };
  return S.brushTpl && S.brushTpl.effect === S.brush ? S.brushTpl : null;
}

/** The effects a clip crossfades from: on its track and layer, ending where it starts (as the engine finds them). */
export function effectsBefore(c: EffectClip): EffectClip[] {
  return cur().clips.filter((o): o is EffectClip => o !== c && !isAuto(o) && o.track === c.track && (o.layer || 0) === (c.layer || 0) &&
    o.start < c.start && Math.abs(o.start + o.dur - c.start) <= 0.05);
}

/** Set a clip's crossfade. With an effect before it, a crossfade replaces the fades there (they would dip to black). */
export function setCrossfade(c: EffectClip, secs: number) {
  c.xfade = +Math.max(0, Math.min(c.dur, secs)).toFixed(3);
  if (!c.xfade) { delete c.xfade; return; }
  const before = effectsBefore(c);
  if (!before.length) return;
  c.fadeIn = 0;
  for (const o of before) o.fadeOut = 0;
}

export function placeClip(track: string, t: number): Clip {
  const sh = cur();
  if (autoTarget(track)) {   // a copy of the last automation clip clicked on this track, else a fresh ramp
    const src = S.autoBrushId ? clipById(S.autoBrushId) : undefined;
    const like = isAuto(src) && src.track === track ? src : null;
    const kind = like ? autoKind(like) : S.autoBrushKind;
    const c: AutomationClip = { id: uid(), track, kind, start: +t.toFixed(3), dur: like ? like.dur : Math.max(4, ShowsUI.get("clipLen") || 2),
                                points: like ? structuredClone(autoPoints(like)) : autoDefaultPoints(kind) };
    sh.clips.push(c);
    S.autoBrushId = c.id;
    return c;
  }
  const tpl = brushTemplate();
  const c: EffectClip = tpl?.effect ? { id: uid(), track, start: +t.toFixed(3), dur: tpl.dur ?? 2, effect: tpl.effect,
                                        params: structuredClone(tpl.params || {}), fadeIn: tpl.fadeIn, fadeOut: tpl.fadeOut }
                                    : newClip(track, t, ShowsUI.get("clipLen") || 2);
  if (tpl) for (const k of LAYER_KEYS) if (tpl[k] != null) (c as any)[k] = tpl[k];
  sh.clips.push(c);   // not selected, so the next click on another track stamps again
  S.brushId = c.id;
  return c;
}

/** Right-click / right-drag: delete the clip under the pointer (one undo step for the whole swipe). */
export function eraseAt(ev: MouseEvent) {
  const el = canvas.ownerDocument.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>(".sh-clip");   // the timeline may be popped out
  const c = el ? clipById(el.dataset.id) : undefined;
  if (!el || !c || !S.drag) return;
  if (!S.drag.removed++) pushUndo(S.drag.before);
  const sh = cur();
  sh.clips = sh.clips.filter(x => x !== c);
  S.sel.delete(c.id);
  if (S.selected === c.id) S.selected = [...S.sel].pop() ?? null;
  // Only take this one clip off the screen. Redrawing now would let the clips it shared a track with grow into
  // the space under the mouse and get swiped away too; the timeline redraws once the button is let go.
  el.remove();
}

export function selectMany(ids: Iterable<string>, add = false) {
  S.sel = new Set(add ? [...S.sel, ...ids] : ids);
  S.selected = S.selected && S.sel.has(S.selected) ? S.selected : [...S.sel].pop() ?? null;
  renderClips();
  renderSide();
}

export function newClip(track: string, start: number, dur: number, effect = S.brush): EffectClip {
  const e = S.effectById[effect];
  const params: EffectParams = {};
  for (const p of e?.params || []) params[p.key] = (Array.isArray(p.default) ? [...p.default] : p.default) as EffectParams[string];
  if (track === "all" && params.direction === "forward") params.direction = "left";
  return { id: uid(), track, start: +start.toFixed(2), dur: +Math.max(MIN_DUR, dur).toFixed(2), effect, params, fadeIn: 0, fadeOut: 0 };
}

export function deleteSelected() {
  if (!S.sel.size) return;
  pushUndo(serialize());
  const sh = cur();
  sh.clips = sh.clips.filter(c => !S.sel.has(c.id));
  S.sel = new Set(); S.selected = null;
  changed(true);
}

// ---- musical time: with the beat grid on, copying and moving count in the song's beats, so a clip that fills a
// bar still fills a bar wherever it lands (a real song's bars differ by a few hundredths of a second; counted in
// seconds, copies drift off the bar lines). Alt keeps plain seconds.
export function musical(ev?: { altKey?: boolean } | null) { return beatMode() && !!S.analysis && !ev?.altKey; }

/** A span of the song moved by db beats: its new start and length (seconds). */
export function shiftBeats(start: number, end: number, db: number) {
  const a = S.analysis!, s = fromBeat(a, toBeat(a, start) + db), e = fromBeat(a, toBeat(a, end) + db);
  return { start: +Math.max(0, s).toFixed(3), dur: +Math.max(MIN_DUR, e - Math.max(0, s)).toFixed(3) };
}

/** Copies of clips moved by dt seconds (and optionally to other tracks), added to the show and selected.
 *  In musical time the move is counted in beats from the earliest clip, so each copy keeps its place in the bar. */
export function addCopies(list: Clip[], dt: number, trackOf = (c: Clip) => c.track, ev?: { altKey?: boolean } | null): Clip[] {
  const first = Math.min(...list.map(c => c.start));
  const db = musical(ev) && dt ? toBeat(S.analysis!, first + dt) - toBeat(S.analysis!, first) : null;
  const copies = list.map(c => ({ ...structuredClone(c), id: uid(), track: trackOf(c),
    ...(db != null ? shiftBeats(c.start, c.start + c.dur, db) : { start: +Math.max(0, c.start + dt).toFixed(3) }) }));
  cur().clips.push(...copies);
  S.sel = new Set(copies.map(c => c.id));
  S.selected = copies[copies.length - 1]?.id ?? null;
  return copies;
}

/** Ctrl+D: the selection again, straight after itself. */
export function duplicateSelected() {
  const list = selectedClips();
  if (!list.length) return;
  pushUndo(serialize());
  const span = Math.max(...list.map(c => c.start + c.dur)) - Math.min(...list.map(c => c.start));
  addCopies(list, span);
  changed(true);
}

/** Effect + settings + layer options of one clip, to stamp onto others. */
export function applyLook(clips: Clip[], look: Look) {
  const list = clips.filter((c): c is EffectClip => !isAuto(c));
  if (!list.length || !look.effect) return;
  pushUndo(serialize());
  for (const c of list) {
    c.effect = look.effect;
    c.params = structuredClone(look.params || {});
    for (const k of LAYER_KEYS) { if (look[k] != null) (c as any)[k] = look[k]; else delete c[k]; }
  }
  changed(true);
}
export function copyLook() {
  const c = clipById(S.selected);
  if (!c || isAuto(c)) return toast("Select an effect clip to copy its look", true);
  S.lookClipboard = { effect: c.effect, params: structuredClone(c.params || {}), blend: c.blend, level: c.level, curve: c.curve };
  toast(`Copied the look of “${S.effectById[c.effect]?.name || c.effect}”`);
  renderSide();
}
export function pasteLook() {
  if (!S.lookClipboard) return toast("Copy a clip's look first (Ctrl+Shift+C)", true);
  if (!S.sel.size) return toast("Select the clips to change", true);
  applyLook(selectedClips(), S.lookClipboard);
}
export async function savePreset(c: EffectClip) {
  const name = prompt("Name this preset", `${S.effectById[c.effect]?.name || c.effect}`);
  if (!name) return;
  try {
    const pr = await api("POST", "/api/presets", { name, effect: c.effect, params: c.params || {}, blend: c.blend, level: c.level,
      curve: c.curve, dur: c.dur, fadeIn: c.fadeIn, fadeOut: c.fadeOut });
    S.presets.push(pr);
    renderSide();
    toast(`Saved “${pr.name}” in My presets`);
  } catch (e) { toast(e.message, true); }
}

export function copySelected(cut = false) {
  const list = selectedClips();
  if (!list.length) return;
  S.clipboard = structuredClone(list);
  toast(`${cut ? "Cut" : "Copied"} ${list.length} clip${list.length > 1 ? "s" : ""}`);
  if (cut) deleteSelected();
}

/** Paste at the playhead, keeping the clips' spacing and tracks. One copied track goes onto the selected clip's track. */
export function paste() {
  const board = S.clipboard;
  if (!board?.length || !S.show) return;
  pushUndo(serialize());
  const first = Math.min(...board.map(c => c.start));
  const oneTrack = new Set(board.map(c => c.track)).size === 1;
  const target = oneTrack && S.selected ? clipById(S.selected)?.track : null;
  addCopies(board, S.playhead - first, c => (target && !!autoTarget(target) === isAuto(c) ? target : c.track));
  changed(true);
}

/** S: cut every selected clip that the playhead crosses into two clips. */
export function splitSelected() {
  const list = selectedClips().filter(c => S.playhead > c.start + 0.05 && S.playhead < c.start + c.dur - 0.05);
  if (!list.length) return toast("Put the playhead over a selected clip to split it.", true);
  pushUndo(serialize());
  const right = splitAt(list, S.playhead);
  S.sel = new Set([...S.sel, ...right.map(c => c.id)]);
  changed(true);
}

/** The Split tool: cut this clip in two where it was clicked (snapped like everything else); the right half is selected. */
export function splitClick(c: Clip, t: number, ev: { altKey: boolean }) {
  const at = snap(t, ev, c.id);
  const edge = Math.min(0.05, c.dur / 4);
  if (!(at > c.start + edge && at < c.start + c.dur - edge)) return toast("Click inside an effect, away from its ends, to split it", true);
  pushUndo(serialize());
  const [r] = splitAt([c], at);
  S.sel = new Set([r.id]); S.selected = r.id;
  changed(true);
  const bar = barAt(at);
  toast(`Split in two at ${bar ? "bar " + barBeat(at) : fmt(at)}`);
}

/** Cut each clip in two at song time `at` (each must cross it): the left part stays, the right parts are added and returned.
 *  An automation curve is split where it is, so both halves together still draw the same line. */
export function splitAt(list: Clip[], at: number): Clip[] {
  const right: Clip[] = [];
  for (const c of list) {
    const r = { ...structuredClone(c), id: uid(), start: +at.toFixed(3), dur: +(c.start + c.dur - at).toFixed(3) };
    if (isAuto(c) && isAuto(r)) {
      const f = (at - c.start) / c.dur, pts = autoPoints(c), vm = +autoValue(pts, f).toFixed(3);
      const seg = pts.filter(p => p.t <= f).pop();
      c.points = [...pts.filter(p => p.t < f).map(p => ({ ...p, t: +(p.t / f).toFixed(4) })), { t: 1, v: vm }];
      r.points = [{ t: 0, v: vm, ...(seg?.k ? { k: seg.k } : {}) }, ...pts.filter(p => p.t > f).map(p => ({ ...p, t: +((p.t - f) / (1 - f)).toFixed(4) }))];
    } else if (!isAuto(c) && !isAuto(r)) {
      r.fadeIn = 0;
      delete r.xfade;
      c.fadeOut = 0;
    }
    c.dur = +(at - c.start).toFixed(3);
    if (!isAuto(c) && (c.xfade ?? 0) > c.dur) c.xfade = c.dur;   // a crossfade can't be longer than what is left of the clip
    right.push(r);
  }
  cur().clips.push(...right);
  return right;
}

/** Arrow keys: nudge in time, or move to the track above / below (only if every clip still has a track; the heading
 *  rows are stepped over). */
export function nudgeSelected(dt: number, dTrack: number) {
  const list = selectedClips();
  if (!list.length) return;
  const all = tracks().filter(t => !t.divider), at = (id: string) => all.findIndex(t => t.id === id);
  if (dTrack && list.some(c => { const i = at(c.track) + dTrack; return at(c.track) < 0 || i < 0 || i >= all.length || !!all[i].auto !== isAuto(c) || all[i].folder; })) return;
  pushUndo(serialize());
  if (dt) shiftClips(list, dt);
  if (dTrack) for (const c of list) c.track = all[at(c.track) + dTrack].id;
  changed(true);
}

/** ← →: the selection moves by whole bars, counted in the song's own bars (so a clip on a bar line stays on one). */
export function nudgeBars(n: number) {
  const list = selectedClips();
  if (!list.length || !S.analysis) return;
  pushUndo(serialize());
  const first = Math.min(...list.map(c => c.start)), a = S.analysis;
  const db = Math.max(n * 4, toBeat(a, 0) - toBeat(a, first));
  for (const c of list) Object.assign(c, shiftBeats(c.start, c.start + c.dur, db));
  changed(true);
}
/** The bar line n bars after (or before) song time t; without the song's bars, null. */
export function barStep(t: number, n: number): number | null {
  if (!beatMode() || !S.analysis) return null;
  const bars = barsOf();
  if (!bars.length) return null;
  let j: number;
  if (n > 0) { const next = bars.findIndex(b => b > t + 0.02); j = next < 0 ? bars.length - 1 : next + n - 1; }
  else { let prev = -1; bars.forEach((b, i) => { if (b < t - 0.02) prev = i; }); j = prev + n + 1; }
  return bars[Math.max(0, Math.min(bars.length - 1, j))];
}

export function addMarker() {
  if (!S.show) return;
  pushUndo(serialize());
  S.show.markers = [...(S.show.markers || []), +S.playhead.toFixed(3)].sort((a, b) => a - b);
  changed();
}

// ------------------------------------------------------------ snapping
/** Snap a time. With the song's beats, "Snap to" means exactly that: the nearest bar / beat / half-beat / fine line,
 *  or one of your own beat markers if that is within a few pixels. Other effects' edges and the playhead never pull
 *  (an effect that sits a little off the beat would drag new ones off it too, and the playhead can be anywhere).
 *  Without beats (a seconds grid): a grid line within a few pixels, else a nearby clip edge, marker or the playhead,
 *  else the nearest grid line.
 *  ignore: a clip id or a Set of ids (clips being dragged); scale: pixels per second where you're working. Alt = free. */
export function snap(t: number, ev: { altKey: boolean }, ignore?: string | Set<string> | null, scale = S.pps) {
  if (ev.altKey || ShowsUI.get("snapTo") === "off") return Math.max(0, t);
  const th = 8 / scale, sh = cur();
  const grid = Math.max(0, +nearestGridLine(t, scale).toFixed(4));
  if (beatMode() && S.analysis) {
    let best = grid, bd = Math.min(th, Math.abs(grid - t));
    for (const m of sh.markers || []) { const d = Math.abs(m - t); if (d < bd) { bd = d; best = m; } }
    return best;
  }
  if (Math.abs(grid - t) < th) return grid;
  const cands = [0, S.playhead, duration(), ...(sh.markers || [])];
  const skip = (id: string) => (ignore instanceof Set ? ignore.has(id) : id === ignore);
  for (const c of sh.clips) if (!skip(c.id)) cands.push(c.start, c.start + c.dur);
  let best: number | null = null, bd = th;
  for (const c of cands) { const d = Math.abs(c - t); if (d < bd) { bd = d; best = c; } }
  return best ?? grid;
}
