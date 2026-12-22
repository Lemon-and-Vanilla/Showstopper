/* Opening, creating, renaming and deleting shows. */
import { pickView } from "../views";
import { $, api, toast } from "../app";
import { initTopbar, renderTop } from "./topbar";
import { S } from "./state";
import { clockNow, loopOn, pause, pickRepeatPart, pollLoop, savedRepeat, setPlayButton } from "./playback";
import { isAuto, migrateAutomation } from "./lanes";
import type { Group, Show } from "../types";
import type { Playlist } from "../sched";
import { loadAudio } from "./music";
import { loadAnalysis } from "./toolbar";
import { renderTimeline, updatePlayhead } from "./timeline";
import { renderSide } from "./sidepanel";
import { renderFrame, showGlowButton } from "./preview";
import { saveNow, saveState, scheduleSave, setConflictHandler, unsavedFailure } from "./core";

// a save was refused because the show changed elsewhere, and the newer version was chosen: load it
setConflictHandler(async sh => {
  if (leaving) return;           // (another show is being opened, or this one is loaded again anyway)
  await openShow(sh.id); toast("Loaded the newer version of this show"); });
// ------------------------------------------------------------ show management

/** Where the show open in a set is remembered (the front keeps the old key: Home reads it). */
export const showKey = (session: string) => session === "front" ? "lc-show" : `lc-show:${session}`;

/** The set being looked at changed: the editor turns to that set's own show, and follows it if its player is
 *  playing it. The show playing in the set left keeps playing there. */
const headOf: Record<string, { show: string; t: number }> = {};   // where each set's playhead was left (this page's visit)
let switching = 0, opening = 0, leaving = 0;
export async function switchSession(session: string) {
  if (session === S.session) return;
  const mine = ++switching, was = S.session;     // (a quicker second switch makes this one's later steps stale)
  if (S.show) headOf[S.session] = { show: S.show.id, t: S.playhead };
  if (S.playing) { S.playing = false; S.audio?.pause(); setPlayButton(false); }   // (only here: its player plays on)
  S.session = session;
  S.lane = "";
  $<HTMLSelectElement>("#sh-repeat").value = savedRepeat(session);   // this set's own Repeat
  showGlowButton();                                                   // and its own Glow
  const id = localStorage.getItem(showKey(session)) || S.show?.id || S.shows[0]?.id;
  // (saveFirst: an edit made a moment ago is saved before the show is opened again, even when it is the same show)
  const opened = id && S.shows.some(s => s.id === id) ? await openShow(id, true) : S.show ? await openShow(S.show.id, true) : true;
  if (mine !== switching) return;
  if (opened === false) {      // "stay on this show" after a save that failed: stay in the set it belongs to, too
    S.session = was;
    $<HTMLSelectElement>("#sh-repeat").value = savedRepeat(was);
    showGlowButton();
    pickView(was);                 // (the small pictures and the preview go back to that set; switchSession sees it is already there)
    await followPlaying();         // (its lights may be playing: the editor follows them again)
    return;
  }
  const left = headOf[session];
  if (left && S.show?.id === left.show) { S.playhead = left.t; updatePlayhead(); renderFrame(); }   // this set's own place in its show
  await followPlaying();
}

/** If this set's player is playing the open show, the editor follows it (playhead, preview and music). */
export async function followPlaying() {
  const st = await api("GET", "/api/player");
  type P = { playing: boolean; show_id?: string; session?: string; t: number; part?: unknown; loop?: boolean };
  const all: P[] = [st, ...(st.others || [])].filter((p: P) => p.playing && p.show_id === S.show?.id);
  // this set's own player first; else another set's playing this show (one that lights both sets plays in one player)
  const mine = all.find(p => (p.session || "front") === S.session) || all[0];
  if (!mine || !S.show || S.playing) return;
  S.lane = (mine.session || "front") === S.session ? "" : mine.session || "front";
  S.playhead = mine.t;
  $<HTMLSelectElement>("#sh-repeat").value = mine.part ? "part" : mine.loop ? "show" : "off";   // as its player plays it
  pickRepeatPart(S.playhead);
  S.playing = true;
  setPlayButton(true);
  pollLoop();
  const forShow = S.show.id, started = performance.now();
  const music = window.setInterval(() => {     // the music loads after the show opens: start it where the lights are
    if (!S.playing || S.show?.id !== forShow || performance.now() - started > 8000) return clearInterval(music);
    if (!S.audio) return;
    clearInterval(music);
    S.audio.currentTime = clockNow();
    S.audio.loop = loopOn();      // (the server is looping it: the music here must not end the show)
    S.audio.play().catch(() => { /* the browser may want a click first */ });
  }, 100);
}

export async function openShow(id: string | undefined, saveFirst = false): Promise<boolean> {
  const mine = ++opening;      // (taken first: a show picked while this one waits for a save is the later pick)
  clearTimeout(S.saveTimer);
  // an edit made just before switching to another show is saved first (not when reloading this one after a conflict)
  if (S.saveDue && S.show && (S.show.id !== id || saveFirst)) {
    leaving++;
    try { await saveNow(); } finally { leaving--; }
    if (unsavedFailure() && !confirm(`The last changes to “${S.show.name}” couldn't be saved (the app may be restarting).\n\n` +
      "OK: open the other show anyway (those changes are lost).\nCancel: stay on this show.")) return false;
  }
  if (mine !== opening) return true;
  await pause();                 // (after any Cancel above: staying here leaves the playback alone)
  S.lane = "";                   // (a show opened now plays in this set's player, unless it is found playing elsewhere)
  if (mine !== opening) return true;
  S.saveDue = false;
  if (!id) { S.show = null; renderAll(); return true; }
  // (the groups too: undo drops effects on a group it doesn't know, and one may have been added on another device)
  const [got, groups]: [Show, Group[]] = await Promise.all([api("GET", `/api/shows/${id}`), api("GET", "/api/groups").catch(() => S.groups)]);
  if (mine !== opening) return true;      // another show was picked meanwhile: that one is the one to open
  S.groups = groups;
  const sh: Show = S.show = got;
  sh.clips ||= []; sh.markers ||= [];
  migrateAutomation(sh);
  for (const c of sh.clips) {   // "Background fill: Clear" became a Clear checkbox on the background color
    if (isAuto(c) || !c.params || !("bgmode" in c.params)) continue;
    if (c.params.bgmode === "clear") c.params.background = "clear";
    delete c.params.bgmode;
  }
  localStorage.setItem(showKey(S.session), id);
  S.selected = null; S.sel = new Set(); S.undoStack = []; S.redoStack = []; S.playhead = 0;
  S.repeatPart = null;     // (another show's part, or another set's, isn't this one's)
  document.dispatchEvent(new Event("lc-show-opened"));
  saveState("idle");
  renderAll();
  loadAudio();
  loadAnalysis();
  return true;
}

export function renderAll() {
  renderTop();
  renderTimeline();
  renderSide();
  renderFrame();
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initManage() {
  initTopbar(openShow);
  $("#sh-new").onclick = async () => {
    const name = prompt("Name your show", "Christmas Show")?.trim();
    if (!name) return;
    const s = await api("POST", "/api/shows", { name });
    S.shows.push({ id: s.id, name: s.name });
    await openShow(s.id);
  };
  $("#sh-rename").onclick = () => {
    if (!S.show) return;
    const name = prompt("Rename show", S.show.name)?.trim();
    if (!name) return;
    const sh = S.show;
    sh.name = name;
    const listed = S.shows.find(s => s.id === sh.id);
    if (listed) listed.name = name;
    renderTop();
    renderSide();
    scheduleSave();
  };
  $("#sh-delete").onclick = async () => {
    if (!S.show) return;
    const id = S.show.id;
    const used = (((await api("GET", "/api/playlists").catch(() => null))?.playlists || []) as Playlist[]).filter(p => [...p.items, p.intermission, p.end].includes(id));
    const note = used.map(p => `\n\nIt's in the show list “${p.name}”${p.items.length && p.items.every(x => x === id) ? ", which will have nothing left to play." : "."}`).join("");
    if (!confirm(`Delete the show "${S.show.name}"? This can't be undone.${note}`)) return;
    await pause();
    const gone = S.show.id;
    await api("DELETE", `/api/shows/${gone}`);
    S.shows = S.shows.filter(s => s.id !== gone);
    S.show = null;
    await openShow(S.shows[0]?.id);
  };
}

