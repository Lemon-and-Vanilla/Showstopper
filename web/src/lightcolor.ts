/* How a light looks, for every screen that draws the lights: whether it gives off light, its color, a scene's colors
   as a bar, and the house picture's colors from the lights' own states. And following a show on the house: while one
   plays on the real lights, /api/live has its frames. */
import { api, cards, kelvinToRgb, pct, rgbCss } from "./app";
import type { LightState, RGB, Scene } from "./app";
import { LayoutPreview } from "./layout";

export const lit = (st: LightState) => !!st.on && st.online !== false;
/** The color a light gives off: its white temperature, else its color (black means "not reported": white). */
export const lightRgb = (st: LightState): RGB =>
  st.kelvin ? kelvinToRgb(st.kelvin) : st.color && st.color.some(v => v) ? st.color : [255, 255, 255];

/** The scene's colors as a bar (up to four bands). */
export function sceneBar(s: Scene): string {
  const cols = [...new Set(Object.values(s.states).filter(st => st.on).map(st => rgbCss(lightRgb(st))))].slice(0, 4);
  if (!cols.length) return "#2a2d35";    // a scene with everything off
  if (cols.length === 1) return cols[0];
  return `linear-gradient(90deg, ${cols.map((c, i) => `${c} ${(i * 100) / cols.length}% ${((i + 1) * 100) / cols.length}%`).join(", ")})`;
}

/** The house picture's frame from the lights' own states: one "rrggbb" per placed light (the picture spreads it over
 *  the bulbs), dimmed by brightness the way the server's /api/live draws it: color x (0.35 + 0.65 x level). */
export function lightsFrame(): Record<string, string> {
  const frame: Record<string, string> = {};
  for (const f of LayoutPreview.fixtures()) {
    const st = (f.deviceId && cards.get(f.deviceId)?.state) || {};
    const k = lit(st) ? 0.35 + (0.65 * (st.brightness == null ? 100 : pct(st.brightness))) / 100 : 0;
    frame[f.id] = lightRgb(st).map(v => Math.round(v * k).toString(16).padStart(2, "0")).join("");
  }
  return frame;
}

/** What the real lights show, as /api/live reports it: a show's frame while one plays on them ("show"), else each
 *  light as it is, bulb by bulb (a scene's colors, lights not answering in black) from the server ("lights"). */
export interface LiveShow { frame: Record<string, string>; show: string; playlist: string | null; t: number }
export interface Live { frame: Record<string, string>; source: "show" | "lights"; show: string; playlist: string | null; t: number }

/** The same picture the show editor's Live view draws, for every house picture: while `visible()`, asks the server
 *  what the lights show, frame by frame during a show (paced like each real light), else several times a second.
 *  `on` hears every answer. Calling start() again while it runs only asks again at once (after a light changed). */
export function followLive(visible: () => boolean, on: (live: Live) => void) {
  let running = false, showing = false, wake: (() => void) | null = null;
  let pacer: ReturnType<typeof LayoutPreview.pacer> | null = null;
  return async function start() {
    if (running) { wake?.(); return; }
    running = true;
    while (visible()) {
      const started = performance.now();
      try {
        const r = await api("GET", "/api/live");
        if (r.source === "show") {
          showing = true;
          on({ frame: (pacer ||= LayoutPreview.pacer()).pace(r.frame) || {}, source: "show", show: r.show || "show", playlist: r.playlist || null, t: +r.t || 0 });
        } else {
          if (showing) { showing = false; pacer?.reset(); }
          on({ frame: r.frame || {}, source: "lights", show: "", playlist: null, t: 0 });
        }
      } catch { /* try again */ }
      const wait = showing && pacer ? Math.max(0, pacer.interval() - (performance.now() - started)) : IDLE_MS;
      await new Promise<void>(res => { const tm = setTimeout(res, wait); wake = () => { clearTimeout(tm); res(); }; });
      wake = null;
    }
    running = false;
  };
}
const IDLE_MS = 400;

/** A light just changed here: its bulbs in `frame` take its new color at once, until the server's next answer. */
export function withLight(frame: Record<string, string>, devId: string): Record<string, string> {
  const mine = lightsFrame(), out = { ...frame };
  for (const f of LayoutPreview.fixtures()) {
    if (f.deviceId !== devId || !mine[f.id]) continue;
    const n = Math.max(1, (frame[f.id] || "").length / 6);
    out[f.id] = mine[f.id].repeat(n);
  }
  return out;
}
