/* The app frame: the sidebar (screens, the lights-reachable card, Find an action, Settings), switching screens
   with the address bar kept in step (…/#shows), and keys 1–5. Screens hear about a switch
   through the "lc-view" event on document (detail: the view id). */
import { $, cards, devices, serverLost, toast, openSettings, gone } from "./app";
import { addCommands, openCommandBar, closeCommandBar, commandBarOpen, setCommandErrorHandler } from "./commands";
import { appInspector } from "./inspector";
import { select as selectLight } from "./lights";

/** The page's views (their <main id="view-…">). The screens in the sidebar open these. */
export type View = "home" | "lights" | "layout" | "shows" | "automations";
export type Screen = "home" | "lights" | "shows" | "house" | "schedule";
const VIEWS: View[] = ["home", "lights", "layout", "shows", "automations"];
/** Sidebar order (keys 1–5). */
export const SCREENS: { id: Screen; label: string; view: View }[] = [
  { id: "home", label: "Home", view: "home" },
  { id: "lights", label: "Lights", view: "lights" },
  { id: "shows", label: "Shows", view: "shows" },
  { id: "house", label: "Sets", view: "layout" },
  { id: "schedule", label: "Schedule", view: "automations" },
];
const SCREEN_OF: Record<View, Screen> = { home: "home", lights: "lights", layout: "house", shows: "shows", automations: "schedule" };
/** Every name a screen goes by, old and new, in the address bar or in code. */
const ALIASES: Record<string, View> = {
  "": "home", home: "home", lights: "lights", shows: "shows",
  house: "layout", sets: "layout", layout: "layout", schedule: "automations", automations: "automations",
};
export const toView = (name: string): View => ALIASES[name.replace(/^#/, "").toLowerCase()] ?? "home";
/** The view the address bar asks for (…/#house, …/#layout, …/#schedule …). */
export const viewFromHash = (): View => toView(location.hash);

// Until the house layout has loaded, the page shows Home; layout.ts then opens the screen the address asks for.
// The sidebar already follows that screen.
let current: View = viewFromHash();

const app = $("#app"), side = $("#side");

/** Opens a screen by any of its names ("house" or "layout", "schedule" or "automations", "home"…). */
export function showView(name: string) {
  const v = toView(name), changed = v !== current;
  current = v;
  for (const n of VIEWS) $("#view-" + n).classList.toggle("hidden", n !== v);
  side.querySelectorAll<HTMLElement>(".nav[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === SCREEN_OF[v]));
  app.classList.toggle("rail", v === "shows" || v === "layout");   // the busy screens get the room: icons only
  side.classList.remove("more-open");
  appInspector.hide();
  // Home is the start page: its address is the plain one (…/), every other screen has its name (…/#lights)
  history.replaceState(null, "", v === "home" ? location.pathname + location.search : "#" + SCREEN_OF[v]);
  if (changed) $("#main-col").scrollTop = 0;
  document.dispatchEvent(new CustomEvent<View>("lc-view", { detail: v }));
}
window.showView = showView;

side.querySelectorAll<HTMLElement>(".nav[data-view]").forEach(b => b.onclick = () => showView(b.dataset.view || "home"));
// typing …/#schedule into the address bar of an open page (the page doesn't reload for that)
window.addEventListener("hashchange", () => showView(viewFromHash()));

// ------------------------------------------------------------ the lights-reachable card
// Uses the same light states the Lights screen polls (every 8 s), so it costs no extra requests.
function renderStatus() {
  const led = $("#side-status .led"), head = $("#side-status-head"), sub = $("#side-status-sub");
  if (serverLost()) {   // what the other screens show is from before: say so
    led.className = "led warn"; head.textContent = "Can't reach Showstopper"; sub.textContent = "Is the server on? Still trying";
    return;
  }
  if (!devices.length) {
    led.className = "led"; head.textContent = "No lights yet"; sub.textContent = "Find them on the Lights screen";
    return;
  }
  const off = devices.filter(d => gone(cards.get(d.id)?.state));
  const keyless = devices.filter(d => cards.get(d.id)?.state.needs_key).length;   // (there, but waiting for their local key)
  const n = devices.length, names = off.map(d => d.name);
  led.className = "led " + (off.length ? "warn" : "ok");
  head.textContent = `${n - off.length - keyless} of ${n} light${n === 1 ? "" : "s"} reachable`;
  sub.textContent = (!off.length ? "All answering"
    : (names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and "))
      + (off.length === 1 ? " is not responding" : " are not responding"))
    + (keyless ? ` · ${keyless} need${keyless === 1 ? "s" : ""} a local key` : "");
}
document.addEventListener("lc-states", renderStatus);
// with a light not responding, the card goes straight to that light (its panel says what to check)
$("#side-status").onclick = () => {
  showView("lights");
  const off = devices.find(d => gone(cards.get(d.id)?.state)) || devices.find(d => cards.get(d.id)?.state.needs_key);
  if (off) selectLight(off.id);
};

// ------------------------------------------------------------ the rest of the sidebar
$("#btn-cmd").onclick = () => { side.classList.remove("more-open"); openCommandBar(); };
$("#btn-settings").onclick = () => { side.classList.remove("more-open"); openSettings(); };
// phone: "More" opens the bottom part of the sidebar above the tab bar
$("#btn-more").onclick = ev => { ev.stopPropagation(); side.classList.toggle("more-open"); };
document.addEventListener("pointerdown", ev => {
  if (side.classList.contains("more-open") && !(ev.target as HTMLElement).closest("#side-more, #btn-more")) side.classList.remove("more-open");
});
setCommandErrorHandler(msg => toast(msg, true));

// ------------------------------------------------------------ keys
const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, select, textarea, [contenteditable]");
document.addEventListener("keydown", ev => {
  // Ctrl+K works everywhere, even while typing (capture phase, before a screen's own keys)
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "k") {
    ev.preventDefault(); ev.stopPropagation();
    commandBarOpen() ? closeCommandBar() : openCommandBar();
    return;
  }
  if (ev.ctrlKey || ev.metaKey || ev.altKey || typing(ev.target) || document.querySelector("dialog[open]")) return;
  const i = "12345".indexOf(ev.key);
  if (i >= 0 && ev.key.length === 1) { ev.preventDefault(); ev.stopPropagation(); showView(SCREENS[i].id); }
}, true);

// ------------------------------------------------------------ app-wide actions for Ctrl+K
addCommands([
  ...SCREENS.map((s, i) => ({ id: "go-" + s.id, group: "Go to", label: `Go to ${s.label}`, hint: String(i + 1),
    keywords: s.id === "house" ? "house layout draw" : s.id === "schedule" ? "automations playlists" : "", run: () => showView(s.id) })),
  { id: "settings", group: "App", label: "Open settings", keywords: "preferences options", run: () => openSettings() },
  { id: "settings-speed", group: "App", label: "Light show speed (updates per second)", keywords: "settings fps frames", run: () => openSettings("#st-ctl") },
  { id: "settings-location", group: "App", label: "Set your location (for sunrise and sunset)", keywords: "settings latitude longitude sun", run: () => openSettings("#st-lat") },
  { id: "settings-volume", group: "App", label: "Server music volume", keywords: "settings speakers fm sound", run: () => openSettings("#st-volume") },
  { id: "settings-sync", group: "App", label: "Music sync test", keywords: "settings delay offset audio", run: () => window.ShowsSettings?.sync() },
  { id: "settings-backups", group: "App", label: "Backups and restore", keywords: "settings restore download", run: () => window.ShowsSettings?.backups() },
  { id: "settings-govee", group: "App", label: "Govee API key", keywords: "settings cloud key", run: () => openSettings("#st-key") },
]);

// first paint: mark the screen the page opened on (layout.ts opens it once the house layout has loaded)
side.querySelectorAll<HTMLElement>(".nav[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === SCREEN_OF[current]));
app.classList.toggle("rail", current === "shows" || current === "layout");
