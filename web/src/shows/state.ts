/* Everything the Shows editor shares between its parts: the open show, selection, zoom, playback, undo…
   One object so every module reads and writes the same values. */
import type { Waveform } from "./waveform";
import type { Show, Clip, EffectClip, Analysis, AutomationKind, EffectDef, Group, Preset, ShowSummary } from "../types";

/** A pointer gesture in progress on the timeline; its fields depend on the mode (move, resize, box, erase…). */
export type Drag = { mode: string; [k: string]: any };

export const S = {
  // data
  effects: [] as EffectDef[],
  effectById: {} as Record<string, EffectDef>,
  shows: [] as ShowSummary[],
  show: null as Show | null,
  session: "front",     // the set the editor is working in: each set has its own open show and its own player
  // the player the open show is playing in, when that isn't this set's own: a show that lights both sets, started on
  // the front, plays in the front's player even while the editor looks at the back porch ("" = this set's player)
  lane: "",
  groups: [] as Group[],
  presets: [] as Preset[],
  analysis: null as Analysis | null,      // the song's beats

  // view
  pps: 50,                                // timeline zoom, pixels per second
  visible: false,                         // the Shows tab is showing
  folderOpen: localStorage.getItem("lc-folder-open") === "1",   // single lights shown one by one (else folded into one row of strips)
  tool: "select" as "select" | "add" | "split",               // the timeline tool (transport bar)
  fxMenuOpen: false,
  viewRaf: 0,

  // selection, editing, clipboard
  selected: null as string | null,        // the clip the side panel shows
  sel: new Set<string>(),
  brush: "solid",                         // effect placed by clicking a track
  brushId: null as string | null,         // the clip last clicked (stamped by clicking a track)
  brushTpl: null as Partial<EffectClip> | null,   // the clip a click on empty space stamps
  autoBrushId: null as string | null,     // the automation clip last clicked
  autoBrushKind: "master" as AutomationKind,
  clipboard: null as Clip[] | null,
  lookClipboard: null as Partial<EffectClip> | null,   // Ctrl+Shift+C: one clip's effect + settings
  undoStack: [] as string[],
  redoStack: [] as string[],
  pendingUndo: null as string | null,
  drag: null as Drag | null,
  lastAutoTap: null as { el: string; time: number; x?: number; y?: number } | null,
  saveTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  saveDue: false,          // an edit is waiting for its (half a second later) save

  // automation editor window
  aedDialog: null as HTMLDialogElement | null,
  aedView: { id: null as string | null, z: 1, off: 0 },   // zoom (1 = whole clip) and where the view starts (0..1)

  // playback, music, preview
  repeatPart: null as { a: number; b: number; name: string } | null,   // "Repeat part": the song part being repeated
  playhead: 0,
  playing: false,
  polling: false,
  clock: null as { t: number; at: number } | null,      // smooth playhead: song time t at performance.now() = at
  phRaf: 0,
  audio: null as HTMLAudioElement | null,
  audioUrl: null as string | null,
  wave: null as Waveform | null,                         // the song measured for the timeline waveform
  volume: Math.max(0, Math.min(100, +(localStorage.getItem("lc-show-volume") ?? 100))),
  muted: localStorage.getItem("lc-show-muted") === "1",
  preview: null as any,                                  // the 2D / 3D light preview (layout.js / view3d.js)
  pacer: null as any,                                    // paces the preview to the real lights' refresh rate
  renderBusy: false,
  renderAgain: false,
  lastFrame: null as Record<string, string> | null,
  liveMode: false,
  liveRunning: false,

  // custom paint
  paintColor: "#ff0000",
  paintErase: false,
  painting: null as { erase: boolean; dirty: boolean; undo: number; redo: string[] } | null,

  // the timeline popped out into its own window
  popWin: null as Window | null,
};

/** The player the editor plays, seeks and pauses: the one the open show is playing in (see S.lane), else this set's. */
export const laneNow = () => S.lane || S.session;
