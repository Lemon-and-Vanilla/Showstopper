/* The automation editor window (double-click an automation clip). */
import { $, esc } from "../app";
import { MIN_DUR, canvas, changed, clipById, pushUndo, redo, serialize, sidePanel, undo } from "./core";
import { S } from "./state";
import { pause, play, seek } from "./playback";
import { autoInfo, autoKind, autoParent, autoShapePreset, autoTarget, autoTracks, isAuto, kindInfo, setAutoOpen } from "./lanes";
import { beatGridLines, beatMode, beatSec, gridSubFor, secondsGrid, sectionSpans } from "./timeline";
import { AUTO_KINDS } from "./automation";
import { AUTO_SHAPES, bindCurveEditor, drawAutoEditor, setAutoKind } from "./sidepanel";
import { deleteSelected, duplicateSelected, splitSelected } from "./editing";
import type { AutomationClip, AutomationKind } from "../types";
// ---- the automation editor window: a big version of the curve editor (double-click an automation clip)
export function openAutoEditor(clip: AutomationClip) {
  const doc = canvas.ownerDocument;   // the timeline may be popped out into its own window
  if (S.aedDialog && S.aedDialog.ownerDocument !== doc) { S.aedDialog.close(); S.aedDialog.remove(); S.aedDialog = null; }
  if (!S.aedDialog) {
    const dlg = S.aedDialog = doc.createElement("dialog");
    dlg.className = "dlg aed-dlg";
    dlg.addEventListener("close", () => { dlg.dataset.clip = ""; });
    dlg.addEventListener("keydown", ev => {   // Space plays, Ctrl+Z undoes, Esc closes, while the window is open
      if ((ev.target as HTMLElement).closest("input, select, textarea")) return;
      if (ev.code === "Space") { ev.preventDefault(); (S.playing ? pause() : play()).then(() => refreshAutoEditor()); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
    });
    doc.body.appendChild(dlg);
  }
  S.aedDialog.dataset.clip = clip.id;
  if (!S.aedDialog.open) S.aedDialog.showModal();   // open first: the curve is only drawn into open editor windows
  renderAutoEditor(clip);
}
/** Called after any change (undo, timeline edits): redraw the window, or close it if its clip is gone. */
export function refreshAutoEditor() {
  if (!S.aedDialog?.open) return;
  const clip = clipById(S.aedDialog.dataset.clip);
  if (!isAuto(clip)) { S.aedDialog.close(); return; }
  renderAutoEditor(clip);
}
export function renderAutoEditor(clip: AutomationClip) {
  const d = S.aedDialog;
  if (!d) return;
  const info = kindInfo(clip), target = autoTarget(clip.track), lane = (autoInfo(target) || autoInfo("all"))!;
  const a = clip.start, b = clip.start + clip.dur, X = (t: number) => ((t - a) / clip.dur * 100).toFixed(5) + "%";
  // what part of the clip the window shows: zoom (1 = the whole clip) and where the view starts (0..1)
  if (S.aedView.id !== clip.id) S.aedView = { id: clip.id, z: 1, off: 0 };
  const sects = sectionSpans().filter(x => x.b > a && x.a < b);
  const vals = [1, 0.75, 0.5, 0.25, 0];
  d.innerHTML = `
    <div class="aed-head">
      <h3 style="color:${info.color}">⟿ ${esc(info.name)} <span class="sub" style="font-weight:400">· ${esc(lane.name)}</span></h3>
      <span class="spacer"></span>
      <span class="aed-zoom" title="Zoom: Ctrl + mouse wheel over the curve zooms around the mouse; the wheel scrolls when zoomed in">
        <button class="btn small" data-aed="zout" title="Zoom out">−</button><span class="sub" data-aed="zlabel"></span>
        <button class="btn small" data-aed="zin" title="Zoom in">+</button><button class="btn small" data-aed="zfit" title="Show the whole clip">Fit</button></span>
      <button class="btn small" data-aed="play">${S.playing ? "⏸ Pause" : "▶ Play from here"}</button>
      <button class="btn small" data-aed="close" title="Close (Esc)">✕</button>
    </div>
    <div class="ae-kinds">${Object.entries(AUTO_KINDS).map(([k, v]) => `<button class="btn small ${k === autoKind(clip) ? "active" : ""}"
      data-kind="${k}" style="--kc:${v.color}" title="${esc(v.sub)}">${esc(v.name)}</button>`).join("")}
      <span class="sub" style="align-self:center">${esc(info.sub)}${target === "all" ? "" : ` · only ${esc(lane.name)}`}</span></div>
    <div class="aed-sects"><div class="aed-z">${sects.map(x => `<span style="left:${X(Math.max(a, x.a))};width:calc(${X(Math.min(b, x.b))} - ${X(Math.max(a, x.a))});--sc:${x.color}">${esc(x.name)}</span>`).join("")}</div></div>
    <div class="ae aed-box" style="--ac:${info.color}">
      <div class="aed-hlines"><i class="h" style="top:25%"></i><i class="h mid" style="top:50%"></i><i class="h" style="top:75%"></i></div>
      <div class="aed-view"><div class="aed-z"><div class="aed-grid"></div><div class="ac-in" data-clip="${clip.id}"></div></div></div>
      ${vals.map(v => `<span class="aed-vl" style="top:calc(12px + (100% - 24px) * ${1 - v})">${info.show(v)}</span>`).join("")}
    </div>
    <div class="aed-ticks aed-scrub" title="Drag here to scrub through the clip (the lights follow)"><div class="aed-z"><div class="aed-tk"></div><i class="aed-scrub-ph"></i></div>
</div>
    <div class="aed-row">
      <span class="sub aed-now"></span><span class="spacer"></span>
      <span class="sub">Click to add a point · drag to move · right-click to delete · drag ◆ to bend (double-click straightens) ·
        <span class="kbd">Shift</span> up/down only · <span class="kbd">Alt</span> no snapping · drag the time scale to scrub</span>
    </div>
    <div class="lt-title">Shapes</div>
    <div class="ae-shapes">${AUTO_SHAPES.map(([k, l]) => `<button class="btn small" data-shape="${k}">${l}</button>`).join("")}</div>
    <div class="aed-row">
      <label>Start (sec) <input type="number" data-aed="start" step="0.1" min="0" value="${clip.start.toFixed(2)}"></label>
      <label>Length (sec) <input type="number" data-aed="dur" step="0.01" min="${MIN_DUR}" value="${clip.dur.toFixed(2)}"></label>
      <label>On the lane of <select data-aed="lane">${autoTracks().map(t => `<option value="${t.id}" ${t.id === clip.track ? "selected" : ""}>${esc(t.scopeName)}</option>`).join("")}</select></label>
      <span class="spacer"></span>
      <button class="btn small danger" data-aed="del">Delete clip</button>
      <button class="btn primary" data-aed="close">Done</button>
    </div>`;
  drawAutoEditor(clip);
  bindCurveEditor($(".aed-box", d), clip);
  const q = <T extends HTMLElement = HTMLElement>(sel2: string) => $<T>(sel2, d);
  // scrubbing: drag along the time scale (or the section strip) and the playhead, curve readout and lights follow
  // ---- zoom and scroll
  const view = q(".aed-view");
  const guides = () => {   // grid lines and time labels for the zoom level (finer as you zoom in), across the clip
    const scale = view.clientWidth * S.aedView.z / clip.dur;
    let g = "";
    if (beatMode()) {
      const beatPx = beatSec() * scale;
      for (const l of beatGridLines(gridSubFor(scale))) if (l.t > a && l.t < b && (l.kind !== "beat" || beatPx >= 6))
        g += `<i class="${l.kind}" style="left:${X(l.t)}"></i>`;
    } else {
      const { major, minor } = secondsGrid(scale);
      for (let t = Math.ceil(a / minor) * minor; t < b; t += minor) g += `<i class="${Math.abs(t / major - Math.round(t / major)) < 1e-6 ? "bar" : "sub"}" style="left:${X(t)}"></i>`;
    }
    q(".aed-grid").innerHTML = g;
    const { major } = secondsGrid(scale), dec = major < 0.1 ? 2 : major < 1 ? 1 : 0;
    let tk = "";
    for (let t = Math.ceil(a / major) * major; t <= b + 1e-9; t += major) {
      const m = Math.floor(t / 60 + 1e-9), sec = t - m * 60;
      tk += `<span style="left:${X(t)}">${m}:${sec.toFixed(dec).padStart(dec ? 3 + dec : 2, "0")}</span>`;
    }
    q(".aed-tk").innerHTML = tk;
  };
  const maxZ = Math.max(1, clip.dur / 0.05);   // down to a twentieth of a second across the window
  const applyView = () => {
    S.aedView.z = Math.max(1, Math.min(maxZ, S.aedView.z));
    S.aedView.off = Math.max(0, Math.min(1 - 1 / S.aedView.z, S.aedView.off));
    d.querySelectorAll<HTMLElement>(".aed-z").forEach(z => { z.style.width = S.aedView.z * 100 + "%"; z.style.left = -S.aedView.off * S.aedView.z * 100 + "%"; });
    q('[data-aed="zlabel"]').textContent = S.aedView.z < 1.05 ? "whole clip" : `${(clip.dur / S.aedView.z).toFixed(clip.dur / S.aedView.z < 1 ? 2 : 1)} s shown`;
    guides();
  };
  const zoomAround = (factor: number, clientX?: number) => {   // keep the moment under the mouse where it is
    const r = view.getBoundingClientRect(), fx = clientX == null ? 0.5 : Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    const at = S.aedView.off + fx / S.aedView.z;
    S.aedView.z *= factor;
    S.aedView.z = Math.max(1, Math.min(maxZ, S.aedView.z));
    S.aedView.off = at - fx / S.aedView.z;
    applyView();
  };
  applyView();
  q('[data-aed="zin"]').onclick = () => zoomAround(2);
  q('[data-aed="zout"]').onclick = () => zoomAround(0.5);
  q('[data-aed="zfit"]').onclick = () => { S.aedView.z = 1; S.aedView.off = 0; applyView(); };
  for (const el of [q(".aed-box"), q(".aed-scrub"), q(".aed-sects")]) el.addEventListener("wheel", ev => {
    if (ev.ctrlKey) {
      ev.preventDefault();
      const dy = ev.deltaMode === 1 ? ev.deltaY * 40 : ev.deltaY;
      zoomAround(Math.pow(1.25, Math.max(-3, Math.min(3, -dy / 100))), ev.clientX);
    } else if (S.aedView.z > 1.001) {   // zoomed in: the wheel scrolls along the clip
      ev.preventDefault();
      const dx = (Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY) * (ev.deltaMode === 1 ? 40 : 1);
      S.aedView.off += dx / (view.clientWidth * S.aedView.z);
      applyView();
    }
  }, { passive: false });

  const scrubPh = q(".aed-scrub-ph");
  const showScrub = () => { const f = (S.playhead - a) / clip.dur; scrubPh.style.display = f >= 0 && f <= 1 ? "" : "none"; scrubPh.style.left = (f * 100) + "%"; };
  showScrub();
  for (const strip of [q(".aed-scrub"), q(".aed-sects")]) {
    let scrubbing = false;
    const to = (ev: MouseEvent) => {
      const r = $(".aed-z", strip).getBoundingClientRect(), f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      seek(a + f * clip.dur);
      drawAutoEditor(clip);
      showScrub();
    };
    strip.addEventListener("pointerdown", ev => { if (ev.button !== 0) return; ev.preventDefault(); scrubbing = true; strip.setPointerCapture(ev.pointerId); to(ev); });
    strip.addEventListener("pointermove", ev => { if (scrubbing) to(ev); });
    const stop = () => { scrubbing = false; };
    strip.addEventListener("pointerup", stop);
    strip.addEventListener("pointercancel", stop);
  }
  d.querySelectorAll<HTMLElement>('[data-aed="close"]').forEach(btn => btn.onclick = () => d.close());
  q('[data-aed="play"]').onclick = async () => {
    if (S.playing) await pause();
    else { if (S.playhead < a || S.playhead >= b) await seek(a); await play(); }
    renderAutoEditor(clip);
  };
  d.querySelectorAll<HTMLElement>("[data-kind]").forEach(btn => btn.onclick = () => setAutoKind(clip, btn.dataset.kind as AutomationKind));
  d.querySelectorAll<HTMLElement>("[data-shape]").forEach(btn => btn.onclick = () => {
    const before = serialize();
    if (autoShapePreset(clip, btn.dataset.shape || "")) { pushUndo(before); changed(true); }
  });
  q('[data-aed="start"]').onchange = e => { pushUndo(serialize()); clip.start = Math.max(0, +(e.target as HTMLInputElement).value || 0); changed(true); };
  q('[data-aed="dur"]').onchange = e => { pushUndo(serialize()); clip.dur = Math.max(MIN_DUR, +(e.target as HTMLInputElement).value || MIN_DUR); changed(true); };
  q('[data-aed="lane"]').onchange = e => {
    pushUndo(serialize()); clip.track = (e.target as HTMLInputElement).value; setAutoOpen(autoParent(autoTarget(clip.track) || "all"), true); changed(true);
  };
  q('[data-aed="del"]').onclick = () => { d.close(); S.sel = new Set([clip.id]); S.selected = clip.id; deleteSelected(); };
}

export function autoSide(clip: AutomationClip) {
  const target = autoTarget(clip.track), info = kindInfo(clip), lane = (autoInfo(target) || autoInfo("all"))!;
  sidePanel.innerHTML = `<section class="sec sh-autoside">
    <h3 style="color:${info.color}">⟿ ${esc(info.name)} <span class="sub" style="font-weight:400">· ${esc(lane.name)}</span></h3>
    <p class="sub" style="margin:-6px 0 8px">${esc(info.sub)}${target === "all" ? "" : ` · only ${esc(lane.name)}`}</p>
    <div class="ae-kinds">${Object.entries(AUTO_KINDS).map(([k, v]) => `<button class="btn small ${k === autoKind(clip) ? "active" : ""}"
      data-kind="${k}" style="--kc:${v.color}" title="${esc(v.sub)}">${esc(v.name)}</button>`).join("")}</div>
    <div class="ae" id="ae" style="--ac:${info.color}"><div class="ac-in" data-clip="${clip.id}"></div></div>
    <div class="lt-row" style="gap:8px"><div class="sub" id="ae-now" style="min-height:1.3em;flex:1"></div>
      <button class="btn small" id="ae-open" title="Open a big editor window (or double-click the clip on the timeline)">⤢ Open editor</button></div>
    <p class="sub ae-help">Drag a point · click empty space to add one · right-click to delete · drag ◆ to bend (double-click to straighten).
      <span class="kbd">Shift</span> moves up/down only, <span class="kbd">Alt</span> turns off snapping.</p>
    <div class="lt-title">Shapes</div>
    <div class="ae-shapes">${AUTO_SHAPES.map(([k, l]) => `<button class="btn small" data-shape="${k}">${l}</button>`).join("")}</div>
    <label>On the lane of <select id="ae-target">${autoTracks().map(t => `<option value="${t.id}" ${t.id === clip.track ? "selected" : ""}>${esc(t.scopeName)}</option>`).join("")}</select></label>
    <div class="sh-two">
      <label>Start (sec) <input type="number" id="ae-start" step="0.1" min="0" value="${clip.start.toFixed(2)}"></label>
      <label>Length (sec) <input type="number" id="ae-dur" step="0.01" min="${MIN_DUR}" value="${clip.dur.toFixed(2)}"></label>
    </div>
    <div class="lt-row" style="margin-top:8px;flex-wrap:wrap;gap:6px">
      <button class="btn small" data-act="dup" title="Ctrl+D">Duplicate</button>
      <button class="btn small" data-act="split" title="Cut in two at the playhead (S)">Split</button>
      <button class="btn small danger" data-act="del">Delete</button>
    </div>
    <p class="sub" style="margin-top:12px">Outside automation clips everything plays normally (100% brightness, no color shift, normal speed).
      Beat shapes use the song's detected beats (show menu → Find beats), else your markers.</p></section>`;
  drawAutoEditor(clip);

  bindCurveEditor($("#ae", sidePanel), clip);
  $("#ae-open", sidePanel)?.addEventListener("click", () => openAutoEditor(clip));

  sidePanel.querySelectorAll<HTMLElement>("[data-shape]").forEach(b => b.onclick = () => {
    const before = serialize();
    if (autoShapePreset(clip, b.dataset.shape || "")) { pushUndo(before); changed(true); }
  });
  sidePanel.querySelectorAll<HTMLElement>("[data-kind]").forEach(b => b.onclick = () => setAutoKind(clip, b.dataset.kind as AutomationKind));
  $("#ae-target", sidePanel).onchange = e => {
    pushUndo(serialize()); clip.track = (e.target as HTMLInputElement).value; setAutoOpen(autoParent(autoTarget(clip.track) || "all"), true); changed(true);
  };
  $("#ae-start", sidePanel).onchange = e => { pushUndo(serialize()); clip.start = Math.max(0, +(e.target as HTMLInputElement).value || 0); changed(true); };
  $("#ae-dur", sidePanel).onchange = e => { pushUndo(serialize()); clip.dur = Math.max(MIN_DUR, +(e.target as HTMLInputElement).value || MIN_DUR); changed(true); };
  $('[data-act="dup"]', sidePanel).onclick = duplicateSelected;
  $('[data-act="split"]', sidePanel).onclick = splitSelected;
  $('[data-act="del"]', sidePanel).onclick = deleteSelected;
}
