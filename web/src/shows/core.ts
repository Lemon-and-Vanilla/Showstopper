/* Shared constants and helpers: track sizes, the House lights folder, saving and undo. */
import { LayoutPreview } from "../layout";
import { ShowsUI } from "../showsui";
import { $, api, toast } from "../app";
import { S } from "./state";
import type { Show, Clip } from "../types";
import { tracks } from "./lanes";
import { renderClips, renderMarkers, renderSections } from "./timeline";
import { renderSide } from "./sidepanel";
import { refreshAutoEditor } from "./autoeditor";
import { renderFrame } from "./preview";
import { makeInspector } from "../inspector";
import { renderTop } from "./topbar";
export const RULER = 26, SECT_H = 30, WAVE_H = 56, MIN_DUR = 0.02;   // shortest clip: one fiftieth of a second
export function rowH(): number { return ShowsUI.get("trackH"); }   // default track height, set in the ⚙ Layout menu
// Each track can be made taller or shorter by dragging the bottom edge of its name (remembered in this browser).
export const TRACK_MIN = 18, TRACK_MAX = 240;
export const trackHs: Record<string, number> = (() => { try { return JSON.parse(localStorage.getItem("lc-track-h") || "{}"); } catch { return {}; } })();
export const DIV_H = 18;   // the slim "GROUPS" / "SINGLE LIGHTS" heading rows
export function trackH(id: string): number {
  if (id.startsWith("div:")) return DIV_H;
  // the folded lights need a strip each; automation lanes need room to draw and drag their curves
  return trackHs[id] || (id === FOLDER ? Math.max(rowH(), LayoutPreview.fixtures().length * 6 + 12) : id.startsWith("auto:") ? Math.max(rowH(), 48) : rowH());
}
export function saveTrackHs() { return localStorage.setItem("lc-track-h", JSON.stringify(trackHs)); }
export function rowStyle(id: string) { return (trackH(id) !== rowH() ? ` style="--sh-row:${trackH(id)}px"` : ""); }
// The light tracks live in a "House lights" folder, folded by default: folded, it shows one thin strip per light.
export const FOLDER = "folder:lights";
export function setFolderOpen(on: boolean) { S.folderOpen = on; localStorage.setItem("lc-folder-open", on ? "1" : "0"); }
/** Index of the track at canvas height y (or -1 above the first / length below the last). */
export function rowIndexAt(y: number, list = tracks()) {
  let top = topH();
  if (y < top) return -1;
  for (let i = 0; i < list.length; i++) { top += trackH(list[i].id); if (y < top) return i; }
  return list.length;
}
export const canvas = $("#sh-canvas"), scroller = $("#sh-scroll"), sidePanel = $("#sh-props");
/** The Shows screen's right-hand panel (the inspector frame; its body holds #sh-props). */
export const sideInsp = makeInspector($("#sh-side"));

// sel: every selected clip id; selected: the one shown in the side panel (the last one clicked)
// FL Studio-style "brush": clicking empty space stamps a copy of the last clip you clicked (effect, colors, length)
export const BLEND_NAMES: Record<string, string> = { normal: "Normal (cover)", add: "Add (brighter)", lighten: "Lighten (brightest wins)", darken: "Darken",
  multiply: "Multiply (tint)", subtract: "Subtract", mask: "Mask (show below only where lit)" };
export const CURVE_NAMES: Record<string, string> = { flat: "Steady", up: "Ramp up", down: "Ramp down", swell: "Swell (up then down)", dip: "Dip (down then up)" };


export function waveOn() { return !!S.show?.audio && ShowsUI.get("wave"); }
export function waveH() { return (waveOn() ? WAVE_H : 0); }
export function topH() { return RULER + SECT_H + waveH(); }   // ruler + section ribbon + waveform, above the first track
export function duration() { return Math.max(1, +(S.show?.duration ?? 0) || 60); }
export function clipById(id: string | null | undefined): Clip | undefined { return S.show?.clips.find(c => c.id === id); }
export function selectedClips() { return (S.show ? S.show.clips.filter(c => S.sel.has(c.id)) : []); }
export function trackIndex(id: string) { return tracks().findIndex(t => t.id === id); }
export function isTyping(ev: Event) { return !!(ev.target as Element | null)?.closest?.("input, select, textarea, dialog"); }

// ------------------------------------------------------------ persistence & history
/** The open show. Only for code that runs while one is open (every editing action); fails loudly otherwise. */
export function cur(): Show {
  if (!S.show) throw new Error("No show is open");
  return S.show;
}

/** What undo / redo snapshot: the parts of the show you edit. */
export function serialize() {
  const sh = cur();
  return JSON.stringify({ clips: sh.clips, markers: sh.markers, duration: sh.duration, brightness: sh.brightness,
                          autoLanes: sh.autoLanes || [], sections: sh.sections || [] });
}
export function pushUndo(s: string) { S.undoStack.push(s); if (S.undoStack.length > 150) S.undoStack.shift(); S.redoStack = []; }
export function restore(json: string | undefined) {
  if (!json) return;
  Object.assign(cur(), JSON.parse(json));
  // light groups belong to the whole app, so deleting one isn't undone here: don't bring back effects on a group
  // that's gone (they'd be saved but invisible, on a track that no longer exists)
  cur().clips = cur().clips.filter(c => !c.track.startsWith("grp_") || S.groups.some(g => g.id === c.track));
  S.sel = new Set([...S.sel].filter(id => clipById(id)));
  if (!S.selected || !S.sel.has(S.selected)) S.selected = [...S.sel].pop() ?? null;
  changed(true);
}
export function undo() { if (S.undoStack.length) { S.redoStack.push(serialize()); restore(S.undoStack.pop()); } }
export function redo() { if (S.redoStack.length) { S.undoStack.push(serialize()); restore(S.redoStack.pop()); } }

// ---- saving: half a second after the last change; the top bar says whether everything is saved
let savedTimer: ReturnType<typeof setTimeout> | undefined;
export function saveState(state: "saving" | "saved" | "failed" | "idle") {
  const el = $("#sh-saved");
  clearTimeout(savedTimer);
  if (state === "saving") el.textContent = "Saving…";
  else if (state === "failed") el.textContent = "Not saved";
  else if (state === "saved") { el.textContent = "Saved just now"; savedTimer = setTimeout(() => saveState("idle"), 8000); }
  else el.textContent = S.show ? "All changes saved" : "";
  el.classList.toggle("bad", state === "failed");
}
// Saving. Each save tells the server which revision of the show this page started from; if the show has been saved
// from somewhere else since (another window, a tool), the server refuses instead of letting this copy replace it,
// and you choose which one to keep. Saves go one at a time, so each knows the revision the one before produced.
let saving: Promise<void> | null = null, saveAgain = false, savingTarget: Show | null = null;
/** Loads the newer version after the server refused a save because the show changed elsewhere (set by manage.ts). */
let onConflict: (show: Show) => Promise<void> = async () => {};
export function setConflictHandler(fn: (show: Show) => Promise<void>) { onConflict = fn; }

async function putShow(target: Show, force = false) {
  const saved = await api("PUT", `/api/shows/${target.id}`, { ...target, base: target.rev ?? 0, ...(force ? { force: true } : {}) });
  target.rev = saved.rev;
}
/** Saves the open show now (after any save already on its way). */
export function saveNow(target: Show | null = S.show): Promise<void> {
  if (!target) return Promise.resolve();
  if (target === S.show) S.saveDue = false;
  if (saving && savingTarget !== target) return saving.then(() => saveNow(target));     // (that same show, even if another has been opened since)   // another show's save is on its way: this show's edit waits for it, then goes
  if (saving) { saveAgain = true; return saving; }
  savingTarget = target;
  saveState("saving");
  saving = (async () => {
    try {
      do { saveAgain = false; await putShow(target); } while (saveAgain);     // (also once another show is open: that edit was made here)
      if (S.show === target) saveState("saved");
      failedBefore = false;
    } catch (e) {
      saveState("failed");
      if (e.status === 409 && S.show === target) {
        if (confirm(
          "This show was changed somewhere else after you opened it here (another window or device, or a tool).\n\n" +
          "OK: load that newer version. What you changed here since then is dropped.\n" +
          "Cancel: keep what is on this screen and save it over the newer version.")) await onConflict(target);
        else {
          try { do { saveAgain = false; await putShow(target, true); } while (saveAgain); if (S.show === target) saveState("saved"); }
          catch (e2) { toast("Could not save show: " + e2.message, true); }
        }
      } else {
        // unreachable or a server error (e.g. the app was restarting): try again shortly. Refused (400: something in
        // the show it won't take): the same save would be refused again, so the next change tries instead.
        const retry = !e.status || e.status >= 500;
        if (S.show === target) {           // still unsaved: kept for the next try (and switching shows asks first)
          S.saveDue = true;
          clearTimeout(S.saveTimer);
          if (retry) S.saveTimer = setTimeout(saveNow, 5000);
        } else if (retry) setTimeout(() => saveNow(target), 5000);
        if (!failedBefore || !retry) toast("Could not save show: " + e.message + (retry ? " (trying again)" : ""), true);
        failedBefore = true;
      }
    } finally { saving = null; }
  })();
  return saving;
}
let failedBefore = false;   // the last save failed too: retries don't repeat the message
export const unsavedFailure = () => !!S.show && S.saveDue && failedBefore;
// closing or reloading the page with an edit not saved yet: it is sent, and the browser asks first
window.addEventListener("beforeunload", e => { if (S.saveDue) saveNow(); if (saving) e.preventDefault(); });
// (a phone or iPad closes pages without that event: saved as soon as the page is put away)
document.addEventListener("visibilitychange", () => { if (document.hidden && S.saveDue) { clearTimeout(S.saveTimer); saveNow(); } });
/** After the server changed this show itself: its new revision. If it was also saved somewhere else since it was opened
    here, this page keeps its old one, so its next save is refused and you are asked, instead of silently replacing the
    other's edits. */
export function takeRev(show: Show, saved: { rev?: number }) {
  if (saved.rev === (show.rev ?? 0) + 1) show.rev = saved.rev;
}
export function scheduleSave() {
  clearTimeout(S.saveTimer);
  if (!S.show) return;
  saveState("saving");
  S.saveDue = true;
  S.saveTimer = setTimeout(saveNow, 500);
}

export function changed(refreshSide = false) {
  renderClips();
  renderMarkers();
  renderSections();
  renderTop();       // the effect count and length in the top bar
  if (refreshSide) renderSide();
  if (S.aedDialog?.open) refreshAutoEditor();   // undo, edits on the timeline... keep the editor window in step
  scheduleSave();
  if (!S.playing) renderFrame();
}
