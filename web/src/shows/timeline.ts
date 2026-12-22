/* Drawing the timeline: grid, ruler, waveform, clips, sections, playhead. */
import { LayoutPreview } from "../layout";
import { ShowsUI } from "../showsui";
import { $, esc, toast } from "../app";
import { S } from "./state";
import { CURVE_NAMES, RULER, SECT_H, WAVE_H, canvas, changed, clipById, duration, pushUndo, rowH, rowStyle, scroller, serialize, trackH, waveOn } from "./core";
import { DIV_LIGHTS, autoHandles, autoPoints, autoSvg, isAuto, kindInfo, tracks } from "./lanes";
import { localPos, syncHeads } from "./pointer";
import { colorOp, isHex } from "./colors";
import { fmt } from "./format";
import { seek } from "./playback";
import { selectMany, snap } from "./editing";
import { autoPlayheadOnly, drawAutoEditor } from "./sidepanel";
import * as G from "./grid";
import { drawWaveform } from "./waveform";
import type { Clip, EffectClip, Section } from "../types";
// ------------------------------------------------------------ the grid: lines on the timeline, and what things snap to
// One source for both, so you always snap to the lines you can see. With music it follows the song's beats
// (bars, beats, then halves / quarters / eighths / sixteenths as you zoom in); without, it's seconds.
export const { MIN_PPS, MAX_PPS, secondsGrid } = G;
/** The furthest you can zoom out: the slider stops at MIN_PPS, but Fit may go further so a long song fits on screen. */
export function minPps() { return Math.min(MIN_PPS, Math.max(0.5, (scroller.clientWidth - 4) / duration())); }
export function beatMode() { return ShowsUI.get("gridMode") !== "seconds" && !!S.analysis?.beats?.length; }
export function barsOf() { return S.analysis ? G.barsOf(S.analysis) : []; }
export function beatSec() { return G.beatSec(S.analysis); }
export function gridSubFor(scale: number) { return G.gridSubFor(S.analysis, scale); }
export function beatGridLines(sub: number) { return S.analysis ? G.beatGridLines(S.analysis, sub) : []; }
/** The grid line nearest t at a zoom (scale = pixels per second where you're working). With the song's beats, "Snap to"
 *  picks the lines: every bar, every beat, every half beat, or every line the zoom draws ("Every line", the default). */
export function nearestGridLine(t: number, scale: number) {
  if (beatMode() && S.analysis) {
    const to = ShowsUI.get("snapTo");
    if (to === "bar") return G.nearestTime(barsOf(), t);
    return G.nearestBeatLine(S.analysis, t, scale, to === "beat" ? 1 : to === "half" ? 2 : undefined);
  }
  const fixed = ShowsUI.get("snapStep");
  const g = fixed && fixed !== "auto" ? +fixed : secondsGrid(scale).minor;
  return Math.round(t / g) * g;
}

// The timeline can be far wider than the screen when zoomed in, so the grid lines, waveform and time ruler are
// drawn just for the part you can see, and redrawn as you scroll.
export function drawView() {
  S.viewRaf = 0;
  if (!S.show) return;
  drawPlayhead();
  const left = scroller.scrollLeft, w = scroller.clientWidth, t0 = left / S.pps, t1 = (left + w) / S.pps;
  drawRuler(left, w, t0, t1);
  const wave = $<HTMLCanvasElement>(".sh-wave", canvas);
  if (wave) drawWave(wave);
  drawGrid(left, w, t0, t1);
  overviewWindow(t0, t1);
}

// ---- the whole song in one strip above the timeline: its song parts, a frame around the part the timeline shows,
// and the playhead. Click or drag it to jump anywhere (the timeline scrolls there too).
/** Moves the frame to the part of the song the timeline shows (t0..t1 seconds). */
export function overviewWindow(t0: number, t1: number) {
  const win = $("#sh-over-win"), d = duration();
  if (!win) return;
  const a = Math.max(0, Math.min(1, t0 / d)), b = Math.max(a, Math.min(1, t1 / d));
  win.style.left = a * 100 + "%";
  win.style.width = (b - a) * 100 + "%";
}
function overviewParts() {
  const box = $("#sh-over-parts");
  if (!box) return;
  const d = duration(), spans = sectionSpans();
  box.innerHTML = spans.map(sp => `<span style="left:${sp.a / d * 100}%;width:${(sp.b - sp.a) / d * 100}%;--c:${sp.color}">${esc(sp.name)}</span>`).join("");
}

/** Bar and beat at a song time, e.g. "107.4" (bar 107, beat 4); "" without the song's beats. */
export function barBeat(t: number) {
  const a = S.analysis;
  if (!a?.beats?.length) return "";
  const bars = barsOf();
  let lo = 0, hi = bars.length - 1;
  if (!bars.length) return "";
  if (t < bars[0] - 0.02) return "1.1";   // before the song's first bar line (a pickup) counts as its start
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m] <= t + 0.02) lo = m; else hi = m - 1; }
  const beat = Math.floor(G.toBeat(a, t) - G.toBeat(a, bars[lo]) + 0.02) + 1;
  return `${lo + 1}.${Math.max(1, beat)}`;
}
/** The bar number (from 1) a song time falls in, or null without the song's bars. */
export function barAt(t: number): number | null {
  if (!S.analysis?.beats?.length) return null;
  const bars = barsOf();
  let n = 0;
  for (const b of bars) { if (b <= t + 0.02) n++; else break; }
  return Math.max(1, n);
}
export function scheduleView() { if (!S.viewRaf) S.viewRaf = requestAnimationFrame(drawView); }
export function drawRuler(left: number, w: number, t0: number, t1: number) {
  const ruler = $(".sh-ruler", canvas);
  if (!ruler) return;
  const pad = 80 / S.pps;
  let html = "";
  if (beatMode()) {   // bar numbers (and beat numbers, then sub-beats, once there's room)
    const bars = barsOf(), beatPx = beatSec() * S.pps;
    const k = [1, 2, 4, 8, 16, 32, 64].find(n => n * beatPx * 4 >= 44) || 128;
    bars.forEach((t, j) => { if (j % k === 0 && t >= t0 - pad && t <= t1 + pad) html += `<div class="sh-tick bar" style="left:${t * S.pps}px">${j + 1}</div>`; });
    if (beatPx >= 46) {
      let bi = -1, n = 0;
      for (const t of S.analysis?.beats || []) {
        while (bi + 1 < bars.length && bars[bi + 1] <= t + 0.03) { bi++; n = 0; }
        n++;
        if (n > 1 && bi >= 0 && t >= t0 - pad && t <= t1 + pad) html += `<div class="sh-tick beat" style="left:${t * S.pps}px">${bi + 1}.${n}</div>`;
      }
    }
    ruler.title = `Bars of the music (${Math.round(S.analysis?.bpm || 0)} BPM) · ⚙ Layout → Grid follows to switch to seconds`;
  } else {
    const { major } = secondsGrid(S.pps), dec = major < 0.1 ? 2 : major < 1 ? 1 : 0;
    for (let t = Math.max(0, Math.floor((t0 - pad) / major) * major); t <= Math.min(duration(), t1 + pad) + 1e-9; t += major) {
      const m = Math.floor(t / 60 + 1e-9), sec = t - m * 60;
      html += `<div class="sh-tick" style="left:${t * S.pps}px">${m}:${sec.toFixed(dec).padStart(dec ? 3 + dec : 2, "0")}</div>`;
    }
    ruler.title = "";
  }
  ruler.innerHTML = html;
}
/** The grid line colours (CSS --grid-*), read once rather than on every scroll. */
let gridCache: { BAR: string; BEAT: string; SUB: string } | null = null;
function gridColors() {
  if (gridCache) return gridCache;
  const css = getComputedStyle(document.documentElement), col = (v: string) => css.getPropertyValue(v).trim() || "#888";
  return (gridCache = { BAR: col("--grid-bar"), BEAT: col("--grid-beat"), SUB: col("--grid-sub") });
}
export function drawGrid(left: number, w: number, t0: number, t1: number) {
  const cv = $<HTMLCanvasElement>(".sh-gridcv", canvas), rows = $("#sh-rows");
  if (!cv || !rows) return;
  const dpr = window.devicePixelRatio || 1, h = Math.max(1, rows.offsetHeight);
  cv.style.left = left + "px"; cv.style.top = rows.offsetTop + "px";
  cv.style.width = w + "px"; cv.style.height = h + "px";
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext("2d")!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, cv.width, cv.height);
  if (!ShowsUI.get("grid")) return;
  const { BAR, BEAT, SUB } = gridColors();
  const line = (t: number, col: string) => { const x = Math.round((t * S.pps - left) * dpr) + 0.5; g.strokeStyle = col; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, cv.height); g.stroke(); };
  g.lineWidth = 1;
  if (beatMode()) {
    const L = beatGridLines(gridSubFor(S.pps)), beatPx = beatSec() * S.pps;
    for (const l of L) {
      if (l.t < t0 - 0.01 || l.t > t1 + 0.01) continue;
      if (l.kind === "bar") line(l.t, BAR);
      else if (l.kind === "beat") { if (beatPx >= 6) line(l.t, BEAT); }
      else line(l.t, SUB);
    }
  } else {
    const { major, minor } = secondsGrid(S.pps);
    if (minor * S.pps >= 8) for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) line(t, SUB);
    for (let t = Math.floor(t0 / major) * major; t <= t1; t += major) line(t, BAR);
  }
}

// ------------------------------------------------------------ timeline rendering
export function renderTimeline() {
  if (!S.show) { canvas.innerHTML = ""; $("#sh-heads").innerHTML = ""; return; }
  S.pps = Math.max(minPps(), Math.min(MAX_PPS, S.pps));
  const width = Math.ceil(duration() * S.pps);      // the timeline stops where the show does
  canvas.style.width = width + "px";
  canvas.style.setProperty("--pps", String(S.pps));
  canvas.style.setProperty("--pb", G.beatSec(S.analysis) * S.pps + "px");   // one beat, for the effect patterns
  canvas.innerHTML = "";

  // ruler
  const ruler = document.createElement("div");
  ruler.className = "sh-ruler";
  // (its ticks are drawn by drawRuler for the part on screen)
  canvas.appendChild(ruler);
  const sects = document.createElement("div");
  sects.className = "sh-sects"; sects.id = "sh-sects";
  sects.style.height = SECT_H + "px";
  canvas.appendChild(sects);

  // waveform
  if (waveOn()) {
    const c = document.createElement("canvas");
    c.className = "sh-wave";
    c.height = WAVE_H - 1; c.style.height = c.height + "px";   // as wide as the screen; it stays put and redraws as you scroll
    canvas.appendChild(c);
  }

  const rows = document.createElement("div");
  rows.id = "sh-rows";
  const gcv = document.createElement("canvas");   // grid lines, drawn for the visible part by drawGrid
  gcv.className = "sh-gridcv";
  canvas.appendChild(gcv);
  canvas.appendChild(rows);
  const lines = document.createElement("div");   // a line down every track where a song part starts
  lines.id = "sh-seclines";
  lines.style.top = RULER + "px";
  canvas.appendChild(lines);
  const mk = document.createElement("div");
  mk.id = "sh-markers";
  canvas.appendChild(mk);

  // headers
  const heads = $("#sh-heads");
  heads.innerHTML = `<div class="sh-head spacer-row sh-ruler-head" style="height:${RULER}px">${beatMode() ? "Bars" : "Time"}</div>` +
    `<div class="sh-head spacer-row sh-sect-head" style="height:${SECT_H}px" title="Song parts: double-click the row to name one">Song parts</div>` +
    (waveOn() ? `<div class="sh-head spacer-row sh-music-head" style="height:${WAVE_H}px"><b>Music</b><span class="sub">${esc(S.show.audioName || "")}</span></div>` : "") +
    tracks().map(t => t.divider ? `<div class="sh-head divider" data-track="${t.id}"${rowStyle(t.id)}${t.id === DIV_LIGHTS && (t.kids || 0) > 1
      ? ` title="Click to ${t.open ? "fold the lights into one row" : "show each light on its own track"}"><span>${esc(t.name)}</span><button class="sh-divfold" data-divfold>${t.open ? "▾" : "▸"} ${t.kids}</button>`
      : `><span>${esc(t.name)}</span>`}</div>` :
      `<div class="sh-head${t.auto ? " auto" : ""}${t.kids && !t.folder ? " has-auto" : ""}${t.folder ? " folder" : ""}${t.light ? " in-folder" : ""}" data-track="${t.id}"${rowStyle(t.id)}
      title="${t.folder ? "Click to show each light on its own track" : "Click to select every effect on this track (Ctrl+click adds them)"}">
      <div class="sh-grip" data-grip="${t.id}" title="Drag to make this track taller or shorter · double-click to reset"></div>
      <b>${t.folder ? "▸ " : ""}${esc(t.name)}</b><span class="sub">${esc(t.sub)}</span>${t.kids && !t.folder ? `<button class="sh-fold${t.open ? " open" : ""}" data-fold="${t.id}"
        title="${t.open ? "Hide" : "Show"} this track's automation (${t.kids})">${t.open ? "▾" : "▸"} ⟿ ${t.kids}</button>` : ""}</div>`).join("");
  syncHeads();

  renderClips();
  renderMarkers();
  renderSections();
  updatePlayhead();
}

export function drawWave(c: HTMLCanvasElement) {
  const w = scroller.clientWidth;
  if (c.style.width !== w + "px") c.style.width = w + "px";   // as wide as the screen: it stays put while you scroll
  drawWaveform(c, S.wave, scroller.scrollLeft / S.pps, S.pps);
}

/** The params a clip's timeline color is taken from. */
interface ColorParams { colors?: string[]; color?: string; to?: string; from?: string; background?: string; pixels?: Record<string, (string | null)[]> }
export function clipBackground(clip: Clip): string {
  if (isAuto(clip)) return "";
  const e = S.effectById[clip.effect];
  const p = (clip.params || {}) as ColorParams;
  const cols = (p.colors?.length ? p.colors : [p.color, p.to, p.background].filter((c): c is string => !!c).slice(0, 1))
    .map(c => (c === "clear" ? "transparent" : c));
  if (cols.length === 1 && (cols[0] === "transparent" || colorOp(cols[0]) < 30))   // a nearly clear color: show the clip's solid one
    cols[0] = [p.color, p.background].find(c => c && colorOp(c) >= 30) || e?.color || "#555";
  if (clip.effect === "rainbow") return "linear-gradient(90deg,#f33,#fd3,#3f6,#3cf,#a3f)";
  if (clip.effect === "paint") {   // stripes of the painted colors
    const used = [...new Set(Object.values(p.pixels || {}).flat().filter(Boolean))].slice(0, 8);
    if (used.length) return `repeating-linear-gradient(90deg,${used.map((c, i) => `${c} ${i * 10}px ${(i + 1) * 10}px`).join(",")})`;
  }
  const css = (c: string) => (c === "clear" ? "transparent" : c);
  if (clip.effect === "fade") return `linear-gradient(90deg,${css(p.from || "#f00")},${css(p.to || "#0f0")})`;
  if (cols.length > 1) return `repeating-linear-gradient(90deg,${cols.map((c, i) => `${c} ${i * 14}px ${(i + 1) * 14}px`).join(",")})`;
  return cols[0] && isHex(cols[0]) ? `linear-gradient(90deg, ${cols[0]}cc, ${cols[0]}88)` : cols[0] || e?.color || "#555";
}

/** Each effect's pattern on the timeline (the Console look): data-fx="<pattern>", painted in the clip's colours.
 *  Effects not listed keep a plain background from clipBackground(). */
const FX_PATTERN: Record<string, string> = {
  solid: "solid", off: "solid", pulse: "breathe", twinkle: "twinkle", sparkle: "twinkle", music_sparkle: "twinkle",
  chase: "comet", comet: "comet", music_chase: "comet", candy: "candy", alternate: "candy", jump: "candy",
  wipe: "sweep", sweep: "sweep", strobe: "pulse", music_pulse: "pulse", music_bass: "pulse", flicker: "flicker",
  snow: "snow", bounce: "balls", bars: "meter", music_vu: "meter", fireworks: "fire", spiral: "spiral", palette: "spiral",
};
/** The clip's first two colours (the second is the first again when it has only one). */
function clipColors(clip: EffectClip): [string, string] {
  const e = S.effectById[clip.effect];
  const p = (clip.params || {}) as ColorParams;
  const ok = (c: string | undefined): c is string => !!c && c !== "clear" && colorOp(c) >= 30;
  const cols = (p.colors?.length ? p.colors : [p.color, p.to, p.background]).filter(ok);
  const c1 = cols[0] || (clip.effect === "off" ? "#263238" : e?.color || "#888");
  return [c1, cols[1] || c1];
}

/** Folded House lights row: each light is a thin strip with its effects drawn in their colors. */
export function folderStrips() {
  const lights = LayoutPreview.fixtures(), n = lights.length || 1;
  return lights.map((f, i) => `<div class="sh-strip" style="top:calc(5px + ${i} * (var(--sh-row) - 10px) / ${n});height:calc((var(--sh-row) - 10px) / ${n} - 1px)"
      title="${esc(f.name)}">${(S.show?.clips || []).filter(c => c.track === f.id || c.track.startsWith(f.id + ":")).map(c =>
        `<i style="left:${c.start * S.pps}px;width:${Math.max(2, c.dur * S.pps)}px;background:${clipBackground(c)}"></i>`).join("")}</div>`).join("");
}

// Clip elements are kept between redraws and only rebuilt when something they show changes, so dragging one
// clip (or selecting) doesn't recreate the other few hundred. Zooming only moves them.
const clipCache = { rows: null as HTMLElement | null, rowSig: "", bandSig: "", folderSig: "",
  els: new Map<string, { el: HTMLElement; row: HTMLElement; look: string; pos: string; cls: string }>() };

/** The clips whose crossfade works now: another effect on the same track and layer ends where they start (as the
 *  engine looks for it). Each with how far it reaches to either side of the cut, in seconds. Worked out once per
 *  redraw. */
let xfLive = new Map<string, number>();
function liveCrossfades(clips: Clip[]): Map<string, number> {
  const ends = new Map<string, { start: number; end: number }[]>();
  for (const c of clips) if (!isAuto(c)) {
    const k = `${c.track}|${c.layer || 0}`;
    (ends.get(k) || ends.set(k, []).get(k)!).push({ start: c.start, end: c.start + c.dur });
  }
  const live = new Map<string, number>();
  for (const c of clips) if (!isAuto(c) && (c.xfade ?? 0) > 0) {
    const before = (ends.get(`${c.track}|${c.layer || 0}`) || []).filter(o => o.start < c.start && Math.abs(o.end - c.start) <= 0.05);
    if (before.length) live.set(c.id, Math.min(c.xfade ?? 0, c.dur, ...before.map(o => o.end - o.start)) / 2);
  }
  return live;
}

/** What a clip element shows (not where it is): rebuilt when this changes. */
function clipLook(clip: Clip, L: number) {
  if (isAuto(clip)) {
    const editing = S.sel.size === 1 && S.selected === clip.id && clip.dur * S.pps > 24;
    return ["auto", clip.kind, L > 1 ? 1 : 0, clip.dur, JSON.stringify(clip.points), editing ? 1 : 0,
      editing && S.drag?.mode === "apoint" && S.drag.clip.id === clip.id ? S.drag.i : -1].join("|");
  }
  return [clip.effect, L > 1 ? 1 : 0, clip.blend, clip.level, clip.curve, clip.fadeIn, clip.fadeOut, clip.xfade, xfLive.get(clip.id) ?? -1, clip.dur, JSON.stringify(clip.params)].join("|");
}

function buildClipEl(clip: Clip, L: number) {
  const el = document.createElement("div");
  el.className = "sh-clip";
  el.dataset.id = clip.id;
  el.style.background = clipBackground(clip);
  if (isAuto(clip)) {
    const info = kindInfo(clip);
    const editing = S.sel.size === 1 && S.selected === clip.id && clip.dur * S.pps > 24;
    el.classList.add("auto");
    el.style.background = "";
    el.style.setProperty("--ac", info.color);
    el.title = `${info.name} automation · ${fmt(clip.start)} – ${fmt(clip.start + clip.dur)}` +
      (editing ? "\nDrag points · right-click a point to delete · drag ◆ to bend · double-click for the big editor" : "\nClick to edit its points · double-click for the big editor");
    el.innerHTML = `<span>${esc(info.name)}</span><div class="ac-in">${autoSvg(autoPoints(clip))}${editing ?
      autoHandles(clip, S.drag?.mode === "apoint" && S.drag.clip.id === clip.id ? S.drag.i : null) : ""}</div><div class="edge-l"></div><div class="edge-r"></div>`;
    return el;
  }
  const pat = FX_PATTERN[clip.effect];
  const [c1, c2] = clipColors(clip);
  el.style.setProperty("--c1", c1); el.style.setProperty("--c2", c2);
  if (pat) { el.dataset.fx = pat; el.style.background = ""; }   // an attribute: the class list is rewritten on every redraw
  const tags = [clip.blend && clip.blend !== "normal" ? clip.blend : "", (clip.level ?? 100) < 100 ? clip.level + "%" : "",
    clip.curve && clip.curve !== "flat" ? CURVE_NAMES[clip.curve]?.split(" ")[0].toLowerCase() : ""].filter(Boolean);
  el.title = `${S.effectById[clip.effect]?.name || clip.effect} · ${fmt(clip.start)} – ${fmt(clip.start + clip.dur)}` +
    (tags.length ? ` · ${tags.join(", ")}` : "") + ((clip.xfade ?? 0) > 0 ? (xfLive.has(clip.id) ? `\nCrossfades from the effect before over ${+(clip.xfade ?? 0)} s, half on each side of the cut`
      : "\nCrossfade set, but no effect on this track (and layer) ends right where this one starts, so it just starts") : "");
  el.innerHTML = `<span>${esc(S.effectById[clip.effect]?.name || clip.effect)}${tags.length ? ` <em>${esc(tags.join(" · "))}</em>` : ""}</span>` +
    `<div class="edge-l"></div><div class="edge-r"></div>` +
    ((clip.fadeIn ?? 0) > 0 ? `<div class="fade" style="left:0;width:${Math.min(100, (clip.fadeIn ?? 0) / clip.dur * 100)}%;background:linear-gradient(90deg,#000c,transparent)"></div>` : "") +
    ((clip.fadeOut ?? 0) > 0 ? `<div class="fade" style="right:0;width:${Math.min(100, (clip.fadeOut ?? 0) / clip.dur * 100)}%;background:linear-gradient(270deg,#000c,transparent)"></div>` : "") +
    // the X sits across the cut (reaching into the effect before); one that does nothing stays inside its clip
    ((clip.xfade ?? 0) > 0 ? (xfLive.has(clip.id)
      ? `<div class="xfade" style="left:${-xfLive.get(clip.id)! / clip.dur * 100}%;width:${xfLive.get(clip.id)! * 2 / clip.dur * 100}%"></div>`
      : `<div class="xfade off" style="width:${Math.min(100, (clip.xfade ?? 0) / clip.dur * 100)}%"></div>`) : "");
  if (xfLive.has(clip.id)) el.dataset.xf = "1";   // (an attribute, like data-fx: the class list is rewritten)
  return el;
}

/** Overlapping clips on one track are layers: each gets its own lane, but only where clips actually overlap;
 *  a clip on its own fills the track's full thickness. Lanes go front to back, top to bottom: of two clips that
 *  overlap, the one in front of the other (as the engine draws them) is always the higher one. Returns lane index,
 *  lane count and a "1 front" / "2" / "3 back" tag per clip id (no tag for a clip on its own). */
function layoutLanes(trackIds: string[]) {
  const lane: Record<string, number> = {}, lanes: Record<string, number> = {}, tag: Record<string, string> = {};
  const byTrack = new Map<string, Clip[]>(trackIds.map(id => [id, []]));
  const order = new Map<string, number>();
  (S.show?.clips || []).forEach((c, i) => { order.set(c.id, i); byTrack.get(c.track)?.push(c); });
  const overlap = (a: Clip, b: Clip) => a.start < b.start + b.dur - 1e-6 && b.start < a.start + a.dur - 1e-6;
  // show.py's active_clips: higher "layer" on top, then the later start, then the clip later in the show
  const inFront = (a: Clip, b: Clip) => ((b.layer || 0) - (a.layer || 0)) || (b.start - a.start) || ((order.get(b.id) ?? 0) - (order.get(a.id) ?? 0));
  const place = (group: Clip[]) => {
    const fr = group.sort(inFront), n = fr.length;
    let count = 1;
    // front first: each clip goes just below the lowest clip in front of it that it overlaps
    for (let i = 0; i < n; i++) {
      let li = 0;
      for (let j = 0; j < i; j++) if (lane[fr[j].id] >= li && overlap(fr[j], fr[i])) li = lane[fr[j].id] + 1;
      lane[fr[i].id] = li;
      count = Math.max(count, li + 1);
    }
    for (let i = 0; i < n; i++) {
      const c = fr[i];
      lanes[c.id] = count;
      if (n < 2) continue;
      let back = true;
      for (let j = i + 1; j < n && back; j++) if (overlap(fr[j], c)) back = false;
      tag[c.id] = lane[c.id] === 0 ? "1 front" : `${lane[c.id] + 1}${back ? " back" : ""}`;
    }
  };
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.start - b.start);
    let group: Clip[] = [], groupEnd = -Infinity;
    for (const c of list) {
      if (c.start >= groupEnd - 1e-6 && group.length) { place(group); group = []; groupEnd = -Infinity; }   // nothing still playing: a fresh cluster
      group.push(c);
      groupEnd = Math.max(groupEnd, c.start + c.dur);
    }
    if (group.length) place(group);
  }
  return { lane, lanes, tag };
}

export function renderClips() {
  const rows = $("#sh-rows");
  if (!rows || !S.show) return;
  scheduleView();   // row heights may change: redraw the grid lines to match
  const C = clipCache;
  const trackList = tracks();
  const rowSig = trackList.map(t => `${t.id}:${t.auto ? 1 : 0}${t.folder ? "f" : ""}:${trackH(t.id)}`).join(",");
  if (C.rows !== rows || C.rowSig !== rowSig) {   // the tracks changed (or the timeline was rebuilt): new rows
    rows.innerHTML = "";
    const bands = document.createElement("div");   // faint section colors behind every track
    bands.className = "sh-bands";
    rows.appendChild(bands);
    for (const tr of trackList) {
      const row = document.createElement("div");
      row.className = "sh-row" + (tr.auto ? " auto" : "") + (tr.folder ? " folder" : "") + (tr.divider ? " divider" : "");
      row.dataset.track = tr.id;
      if (trackH(tr.id) !== rowH()) row.style.setProperty("--sh-row", trackH(tr.id) + "px");
      rows.appendChild(row);
    }
    Object.assign(C, { rows, rowSig, bandSig: "", folderSig: "" });
    C.els.clear();
  }
  const rowEls = Object.fromEntries([...rows.querySelectorAll<HTMLElement>(".sh-row")].map(r => [r.dataset.track, r]));

  const spans = sectionSpans(), bandSig = S.pps + ":" + spans.map(x => `${x.a},${x.b},${x.color}`).join(";");
  if (C.bandSig !== bandSig) {
    $(".sh-bands", rows).innerHTML = spans.map(x => `<div style="left:${x.a * S.pps}px;width:${(x.b - x.a) * S.pps}px;background:${x.color}"></div>`).join("");
    C.bandSig = bandSig;
  }
  const folder = trackList.find(t => t.folder && !t.open);
  if (folder) {   // the folded House lights row: one strip per light
    const html = folderStrips();
    if (html !== C.folderSig) { rowEls[folder.id].innerHTML = html; C.folderSig = html; }
  }

  const { lane, lanes, tag } = layoutLanes(trackList.map(t => t.id));
  xfLive = liveCrossfades(S.show.clips);
  const seen = new Set();
  for (const clip of S.show.clips) {
    const row = rowEls[clip.track];
    if (!row) continue;
    seen.add(clip.id);
    const L = lanes[clip.id] || 1, li = lane[clip.id] || 0;
    const look = clipLook(clip, L), pos = `${clip.start}|${clip.dur}|${li}|${L}|${tag[clip.id] || ""}`;
    const cls = "sh-clip" + (isAuto(clip) ? " auto" : clip.dur * S.pps < 34 ? " tiny" : "") + (L > 1 ? " stk" : "") + (S.sel.has(clip.id) ? " sel" : "") + (clip.id === S.selected && S.sel.size > 1 ? " primary" : "");
    let e = C.els.get(clip.id);
    if (!e || e.row !== row || e.look !== look) {
      const el = buildClipEl(clip, L);
      if (e && e.row === row) e.el.replaceWith(el); else { e?.el.remove(); row.appendChild(el); }
      e = { el, row, look, pos: "", cls: "" };
      C.els.set(clip.id, e);
    }
    if (e.pos !== pos) {   // place it
      const st = e.el.style;
      st.left = `calc(${clip.start}px * var(--pps))`;          // --pps is set on the timeline: zooming just changes it
      st.width = `max(3px, calc(${clip.dur}px * var(--pps)))`;
      st.top = L > 1 ? `calc(4px + ${li} * (var(--sh-row, 46px) - 9px) / ${L})` : "";
      st.height = L > 1 ? `calc((var(--sh-row, 46px) - 9px) / ${L} - 1px)` : "";
      const label = isAuto(clip) ? null : e.el.querySelector<HTMLElement>(":scope > span");   // where it is in the stack, before its name
      if (label) {
        const t = tag[clip.id];
        if (t) label.dataset.lyr = t; else delete label.dataset.lyr;
        // in a deep stack the lane is too thin for the tag: the tooltip says it too
        const where = !t ? "" : /front/.test(t) ? "In front of the effects it overlaps" : /back/.test(t) ? "Behind the effects it overlaps"
          : `Layer ${parseInt(t)} from the front`;
        e.el.title = e.el.title.replace(/\n(In front|Behind|Layer \d).*$/, "") + (where ? "\n" + where : "");
      }
      e.pos = pos;
    }
    if (e.cls !== cls) { e.el.className = cls; e.cls = cls; }
  }
  for (const [id, e] of C.els) if (!seen.has(id)) { e.el.remove(); C.els.delete(id); }

  $(".sh-box", canvas)?.remove();
  if (S.drag?.mode === "box" && S.drag.moved) {
    const b = document.createElement("div");
    b.className = "sh-box";
    Object.assign(b.style, { left: Math.min(S.drag.x0, S.drag.x1) + "px", top: Math.min(S.drag.y0, S.drag.y1) + "px",
      width: Math.abs(S.drag.x1 - S.drag.x0) + "px", height: Math.abs(S.drag.y1 - S.drag.y0) + "px" });
    canvas.appendChild(b);
  }
}

/** After a zoom: resize and re-place what depends on it, without rebuilding the timeline. */
export function rezoom() {
  if (!S.show) return;
  S.pps = Math.max(minPps(), Math.min(MAX_PPS, S.pps));
  canvas.style.width = Math.ceil(duration() * S.pps) + "px";
  canvas.style.setProperty("--pps", String(S.pps));
  canvas.style.setProperty("--pb", G.beatSec(S.analysis) * S.pps + "px");   // one beat, for the effect patterns
  renderClips();
  renderMarkers();
  renderSections();
  updatePlayhead();
}

// ---- named song sections: a ribbon under the ruler, plus faint matching bands down every track.
// show.sections = [{t: start, name, color?, end?}]: each runs to its own end, or without one until the next part starts
// (or the end of the show). Parts never overlap; there can be gaps between them.
export const SECT_COLORS = ["#5c6bc0", "#26a69a", "#d4a03c", "#8e5cc4", "#c0507a", "#d0742c", "#c03a3a", "#e0b84c", "#4f8fc0", "#7cb342"];
export function sortSections(): Section[] { return S.show ? (S.show.sections ||= []).sort((a, b) => a.t - b.t) : []; }
export function sectionSpans() {
  if (!S.show) return [];
  const list = sortSections(), dur = duration();
  return list.map((s, i) => {
    const until = i + 1 < list.length ? list[i + 1].t : dur;
    const b = Math.max(s.t + 0.01, Math.min(until, s.end ?? until, dur));
    return { i, s, a: s.t, b, name: s.name, color: s.color || SECT_COLORS[i % SECT_COLORS.length] };
  });
}
export function sectionAt(t: number) { return sectionSpans().find(sp => t >= sp.a && t < sp.b) || null; }
export function renderSections() {
  const box = $("#sh-sects");
  if (!box || !S.show) return;
  const spans = sectionSpans();
  const lines = $("#sh-seclines");
  if (lines) lines.innerHTML = spans.filter(sp => sp.a > 0).map(sp => `<i style="left:${sp.a * S.pps}px"></i>`).join("");
  overviewParts();
  box.innerHTML = spans.length ? spans.map(sp => `<div class="sh-sect" data-i="${sp.i}" style="left:${sp.a * S.pps}px;width:${Math.max(2, (sp.b - sp.a) * S.pps - 2)}px;--sc:${sp.color}"
      title="${esc(sp.name)} · ${fmt(sp.a)} – ${fmt(sp.b)}&#10;Drag the middle: move it · drag its start or end: resize · click: select its effects · double-click: rename · right-click: remove">
      <i class="sh-sect-edge start"></i><span>${esc(sp.name)}</span><i class="sh-sect-edge end"></i></div>`).join("")
    : `<div class="sh-sect-hint">Double-click here to name a part of the song (verse, chorus, drop…)</div>`;
}
export function askText(msg: string, def: string) { return (canvas.ownerDocument.defaultView || window).prompt(msg, def); }   // shows in the timeline's window
/** Which edge of which part is under x (px): a part's start or end, grabbed from just inside it (a wide zone, wider
 *  for a finger, but never more than a third of the part, so its middle is left for moving it), or a little outside. */
export function sectionGrab(x: number, touch = false): { i: number; side: "start" | "end" } | null {
  const reach = touch ? 16 : 10, outside = 4;
  let best: { i: number; side: "start" | "end" } | null = null, bestD = Infinity;
  for (const sp of sectionSpans()) {
    const zone = Math.min(reach, ((sp.b - sp.a) * S.pps) / 3);
    const da = x - sp.a * S.pps, db = sp.b * S.pps - x;       // how far inside the part from each end
    // inside the part beats just outside its neighbour, so each side of a shared line is that side's part
    const score = (v: number) => (v < 0 ? 100 - v : v);
    if (da >= -outside && da <= zone && score(da) < bestD) { best = { i: sp.i, side: "start" }; bestD = score(da); }
    if (db >= -outside && db <= zone && score(db) < bestD) { best = { i: sp.i, side: "end" }; bestD = score(db); }
  }
  return best;
}
/** The pointer over the song parts row (no button down): a resize cursor and a grip on the edge it would take. */
let hoverKey = "";
export function sectionHover(x: number | null, touch = false) {
  const box = $("#sh-sects");
  if (!box) return;
  const g = x == null ? null : sectionGrab(x, touch);
  const key = g ? `${g.i}:${g.side}` : "";
  if (key === hoverKey && box.dataset.hover === key) return;   // nothing changed: leave the row alone
  hoverKey = box.dataset.hover = key;
  box.classList.toggle("on-edge", !!g);
  box.querySelectorAll<HTMLElement>(".sh-sect").forEach(el => {
    const me = !!g && +(el.dataset.i ?? -1) === g.i;
    el.classList.toggle("hot-start", me && g!.side === "start");
    el.classList.toggle("hot-end", me && g!.side === "end");
  });
}
/** While a part or an edge is dragged: where that edge is now (bar and time), beside it on the row. */
export function sectionTip(t: number, x: number, side: "start" | "end") {
  const box = $("#sh-sects");
  if (!box) return;
  const bar = barAt(t);
  box.insertAdjacentHTML("beforeend", `<div class="sh-sect-tip ${side}" style="left:${x}px">${bar ? `Bar ${bar} · ` : ""}${fmt(t)}</div>`);
}
export function sectionPointerDown(ev: PointerEvent, x: number, t: number) {
  const g = sectionGrab(x, ev.pointerType === "touch");
  const sp = g ? sectionSpans().find(s => s.i === g.i) : sectionAt(t);
  if (!sp) { S.drag = { mode: "seek" }; seek(t); return; }
  // an edge: resize from that side. The middle: a click selects the part's effects (on letting go), a drag moves it.
  S.drag = { mode: "sect", kind: g ? g.side : "body", i: sp.i, x0: x, a: sp.a, b: sp.b, before: serialize(), moved: false,
             orig: JSON.parse(JSON.stringify(sortSections())), add: ev.ctrlKey || ev.metaKey || ev.shiftKey };
  if (g) $("#sh-sects")?.classList.add("resizing");
}
/** A part's edge or the part itself dragged to x (px). Always worked out from the parts as they were when the drag
 *  began, so a neighbour pushed aside comes back if the drag comes back. Parts never overlap: pushing into a
 *  neighbour moves its near edge (it keeps at least 0.2 s); pulling away leaves a gap. Returns the moved edge's time. */
export function sectionDragTo(d: { kind: string; i: number; x0: number; a: number; b: number; orig: Section[] }, x: number, ev: { altKey: boolean }) {
  if (!S.show) return 0;
  const MIN = 0.2, dur = duration();
  const list: Section[] = S.show.sections = JSON.parse(JSON.stringify(d.orig));
  const s = list[d.i], prev = list[d.i - 1], next = list[d.i + 1];
  const spanB = (k: number) => { const n = list[k + 1]?.t ?? dur; return Math.min(n, list[k].end ?? n, dur); };
  const prevB = prev ? spanB(d.i - 1) : 0, nextB = next ? spanB(d.i + 1) : dur;
  const lo = prev ? prev.t + MIN : 0, hi = next ? nextB - MIN : dur;
  const clamp = (v: number, l: number, h: number) => +Math.max(l, Math.min(h, v)).toFixed(3);
  let na = d.a, nb = d.b;
  // by how far the pointer moved, so grabbing an edge a few pixels inside it doesn't make it jump
  const moved = (x - d.x0) / S.pps;
  if (d.kind === "start") na = clamp(snap(d.a + moved, ev), lo, d.b - MIN);
  else if (d.kind === "end") nb = clamp(snap(d.b + moved, ev), d.a + MIN, hi);
  else {
    const len = d.b - d.a;
    na = clamp(snap(d.a + (x - d.x0) / S.pps, ev), lo, hi - len);
    nb = +(na + len).toFixed(3);
  }
  if (prev) prev.end = Math.min(prevB, na);          // the part before keeps its end, unless pushed back
  if (next && nb > next.t) next.t = nb;              // the part after starts later if pushed
  s.t = na; s.end = nb;
  // an end that is just where the next part starts (or the show ends) needn't be written down
  list.forEach((p, k) => { if (p.end != null && p.end >= (list[k + 1]?.t ?? dur) - 1e-3) delete p.end; });
  return d.kind === "end" ? nb : na;
}
/** Letting go of a part that wasn't dragged: select its effects and go to its start. */
export function sectionClick(i: number, add: boolean) {
  const sp = sectionSpans().find(x => x.i === i);
  if (!sp) return;
  const ids = (S.show?.clips || []).filter(c => c.start >= sp.a - 1e-6 && c.start < sp.b - 1e-6).map(c => c.id);
  selectMany(ids, add);
  seek(sp.a);
  toast(`${sp.name}: ${ids.length} effect${ids.length === 1 ? "" : "s"} selected`);
}
export function sectionRightClick(ev: MouseEvent, _y?: number) {
  const sp = sectionAt(Math.max(0, localPos(ev).x / S.pps));
  if (!sp) return;
  pushUndo(serialize());
  sortSections().splice(sp.i, 1);
  changed();
  toast(`Removed the song part “${sp.name}” (Ctrl+Z brings it back)`);
}
export function sectionDblClick(ev: MouseEvent) {
  const t = Math.max(0, Math.min(duration(), localPos(ev).x / S.pps));
  const sp = sectionAt(t);
  if (sp && !ev.altKey) {
    const name = askText("Rename this song part:", sp.name);
    if (name == null || !name.trim()) return;
    pushUndo(serialize()); sp.s.name = name.trim(); changed();
    return;
  }
  const at = +snap(t, ev).toFixed(3);
  const name = askText(`Name the song part starting at ${barAt(at) ? "bar " + barAt(at) + " · " : ""}${fmt(at)}:`, `Part ${sortSections().length + 1}`);
  if (name == null || !name.trim()) return;
  pushUndo(serialize());
  sortSections().push({ t: at, name: name.trim() });
  sortSections();
  changed();
}

export function renderMarkers() {
  const box = $("#sh-markers");
  if (!box || !S.show) return;
  box.innerHTML = (S.show.markers || []).map(m => `<div class="sh-marker" style="left:${m * S.pps}px"></div>`).join("");
}

export function updatePlayhead() {
  S.playhead = Math.min(S.playhead, duration());
  drawPlayhead();
  // the readout: bar.beat over the seconds, and the song part the playhead is in (text only changes when it differs)
  const set = (sel: string, txt: string) => { const el = $(sel); if (el && el.textContent !== txt) el.textContent = txt; };
  set("#sh-time", fmt(S.playhead));
  set("#sh-bb", barBeat(S.playhead));
  set("#sh-where", sectionAt(S.playhead)?.name || "");
  const oph = $("#sh-over-ph");
  if (oph) oph.style.left = Math.min(100, S.playhead / duration() * 100) + "%";
  const ac = S.sel.size === 1 ? clipById(S.selected) : undefined;
  if (isAuto(ac) && !S.drag) (S.playing ? autoPlayheadOnly : drawAutoEditor)(ac);
  if (S.aedDialog?.open) { const dc = clipById(S.aedDialog.dataset.clip); if (isAuto(dc) && dc !== ac) (S.playing ? autoPlayheadOnly : drawAutoEditor)(dc); }
}

/* The playhead is drawn on a canvas laid over the timeline's view, not as an element inside the timeline. A moving
   element there made the browser re-sort every layer of the timeline and the house preview on each frame while
   playing (about a third of the page's time), so playback stuttered. A canvas that stays put only repaints itself.
   Its data-x is the playhead's position in timeline pixels, for the tests. */
let phPrev = -1;
function playheadCanvas(): HTMLCanvasElement {
  let cv = document.getElementById("sh-playhead") as HTMLCanvasElement | null;
  if (!cv) {
    cv = document.createElement("canvas");
    cv.id = "sh-playhead"; cv.className = "sh-playhead";
    scroller.parentElement!.appendChild(cv);
  }
  return cv;
}
export function drawPlayhead() {
  const cv = playheadCanvas(), x = S.playhead * S.pps;
  cv.dataset.x = String(x);
  const w = scroller.clientWidth, h = scroller.clientHeight, dpr = window.devicePixelRatio || 1;
  if (cv.style.left !== scroller.offsetLeft + "px") cv.style.left = scroller.offsetLeft + "px";
  if (cv.style.top !== scroller.offsetTop + "px") cv.style.top = scroller.offsetTop + "px";
  const g = cv.getContext("2d")!;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = w + "px"; cv.style.height = h + "px";
    phPrev = -1;
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (phPrev >= 0) g.clearRect(phPrev - 12, 0, 24, h); else g.clearRect(0, 0, w, h);
  const vx = Math.round((x - scroller.scrollLeft) * 2) / 2;
  if (!S.show || vx < -8 || vx > w + 8) { phPrev = -1; g.clearRect(0, 0, w, h); return; }
  g.fillStyle = "#ff6b78";
  g.fillRect(vx, 0, 2, h);
  phPrev = vx;
}

/** Scroll the timeline so song time t is in view, a little in from the left. */
export function scrollToTime(t: number) { scroller.scrollLeft = Math.max(0, t * S.pps - scroller.clientWidth * 0.2); }

export function keepPlayheadVisible() {
  const x = S.playhead * S.pps, view = scroller.scrollLeft, w = scroller.clientWidth;
  if (x < view || x > view + w - 40) scroller.scrollLeft = Math.max(0, x - w * 0.2);
}
