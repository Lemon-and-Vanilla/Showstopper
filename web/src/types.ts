/* The show data model: one definition that every part of the editor (and, later, tests) agrees on.
   It mirrors what app.py stores in data/lights.json and what show.py plays. */

/** "#rrggbb", "#rrggbbaa" (the last byte is opacity: 00 = clear) or the older "clear". */
export type Color = string;

/** An effect's settings, keyed by the effect's parameter keys (see /api/effects). */
export type EffectParams = Record<string, string | number | boolean | Color[] | Record<string, Color[]>>;

export type BlendMode = "normal" | "add" | "lighten" | "darken" | "multiply" | "subtract" | "mask";
export type IntensityCurve = "flat" | "up" | "down" | "swell" | "dip";

interface ClipBase {
  id: string;
  track: string;
  start: number;          // seconds into the show
  dur: number;            // seconds
  layer?: number;         // higher draws on top of overlapping clips
}

/** An effect on a track: "all" (Whole display), a group id, or a light (fixture) id. */
export interface EffectClip extends ClipBase {
  effect: string;         // an effect id from /api/effects
  params: EffectParams;
  blend?: BlendMode;
  level?: number;         // 0..100
  curve?: IntensityCurve;
  fadeIn?: number;
  fadeOut?: number;
  xfade?: number;         // seconds: melts in from the effect that ends where this one starts (same track and layer)
}

/** What an automation clip steers. */
export type AutomationKind = "master" | "hue" | "sat" | "speed";

/** One point of an automation curve: t and v are 0..1 across the clip; k bends the line to the next point. */
export interface AutomationPoint { t: number; v: number; k?: number }

/** A drawn curve on a track's automation lane: track "auto:all", "auto:group:<id>" or "auto:light:<id>". */
export interface AutomationClip extends ClipBase {
  kind?: AutomationKind;  // missing = brightness (older shows)
  points: AutomationPoint[];
}

export type Clip = EffectClip | AutomationClip;
/** Automation clips live on lanes named "auto:…"; everything else is an effect clip. */

/** A named part of the song (Verse, Drop…), shown on the SECTIONS ribbon. */
/** A named part of the song: from t to `end`, or, without an end, until the next part starts (or the show ends). */
export interface Section { t: number; name: string; color?: string; end?: number }

export interface Show {
  id: string;
  name: string;
  duration: number;       // seconds
  brightness?: number;    // 5..100
  loopFade?: number;      // seconds the end blends into the start when it repeats (show.py loop_fade); missing: 1 s, 0 with music
  audio?: string | null;  // "/media/<file>"
  audioName?: string | null;
  clips: Clip[];
  views?: string[];       // the views it takes over (views.ts); missing: the front
  rooms?: string[];       // the rooms it plays in (each light's room); when set, these decide its lights, not views
  markers?: number[];     // beat markers, seconds
  sections?: Section[];
  autoLanes?: string[];   // automation lanes switched on with no clips yet: "all", "group:<id>", "light:<id>"
  rev?: number;           // goes up by one on every save; sent back as "base" so an older copy can't replace a newer show
}

/** The song's beat analysis (GET /api/shows/<id>/analysis). */
export interface Analysis {
  bpm: number;
  beats: number[];
  downbeats: number[];
  onsets: number[];
  duration: number;
}

/** One setting of an effect, as /api/effects describes it. */
export interface EffectParamDef {
  key: string;
  label: string;
  type: "color" | "colors" | "select" | "number";
  default: unknown;
  min?: number; max?: number; step?: number;
  options?: [string, string][];
}

/** An effect the engine can play (GET /api/effects). */
export interface EffectDef { id: string; name: string; color: string; params: EffectParamDef[] }

/** A light group: several lights joined end to end into one track. */
export interface Group { id: string; name: string; members: string[] }

/** A saved effect look ("My presets"). */
export interface Preset {
  id: string; name: string; effect: string; params: EffectParams;
  blend?: BlendMode; level?: number; curve?: IntensityCurve; dur?: number; fadeIn?: number; fadeOut?: number;
}

/** A show as listed by GET /api/shows. */
/** A show in the list (GET /api/shows). `updated`: when the server last saved it, in seconds since 1970. */
export interface ShowSummary { id: string; name: string; duration?: number; audio?: string | null; updated?: number; clips?: number }
