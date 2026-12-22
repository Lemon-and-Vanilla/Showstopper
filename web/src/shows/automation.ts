/** Automation curves: what each kind controls, and the curve math (kept identical to show.py). */
import type { AutomationKind, AutomationPoint } from "../types";
import { pct } from "./format";

export interface AutomationKindInfo {
  name: string;
  sub: string;                 // one-line explanation
  color: string;
  show: (v: number) => string; // a curve value 0..1 as the user reads it (42%, 120°, 2×…)
}

/** speed_factor in show.py: 0 = stopped, 0.5 = normal, 1 = 5×. */
export const speedFactor = (v: number): number => (v <= 0.5 ? 2 * v : 1 + 8 * (v - 0.5));

export const AUTO_KINDS: Record<AutomationKind, AutomationKindInfo> = {
  master: { name: "Brightness", sub: "100% = as the effects made it, 0% = off", color: "#ffd54a", show: pct },
  hue: { name: "Color shift", sub: "turns every color around the color wheel", color: "#e07cff", show: v => Math.round(v * 360) + "°" },
  sat: { name: "Saturation", sub: "0% washes every color out to white", color: "#4fc3f7", show: pct },
  speed: {
    name: "Effect speed", sub: "middle = normal, bottom = stopped, top 5×", color: "#3ecf8e",
    show: v => {
      const f = speedFactor(v);
      return f < 0.005 ? "stopped" : (f < 1 ? f.toFixed(2) : f.toFixed(f < 2 ? 2 : 1)).replace(/\.?0+$/, "") + "×";
    },
  },
};

/** One segment's shape, 0..1 -> 0..1. k = 0 straight; k > 0 starts slow; k < 0 starts fast. Same as show.py. */
export const autoShape = (x: number, k: number): number => (k ? x ** (2 ** (3 * Math.max(-1, Math.min(1, k)))) : x);

/** The curve's value at x (0..1 through the clip); points must be sorted by t. */
export function autoValue(pts: AutomationPoint[], x: number): number {
  if (!pts.length) return 0;
  if (x <= pts[0].t) return pts[0].v;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (x <= b.t) {
      const span = b.t - a.t, f = span > 0 ? (x - a.t) / span : 1;
      return a.v + (b.v - a.v) * autoShape(f, a.k || 0);
    }
  }
  return pts[pts.length - 1].v;
}

/** A useful starting curve for a new clip of each kind. */
export function autoDefaultPoints(kind: AutomationKind): AutomationPoint[] {
  if (kind === "speed") return [{ t: 0, v: 0.5 }, { t: 1, v: 0.75 }];   // normal -> 3x
  if (kind === "hue") return [{ t: 0, v: 0 }, { t: 1, v: 0.5 }];        // turn halfway round the color wheel
  return [{ t: 0, v: 0 }, { t: 1, v: 1 }];
}
