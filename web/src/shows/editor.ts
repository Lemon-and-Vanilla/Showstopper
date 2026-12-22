/* The Shows editor's entry point: hooks every part up to the page in order, then loads the shows.
   The editor itself lives in the modules next to this file (timeline, side panel, playback…), sharing
   their state through state.ts. */
import { $, api, toast } from "../app";
import { buildPreview, initPreview, liveLoop, renderFrame, setLive } from "./preview";
import { initSidepanel, loadPreviews, renderSide } from "./sidepanel";
import { initPaint } from "./paint";
import { initPointer, syncHeads } from "./pointer";
import { initPlayback } from "./playback";
import { initMusic } from "./music";
import { followPlaying, initManage, openShow, renderAll, showKey, switchSession } from "./manage";
import { currentView } from "../views";
import { LayoutPreview } from "../layout";
import { initToolbar } from "./toolbar";
import { initLibrary, renderLib } from "./library";
import { SNAP_NAMES, initTransport, setSnap, setTool } from "./transport";
import { jumpPart, loopOn, savedRepeat, setRepeat } from "./playback";
import { fitAll, zoomTo } from "./pointer";
import { sectionSpans, scrollToTime } from "./timeline";
import { seek } from "./playback";
import { openMenu } from "./topbar";
import { select } from "./editing";
import { scroller, sideInsp } from "./core";
import { renderTimeline } from "./timeline";
import { S } from "./state";
import { addCommands, addCommandSource } from "../commands";

// ------------------------------------------------------------ start up: hook every part up to the page, in order
initPreview();
initSidepanel();
initPaint();
initPointer();
initPlayback();
initMusic();
initManage();
initToolbar();
initLibrary();
initTransport();

// ------------------------------------------------------------ init & visibility
// each set has its own show in the editor: picking another set's small picture turns to it
for (const e of ["lc-view-picked", "lc-house-loaded"])    // (the sets are known once the house has loaded)
  document.addEventListener(e, () => { if (S.shows.length) switchSession(currentView(LayoutPreview.layout() as any)); });
window.onShowsLayout = () => { if (S.visible && S.show) { const sl = scroller.scrollLeft, st = scroller.scrollTop; renderTimeline(); scroller.scrollLeft = sl; scroller.scrollTop = st; syncHeads(); } };
window.onShowsVisible = () => {
  S.visible = true;
  buildPreview();
  renderTimeline();
  renderSide();
  renderFrame();
  if (S.liveMode) liveLoop();
};
if (localStorage.getItem("lc-shows-live") === "1") setLive(true);
document.addEventListener("lc-view", ev => {
  const shows = (ev as CustomEvent<string>).detail === "shows";
  if (shows) window.onShowsVisible?.(); else S.visible = false;
});

(async () => {
  try {
    S.effects = await api("GET", "/api/effects");
    S.effectById = Object.fromEntries(S.effects.map(e => [e.id, e]));
    loadPreviews();
    [S.groups, S.presets] = await Promise.all([api("GET", "/api/groups"), api("GET", "/api/presets")]);
    renderLib(true);
    S.shows = await api("GET", "/api/shows");
    S.session = currentView(LayoutPreview.layout() as any);
    $<HTMLSelectElement>("#sh-repeat").value = savedRepeat(S.session);   // this set's own Repeat
    const last = localStorage.getItem(showKey(S.session)) || localStorage.getItem("lc-show");
    const first = S.shows.find(s => s.id === last) || S.shows[0];
    if (first) await openShow(first.id); else renderAll();
    await followPlaying();
  } catch (e) { toast("Could not load shows: " + e.message, true); }
})();
// opened straight onto the Shows tab (…/#shows): the tab was shown before this module ran, so catch up
if (!$("#view-shows").classList.contains("hidden")) window.onShowsVisible();

export {};

// ------------------------------------------------------------ Shows actions for Ctrl+K
// They press the screen's own buttons, so each does exactly what the button does (and asks what the button asks).
const toShows = () => { if (!S.visible) window.showView?.("shows"); };
const press = (sel: string) => () => { toShows(); $<HTMLElement>(sel).click(); };
const hasShow = () => !!S.show;
/** Opens the list of keyboard shortcuts at the bottom of the show's panel. */
function showShortcuts() {
  toShows(); select(null); sideInsp.open();
  const d = document.querySelector<HTMLDetailsElement>(".sh-shortcuts details");
  if (d) { d.open = true; d.scrollIntoView({ block: "nearest" }); }
}
addCommands([
  { id: "shows-play", group: "Shows", label: "Play or pause the show", hint: "Space", when: hasShow, run: press("#sh-play") },
  { id: "shows-stop", group: "Shows", label: "Stop and go back to the start", when: hasShow, run: press("#sh-stop") },
  { id: "shows-menu", group: "Shows", label: "Open the show menu", keywords: "switch show list", when: () => !!S.shows.length, run: () => { toShows(); openMenu(true); } },
  { id: "shows-new", group: "Shows", label: "New show", keywords: "create", run: press("#sh-new") },
  { id: "shows-delete", group: "Shows", label: "Delete this show", keywords: "remove", when: hasShow, run: press("#sh-delete") },
  { id: "shows-rename", group: "Shows", label: "Rename this show", when: hasShow, run: press("#sh-rename") },
  { id: "shows-music", group: "Shows", label: "Add or change the music", keywords: "song audio mp3", when: hasShow, run: press("#sh-audio") },
  { id: "shows-music-remove", group: "Shows", label: "Remove the music from this show", keywords: "song audio", when: () => !!S.show?.audio, run: press("#sh-audio-remove") },
  { id: "shows-auto", group: "Shows", label: "Auto show: build a show from the music", keywords: "automatic generate", when: hasShow, run: press("#sh-auto") },
  { id: "shows-beats", group: "Shows", label: "Find the beats in the music", keywords: "bpm tempo grid", when: hasShow, run: press("#sh-beats") },
  { id: "shows-groups", group: "Shows", label: "Light groups", keywords: "group tracks", run: press("#sh-groups") },
  { id: "shows-part-prev", group: "Shows", label: "Go to the previous song part", hint: "[", keywords: "section jump back", when: hasShow, run: () => { toShows(); jumpPart(-1); } },
  { id: "shows-part-next", group: "Shows", label: "Go to the next song part", hint: "]", keywords: "section jump forward", when: hasShow, run: () => { toShows(); jumpPart(1); } },
  { id: "shows-marker", group: "Shows", label: "Add a marker at the playhead", hint: "M", when: hasShow, run: press("#sh-marker") },
  { id: "shows-repeat", group: "Shows", label: "Repeat the song part the playhead is in (on / off)", hint: "L", keywords: "loop", when: hasShow, run: () => { toShows(); setRepeat(loopOn() ? "off" : "part"); } },
  { id: "shows-crossfade", group: "Shows", label: "Crossfade between two effects (select the second one)", keywords: "transition blend smooth fade", when: hasShow,
    run: () => { toShows(); toast("Click the second of two effects that touch, then set Crossfade in the panel on the right. Ctrl+A first does every cut."); } },
  { id: "shows-bright", group: "Shows", label: "Overall brightness of this show", keywords: "dim level", when: hasShow,
    run: () => { toShows(); select(null); sideInsp.open(); document.querySelector<HTMLElement>("#sh-bri")?.focus(); } },
  { id: "shows-real", group: "Shows", label: "Play on the real lights (on / off)", keywords: "output preview only", when: hasShow, run: press("#sh-output") },
  { id: "shows-fit", group: "Shows", label: "See the whole song", keywords: "fit zoom out", when: hasShow, run: () => { toShows(); fitAll(); } },
  { id: "shows-zoom-in", group: "Shows", label: "Zoom in on the timeline", hint: "+", when: hasShow, run: () => { toShows(); zoomTo(S.pps * 1.25); } },
  { id: "shows-zoom-out", group: "Shows", label: "Zoom out on the timeline", hint: "−", when: hasShow, run: () => { toShows(); zoomTo(S.pps / 1.25); } },
  { id: "shows-tool-select", group: "Shows", label: "Select tool (pick, move, resize effects)", keywords: "pointer", when: hasShow, run: () => { toShows(); setTool("select"); } },
  { id: "shows-tool-add", group: "Shows", label: "Add tool (click a track to drop an effect)", keywords: "draw pencil", when: hasShow, run: () => { toShows(); setTool("add"); } },
  { id: "shows-tool-split", group: "Shows", label: "Split tool (click an effect to cut it)", keywords: "cut knife", when: hasShow, run: () => { toShows(); setTool("split"); } },
  ...Object.entries(SNAP_NAMES).map(([v, l]) => ({ id: "shows-snap-" + v, group: "Shows", label: `Snap to: ${l}`, keywords: "grid snapping", when: hasShow,
    run: () => { toShows(); setSnap(v); } })),
  { id: "shows-undo", group: "Shows", label: "Undo the last change to the show", hint: "Ctrl Z", when: hasShow, run: press("#sh-undo") },
  { id: "shows-redo", group: "Shows", label: "Redo the last change to the show", hint: "Ctrl Y", when: hasShow, run: press("#sh-redo") },
  { id: "shows-downglow", group: "Shows", label: "Turn the glow on the house pictures on or off", keywords: "downglow light cast beams cones house preview", run: press("#sh-downglow") },
  { id: "shows-popout", group: "Shows", label: "Pop the timeline out into its own window (or dock it)", keywords: "window second screen full screen bigger", when: hasShow, run: press("#sh-popout") },
  { id: "shows-keys", group: "Shows", label: "See all keyboard shortcuts", keywords: "help keys hotkeys", when: hasShow, run: showShortcuts },
  { id: "shows-house", group: "Shows", label: "Edit the house layout", keywords: "lights place", run: press("#sh-house") },
  { id: "shows-live", group: "Shows", label: "Switch the preview between Editor and Live", keywords: "real lights now", run: () => {
    toShows(); $<HTMLElement>(`#sh-livemode button[data-live="${S.liveMode ? 0 : 1}"]`).click(); } },
  { id: "shows-3d", group: "Shows", label: "Switch the show preview between 2D and 3D", keywords: "view three", run: () => {
    toShows(); $<HTMLElement>(`#sh-viewmode button:not(.active)`).click(); } },
  { id: "shows-versions", group: "Shows", label: "Earlier versions of this show (bring one back)", keywords: "backup restore history undo old lost", when: hasShow, run: press("#sh-versions") },
  { id: "shows-export", group: "Shows", label: "Export this show (with music)", keywords: "download save file", when: hasShow, run: press("#sh-export") },
  { id: "shows-import", group: "Shows", label: "Import a show", keywords: "upload open file", run: press("#sh-import-btn") },
  { id: "shows-screen", group: "Shows", label: "Arrange the Shows screen (panels, track height)", keywords: "layout customize", run: press("#sh-ui-btn") },
]);
// Home's "last edited show": open the Shows screen on that show
document.addEventListener("lc-open-show", ev => { toShows(); openShow((ev as CustomEvent<string>).detail, true); });
// a "Jump to" for every song part of the open show
addCommandSource(() => (S.show ? sectionSpans().map(sp => ({
  id: "shows-part-" + sp.i, group: "Shows", label: `Jump to: ${sp.name}`, keywords: "song part section go",
  run: () => { toShows(); seek(sp.a); scrollToTime(sp.a); },
})) : []));
addCommandSource(() => S.shows.filter(sh => sh.id !== S.show?.id).map(sh => ({
  id: "show-open-" + sh.id, group: "Shows", label: `Open show: ${sh.name}`, keywords: "switch",
  run: () => { toShows(); return openShow(sh.id); },
})));
