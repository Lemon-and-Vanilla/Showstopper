/** Small formatting helpers shared across the Shows editor. */

/** A short random id for new clips and sections. */
export const uid = (): string => Math.random().toString(36).slice(2, 9);

/** Seconds as m:ss.s, e.g. 83.42 -> "1:23.4". */
export function fmt(t: number): string {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** 0..1 as a whole percentage, e.g. 0.42 -> "42%". */
export const pct = (v: number): string => Math.round(v * 100) + "%";
