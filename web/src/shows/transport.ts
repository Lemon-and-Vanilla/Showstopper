/* The transport bar's tools (Select / Add / Split), "Snap to", Fit and the zoom keys, and the whole-song strip above
   the timeline (click or drag it to jump anywhere). Play, stop, Real lights and Repeat part are in playback.ts. */
import { ShowsUI } from "../showsui";
import { $, toast } from "../app";
import { S } from "./state";
import { duration, isTyping, scroller } from "./core";
import { seek } from "./playback";
import { fitAll, zoomTo } from "./pointer";
import { syncLib } from "./library";

export type Tool = "select" | "add" | "split";
const TOOL_TIPS: Record<Tool, string> = {
  select: "Select: click to pick, drag to move, drag an edge to resize; double-click a track to add",
  add: "Add: click a track to drop the chosen effect",
  split: "Split: click an effect where you want to cut it",
};
export function setTool(t: Tool, quiet = false) {
  S.tool = t;
  document.querySelectorAll<HTMLElement>("#sh-tools [data-tool]").forEach(b => b.classList.toggle("on", b.dataset.tool === t));
  $("#sh-canvas").dataset.tool = t;
  syncLib();
  if (!quiet) toast(TOOL_TIPS[t]);
}

export const SNAP_NAMES: Record<string, string> = { fine: "Every line", bar: "Bar", beat: "Beat", half: "Half beat", off: "Off" };
export function setSnap(v: string) {
  if (!SNAP_NAMES[v]) return;
  ShowsUI.set({ snapTo: v }, false);
  $<HTMLSelectElement>("#sh-snap").value = v;
}

/** Hooks this part up to the page; called once at startup, in order. */
export function initTransport() {
  document.querySelectorAll<HTMLElement>("#sh-tools [data-tool]").forEach(b => b.onclick = () => setTool(b.dataset.tool as Tool));
  setTool("select", true);
  const snapSel = $<HTMLSelectElement>("#sh-snap");
  snapSel.value = SNAP_NAMES[ShowsUI.get("snapTo")] ? ShowsUI.get("snapTo") : "fine";
  snapSel.onchange = () => setSnap(snapSel.value);
  $("#sh-fit").onclick = fitAll;

  // + and − zoom around the middle of the view
  document.addEventListener("keydown", ev => {
    if (!S.visible || !S.show || isTyping(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === "+" || ev.key === "=") { ev.preventDefault(); zoomTo(S.pps * 1.25); }
    else if (ev.key === "-" || ev.key === "_") { ev.preventDefault(); zoomTo(S.pps / 1.25); }
  });

  // the whole-song strip: press or drag to move the playhead there, and the timeline scrolls to keep it in the middle
  const over = $("#sh-over");
  over.addEventListener("pointerdown", ev => {
    if (!S.show || ev.button !== 0) return;
    ev.preventDefault();
    over.setPointerCapture(ev.pointerId);
    const go = (e: PointerEvent) => {
      const r = over.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), t = f * duration();
      seek(t);
      scroller.scrollLeft = Math.max(0, t * S.pps - scroller.clientWidth / 2);
    };
    go(ev);
    const up = () => {
      for (const [n, f] of [["pointermove", go], ["pointerup", up], ["pointercancel", up], ["lostpointercapture", up]] as const) over.removeEventListener(n, f as EventListener);
    };
    over.addEventListener("pointermove", go);
    over.addEventListener("pointerup", up);
    over.addEventListener("pointercancel", up);          // (a cancelled touch must not leave the drag listening)
    over.addEventListener("lostpointercapture", up);
  });
}
