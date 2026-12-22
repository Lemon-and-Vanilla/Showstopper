/* Mouse and keyboard on the timeline, track names, zoom. */
import { $, toast } from "../app";
import { FOLDER, MIN_DUR, RULER, sideInsp, SECT_H, TRACK_MAX, TRACK_MIN, canvas, changed, clipById, duration, pushUndo, rowIndexAt, saveTrackHs, scroller, selectedClips, serialize, setFolderOpen, topH, trackH, trackHs, trackIndex } from "./core";
import { DIV_LIGHTS, autoBend, autoMovePoint, autoPoints, isAuto, setAutoOpen, tracks } from "./lanes";
import { S } from "./state";
import { MAX_PPS, MIN_PPS, barBeat, minPps, drawView, renderClips, renderSections, renderTimeline, rezoom, scheduleView, sectionClick, sectionDblClick, sectionDragTo, sectionHover, sectionPointerDown, sectionRightClick, sectionTip } from "./timeline";
import { fmt } from "./format";
import { addCopies, eraseAt, musical, placeClip, select, selectMany, shiftBeats, snap, splitClick } from "./editing";
import { toBeat } from "./grid";
import { seek } from "./playback";
import { drawAutoEditor, renderSide } from "./sidepanel";
import { openAutoEditor } from "./autoeditor";
import type { Clip } from "../types";
/** One clip in a group being dragged: where it started, and its track index. */
interface DragMember { c: Clip; start: number; end: number; track: number }
import { renderFrame } from "./preview";
// ------------------------------------------------------------ pointer input on the timeline
export function localPos(ev: MouseEvent) {
  const r = canvas.getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
}
/** Where a pointer is, for deciding what it is on: like localPos, except that over the pinned rows at the top (the
 *  bars ruler, the song parts and the music waveform, which stay put while the tracks scroll under them) y is measured
 *  from the top of the view, so they work however far down the timeline is scrolled. */
export function hitPos(ev: MouseEvent) {
  const p = localPos(ev), vy = ev.clientY - scroller.getBoundingClientRect().top;
  if (vy >= 0 && vy < topH()) p.y = vy;
  return p;
}
export function trackAt(y: number) {
  const list = tracks(), i = rowIndexAt(y, list);
  return i >= 0 && i < list.length ? list[i].id : null;
}

/** Clips touched by the box between two canvas points. */
export function clipsInBox(x0: number, y0: number, x1: number, y1: number) {
  const ta = Math.min(x0, x1) / S.pps, tb = Math.max(x0, x1) / S.pps;
  const all = tracks();
  const ia = rowIndexAt(Math.min(y0, y1), all), ib = rowIndexAt(Math.max(y0, y1), all);
  return (S.show?.clips || []).filter(c => {
    const i = all.findIndex(tr => tr.id === c.track);
    return i >= 0 && i >= ia && i <= ib && c.start < tb && c.start + c.dur > ta;     // (i < 0: a clip on a track that isn't shown, folded away)
  }).map(c => c.id);
}

/** While dragging near the left/right edge of the timeline, scroll it. */
export function autoScroll(ev: MouseEvent) {
  const r = scroller.getBoundingClientRect(), edge = 40;
  if (ev.clientX > r.right - edge) scroller.scrollLeft += Math.ceil((ev.clientX - (r.right - edge)) / 3);
  else if (ev.clientX < r.left + edge) scroller.scrollLeft -= Math.ceil((r.left + edge - ev.clientX) / 3);
}

// one scroller (the lanes) scrolls both ways; the track names follow it up and down
export function syncHeads() {
  const heads = $("#sh-heads");
  heads.style.paddingBottom = (scroller.offsetHeight - scroller.clientHeight) + "px";   // room for the bottom scrollbar
  heads.scrollTop = scroller.scrollTop;
}

/** Zoom to newPps keeping the moment under screen x (clientX) exactly where it is; no x = the middle of the view. */
export function zoomTo(newPps: number, clientX?: number) {
  const z = $<HTMLInputElement>("#sh-zoom");
  newPps = Math.max(minPps(), Math.min(MAX_PPS, newPps));
  if (!S.show || Math.abs(newPps - S.pps) < 1e-6) return;
  const sr = scroller.getBoundingClientRect();
  const offset = canvas.getBoundingClientRect().left - sr.left + scroller.scrollLeft;   // where the timeline starts
  const viewX = clientX == null ? scroller.clientWidth / 2 : clientX - sr.left;           // anchor, in the view
  const t = Math.max(0, (scroller.scrollLeft + viewX - offset) / S.pps);                     // the moment under it
  S.pps = newPps;
  z.value = String(zoomSlider(S.pps));
  rezoom();   // re-place things; the timeline itself doesn't need rebuilding
  scroller.scrollLeft = offset + t * S.pps - viewX;
  drawView();
}

// the slider is logarithmic: each step zooms by the same factor, from the whole song down to single sixteenths
export function zoomSlider(p: number) { return Math.max(0, Math.round(1000 * Math.log(p / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS))); }
export function sliderZoom(v: number) { return MIN_PPS * (MAX_PPS / MIN_PPS) ** (v / 1000); }

/** Puts a clip of the chosen effect (or a copy of the last one clicked) on a track at song time t, snapped, and selects it. */
export function addAt(track: string, t: number, ev: { altKey: boolean }) {
  pushUndo(serialize());
  const clip = placeClip(track, snap(t, ev));
  S.sel = new Set([clip.id]); S.selected = clip.id;
  changed(true);
  sideInsp.open();
  const name = isAuto(clip) ? "Automation" : S.effectById[clip.effect]?.name || clip.effect;
  const bb = barBeat(clip.start);
  toast(`${name} added on ${tracks().find(x => x.id === track)?.name || "the track"} at ${bb ? "bar " + bb : fmt(clip.start)}`);
}

/** Zoom so the whole song fits the timeline. */
export function fitAll() {
  if (!S.show) return;
  zoomTo(minPps());
  scroller.scrollLeft = 0;
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initPointer() {
  
  canvas.addEventListener("contextmenu", ev => ev.preventDefault());
  canvas.addEventListener("mousedown", ev => { if (ev.button === 1) ev.preventDefault(); });   // no browser autoscroll
  canvas.addEventListener("pointerdown", ev => {
    if (!S.show) return;
    const { x, y } = hitPos(ev);
    const t = Math.max(0, Math.min(duration(), x / S.pps));
    if (ev.button === 1) {   // middle-drag: pan the timeline
      ev.preventDefault();
      canvas.setPointerCapture(ev.pointerId);
      S.drag = { mode: "pan", cx: ev.clientX, cy: ev.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop };
      return;
    }
    const ah = (ev.target as HTMLElement).closest?.<HTMLElement>(".sh-clip.auto .ap, .sh-clip.auto .at");
    if (ah && (ev.button === 0 || ev.button === 2)) {   // automation point / bend handle
      ev.preventDefault();
      const clip = clipById(ah.closest<HTMLElement>(".sh-clip")?.dataset.id), i = +(ah.dataset.i ?? 0), isPoint = ah.classList.contains("ap");
      if (!isAuto(clip)) return;
      if (ev.button === 2) {
        if (isPoint && autoPoints(clip).length > 1) { pushUndo(serialize()); clip.points.splice(i, 1); changed(true); }
        return;
      }
      const now = performance.now();
      const dbl = S.lastAutoTap && S.lastAutoTap.el === ah.className + i && now - S.lastAutoTap.time < 350;
      S.lastAutoTap = { el: ah.className + i, time: now };
      if (!isPoint && dbl) { pushUndo(serialize()); delete autoPoints(clip)[i].k; changed(true); return; }
      canvas.setPointerCapture(ev.pointerId);
      S.drag = { mode: isPoint ? "apoint" : "abend", clip, i, before: serialize(), moved: false };
      return;
    }
    if (ev.button === 2) {   // right-click deletes; keep holding and swipe across clips to delete them all
      if (y >= RULER && y < RULER + SECT_H) { sectionRightClick(ev, y); return; }
      if (y < topH()) {   // on the ruler or the waveform: right-click a marker to delete just that one
        const ms = S.show.markers || [];
        let best = -1;
        ms.forEach((m, i) => { if (Math.abs(m * S.pps - x) <= 7 && (best < 0 || Math.abs(m * S.pps - x) < Math.abs(ms[best] * S.pps - x))) best = i; });
        if (best >= 0) { pushUndo(serialize()); S.show.markers = ms.filter((_, i) => i !== best); changed(true); toast("Marker removed (Ctrl+Z brings it back)"); }
        return;
      }
      canvas.setPointerCapture(ev.pointerId);
      S.drag = { mode: "erase", before: serialize(), removed: 0 };
      eraseAt(ev);
      return;
    }
    if (ev.button !== 0) return;
    canvas.setPointerCapture(ev.pointerId);
  
    if (y >= RULER && y < RULER + SECT_H) { sectionPointerDown(ev as PointerEvent, x, t); return; }
    if (y < topH()) { S.drag = { mode: "seek" }; seek(t); return; }
    const mod = ev.ctrlKey || ev.metaKey;
    const clipEl = (ev.target as HTMLElement).closest<HTMLElement>(".sh-clip");
    if (clipEl) {
      const clip = clipById(clipEl.dataset.id);
      if (!clip) return;
      if (isAuto(clip) && !mod && !ev.shiftKey && !(ev.target as HTMLElement).className.startsWith?.("edge")) {
        // double-click an automation clip: open the big editor window for it
        const now = performance.now();
        const dbl = S.lastAutoTap && S.lastAutoTap.el === clip.id && now - S.lastAutoTap.time < 350 && Math.hypot(ev.clientX - (S.lastAutoTap.x ?? 0), ev.clientY - (S.lastAutoTap.y ?? 0)) < 8;
        S.lastAutoTap = { el: clip.id, time: now, x: ev.clientX, y: ev.clientY };
        if (dbl) {
          canvas.releasePointerCapture?.(ev.pointerId);
          S.sel = new Set([clip.id]); S.selected = clip.id;
          renderClips(); renderSide();
          openAutoEditor(clip);
          return;
        }
      }
      if (S.tool === "split" && !mod && !ev.shiftKey) {   // the Split tool cuts the clip where it was clicked
        canvas.releasePointerCapture?.(ev.pointerId);
        splitClick(clip, t, ev);
        return;
      }
      const wasSelected = S.sel.has(clip.id);
      const mode = (ev.target as HTMLElement).classList.contains("edge-l") ? "left" : (ev.target as HTMLElement).classList.contains("edge-r") ? "right" : "move";
      if (mod || ev.shiftKey) { if (!wasSelected) select(clip.id, "add"); else { S.selected = clip.id; renderSide(); } }
      else if (!wasSelected) select(clip.id);   // a press on a selected clip keeps the group, to move or resize it together
      else { S.selected = clip.id; renderSide(); }
      S.drag = { mode, clip, x0: x, y0: y, start: clip.start, end: clip.start + clip.dur, before: serialize(), moved: false,
               wasSelected, mod, shift: ev.shiftKey };
      return;
    }
    const track = trackAt(y);
    if (ev.pointerType === "touch") {   // a finger on empty space scrolls the timeline (double-tap adds an effect)
      S.drag = { mode: "pan", cx: ev.clientX, cy: ev.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop };
      return;
    }
    if ((mod || ev.shiftKey) && track) {   // Ctrl/Shift+drag on empty space: box select (Ctrl+Shift adds)
      S.drag = { mode: "box", x0: x, y0: y, x1: x, y1: y, base: mod && ev.shiftKey ? new Set(S.sel) : new Set(), moved: false };
      return;
    }
    if (!track) return;
    // the folded lights row and the heading rows hold no clips
    if (track === FOLDER || track.startsWith("div:")) { if (S.sel.size) select(null); else seek(t); return; }
    if (S.tool !== "add") {
      // Select (and Split) tool: drag empty space to box-select; a click clears the selection, or moves the playhead there.
      // Adding is a double-click (see "dblclick" below), or the Add tool.
      S.drag = { mode: "box", x0: x, y0: y, x1: x, y1: y, base: new Set(), moved: false, plain: true, hadSel: S.sel.size > 0 };
      return;
    }
    // the Add tool: stamp the brush clip here and keep dragging to position it
    const before = serialize();
    pushUndo(before);
    const clip = placeClip(track, snap(t, ev));
    renderClips();
    S.drag = { mode: "move", clip, x0: x, y0: y, start: clip.start, end: clip.start + clip.dur, before: null, moved: false,
             wasSelected: true, mod: false, shift: false, placed: true };
  });
  
  canvas.addEventListener("pointerleave", () => { if (!S.drag) sectionHover(null); });
  // A mouse can report moves several times per screen frame, and each step of a drag redraws the clips: handle only
  // the newest move once per frame. Letting go first handles a move still waiting, so a drop lands exactly.
  let pendingMove: PointerEvent | null = null;
  const flushMove = () => { const ev = pendingMove; pendingMove = null; if (ev && S.drag) dragMove(ev); };
  canvas.addEventListener("pointermove", ev => {
    if (!S.drag) {   // hovering the song parts row: show where a line between parts can be grabbed
      const { x, y } = hitPos(ev);       // hitPos: the row is pinned at the top however far the tracks are scrolled
      sectionHover(y >= RULER && y < RULER + SECT_H ? x : null, ev.pointerType === "touch");
      return;
    }
    if (!pendingMove) requestAnimationFrame(flushMove);
    pendingMove = ev;
  });
  function dragMove(ev: PointerEvent) {
    if (!S.drag) return;
    const { x, y } = localPos(ev);
    const t = Math.max(0, Math.min(duration(), x / S.pps));
    if (S.drag.mode === "seek") { seek(t); return; }
    if (S.drag.mode === "sect") {   // a song part: one of its edges, or the whole part
      const d = S.drag;
      if (!d.moved && Math.abs(x - d.x0) < 4) return;
      if (!d.moved) { pushUndo(d.before); d.moved = true; }
      const at = sectionDragTo(d as any, x, ev);
      renderSections(); renderClips();
      const box = $("#sh-sects");
      box?.classList.add(d.kind === "body" ? "dragging" : "resizing");
      box?.querySelector<HTMLElement>(`.sh-sect[data-i="${d.i}"]`)?.classList.add("moving", d.kind === "end" ? "hot-end" : "hot-start");
      sectionTip(at, at * S.pps, d.kind === "end" ? "end" : "start");
      return;
    }
    if (S.drag.mode === "pan") {
      scroller.scrollLeft = S.drag.sl - (ev.clientX - S.drag.cx);
      scroller.scrollTop = S.drag.st - (ev.clientY - S.drag.cy);
      return;
    }
    if (S.drag.mode === "erase") { eraseAt(ev); return; }
    if (S.drag.mode === "apoint" || S.drag.mode === "abend") {
      const inner = $(`.sh-clip[data-id="${S.drag.clip.id}"] .ac-in`, canvas);
      if (!inner) return;
      if (!S.drag.moved) { pushUndo(S.drag.before); S.drag.moved = true; }
      (S.drag.mode === "apoint" ? autoMovePoint : autoBend)(S.drag.clip, S.drag.i, ev, inner.getBoundingClientRect());
      renderClips();
      if (S.sel.size === 1 && S.selected === S.drag.clip.id) drawAutoEditor(S.drag.clip);
      if (!S.playing) renderFrame();
      return;
    }
    if (S.drag.mode !== "seek") autoScroll(ev);
    if (S.drag.mode === "box") {
      if (!S.drag.moved && Math.hypot(x - S.drag.x0, y - S.drag.y0) < 4) return;
      S.drag.moved = true;
      S.drag.x1 = x; S.drag.y1 = y;
      S.sel = new Set([...S.drag.base, ...clipsInBox(S.drag.x0, S.drag.y0, x, y)]);
      renderClips();
      return;
    }
    if (!S.drag.moved && Math.abs(x - S.drag.x0) < 4 && S.drag.mode !== "move") return;
    if (S.drag.mode === "move" && !S.drag.moved && Math.abs(x - S.drag.x0) < 3 && trackAt(y) === S.drag.clip.track) return;
    if (!S.drag.moved && S.drag.before) pushUndo(S.drag.before);
    if (!S.drag.moved && S.drag.mode === "move") {
      // Shift+drag (FL's clone) or Ctrl+drag leaves the originals in place and drags copies of the selection
      let group = S.drag.placed ? [S.drag.clip] : selectedClips();
      if ((S.drag.mod || S.drag.shift) && !S.drag.placed) {
        const copies = addCopies(group, 0);
        S.drag.clip = copies[group.indexOf(S.drag.clip)];
        group = copies;
      }
      S.drag.group = group.map(c => ({ c, start: c.start, end: c.start + c.dur, track: trackIndex(c.track) }));
      S.drag.ids = new Set(group.map(c => c.id));
      S.drag.track0 = trackIndex(S.drag.clip.track);
    }
    S.drag.moved = true;
    const dt = (x - S.drag.x0) / S.pps, c = S.drag.clip;
    if (S.drag.mode === "move") {
      // snap the grabbed clip, then move the whole group by the same amount. On the beat grid it is always the
      // clip's start that snaps (start and end taking turns made a clip of an odd length jump about); on a seconds
      // grid, whichever of its start and end is nearer a line.
      const len = S.drag.end - S.drag.start;
      let s = snap(S.drag.start + dt, ev, S.drag.ids);
      const e = musical(ev) ? s + len : snap(S.drag.start + dt + len, ev, S.drag.ids);
      if (Math.abs(e - (S.drag.start + dt + len)) < Math.abs(s - (S.drag.start + dt))) s = e - len;
      const minStart = Math.min(...S.drag.group.map((g: DragMember) => g.start));
      const delta = Math.max(-minStart, s - S.drag.start);
      // musical time: move by whole beats' worth, so clips keep their length in beats (a bar stays a bar)
      let db: number | null = null;
      if (musical(ev) && delta) {
        const a = S.analysis!, endSnapped = s !== snap(S.drag.start + dt, ev, S.drag.ids);
        db = endSnapped ? toBeat(a, S.drag.start + len + delta) - toBeat(a, S.drag.end) : toBeat(a, S.drag.start + delta) - toBeat(a, S.drag.start);
        db = Math.max(db, toBeat(a, 0) - toBeat(a, minStart));
      }
      const all = tracks(), over = trackAt(y);
      let dTrack = over ? trackIndex(over) - S.drag.track0 : 0;
      if (S.drag.group.some((g: DragMember) => g.track + dTrack < 0 || g.track + dTrack >= all.length || !!all[g.track + dTrack].auto !== isAuto(g.c) || all[g.track + dTrack].folder || all[g.track + dTrack].divider)) dTrack = 0;
      for (const g of S.drag.group) {
        if (db != null) Object.assign(g.c, shiftBeats(g.start, g.end, db));
        else { g.c.start = +(g.start + delta).toFixed(3); g.c.dur = +(g.end - g.start).toFixed(3); }
        if (g.track >= 0) g.c.track = all[g.track + dTrack].id;
      }
    } else if (S.drag.mode === "left" || S.drag.mode === "right") {
      // the grabbed edge snaps; every selected clip's same edge moves by that amount
      if (!S.drag.edges) {
        const list = S.sel.has(c.id) ? selectedClips() : [c];
        S.drag.edges = list.map(x => ({ c: x, start: x.start, end: x.start + x.dur }));
        S.drag.ids = new Set(list.map(x => x.id));
      }
      if (S.drag.mode === "left") {
        const d = Math.min(snap(S.drag.start + dt, ev, S.drag.ids), S.drag.end - MIN_DUR) - S.drag.start;
        for (const g of S.drag.edges) {
          const ns = Math.max(0, Math.min(g.start + d, g.end - MIN_DUR));
          g.c.start = +ns.toFixed(3); g.c.dur = +(g.end - ns).toFixed(3);
        }
      } else {
        const d = Math.max(snap(S.drag.end + dt, ev, S.drag.ids), S.drag.start + MIN_DUR) - S.drag.end;
        for (const g of S.drag.edges) g.c.dur = +Math.max(MIN_DUR, g.end - g.start + d).toFixed(3);
      }
    }
    renderClips();
  }
  
  // e.g. the window lost focus mid-drag: end the drag, keeping what it did so far (it was on the undo list already).
  // Without this, clips went on following the mouse with no button held.
  canvas.addEventListener("pointercancel", () => {
    pendingMove = null;
    const d = S.drag;
    if (!d) return;
    S.drag = null;
    $("#sh-sects")?.classList.remove("resizing", "dragging");
    if (d.moved || d.removed) changed(true);
    else { renderClips(); renderSections(); }
  });
  canvas.addEventListener("pointerup", ev => {
    flushMove();
    if (!S.drag) return;
    const d = S.drag;
    S.drag = null;
    if (d.mode === "pan") return;
    if (d.mode === "sect") {
      $("#sh-sects")?.classList.remove("resizing", "dragging");
      if (d.moved) changed();
      else if (d.kind === "body") sectionClick(d.i, d.add);
      renderSections();
      return;
    }
    if (d.mode === "apoint" || d.mode === "abend") { if (d.moved) changed(true); else renderClips(); return; }
    if (d.mode === "erase") { if (d.removed) changed(true); return; }
    if (d.placed) { S.sel = new Set([d.clip.id]); S.selected = d.clip.id; changed(true); return; }
    if (d.mode === "box") {
      if (!d.moved) { const had = d.hadSel; select(null); if (!had) seek(Math.max(0, localPos(ev).x / S.pps)); return; }
      selectMany([...S.sel], false);
      return;
    }
    if (d.moved) {
      changed(true);
    } else if (d.clip) {   // a click without dragging
      if (d.mod) { if (d.wasSelected) select(d.clip.id, "toggle"); }      // Ctrl+click: toggle
      else if (!d.shift && d.wasSelected && S.sel.size > 1) select(d.clip.id);   // plain click in a group: just this one
    }
  });
  
  canvas.addEventListener("dblclick", ev => {
    const { x, y } = hitPos(ev);
    if (S.show && y >= RULER && y < RULER + SECT_H) { sectionDblClick(ev); return; }
    const track = trackAt(y);
    if (S.show && track === FOLDER) { setFolderOpen(true); renderTimeline(); return; }
    const el = (ev.target as HTMLElement).closest<HTMLElement>(".sh-clip");
    if (el && S.show && !el.classList.contains("auto")) { seek(clipById(el.dataset.id)?.start ?? S.playhead); return; }
    // double-click an empty spot on a track: the chosen effect (or a copy of the last clip clicked) goes there
    if (el || !S.show || !track || track.startsWith("div:") || S.tool !== "select") return;
    addAt(track, Math.max(0, Math.min(duration(), x / S.pps)), ev);
  });
  
  // click a track name to select everything on it (Ctrl/Shift+click adds)
  // drag a track name's bottom edge to resize that track; double-click it to go back to the default height
  $("#sh-heads").addEventListener("pointerdown", ev => {
    const grip = (ev.target as HTMLElement).closest<HTMLElement>("[data-grip]");
    if (!grip || ev.button !== 0) return;
    ev.preventDefault(); ev.stopPropagation();
    const id = grip.dataset.grip || "", y0 = ev.clientY, h0 = trackH(id);
    const els = () => [grip.parentElement, $(`.sh-row[data-track="${CSS.escape(id)}"]`, canvas)];
    grip.setPointerCapture(ev.pointerId);
    grip.classList.add("dragging");
    const move = (e: PointerEvent) => {
      const h = Math.round(Math.max(TRACK_MIN, Math.min(TRACK_MAX, h0 + e.clientY - y0)));
      trackHs[id] = h;
      els().forEach(el => el?.style.setProperty("--sh-row", h + "px"));
      syncHeads();
    };
    const up = () => {
      grip.classList.remove("dragging");
      for (const [n, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up], ["lostpointercapture", up]] as const) grip.removeEventListener(n, f as EventListener);
      saveTrackHs();
      renderClips();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);          // (a cancelled touch must not leave the grip following the pointer)
    grip.addEventListener("lostpointercapture", up);
  });
  $("#sh-heads").addEventListener("dblclick", ev => {
    const grip = (ev.target as HTMLElement).closest<HTMLElement>("[data-grip]");
    if (!grip) return;
    delete trackHs[grip.dataset.grip || ""];
    saveTrackHs();
    renderTimeline();
  });
  $("#sh-heads").addEventListener("click", ev => {
    if ((ev.target as HTMLElement).closest<HTMLElement>("[data-grip]")) return;
    const fold = (ev.target as HTMLElement).closest<HTMLElement>("[data-fold]");
    if (fold) { ev.stopPropagation(); setAutoOpen(fold.dataset.fold || ""); renderTimeline(); return; }
    const h = (ev.target as HTMLElement).closest<HTMLElement>(".sh-head[data-track]");
    if (!h || !S.show) return;
    if (h.dataset.track === FOLDER || h.dataset.track === DIV_LIGHTS) {   // fold the single lights into one row, or unfold them
      if (h.dataset.track === FOLDER || (tracks().find(t => t.id === DIV_LIGHTS)?.kids || 0) > 1) { setFolderOpen(!S.folderOpen); renderTimeline(); }
      return;
    }
    if (h.dataset.track?.startsWith("div:")) return;
    selectMany(S.show.clips.filter(c => c.track === h.dataset.track).map(c => c.id), ev.ctrlKey || ev.metaKey || ev.shiftKey);
  });
  scroller.addEventListener("scroll", () => { $("#sh-heads").scrollTop = scroller.scrollTop; scheduleView(); }, { passive: true });
  $("#sh-heads").addEventListener("wheel", ev => {
    if (ev.ctrlKey) return;
    ev.preventDefault();
    scroller.scrollTop += ev.deltaMode === 1 ? ev.deltaY * 40 : ev.deltaY;
  }, { passive: false });
  new ResizeObserver(() => { syncHeads(); scheduleView(); }).observe(scroller);
  
  // Ctrl + mouse wheel (or a trackpad pinch) zooms in and out around the mouse pointer
  scroller.addEventListener("wheel", ev => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    const dy = ev.deltaMode === 1 ? ev.deltaY * 40 : ev.deltaY;
    const factor = Math.pow(1.2, Math.max(-3, Math.min(3, -dy / 100)));
    zoomTo(S.pps * factor, ev.clientX);
  }, { passive: false });
  $("#sh-zoom").oninput = () => zoomTo(sliderZoom(+$<HTMLInputElement>("#sh-zoom").value));   // the slider zooms around the middle of the view
  $<HTMLInputElement>("#sh-zoom").value = String(zoomSlider(S.pps));
}

