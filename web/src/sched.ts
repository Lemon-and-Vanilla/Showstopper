/* The schedule's data as the server sends it (automations, playlists, the running playlist, the lights check) and the
   plain-words text for it, shared by the Schedule screen and Home. Nothing here talks to the server. */
import { devices, esc, rgbCss, scenes } from "./app";
import type { RGB } from "./app";
import type { ShowSummary } from "./types";

/** When an automation runs: a time of day, or minutes before / after sunrise or sunset, on some weekdays (0 = Mon). */
export interface Trigger { type: "time" | "sunrise" | "sunset"; time?: string; offset?: number; days?: number[] }
/** One step of an automation. */
export interface Action {
  type: string; scene_id?: string; show_id?: string; loop?: boolean; playlist_id?: string; until?: string | null;
  on?: boolean; scope?: string; room?: string; ids?: string[]; brightness?: number; color?: RGB; kelvin?: number;
}
export interface Automation {
  id: string; name: string; enabled: boolean; trigger: Trigger; actions: Action[];
  next_run?: string; last_run?: string; last_result?: string;
  night?: string;   // made by the Show night box (night.ts): "show" or "off"
}
export interface Playlist {
  id: string; name: string; items: string[]; loop?: boolean; shuffle?: boolean; gap: number;
  intermission?: string | null; end?: string; night?: boolean;
}
/** The playlist playing now (GET /api/playlists "running"). index is 1-based; state "intermission" between shows. */
export interface Running { playlist_id?: string; name: string; state: string; index: number; count: number; show?: string; show_id?: string; until?: string; until_date?: string }
/** "10:00 PM", or "10:00 PM tomorrow" when the list stops on a later day (its stop time had passed when it started). */
export const untilText = (r: Running) => {
  if (!r.until) return "";
  const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return fmtTime(r.until) + (r.until_date && r.until_date > today ? " tomorrow" : "");
};
export interface Health {
  ok: boolean; problems: string[]; reason: string; time: string; skipped?: string;
  devices: { id?: string; name: string; online: boolean; error?: string; in_shows?: boolean; needs_key?: boolean }[];
}
export interface Alert { level: string; time: string; message: string; count: number }
/** Today's sunrise and sunset ("HH:MM"), or null until the owner sets their location. */
export type Sun = { sunrise: string; sunset: string } | null;

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** The server checks every light this long before a scheduled show or playlist (automations.PRECHECK). */
export const PRECHECK_MIN = 15;

/** "18:05" -> "6:05 PM". */
export const fmtTime = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
/** Minutes after midnight -> "6:05 PM". */
export const fmtMinutes = (min: number) => { const m = Math.round(min); return fmtTime(`${Math.floor(m / 60) % 24}:${m % 60}`); };   // (whole minutes first: 18:59.6 is 7:00 PM, not "6:60")
const isoDay = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
/** "2026-12-01 18:05" -> "Today 6:05 PM" / "Tomorrow …" / "Wed, Dec 3 …". */
export const fmtWhen = (s: string | undefined) => {
  if (!s) return "";
  const [d, t] = s.split(" ");
  const day = d === isoDay(new Date()) ? "Today" : d === isoDay(new Date(Date.now() + 864e5)) ? "Tomorrow"
    : new Date(d + "T12:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return `${day} ${fmtTime(t)}`;
};
/** Whether a "YYYY-MM-DD HH:MM" time is today (in this browser's clock). */
export const isToday = (s: string | undefined) => !!s && s.slice(0, 10) === isoDay(new Date());

export const daysText = (days: number[] | undefined) => {
  if (!days || days.length === 7) return "Every day";
  const k = days.join();
  if (k === "0,1,2,3,4") return "Weekdays";
  if (k === "5,6") return "Weekends";
  return days.map(d => DAYS[d]).join(", ");
};
export const triggerText = (t: Trigger) => {
  if (t.type === "time") return `${daysText(t.days)} at ${fmtTime(t.time || "00:00")}`;
  const off = +(t.offset ?? 0) || 0;
  const rel = off ? `${Math.abs(off)} min ${off < 0 ? "before" : "after"} ${t.type}` : `at ${t.type}`;
  return `${daysText(t.days)} ${rel}`;
};

/** When an automation runs today, in minutes after midnight, or null if it doesn't run today (or needs a location
 *  that isn't set). Same rule as the server's when_on(): the weekday must be ticked, sun times move with the offset. */
export function todayAt(t: Trigger, sun: Sun, now = new Date()): number | null {
  const weekday = (now.getDay() + 6) % 7;            // 0 = Monday, like the server
  if (t.days && !t.days.includes(weekday)) return null;
  const hm = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  if (t.type === "time") return hm(t.time || "00:00");
  const base = sun?.[t.type];
  return base ? hm(base) + (+(t.offset ?? 0) || 0) : null;
}

/** When an automation runs in the evening that starts on `day`, in minutes after that day's midnight, or null. An
 *  evening runs from `from` minutes on `day` to the same time the next day, so an action at 12:30 AM belongs to the
 *  evening before (1470). Each day's sun times come from `sunOn` (sunset moves through the week). */
export function eveningAt(t: Trigger, sunOn: (d: Date) => Sun, day: Date, from: number): number | null {
  const today = todayAt(t, sunOn(day), day);
  if (today != null && today >= from) return today;
  const next = new Date(day);
  next.setDate(next.getDate() + 1);
  const late = todayAt(t, sunOn(next), next);
  return late != null && late < from ? late + 1440 : null;
}

/** A length in seconds as "3:42". */
export const fmtDur = (s: number | undefined) => s == null ? "" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** What one step of an automation does, in plain words (plain text: actionHtml is the one for a page). */
export function actionText(a: Action, shows: ShowSummary[], playlists: Playlist[]): string {
  switch (a.type) {
    case "scene": return `Scene “${scenes.find(s => s.id === a.scene_id)?.name || "(deleted)"}”`;
    case "show": return `Play show “${shows.find(s => s.id === a.show_id)?.name || "(deleted)"}”${a.loop ? " on loop" : ""}`;
    case "stop_show": return "Stop the show / show list";
    case "playlist": return `Play show list “${playlists.find(p => p.id === a.playlist_id)?.name || "(deleted)"}”${a.until ? " until " + fmtTime(a.until) : ""}`;
    case "power": return powerText(a, false);
  }
  return a.type;
}
/** An on / off step: plain text, or HTML with a dot of its colour. (Names are escaped only in the HTML: escaped
 *  here as well, "Red & Blue" showed as "Red &amp;amp; Blue" where the plain text was escaped again.) */
function powerText(a: Action, html: boolean, brief = false): string {
  const lightName = (id: string) => devices.find(d => d.id === id)?.name || "(removed light)";
  const names = (a.ids || []).map(lightName);   // brief: a long list as two names and a count (the panels list them all)
  const who = a.scope === "room" ? a.room || "" : a.scope !== "lights" ? "All lights"
    : brief && names.length > 3 ? `${names[0]}, ${names[1]} and ${names.length - 2} more` : names.join(", ") || "no lights";
  const name = html ? esc(who) : who;
  if (!a.on) return `${name} off`;
  const extra = [a.brightness ? a.brightness + "%" : "", html && a.color ? `<span class="au-dot" style="background:${rgbCss(a.color)}"></span>` : "",
    a.kelvin ? a.kelvin + "K" : ""].filter(Boolean).join(" ");
  return `${name} on${extra ? " · " + extra : ""}`;
}
/** The same as HTML, safe to put in a page. */
/** actionText for a one-line summary (Home's Tonight list). */
export const actionBrief = (a: Action, shows: ShowSummary[], playlists: Playlist[]) =>
  a.type === "power" ? powerText(a, false, true) : actionText(a, shows, playlists);
export const actionHtml = (a: Action, shows: ShowSummary[], playlists: Playlist[]) =>
  a.type === "power" ? powerText(a, true) : esc(actionText(a, shows, playlists));
