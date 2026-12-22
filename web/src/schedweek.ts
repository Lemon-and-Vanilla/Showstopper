/* The Schedule screen's week: Monday to Sunday, one evening per row, with what the automations do drawn along a time axis.
   Automations only say "at 5:20 PM, do this", so the drawing works out what that means over the evening: lights
   turned on stay on (a block) until something turns them off; a show plays for its length (or until stopped, when it
   loops); a playlist plays until its stop time, its shows' total length, or on and on if it repeats. Markers show
   sunset (each day's own), everything-off moments, and the lights check the server runs before each show. Nothing
   here talks to the server or touches the page; automations.ts draws the HTML it returns. */
import { esc, kelvinToRgb, rgbCss, scenes } from "./app";
import type { ShowSummary } from "./types";
import { lightRgb } from "./lightcolor";
import { PRECHECK_MIN, actionText, eveningAt, fmtMinutes } from "./sched";
import type { Action, Automation, Playlist, Sun } from "./sched";

/** What the right-hand panel can show. */
export interface Pick { kind: "auto" | "playlist" | "check" | "sun"; id: string }
interface Block { kind: "on" | "play"; from: number; to: number; open: boolean; color: string; auto: Automation; what: string }
interface Mark { kind: "off" | "check" | "sun"; at: number; title: string; pick: Pick }
export interface Evening { day: Date; iso: string; tonight: boolean; past: boolean; sunset: number | null; blocks: Block[]; marks: Mark[] }
export interface Week { evenings: Evening[]; from: number; to: number; now: number | null; anything: boolean }

/** An evening runs from noon to noon, so "off at sunrise" ends the night before and the week reads one night per row. */
const NOON = 720;
const WARM = "#e2a04a";
export const isoDay = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
const hm = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const plain = (a: Action, shows: ShowSummary[], playlists: Playlist[]) => actionText(a, shows, playlists).replace(/<[^>]+>/g, "").trim();

/** The color a "lights on" step gives: its color, its white, or a warm white when it keeps the lights' own color. */
function onColor(a: Action): string {
  if (a.color) return rgbCss(a.color);
  if (a.kelvin) return a.kelvin < 4000 ? WARM : rgbCss(kelvinToRgb(a.kelvin));
  return WARM;
}
/** A scene's first lit color (scenes can mix many; the block takes one tint). */
function sceneColor(id: string | undefined): string {
  const s = scenes.find(x => x.id === id), st = s && Object.values(s.states).find(x => x.on);
  return st ? rgbCss(lightRgb(st)) : WARM;
}

/** Works out one evening from the turned-on automations. `sunOn` gives a day's sun times (null without a location). */
function evening(day: Date, autos: Automation[], playlists: Playlist[], shows: ShowSummary[], sunOn: (d: Date) => Sun): Evening {
  const blocks: Block[] = [], marks: Mark[] = [];
  const fires = autos.filter(a => a.enabled).map(a => ({ a, at: eveningAt(a.trigger, sunOn, day, NOON) }))
    .filter((f): f is { a: Automation; at: number } => f.at != null).sort((x, y) => x.at - y.at);
  // the blocks still lit, each with the lights it stands for (null: all of them, or a room)
  const lit = new Map<string, { block: Block; ids: string[] | null }>();
  let playing: Block | null = null, then: { at: number; what: string; a: Automation } | null = null;     // what the running show list does when it ends
  const end = (b: Block, at: number) => { if (b.to > at) { b.to = at; b.open = false; } };
  /** These lights (null: all) are no longer what an earlier block says. */
  const take = (ids: string[] | null, key: string, at: number) => {
    for (const [k, l] of lit) {
      if (ids && l.ids) l.ids = l.ids.filter(i => !ids.includes(i));
      if (key === "all" || k === key || (l.ids && !l.ids.length)) { end(l.block, at); lit.delete(k); }
    }
  };
  const start = (b: Omit<Block, "to" | "open">, length = Infinity) => {
    const block = { ...b, to: b.from + length, open: length === Infinity };
    blocks.push(block);
    return block;
  };
  /** The show list reaches its own end (before `limit`): it turns every light off, or lights the house warm white, as its "Afterwards" says. */
  const settle = (limit: number) => {
    if (!then || then.at > limit) return;
    const { at: t, what: how, a } = then;
    then = null;
    if (how === "off") {
      take(null, "all", t);
      marks.push({ kind: "off", at: t, title: `${fmtMinutes(t)} · ${a.name}: the show list ends, all lights off`, pick: { kind: "auto", id: a.id } });
    } else if (how === "warm") {
      take(null, "all", t);
      lit.set("all", { block: start({ kind: "on", from: t, auto: a, what: "the show list ends, house lights on warm white", color: WARM }), ids: null });
    }
  };
  for (const { a, at } of fires) {
    settle(at);
    for (const x of a.actions) {
      const what = plain(x, shows, playlists);
      if (x.type === "power" || x.type === "scene") {
        if (playing) { end(playing, at); playing = null; then = null; }     // (the server stops whatever show is playing before a scene or an on / off)
        // which lights: a picture scene and a pick of lights only theirs; "all lights" covers everything
        const scene = x.type === "scene" ? scenes.find(s => s.id === x.scene_id) : null;
        const ids = scene ? scene.ids || null : x.scope === "lights" ? x.ids || [] : null;
        const key = ids ? "ids:" + [...ids].sort().join() : x.type === "power" && x.scope === "room" ? "room:" + x.room : "all";
        take(ids, key, at);
        if (x.type === "power" && !x.on) {
          marks.push({ kind: "off", at, title: `${fmtMinutes(at)} · ${a.name}: ${what}`, pick: { kind: "auto", id: a.id } });
          continue;
        }
        lit.set(key, { block: start({ kind: "on", from: at, auto: a, what, color: x.type === "scene" ? sceneColor(x.scene_id) : onColor(x) }), ids: ids && [...ids] });
      } else if (x.type === "show" || x.type === "playlist") {
        if (playing) end(playing, at);
        then = null;
        let length = Infinity;
        if (x.type === "show") {
          const dur = shows.find(s => s.id === x.show_id)?.duration;
          if (!x.loop && dur) length = dur / 60;
        } else {
          const pl = playlists.find(p => p.id === x.playlist_id);
          if (x.until) { let u = hm(x.until); while (u <= at) u += 1440; length = u - at; }   // the next time the clock shows it
          else if (pl && !pl.loop) {
            const secs = pl.items.reduce((t, id) => t + (shows.find(s => s.id === id)?.duration || 0), 0) + pl.gap * Math.max(0, pl.items.length - 1);
            if (secs) length = secs / 60;
          }
        }
        playing = start({ kind: "play", from: at, auto: a, what, color: "" }, length);
        const pl2 = x.type === "playlist" ? playlists.find(p => p.id === x.playlist_id) : null;
        if (pl2 && length !== Infinity && (pl2.end === "off" || pl2.end === "warm")) then = { at: at + length, what: pl2.end, a };
        // the server asks every light to answer this long before a scheduled show or playlist
        marks.push({ kind: "check", at: at - PRECHECK_MIN, title: `${fmtMinutes(at - PRECHECK_MIN)} · Lights check before ${a.name}`, pick: { kind: "check", id: a.id } });
      } else if (x.type === "stop_show" && playing) { end(playing, at); playing = null; then = null; }
    }
  }
  settle(NOON + 1440);
  const sun = sunOn(day);
  const sunset = sun?.sunset ? hm(sun.sunset) : null;
  if (sunset != null) marks.push({ kind: "sun", at: sunset, title: `Sunset ${fmtMinutes(sunset)}`, pick: { kind: "sun", id: isoDay(day) } });
  return { day, iso: isoDay(day), tonight: false, past: false, sunset, blocks, marks };
}

/** The evening "now" belongs to: before 4 AM it is still last night's (like Home's Tonight). */
export function tonight(now = new Date()) {
  const d = new Date(now);
  if (now.getHours() < 4) d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** This week's evenings, Monday first (it stays put until the next Monday; early Monday is still Sunday night), and the stretch of the day to draw: from an hour before the earliest sunset to past
 *  midnight at least, wider when a rule runs earlier or later. */
export function buildWeek(autos: Automation[], playlists: Playlist[], shows: ShowSummary[], sunDays: Map<string, Sun>, todaySun: Sun,
  now = new Date()): Week {
  const current = tonight(now), monday = new Date(current);
  monday.setDate(monday.getDate() - (current.getDay() + 6) % 7);
  // a day's own sun times; the server sends a week of them (today's alone from an older server)
  const sunOn = (d: Date): Sun => sunDays.get(isoDay(d)) ?? todaySun;
  const evenings = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + i);
    const e = evening(d, autos, playlists, shows, sunOn);
    e.tonight = d.getTime() === current.getTime();
    e.past = d.getTime() < current.getTime();
    return e;
  });
  let lo = Infinity, hi = 25 * 60;                                     // at least to 1 AM
  for (const e of evenings) {
    if (e.sunset != null) lo = Math.min(lo, e.sunset - 60);
    for (const b of e.blocks) { lo = Math.min(lo, b.from); hi = Math.max(hi, b.open ? b.from + 60 : b.to + 30); }
    for (const m of e.marks) { lo = Math.min(lo, m.at); hi = Math.max(hi, m.at + 30); }
  }
  if (lo === Infinity) lo = 16 * 60;
  const from = Math.max(NOON, Math.floor(lo / 60) * 60), to = Math.min(NOON + 1440, Math.ceil(hi / 60) * 60);
  for (const e of evenings) for (const b of e.blocks) if (b.to > to) { b.to = to; b.open = true; }
  // clock minutes, like the events (real minutes since midnight are an hour off on the days the clocks change)
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const nowMin = Math.round((today.getTime() - current.getTime()) / 86400000) * 1440 + now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  return {
    evenings, from, to, now: nowMin >= from && nowMin <= to ? nowMin : null,
    anything: evenings.some(e => e.blocks.length || e.marks.some(m => m.kind !== "sun")),
  };
}

const hourLabel = (min: number) => { const h = Math.floor(min / 60) % 24; return h === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`; };

/** The week as HTML. `sel` marks the picked automation's blocks. Blocks and markers carry data-pick="kind:id". */
export function weekHtml(w: Week, sel: string): string {
  const span = w.to - w.from, hours = span / 60;
  const pc = (m: number) => `${(((m - w.from) / span) * 100).toFixed(3)}%`;
  const wd = (m: number) => `${((m / span) * 100).toFixed(3)}%`;
  // label every hour, or every other one when the evening is long (the phone hides the odd ones too)
  const every = hours > 12 ? 2 : 1;
  const ticks = Array.from({ length: hours + 1 }, (_, i) => i).filter(i => i % every === 0)
    .map((i, n) => `<span class="${n % 2 ? "odd" : ""}" style="left:${pc(w.from + i * 60)}">${hourLabel(w.from + i * 60)}</span>`).join("");
  const rows = w.evenings.map(e => {
    const label = e.day.toLocaleDateString(undefined, { weekday: "short" }), date = e.day.getDate();
    const blocks = e.blocks.map(b => {
      // a show drawn over the lights soon after they come on leaves no room for their name (the tooltip keeps it)
      const cover = b.kind === "on" ? Math.min(...e.blocks.filter(x => x.kind === "play" && x.from >= b.from && x.from < b.to).map(x => x.from)) : Infinity;
      const named = (Math.min(cover, b.to) - b.from) / span > 0.16;
      const until = b.open ? "and on" : `to ${fmtMinutes(b.to % 1440)}`;
      const title = `${b.auto.name}: ${fmtMinutes(b.from % 1440)} ${until} · ${b.what}`;
      return `<button class="wblk ${b.kind === "play" ? "show" : "warm"}${b.open ? " open" : ""}${sel === "auto:" + b.auto.id ? " sel" : ""}"
        data-pick="auto:${esc(b.auto.id)}" style="left:${pc(b.from)};width:${wd(Math.max(4, b.to - b.from))};--c:${b.color || WARM}"
        title="${esc(title)}" aria-label="${esc(title)}"><span>${named ? esc(b.auto.name) : ""}</span></button>`;
    }).join("");
    const marks = e.marks.map(m => `<button class="mk ${m.kind}${sel === m.pick.kind + ":" + m.pick.id ? " sel" : ""}" data-pick="${m.pick.kind}:${esc(m.pick.id)}"
      style="left:${pc(m.at)}" title="${esc(m.title)}" aria-label="${esc(m.title)}"></button>`).join("");
    const now = e.tonight && w.now != null ? `<i class="wnow${(w.now - w.from) / span > 0.9 ? " end" : ""}" style="left:${pc(w.now)}"></i>` : "";
    return `<div class="wr${e.tonight ? " today" : ""}${e.past ? " past" : ""}" data-day="${e.iso}"><span class="d" title="${esc(e.day.toLocaleDateString(undefined,
      { weekday: "long", month: "long", day: "numeric" }))}${e.tonight ? " (tonight)" : ""}">${esc(label)} <span class="num">${date}</span>${e.tonight ? `<i class="led"></i>` : ""}</span>
      <div class="ln" style="--hours:${hours}">${blocks}${marks}${now}</div></div>`;
  }).join("");
  return `<div class="wr axis"><span></span><div class="ln">${ticks}</div></div>${rows}`;
}
