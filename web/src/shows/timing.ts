/* The Timing part of one effect's panel: a picture of how it starts and ends (drag the dots for the fades and the
   crossfade), one Start and one Length in bars or in seconds, and the three blending times. The boxes carry
   data-clip, so sidepanel.ts applies what is typed into them like every other box of the panel. */
import { $, esc } from "../app";
import type { EffectClip } from "../types";
import { ShowsUI } from "../showsui";
import { cur, MIN_DUR, serialize, sidePanel } from "./core";
import { effectsBefore, setCrossfade } from "./editing";
import { fmt } from "./format";
import { fromBeat, toBeat } from "./grid";
import { isAuto } from "./lanes";
import { S } from "./state";
import { barBeat, barsOf, beatMode } from "./timeline";

// ---- musical positions: bars counted from the song's first bar, a quarter bar per beat
const firstBeat = () => (S.analysis && barsOf().length ? toBeat(S.analysis, barsOf()[0]) : 0);
export const barNum = (t: number) => 1 + (toBeat(S.analysis!, t) - firstBeat()) / 4;
export const barTime = (bar: number) => fromBeat(S.analysis!, firstBeat() + (bar - 1) * 4);
/** A bar number as shown: two decimals, and a hair off a beat (0.99) reads as the beat (1). */
const barText = (v: number) => { const q = Math.round(v * 4) / 4; return String(+(Math.abs(v - q) <= 0.015 ? q : v).toFixed(2)); };

type Blend = "fadeIn" | "fadeOut" | "xfade";

/** Whether the effect that follows this one crossfades out of it (this one's fade-out then doesn't play). */
const handsOver = (c: EffectClip) => cur().clips.some(o => o !== c && !isAuto(o) && (o.xfade ?? 0) > 0 && o.track === c.track &&
  (o.layer || 0) === (c.layer || 0) && o.start > c.start && Math.abs(c.start + c.dur - o.start) <= 0.05);

/** One box with − and + beside it. */
function box(key: string, label: string, value: string, step: number, min: number | null, title = "") {
  return `<div class="fld"><label>${label}</label><div class="sh-num"${title ? ` title="${title}"` : ""}>
    <button type="button" data-step="${key}:-1" aria-label="${label}: less" tabindex="-1">−</button>
    <input type="number" data-clip="${key}" step="${step}" ${min == null ? "" : `min="${min}"`} value="${value}">
    <button type="button" data-step="${key}:1" aria-label="${label}: more" tabindex="-1">+</button></div></div>`;
}

/** Where the picture puts the cut (x0) and this effect's end (x1), and how far the crossfade reaches to each side of
 *  the cut in seconds. The cut moves right when a long crossfade needs room before it. */
function scale(clip: EffectClip) {
  const before = effectsBefore(clip), dur = clip.dur || MIN_DUR, x1 = 260;
  const half = before.length ? Math.min(clip.xfade || 0, dur, ...before.map(o => o.dur)) / 2 : 0;
  const h = half / dur;
  const x0 = before.length ? Math.max(56, (8 + h * x1) / (1 + h)) : 10;
  return { x0, x1, w: x1 - x0, half };
}

/** The effect (and what it blends from) as a shape over time, with a dot to drag for each blending time. */
function picture(clip: EffectClip) {
  const before = effectsBefore(clip), dur = clip.dur || MIN_DUR;
  const { x0, x1, w, half } = scale(clip);
  const top = 14, base = 68;
  const px = (secs: number) => Math.max(0, Math.min(1, secs / dur)) * w;
  const xf = before.length ? clip.xfade || 0 : 0;        // a crossfade takes the place of the fade-in
  const fi = xf ? 0 : clip.fadeIn || 0, fo = handsOver(clip) ? 0 : clip.fadeOut || 0;
  const ramp = xf ? px(half) * 2 : px(fi), start = xf ? x0 - px(half) : x0;      // (a crossfade starts before the cut)
  // fades longer than the effect together: it peaks where they cross, below full
  const room = x1 - start, out = px(fo), over = ramp + out > room ? room / (ramp + out) : 1;
  const shape = over < 1 ? `${start},${base} ${start + ramp * over},${base - (base - top) * over} ${x1},${base}`
    : `${start},${base} ${start + ramp},${top} ${x1 - out},${top} ${x1},${base}`;
  const oldOut = xf ? px(half) : 0, oldIn = xf ? px(half) : 0, oldFade = xf ? 0 : Math.min(36, px(before[0]?.fadeOut || 0));
  const dot = (k: Blend, x: number, y: number, name: string) =>
    `<circle class="sh-dot" data-dot="${k}" cx="${x.toFixed(1)}" cy="${y}" r="6"><title>Drag: ${name}</title></circle>`;
  return `${before.length ? `<polygon class="old" points="4,${base} 4,${top} ${x0 - oldFade - oldIn},${top} ${x0 + oldOut},${base}"/>
      <line class="cut" x1="${x0}" y1="${top - 6}" x2="${x0}" y2="${base}"/>` : ""}
    <polygon class="this" points="${shape}"/>
    <line x1="4" y1="${base}" x2="266" y2="${base}"/>
    ${before.length ? `<text x="4" y="86">effect before</text>` : ""}<text x="260" y="86" text-anchor="end">this effect</text>
    ${xf ? "" : dot("fadeIn", x0 + px(fi), top, "fade in")}${handsOver(clip) ? "" : dot("fadeOut", x1 - px(fo), top, "fade out")}
    ${before.length ? dot("xfade", x0 + px(xf ? half : 0), base, "crossfade") : ""}`;
}

export function timingSection(clip: EffectClip) {
  const musical = beatMode() && !!S.analysis, bars = musical && ShowsUI.get("timeUnit") !== "sec", end = clip.start + clip.dur;
  const before = effectsBefore(clip);
  const names = esc(before.map(o => S.effectById[o.effect]?.name || o.effect).join(" and "));
  const secs = (k: Blend) => String(+(clip[k] || 0) || 0);
  return `<section class="sec sh-timing">
    <div class="sh-timehead"><div class="eyebrow">Timing</div>
      ${musical ? `<span class="seg"><button type="button" data-unit="bars" aria-pressed="${bars}" class="${bars ? "on" : ""}">Bars</button><button type="button" data-unit="sec" aria-pressed="${!bars}" class="${bars ? "" : "on"}">Seconds</button></span>` : ""}</div>
    <div class="sh-two">${bars
      ? box("bar", "Starts at bar", barText(barNum(clip.start)), 0.25, null) +
        box("bars", "Lasts (bars)", barText(barNum(end) - barNum(clip.start)), 0.25, 0.01)
      : box("start", "Start (sec)", clip.start.toFixed(2), 0.1, 0) + box("dur", "Length (sec)", clip.dur.toFixed(2), 0.01, MIN_DUR)}</div>
    <div class="sh-when">${musical ? `<b>${barBeat(clip.start)} to ${barBeat(end)}</b> <span class="faint">· ` : `<span class="faint">`}${fmt(clip.start)} to ${fmt(end)}</span></div>
    <svg class="sh-shape" viewBox="0 0 270 90" role="img" aria-label="How this effect fades in and out">${picture(clip)}</svg>
    <div class="sh-three">${box("xfade", "Crossfade", secs("xfade"), 0.1, 0, "Blends in from the effect just before this one (seconds)")
      }${box("fadeIn", "Fade in", secs("fadeIn"), 0.1, 0, "Seconds")}${box("fadeOut", "Fade out", secs("fadeOut"), 0.1, 0, "Seconds")}</div>
    <p class="faint sh-xfade-note">${before.length ? `${+(clip.xfade || 0) > 0 ? "Melts in from" : "Type a number above 0 to melt in from"} ${names} instead of cutting.`
      : "Crossfade works when another effect on this track ends right where this one starts."}${
      handsOver(clip) ? " The next effect crossfades from this one, so this one doesn't fade out." : ""}</p>
  </section>`;
}

/** The − and + buttons, the Bars / Seconds switch and the dots. `redraw` rebuilds the panel, `edited` saves. */
export function bindTiming(clip: EffectClip, edited: () => void, redraw: (from?: HTMLElement) => void) {
  sidePanel.querySelectorAll<HTMLButtonElement>("[data-unit]").forEach(b => b.onclick = () => {
    ShowsUI.set({ timeUnit: b.dataset.unit || "bars" }, false);
    redraw();
  });
  sidePanel.querySelectorAll<HTMLButtonElement>("[data-step]").forEach(b => b.onclick = () => {
    const [key, dir] = (b.dataset.step || ":").split(":");
    const inp = $<HTMLInputElement>(`[data-clip="${key}"]`, sidePanel);
    const by = key === "bar" || key === "bars" ? 0.25 : 0.1;
    let v = (+inp.value || 0) + +dir * by;
    if (key !== "bar") v = Math.max(key === "bars" ? 0.25 : key === "dur" ? MIN_DUR : 0, v);
    const next = String(+v.toFixed(2));
    if (+next === +inp.value) return;
    inp.value = next;
    inp.dispatchEvent(new Event("change"));
  });

  const svg = sidePanel.querySelector<SVGSVGElement>(".sh-shape");
  if (!svg) return;
  let drag: { k: Blend; x: number; w: number; was: number; now: number } | null = null;
  svg.addEventListener("pointerdown", ev => {
    const k = (ev.target as SVGElement).dataset?.dot as Blend | undefined;
    if (!k || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur();   // so that Ctrl+Z after the drag is the editor's
    svg.setPointerCapture(ev.pointerId);
    const was = +(clip[k] || 0);
    // the picture's width of this effect, as it was when the drag began (the cut moves as a crossfade grows)
    const w = scale(clip).w / 270 * svg.getBoundingClientRect().width;
    drag = { k, x: ev.clientX, w, was, now: was };
    S.pendingUndo = serialize();      // the whole drag is one undo step
  });
  svg.addEventListener("pointermove", ev => {
    if (!drag) return;
    const { k } = drag, dur = clip.dur;
    // (the crossfade dot sits at its end, half the crossfade past the cut: it grows twice as fast as the dot moves)
    const by = (ev.clientX - drag.x) / drag.w * dur * (k === "fadeOut" ? -1 : k === "xfade" ? 2 : 1);
    const max = k === "xfade" ? dur : Math.max(0, dur - (k === "fadeIn" ? +(clip.fadeOut || 0) : +(clip.fadeIn || 0)));
    // the dot starts where it is drawn (never past the end), and moves in tenths of a second
    const v = +Math.max(0, Math.min(max, Math.round((Math.min(drag.was, dur) + by) * 10) / 10)).toFixed(3);
    if (v === drag.now) return;
    drag.now = v;
    clip[k] = v;
    edited();
    svg.innerHTML = picture(clip);
    $<HTMLInputElement>(`[data-clip="${k}"]`, sidePanel).value = String(v);
  });
  const end = () => {
    if (!drag) return;
    const { k, was, now } = drag;
    drag = null;
    if (now === was) { S.pendingUndo = null; return; }
    if (k === "xfade") { setCrossfade(clip, now); edited(); }   // it replaces the fades at that cut
    else if (k === "fadeIn" && now > 0) { delete clip.xfade; edited(); }
    redraw();
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
}
