/** Effect colors: "#rrggbb", "#rrggbbaa" (last byte = opacity) or the older "clear" (fully see-through). */
import type { Color } from "../types";

/** A plain, fully opaque "#rrggbb". */
export const isHex = (v: Color | null | undefined): boolean => /^#[0-9a-f]{6}$/i.test(v || "");

/** A color's opacity in percent: 100 for plain colors, 0 for "clear". */
export const colorOp = (v: Color | null | undefined): number =>
  v === "clear" ? 0 : /^#[0-9a-f]{8}$/i.test(v || "") ? Math.round(parseInt(v!.slice(7), 16) / 2.55) : 100;
