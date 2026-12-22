/** The timeline grid: the lines drawn and the places things snap to are the same list, so you always snap to
 *  lines you can see. With music it follows the song's beats (bars, beats, then halves / quarters / eighths /
 *  sixteenths as you zoom in); without, it's seconds. */
import type { Analysis } from "../types";

export const MIN_PPS = 8, MAX_PPS = 2400;   // timeline zoom range, pixels per second

export interface GridLine { t: number; kind: "bar" | "beat" | "sub" }

export const beatSec = (a: Analysis | null): number => 60 / (a?.bpm || 120);
export const barsOf = (a: Analysis): number[] =>
  a.downbeats?.length ? a.downbeats : a.beats.filter((_, i) => i % 4 === 0);

/** How finely a beat is split at a zoom (pixels per second): finer lines appear once there's room for them. */
export function gridSubFor(a: Analysis | null, scale: number): number {
  const beatPx = beatSec(a) * scale;
  return beatPx >= 520 ? 16 : beatPx >= 240 ? 8 : beatPx >= 100 ? 4 : beatPx >= 40 ? 2 : 1;
}

const cache = new WeakMap<Analysis, Map<number, GridLine[]>>();
/** Every beat-grid line at one subdivision, sorted by time. */
export function beatGridLines(a: Analysis, sub: number): GridLine[] {
  let byKind = cache.get(a);
  if (!byKind) cache.set(a, byKind = new Map());
  const hit = byKind.get(sub);
  if (hit) return hit;
  const beats = a.beats, bars = barsOf(a), out: GridLine[] = [];
  let bi = 0;
  for (let i = 0; i < beats.length; i++) {
    while (bi < bars.length && bars[bi] < beats[i] - 0.03) bi++;
    out.push({ t: beats[i], kind: bi < bars.length && Math.abs(bars[bi] - beats[i]) < 0.03 ? "bar" : "beat" });
    const next = beats[i + 1] ?? beats[i] + beatSec(a);
    for (let k = 1; k < sub; k++) out.push({ t: beats[i] + (next - beats[i]) * k / sub, kind: "sub" });
  }
  byKind.set(sub, out);
  return out;
}

/** Seconds grid at a zoom: the labelled major step, and the minor lines between. */
export function secondsGrid(scale: number): { major: number; minor: number } {
  const major = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60].find(s => s * scale >= 64) || 120;
  return { major, minor: major >= 1 ? major / 4 : major / 2 };
}

/** The beat-grid line nearest t: at the zoom's own subdivision, or at a fixed one (1 = beats, 2 = half beats). */
export function nearestBeatLine(a: Analysis, t: number, scale: number, sub?: number): number {
  return nearestTime(beatGridLines(a, sub ?? gridSubFor(a, scale)), t);
}
const timesCache = new WeakMap<GridLine[], number[]>();
/** The time in a sorted list nearest t (t itself for an empty list). */
export function nearestTime(list: number[] | GridLine[], t: number): number {
  let L = list as number[];
  if (list.length && typeof list[0] !== "number") {   // grid lines: their times, worked out once per list
    const g = list as GridLine[];
    L = timesCache.get(g) || (timesCache.set(g, g.map(l => l.t)), timesCache.get(g)!);
  }
  if (!L.length) return t;
  let lo = 0, hi = L.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; L[m] < t ? lo = m + 1 : hi = m; }
  const x = L[Math.max(0, lo - 1)], y = L[lo];
  return Math.abs(x - t) <= Math.abs(y - t) ? x : y;
}

/** Song time -> beat number (fractional: 12.5 = halfway between the 13th and 14th beat), using the song's own
 *  beats, so musical positions stay put even though real bars differ by a few hundredths of a second.
 *  Before the first / after the last beat it carries on at the average spacing. */
export function toBeat(a: Analysis, t: number): number {
  const b = a.beats, n = b.length;
  if (n < 2) return t / beatSec(a);
  const avg = (b[n - 1] - b[0]) / (n - 1);
  if (t <= b[0]) return (t - b[0]) / avg;
  if (t >= b[n - 1]) return n - 1 + (t - b[n - 1]) / avg;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
  return lo + (t - b[lo]) / (b[lo + 1] - b[lo]);
}

/** Beat number -> song time (the inverse of toBeat). */
export function fromBeat(a: Analysis, x: number): number {
  const b = a.beats, n = b.length;
  if (n < 2) return x * beatSec(a);
  const avg = (b[n - 1] - b[0]) / (n - 1);
  if (x <= 0) return b[0] + x * avg;
  if (x >= n - 1) return b[n - 1] + (x - (n - 1)) * avg;
  const i = Math.floor(x);
  return b[i] + (x - i) * (b[i + 1] - b[i]);
}
