/* What one evening does to each light, for the Show night box: the turned-on rules (and the show night being drawn)
   walked in time order, the way the server would run them. Nothing here talks to the server or touches the page.
   The last song finishing after the stop time is not drawn. */
import { eveningAt } from "./sched";
import type { Action, Automation, Playlist, Sun } from "./sched";
import type { ShowSummary } from "./types";
import type { Scene } from "./app";

/** An evening runs from noon to noon (minutes after its own midnight), like the Schedule screen's week. */
export const NOON = 720, DAY = 1440;
export interface Seg { kind: "on" | "show"; from: number; to: number }
export interface Plan {
  lights: Map<string, { segs: Seg[]; stays: boolean }>;   // stays: still lit at noon, with nothing to turn it off
}
export interface World {
  ids: string[];                  // every light
  placed: string[];               // the lights placed on the house: the ones shows play on
  rooms: Map<string, string>;
  shows: ShowSummary[]; playlists: Playlist[]; scenes: Scene[];
  sunOn: (d: Date) => Sun;
}

export const hm = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
export const toHHMM = (min: number) => { const m = ((Math.round(min) % DAY) + DAY) % DAY; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

export function targets(a: Action, w: World): string[] {
  if (a.scope === "room") return w.ids.filter(id => (w.rooms.get(id) || "Other") === a.room);
  if (a.scope === "lights") return (a.ids || []).filter(id => w.ids.includes(id));
  return w.ids;
}

export function planEvening(day: Date, rules: Automation[], w: World): Plan {
  const on = new Map<string, boolean>(), open = new Map<string, Seg>();
  const lights: Plan["lights"] = new Map(w.ids.map(id => [id, { segs: [], stays: false }]));
  const house = w.placed.length ? w.placed : w.ids;
  let playing: { end: number; then: string } | null = null;
  /** Closes and opens the drawn stretches to match what each light does from `at`. */
  const paint = (at: number) => {
    for (const id of w.ids) {
      const kind = playing && w.placed.includes(id) ? "show" : on.get(id) ? "on" : null, cur = open.get(id);
      if (cur && cur.kind === kind) continue;
      if (cur) { cur.to = at; open.delete(id); }
      if (kind) { const s: Seg = { kind, from: at, to: NOON + DAY }; lights.get(id)!.segs.push(s); open.set(id, s); }
    }
  };
  /** The running show or list reaches its own end: what it does then. */
  const finish = () => {
    if (!playing) return;
    const { end, then } = playing;
    if (then === "off") w.ids.forEach(id => on.set(id, false));
    else if (then === "warm") house.forEach(id => on.set(id, true));
    else if (then !== "stop") { playing = { end: Infinity, then: "stop" }; return; }   // another show loops on
    playing = null;
    paint(end);
  };
  const fires = rules.filter(a => a.enabled).map(a => ({ a, at: eveningAt(a.trigger, w.sunOn, day, NOON) }))
    .filter((f): f is { a: Automation; at: number } => f.at != null).sort((x, y) => x.at - y.at);
  for (const { a, at } of fires) {
    if (playing && playing.end <= at) finish();
    for (const x of a.actions) {
      if (x.type === "power" || x.type === "scene") {
        playing = null;                                  // the server stops a playing show first
        if (x.type === "power") targets(x, w).forEach(id => on.set(id, x.on !== false));
        else for (const [id, st] of Object.entries(w.scenes.find(s => s.id === x.scene_id)?.states || {})) on.set(id, !!st.on);
      } else if (x.type === "stop_show") playing = null;
      else if (x.type === "show") {
        const dur = w.shows.find(s => s.id === x.show_id)?.duration;
        playing = { end: !x.loop && dur ? at + dur / 60 : Infinity, then: "stop" };
      } else if (x.type === "playlist") {
        const pl = w.playlists.find(p => p.id === x.playlist_id);
        if (!pl) continue;
        let end = Infinity;
        if (x.until) { end = hm(x.until); while (end <= at) end += DAY; }
        else if (!pl.loop) end = at + (pl.items.reduce((t, id) => t + (w.shows.find(s => s.id === id)?.duration || 0), 0) + pl.gap * Math.max(0, pl.items.length - 1)) / 60;
        playing = { end, then: pl.end || "stop" };
      }
      paint(at);
    }
  }
  if (playing && playing.end <= NOON + DAY) finish();
  for (const [id, seg] of open) if (seg.to >= NOON + DAY) lights.get(id)!.stays = true;
  return { lights };
}
