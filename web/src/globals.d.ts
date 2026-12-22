/* Types shared across the page without an import: a light placed on the layout, and the hooks the parts of the
   page leave on window for each other (one part calls another that may load later or live in another window). */
/** A light placed on the layout (layout.js). */
interface Fixture {
  id: string; name: string; deviceId?: string; type?: "string" | "tree"; count?: number; perLight?: number;
  points?: number[][]; reverse?: boolean; size?: number; z?: number | string; offset?: number; glow?: boolean;
  runs?: number; perRun?: number; ground?: number;   // a tree wired in straight runs (layout.ts treeWire)
  runBulbs?: number[]; toPole?: number; pole?: number;   // its own count for each run; the wire to and up the centre pole
  runListText?: string;   // a run list typed on the House screen that does not have one number per run yet
  [k: string]: any;   // free-form extras the layout designer keeps on a light
}

/** Things the page shares through window (set by one script, used by another). */
interface Window {
  onShowsLayout?: () => void;          // showsui.js -> Shows editor: the layout changed, redraw
  onShowsVisible?: () => void;         // Shows editor: the Shows screen was opened (it also hears the "lc-view" event)
  onLocationSaved?: () => void;        // app.js -> automations.js
  ShowsSettings?: { backups: () => void; sync: () => void };   // Settings dialog -> Shows editor panels
  showView?: (view: string) => void;   // shell.ts: open a screen ("lights", "shows", "house"/"layout", "schedule"/"automations")
  openSettings?: (focus?: string) => void;
  __popDoc?: Document;                 // the popped-out timeline window's document, while it's open
  __popRoot?: HTMLElement;
  webkitAudioContext?: typeof AudioContext;
  lcPreviewStats?: { lag: number[]; engine: number[]; music: boolean };   // Shows preview timing, for the browser tests
  lcPaintStats?: { drawn: number; skipped: number };   // how often the fast painter painted / found nothing new, for the browser tests
  onLightState?: (deviceId: string) => void;   // app.js -> layout.js: a light's state changed
  onDevicesLoaded?: () => void;                // app.js -> layout.js: the device list (re)loaded
  LayoutSettings?: {                           // layout.js -> Settings dialog: show speed per controller
    controllers(): { id: string; name: string; note: string; editable: boolean; fps?: number; rate?: number; delay?: number;
      max?: number; dflt?: number }[];   // editable ones: the highest rate, and the rate when left blank
    setFps(deviceId: string, fps: number): void;
    setDelay(deviceId: string, ms: number): void;
  };
}
