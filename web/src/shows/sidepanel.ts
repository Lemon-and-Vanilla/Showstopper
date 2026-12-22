/* The right-hand panel (the screen's inspector): with nothing selected, the whole show's settings (music, tempo,
   length, volume, song parts, brightness, export / import); one effect selected, everything about it (effect, track,
   timing in bars and seconds, fades, its look, how it mixes with what's below); several, what they share; an
   automation clip, its curve. The effects themselves are picked in the library beside the preview (library.ts). */
import { $, api, esc, toast } from "../app";
import { openFavPicker } from "../favcolors";
import { createPreviews } from "./previews";
import { BLEND_NAMES, changed, clipById, cur, CURVE_NAMES, duration, MIN_DUR, pushUndo, scheduleSave, selectedClips, serialize, sidePanel, sideInsp } from "./core";
import { S } from "./state";
import { autoAddPoint, autoBend, autoHandles, autoKind, autoMovePoint, autoPoints, autoSvg, baseTracks, isAuto, kindInfo } from "./lanes";
import { barAt, barBeat, barsOf, renderClips, renderTimeline, scrollToTime, sectionSpans } from "./timeline";
import { autoSide } from "./autoeditor";
import { bindPaintPanel, paintPanel } from "./paint";
import { copyLook, deleteSelected, duplicateSelected, effectsBefore, pasteLook, savePreset, setCrossfade, shiftBeats, splitSelected } from "./editing";
import { autoDefaultPoints, autoValue } from "./automation";
import { fmt } from "./format";
import { barTime, bindTiming, timingSection } from "./timing";
import { colorOp, isHex } from "./colors";
import { renderFrame } from "./preview";
import { centerTip, directionField, initCenter, refreshCenter, wireDirection } from "./direction";
import { fromBeat, toBeat } from "./grid";
import { applyVolume, seek } from "./playback";
import { removeMusic, setLength } from "./music";
import { exportShow } from "./toolbar";
import { renderLib } from "./library";
import type { AutomationClip, AutomationKind, BlendMode, Clip, EffectClip, EffectDef, EffectParamDef, EffectParams, IntensityCurve } from "../types";

/** A form field in the side panel (inputs and selects both have .value; only inputs have .type). */
type Field = HTMLInputElement;
const isEffect = (c: Clip | undefined): c is EffectClip => !!c && !isAuto(c);
export const SHORTCUTS = `<div class="sh-shortcuts sh-hint sh-keys">
    <b>Double-click</b> a track &nbsp;add the chosen effect (or a copy of the last clip you clicked)<br>
    <b>Add</b> tool: click a track to add · <b>Split</b> tool: click an effect to cut it there<br>
    <b>Right-click</b> a clip &nbsp;delete (right-drag to swipe-delete)<br>
    <span class="kbd">Shift</span>+drag (or <span class="kbd">Ctrl</span>+drag) a clip &nbsp;clone it<br>
    Drag empty space &nbsp;box-select (<span class="kbd">Ctrl</span>+drag too, <span class="kbd">Ctrl+Shift</span> adds)<br>
    <span class="kbd">Ctrl</span>+click &nbsp;add / remove a clip · middle-drag &nbsp;pan<br>
    Click a track name &nbsp;select its whole track<br>
    <span class="kbd">Ctrl+A</span> all · <span class="kbd">Esc</span> none · <span class="kbd">Del</span> delete<br>
    <span class="kbd">Ctrl+C</span> / <span class="kbd">X</span> / <span class="kbd">V</span> copy, cut, paste at playhead<br>
    <span class="kbd">Ctrl+Shift+C</span> / <span class="kbd">V</span> copy a clip's look, paste it onto the selection<br>
    <span class="kbd">Ctrl+B</span> / <span class="kbd">D</span> duplicate after · <span class="kbd">S</span> split at playhead<br>
    <span class="kbd">←</span><span class="kbd">→</span> one bar (<span class="kbd">Alt</span> 0.1 s, <span class="kbd">Shift</span> 1 s) · <span class="kbd">↑</span><span class="kbd">↓</span> change track<br>
    <span class="kbd">[</span> <span class="kbd">]</span> previous / next song part<br>
    Nothing selected: <span class="kbd">←</span><span class="kbd">→</span> move the playhead<br>
    <span class="kbd">Space</span> play · <span class="kbd">Home</span> start · <span class="kbd">L</span> repeat part · <span class="kbd">M</span> beat marker<br>
    <span class="kbd">+</span> <span class="kbd">−</span> zoom · <span class="kbd">Alt</span> no snapping (and plain seconds)<br>
    <b>Right-click</b> a marker on the ruler &nbsp;delete that marker<br>
    Double-click a clip &nbsp;jump to its start<br>
    Automation clip: drag points · right-click to delete · drag ◆ to bend · <b>double-click</b> for the big editor<br>
    <span class="kbd">P</span> preview · <span class="kbd">\\</span> this panel · show menu → <b>Arrange this screen</b> for more
  </div>`;

// ------------------------------------------------------------ the little looping effect pictures
// Every effect gets a picture of a 20-bulb string running it (rendered once by the server with a pretend 120 BPM song).
// Automation lanes get a picture made here: the same chase being dimmed, recolored...
export const previews = createPreviews(api);
export function loadPreviews() { return previews.load(() => { renderLib(true); drawPreviews(true); }); }
export function drawPreviews(force?: boolean) { return previews.draw($("#view-shows"), force); }

/** What each effect does, shown when the pointer rests on its tile. */
const FX_TIPS: Record<string, string> = {
  solid: "One color, held.", fade: "Changes slowly from one color to another over the effect's length.",
  pulse: "Slowly brighter and dimmer.", twinkle: "A few bulbs blink softly.", sparkle: "Quick glints over a base color.",
  chase: "Colors run along the lights.", candy: "Moving stripes, like a candy cane.", alternate: "Neighboring bulbs swap colors.",
  jump: "Colors hop from light to light.", rainbow: "All the colors, moving.", wipe: "A new color paints across.",
  sweep: "A band of light passes along.", strobe: "Fast flashing. Use it sparingly.", flicker: "A warm, uneven glow.",
  snow: "White flakes drift down.", paint: "Color each bulb yourself.", comet: "A bright head with a fading tail.",
  bounce: "Balls of light that fall and bounce.", bars: "Blocks of color slide along.", fireworks: "Bursts of color.",
  spiral: "Turning arms of color across the display.", palette: "Blends through your colors, one after another.",
  music_pulse: "Gets brighter with the song.", music_bass: "Flashes with the song's bass.", music_vu: "Fills up like a volume meter.",
  music_chase: "Steps forward on every beat.", music_sparkle: "More sparkles when the song is louder.", off: "Turns these lights off.",
};
export function fxCard(e: EffectDef, active: boolean) { return `<button class="fx-card ${active ? "active" : ""}" data-fx="${e.id}" title="${esc(FX_TIPS[e.id] ? `${e.name}: ${FX_TIPS[e.id]}` : e.name)}">
    <canvas data-prev="${e.id}"></canvas><span>${esc(e.name)}</span></button>`; }
/** The Effect field of the panel: a dropdown of every effect with its picture (the library beside the preview has them too). */
export function effectPicker(current: string) {
  const curE = S.effectById[current];
  const hint = S.sel.size > 1 ? `Pick one to change all ${S.sel.size} clips` : "Pick another to change it";
  const music = S.effects.filter(e => e.id.startsWith("music_")), plain = S.effects.filter(e => !e.id.startsWith("music_"));
  return `<div class="fld"><label>Effect</label>
    <div class="fx-dd ${S.fxMenuOpen ? "open" : ""}">
      <button class="fx-dd-btn" data-fxdd title="Choose an effect">
        ${curE ? `<canvas data-prev="${curE.id}"></canvas>` : `<span class="fx-dd-none">mixed</span>`}
        <span class="fx-dd-txt"><b>${curE ? esc(curE.name) : "Several effects"}</b><small>${hint}</small></span><span class="fx-dd-caret">▾</span></button>
      <div class="fx-dd-menu">
        <div class="fx-dd-group">Light effects</div><div class="fx-grid">${plain.map(e => fxCard(e, e.id === current)).join("")}</div>
        ${music.length ? `<div class="fx-dd-group">Follows the music</div><div class="fx-grid">${music.map(e => fxCard(e, e.id === current)).join("")}</div>` : ""}
      </div>
    </div></div>`;
}
function bindPicker() {
  const dd = $(".fx-dd", sidePanel);
  if (!dd) return;
  $("[data-fxdd]", dd).addEventListener("click", () => {
    S.fxMenuOpen = !S.fxMenuOpen;
    dd.classList.toggle("open", S.fxMenuOpen);
    drawPreviews(true);
    if (S.fxMenuOpen) $(".fx-card.active", dd)?.scrollIntoView({ block: "nearest" });
  });
  dd.querySelectorAll<HTMLElement>("[data-fx]").forEach(b => b.onclick = () => {   // change the selected clips' effect
    const id = b.dataset.fx || "";
    S.fxMenuOpen = false;
    const list = selectedClips().filter(isEffect);
    if (!list.length || !S.effectById[id]) return;
    pushUndo(serialize());
    for (const c of list) {
      const keep = (c.params || {}) as Record<string, any>;
      c.effect = id;
      c.params = {};
      for (const par of S.effectById[id].params) if (keep[par.key] != null) c.params[par.key] = keep[par.key];
      if (!c.params.color && keep.colors?.[0] && S.effectById[id].params.some(x => x.key === "color")) c.params.color = keep.colors[0];
    }
    changed(true);
  });
}

/** The track list for "Plays on": the Whole display, the groups, the single lights (folded or not). */
function trackOptions(cur: string) {
  return baseTracks().map(t => `<option value="${t.id}" ${t.id === cur ? "selected" : ""}>${t.group ? "Group: " : t.light ? "Light: " : ""}${esc(t.name)}</option>`).join("");
}

export function renderSide() {
  const one = S.sel.size === 1 ? clipById(S.selected) : undefined;
  void refreshCenter();   // the center dot on the preview follows the selected effect
  $("#sh-svg").classList.toggle("painting", isEffect(one) && one.effect === "paint");
  // the panel's header says what it is showing: the show, or what is selected in it
  if (S.sel.size > 1) sideInsp.head("Selection", `${S.sel.size} clips selected`);
  else if (isAuto(one)) sideInsp.head("Automation", kindInfo(one).name);
  else if (isEffect(one)) sideInsp.head("Effect", S.effectById[one.effect]?.name || one.effect);
  else sideInsp.head("Show", S.show?.name || "No show yet");
  renderLib();   // the library's automation lanes may have changed; its highlighted card follows the selection
  if (isAuto(one)) return autoSide(one);
  if (S.sel.size > 1) renderMultiSide(effectPicker((() => { const m = [...new Set(selectedClips().filter(isEffect).map(c => c.effect))]; return m.length === 1 ? m[0] : ""; })()));
  else if (isEffect(one)) renderClipSide(one);
  else renderShowSide();
  bindPicker();
  drawPreviews();
}

// ---- nothing selected: the whole show
function renderShowSide() {
  const sh = S.show;
  if (!sh) {
    sidePanel.innerHTML = `<section class="sec"><p class="muted">A show is a set of effects placed along a song. Make one, then add a song and drop effects on the timeline.</p>
      <button class="btn primary" id="sh-first"><svg class="ic"><use href="#i-plus"/></svg>New show</button>
      <p class="faint">The show's name at the top is also a menu: switch shows, rename or delete them.</p></section>`;
    $("#sh-first", sidePanel).onclick = () => $<HTMLButtonElement>("#sh-new").click();
    return;
  }
  const a = S.analysis, bars = a?.beats?.length ? barsOf().length : 0, spans = sectionSpans();
  const where = (x: { a: number; b: number }) => {
    const ba = barAt(x.a), bb = barAt(Math.max(x.a, x.b - 0.05));
    return ba && bb ? `bars ${ba}–${bb}` : `${fmt(x.a)}–${fmt(x.b)}`;
  };
  sidePanel.innerHTML = `
    <section class="sec"><p class="faint">Click an effect on the timeline to change it here. Nothing selected, so these are the settings for the whole show.</p></section>
    <section class="sec"><div class="eyebrow">Music</div>
      <div class="${sh.audio ? "sh-ellip" : ""}">${sh.audio ? esc(sh.audioName || "Music") : `<span class="faint">No music yet. With music, the show follows its beats and bars.</span>`}</div>
      <div class="btns"><button class="btn small" data-show="music">${sh.audio ? "Change music" : "Add music"}</button>
        ${sh.audio ? `<button class="btn small danger" data-show="rmmusic">Remove</button><button class="btn small" data-show="beats">Find beats</button>` : ""}</div>
      <div class="sh-two">
        <div class="fld"><label>Tempo (BPM)</label><input type="text" readonly value="${a?.bpm ? Math.round(a.bpm) : "—"}" title="${a?.bpm ? "Found in the music" : "Add music to find the tempo"}"></div>
        <div class="fld"><label>Length${sh.audio ? "" : " (sec)"}</label>${sh.audio
          ? `<input type="text" readonly value="${bars ? bars + " bars · " : ""}${fmt(duration())}" title="The song's length">`
          : `<input type="number" id="sh-duration" min="5" max="3600" step="1" value="${sh.duration}">`}</div>
      </div>
      ${bars ? `<div class="fld"><label>Bar 1 starts at ${fmt(barsOf()[0])}${barsOf()[0] > a!.beats[0] + 0.01
          ? ` <span class="faint">(the beats before it are a lead-in)</span>` : ""}</label>
        <div class="btns"><button class="btn small" data-bars="-1">A beat earlier</button><button class="btn small" data-bars="1">A beat later</button></div></div>` : ""}
      ${sh.audio ? `<div class="fld"><label>Music volume <span class="faint">(here in the editor; the speakers' own is in Settings)</span></label>
        <div class="sh-numrow"><input type="range" id="sh-volume" min="0" max="100" value="${S.volume}"><output id="sh-volume-val"></output>
        <button class="btn small" id="sh-mute"></button></div></div>` : ""}
    </section>
    <section class="sec"><div class="eyebrow">Song parts</div>
      ${spans.length ? `<div class="sh-parts">${spans.map(x => `<button class="sh-part" data-jump="${x.a}"><span><i style="--c:${x.color}"></i>${esc(x.name)}</span><span class="faint">${where(x)}</span></button>`).join("")}</div>`
        : `<p class="faint">No song parts yet.</p>`}
      <p class="faint sh-small">Double-click the Song parts row on the timeline to name a part (verse, chorus…); drag the middle of a part to move it, drag its start or end to resize it, double-click a part to rename it, right-click to remove it.</p>
    </section>
    <section class="sec"><div class="eyebrow">Whole show</div>
      <div class="fld"><label>Overall brightness</label><div class="sh-numrow"><input type="range" id="sh-bri" min="5" max="100" value="${sh.brightness ?? 100}"><output>${sh.brightness ?? 100}%</output></div></div>
      <div class="fld"><label>When it repeats, blend the end into the start</label><div class="sh-numrow"><input type="range" id="sh-loopfade" min="0" max="5" step="0.5" value="${loopFade(sh)}" aria-label="Seconds of blend before it repeats"><output>${fadeText(loopFade(sh))}</output></div>
        <p class="faint sh-small">${sh.audio ? "The lights blend; the music still jumps back to the start, so this starts off for a show with music." : "The lights fade from the ending into the opening look, so Repeat doesn't jump."}</p></div>
      ${(sh.markers || []).length ? `<div class="lt-row"><span class="faint">${(sh.markers || []).length} markers</span><button class="btn small" id="sh-clear-markers">Clear markers</button></div>` : ""}
      <div class="btns"><button class="btn small" data-show="export">Export</button><button class="btn small" data-show="import">Import</button>
        <button class="btn small" data-show="rename">Rename</button><button class="btn small" data-show="groups">Groups…</button></div>
    </section>
    <section class="sec sh-shortcuts"><details><summary class="eyebrow">All shortcuts</summary>${SHORTCUTS}</details></section>`;
  applyVolume();
  const bri = $<Field>("#sh-bri", sidePanel);
  bri.oninput = () => { bri.nextElementSibling!.textContent = bri.value + "%"; sh.brightness = +bri.value; edited(); };
  const lf = $<Field>("#sh-loopfade", sidePanel);
  lf.oninput = () => { lf.nextElementSibling!.textContent = fadeText(+lf.value); sh.loopFade = +lf.value; edited(); };
  const cm = $("#sh-clear-markers", sidePanel);
  if (cm) cm.onclick = () => { pushUndo(serialize()); sh.markers = []; changed(true); };
  const len = $<Field>("#sh-duration", sidePanel);
  if (len) len.onchange = () => setLength(+len.value);
  const vol = $<Field>("#sh-volume", sidePanel);
  if (vol) vol.oninput = () => {
    S.volume = +vol.value; S.muted = false;
    localStorage.setItem("lc-show-volume", String(S.volume)); localStorage.setItem("lc-show-muted", "0");
    applyVolume();
  };
  const mute = $("#sh-mute", sidePanel);
  if (mute) mute.onclick = () => { S.muted = !S.muted; localStorage.setItem("lc-show-muted", S.muted ? "1" : "0"); applyVolume(); };
  const acts: Record<string, () => unknown> = {
    music: () => $("#sh-audio").click(), rmmusic: removeMusic, beats: () => $("#sh-beats").click(), export: exportShow,
    import: () => $("#sh-import").click(), rename: () => $("#sh-rename").click(), groups: () => $("#sh-groups").click(),
  };
  sidePanel.querySelectorAll<HTMLElement>("[data-show]").forEach(b => b.onclick = () => acts[b.dataset.show || ""]?.());
  // which beat counts as "1": moves only the bar lines and numbers (effects stay where they are, in seconds)
  sidePanel.querySelectorAll<HTMLElement>("[data-bars]").forEach(b => b.onclick = async () => {
    try {
      const r = await api("POST", `/api/shows/${sh.id}/bars`, { by: +(b.dataset.bars || 0) });
      if (S.show !== sh) return;
      if (r.analysis) S.analysis = r.analysis;
      renderTimeline();
      renderSide();
    } catch (e) { toast("Could not move the bar lines: " + (e as Error).message, true); }
  });
  sidePanel.querySelectorAll<HTMLElement>("[data-jump]").forEach(b => b.onclick = () => {
    const t = +(b.dataset.jump || 0);
    seek(t);
    scrollToTime(t);
  });
}

// ---- one effect selected
function renderClipSide(clip: EffectClip) {
  const e: EffectDef = S.effectById[clip.effect] || { id: clip.effect, name: clip.effect, color: "", params: [] };
  const p: EffectParams = clip.params || (clip.params = {});
  const defaultOf = (k: string) => e.params.find(x => x.key === k)?.default as string[] | undefined;
  sidePanel.innerHTML = `
    <section class="sec">
      ${effectPicker(clip.effect)}
      <div class="fld"><label>Plays on</label><select data-clip="track">${trackOptions(clip.track)}</select></div>
    </section>
    ${timingSection(clip)}
    ${e.params.length || clip.effect === "paint" ? `<section class="sec sh-look"><div class="eyebrow">Look</div>
      ${e.params.filter(par => paramShown(e, par.key, p)).map(par => par.key === "direction" ? directionField(String(p.direction ?? par.default), p)
        : paramField(par, p[par.key] ?? (par.key === "min" && p.floor != null ? Math.round(+p.floor * 100) : par.default))).join("")}
      ${e.params.some(x => x.key === "middle_y") && !e.params.some(x => x.key === "direction") ? centerTip(p) : ""}
      ${clip.effect === "paint" ? paintPanel(clip) : ""}</section>` : ""}
    <section class="sec"><div class="eyebrow">When effects overlap</div>
      <div class="fld"><label>Mixing with the effects below</label><select data-clip="blend">${Object.entries(BLEND_NAMES).map(([v, l]) =>
        `<option value="${v}" ${(clip.blend || "normal") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="sh-two">
        <div class="fld"><label>Intensity</label><select data-clip="curve">${Object.entries(CURVE_NAMES).map(([v, l]) =>
          `<option value="${v}" ${(clip.curve || "flat") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="fld"><label>Level</label><div class="sh-numrow"><input type="range" data-clip="level" min="0" max="100" value="${+(clip.level ?? 100) || 0}"><output>${+(clip.level ?? 100) || 0}%</output></div></div>
      </div>
      <div class="btns"><button class="btn small" data-act="front" title="Draw this clip above the others it overlaps">Bring to front</button>
        <button class="btn small" data-act="back">Send to back</button></div>
    </section>
    <section class="sec">
      <div class="btns">
        <button class="btn small" data-act="preset" title="Keep this look in My presets">Save as preset</button>
        <button class="btn small" data-act="dup" title="Ctrl+D">Duplicate</button>
        <button class="btn small" data-act="split" title="Cut this clip in two at the playhead (S)">Split</button>
        <button class="btn small danger" data-act="del" title="Del">Delete</button></div>
      <div class="btns">
        <button class="btn small" data-act="copylook" title="Copy this clip's effect and settings (Ctrl+Shift+C)">Copy look</button>
        <button class="btn small" data-act="pastelook" title="Give the selected clips the copied look (Ctrl+Shift+V)" ${S.lookClipboard ? "" : "disabled"}>Paste look</button></div>
    </section>`;
  $('[data-act="split"]', sidePanel).onclick = splitSelected;
  if (clip.effect === "paint") bindPaintPanel(clip);

  sidePanel.querySelectorAll<Field>("[data-clip]").forEach(inp => inp.addEventListener(inp.type === "range" ? "input" : "change", () => {
    const k = inp.dataset.clip;
    if (k === "track") clip.track = inp.value;
    else if (k === "blend") clip.blend = inp.value as BlendMode;
    else if (k === "curve") clip.curve = inp.value as IntensityCurve;
    else if (k === "level") { clip.level = +inp.value; inp.nextElementSibling!.textContent = inp.value + "%"; }
    else if (k === "start" || k === "dur" || k === "fadeIn" || k === "fadeOut") {
      clip[k] = Math.max(k === "dur" ? MIN_DUR : 0, +inp.value || 0);
      // a fade-in typed onto a crossfade would never play (the crossfade replaces it): the last one set wins
      if (k === "fadeIn" && clip.fadeIn && effectsBefore(clip).length) delete clip.xfade;
    }
    else if (k === "xfade") setCrossfade(clip, +inp.value || 0);
    else if (k === "bar" && S.analysis) {   // keeps its length in beats, like a move on the timeline
      const db = toBeat(S.analysis, Math.max(0, barTime(+inp.value || 1))) - toBeat(S.analysis, clip.start);
      Object.assign(clip, shiftBeats(clip.start, clip.start + clip.dur, db));
    } else if (k === "bars" && S.analysis) {
      const e2 = fromBeat(S.analysis, toBeat(S.analysis, clip.start) + Math.max(0.01, +inp.value || 1) * 4);
      clip.dur = +Math.max(MIN_DUR, e2 - clip.start).toFixed(3);
    }
    edited();
    if (k === "bar" || k === "bars" || k === "track" || k === "xfade" || k === "start" || k === "dur" || k === "fadeIn" || k === "fadeOut")
      setTimeout(() => redraw(inp));   // the other boxes, the readout and the picture follow
  }));
  // redraws the panel, after the focus has moved on (Tab): what it moved to has the focus again. Not the box just
  // typed in: it lets go, so that Ctrl+Z is the editor's again.
  const redraw = (from?: HTMLElement) => {
    const was = document.activeElement as HTMLElement | null;
    const sel = !was || was === from || !sidePanel.contains(was) ? "" : was.dataset.clip ? `[data-clip="${was.dataset.clip}"]`
      : was.dataset.step ? `[data-step="${was.dataset.step}"]` : was.dataset.unit ? `[data-unit="${was.dataset.unit}"]` : "";
    renderSide();
    if (sel) sidePanel.querySelector<HTMLElement>(sel)?.focus();
  };
  bindTiming(clip, edited, redraw);
  const restack = (dir: number) => {
    const over = cur().clips.filter(c => c !== clip && c.track === clip.track && c.start < clip.start + clip.dur && c.start + c.dur > clip.start);
    // nothing to draw it above or below: leave its layer (a new layer would also cut it off from a crossfade)
    if (!over.length) return toast("Nothing overlaps this effect on its track");
    pushUndo(serialize());
    const layers = over.map(c => c.layer || 0);
    clip.layer = dir > 0 ? Math.max(0, ...layers) + 1 : Math.min(0, ...layers) - 1;
    changed(true);
  };
  $('[data-act="front"]', sidePanel).onclick = () => restack(1);
  $('[data-act="back"]', sidePanel).onclick = () => restack(-1);
  $('[data-act="copylook"]', sidePanel).onclick = copyLook;
  $('[data-act="pastelook"]', sidePanel).onclick = pasteLook;
  $('[data-act="preset"]', sidePanel).onclick = () => savePreset(clip);
  sidePanel.querySelectorAll<Field>("[data-param]").forEach(inp => {
    const k = inp.dataset.param || "";
    inp.addEventListener(inp.tagName === "SELECT" ? "change" : "input", () => {
      if (inp.dataset.idx != null) {
        const list = [...((p[k] as string[] | undefined) || defaultOf(k) || [])];
        list[+inp.dataset.idx] = colorVal(inp);
        p[k] = list;
      } else {
        p[k] = inp.type === "range" ? +inp.value : colorVal(inp);
        if (inp.type === "range") inp.nextElementSibling!.textContent = inp.value;
      }
      edited();
      if (SHOWS_OTHERS.has(k)) {   // this choice shows or hides other settings
        renderSide();
        sidePanel.querySelector<HTMLElement>(`[data-param="${k}"]`)?.focus();
      }
    });
  });
  sidePanel.querySelectorAll<HTMLElement>("[data-addcolor]").forEach(b => b.onclick = () => {
    const k = b.dataset.addcolor || "";
    pushUndo(serialize());
    p[k] = [...((p[k] as string[] | undefined) || defaultOf(k) || []), "#ffffff"];
    changed(true);
  });
  sidePanel.querySelectorAll<HTMLElement>("[data-rmcolor]").forEach(b => b.onclick = () => {
    const [k, i] = (b.dataset.rmcolor || ":").split(":");
    const list = [...((p[k] as string[] | undefined) || defaultOf(k) || [])];
    if (list.length <= 1) return;
    pushUndo(serialize());
    list.splice(+i, 1);
    p[k] = list;
    changed(true);
  });
  wireDirection(sidePanel, p, fn => { pushUndo(serialize()); fn(); changed(true); },
    String(e.params.find(x => x.key === "direction")?.default ?? "forward"));
  $('[data-act="dup"]', sidePanel).onclick = duplicateSelected;
  $('[data-act="del"]', sidePanel).onclick = deleteSelected;
}

// ------------------------------------------------------------ automation clip editor (side panel)
export const AUTO_SHAPES: [string, string][] = [["up", "↗ Ramp up"], ["down", "↘ Ramp down"], ["swell", "⌒ Swell"], ["dip", "⌣ Dip"], ["flat", "— Flat"],
  ["beat", "♩ Pulse every beat"], ["beat2", "♩♩ Every 2 beats"], ["bar", "▮ Every bar"], ["build", "⟋ Build each beat"],
  ["invert", "⇅ Flip"], ["reverse", "⇆ Reverse"]];
/** While playing: just slide the red playhead line (and the value readout) in this clip's editors. */
export function autoPlayheadOnly(clip: AutomationClip) {
  const ph = (S.playhead - clip.start) / clip.dur, inside = ph >= 0 && ph <= 1;
  const boxes = [$("#ae .ac-in", sidePanel), S.aedDialog?.open ? $(".aed-box .ac-in", S.aedDialog) : null];
  for (const box of boxes) {
    if (!box || box.dataset.clip !== clip.id) continue;
    let line = $(".ae-ph", box);
    if (!line && inside) { line = box.ownerDocument.createElement("div") as HTMLElement; line.className = "ae-ph"; box.appendChild(line); }
    if (line) { line.style.display = inside ? "" : "none"; line.style.left = ph * 100 + "%"; }
  }
  const txt = inside ? `At the playhead: ${kindInfo(clip).show(autoValue(autoPoints(clip), ph))}` : "";
  const now = $("#ae-now", sidePanel);
  if (now && now.textContent !== txt) now.textContent = txt;
  if (S.aedDialog?.open && S.aedDialog.dataset.clip === clip.id) {
    const now2 = $(".aed-now", S.aedDialog), sph = $(".aed-scrub-ph", S.aedDialog);
    if (now2 && now2.textContent !== txt) now2.textContent = txt;
    if (sph) { sph.style.display = inside ? "" : "none"; sph.style.left = ph * 100 + "%"; }
  }
}
/** Redraw the curve in every editor showing this clip: the side panel's and the pop-up editor window's. */
export function drawAutoEditor(clip: AutomationClip, labelI?: number | null) {
  const info = kindInfo(clip);
  const ph = (S.playhead - clip.start) / clip.dur;
  const boxes = [$("#ae .ac-in", sidePanel), S.aedDialog?.open ? $(".aed-box .ac-in", S.aedDialog) : null];
  for (const box of boxes) {
    if (!box || box.dataset.clip !== clip.id) continue;
    box.innerHTML = autoSvg(autoPoints(clip)) + autoHandles(clip, labelI) +
      (ph >= 0 && ph <= 1 ? `<div class="ae-ph" style="left:${ph * 100}%"></div>` : "") +
      `<span class="ae-hi">${info.show(1)}</span><span class="ae-mid">${info.show(0.5)}</span><span class="ae-lo">${info.show(0)}</span>`;
  }
  const txt = ph >= 0 && ph <= 1 ? `At the playhead: ${info.show(autoValue(autoPoints(clip), ph))}` : "";
  const now = $("#ae-now", sidePanel);
  if (now) now.textContent = txt;
  const sph = S.aedDialog?.open && S.aedDialog.dataset.clip === clip.id && $(".aed-scrub-ph", S.aedDialog);
  if (sph) { sph.style.display = ph >= 0 && ph <= 1 ? "" : "none"; sph.style.left = ph * 100 + "%"; }
  const now2 = S.aedDialog?.open && $(".aed-now", S.aedDialog);
  if (now2 && S.aedDialog?.dataset.clip === clip.id) now2.textContent = txt;
}
/** Mouse editing of a curve box (.ae element holding .ac-in): drag points, click to add, right-click to delete, bend. */
export function bindCurveEditor(ae: HTMLElement, clip: AutomationClip) {
  const rect = () => $(".ac-in", ae).getBoundingClientRect();
  let ed: { mode: "point" | "bend"; i: number } | null = null, lastTap: number | null = null;
  ae.addEventListener("contextmenu", e => e.preventDefault());
  ae.addEventListener("pointerdown", ev => {
    ev.stopPropagation();          // this editor keeps its own undo step
    ev.preventDefault();
    const h = (ev.target as HTMLElement).closest<HTMLElement>(".ap, .at"), i = h ? +(h.dataset.i ?? -1) : -1;
    S.pendingUndo = serialize();
    if (ev.button === 2) {
      if (h?.classList.contains("ap") && autoPoints(clip).length > 1) { clip.points.splice(i, 1); edited(); drawAutoEditor(clip); }
      return;
    }
    if (ev.button !== 0) return;
    const now = performance.now(), dbl = lastTap != null && now - lastTap < 350;
    lastTap = now;
    ae.setPointerCapture(ev.pointerId);
    if (h?.classList.contains("at")) {
      if (dbl) { delete autoPoints(clip)[i].k; edited(); drawAutoEditor(clip); return; }
      ed = { mode: "bend", i };
    } else if (h) ed = { mode: "point", i };
    else { const added = autoAddPoint(clip, ev, rect()); ed = { mode: "point", i: added }; edited(); drawAutoEditor(clip, added); }
  });
  ae.addEventListener("pointermove", ev => {
    const g = ed;
    if (!g) return;
    (g.mode === "point" ? autoMovePoint : autoBend)(clip, g.i, ev, rect());
    edited();
    drawAutoEditor(clip, g.mode === "point" ? g.i : null);
  });
  const end = () => { if (ed) { ed = null; drawAutoEditor(clip); } };
  ae.addEventListener("pointerup", end);
  ae.addEventListener("pointercancel", end);
}
/** Change what an automation clip controls (brightness, color shift...). */
export function setAutoKind(clip: AutomationClip, k: AutomationKind) {
  if (k === autoKind(clip)) return;
  pushUndo(serialize());
  const was = autoKind(clip);
  clip.kind = k;
  S.autoBrushKind = k;
  if ((was === "speed") !== (k === "speed") && autoPoints(clip).every(p => Math.abs(p.v - autoPoints(clip)[0].v) < 0.02))
    clip.points = autoDefaultPoints(k);   // a flat line meant "no change" for the old setting: start from a useful shape
  changed(true);
}


/** Side panel when several clips are selected: bulk edits that apply to all of them. */
export function renderMultiSide(palette: string) {
  const list = selectedClips();
  const start = Math.min(...list.map(c => c.start)), end = Math.max(...list.map(c => c.start + c.dur));
  const nTracks = new Set(list.map(c => c.track)).size;
  const num = (c: Clip, k: "fadeIn" | "fadeOut" | "dur") => (k === "dur" ? c.dur : isEffect(c) ? c[k] || 0 : 0);
  const same = (k: "fadeIn" | "fadeOut" | "dur") => (list.every(c => num(c, k) === num(list[0], k)) ? num(list[0], k) : "");
  const fxList = list.filter(isEffect);
  const multiParams = gatherMultiParams(list);
  const sameBlend = fxList.every(c => (c.blend || "normal") === (fxList[0].blend || "normal"));
  const sameCurve = fxList.every(c => (c.curve || "flat") === (fxList[0].curve || "flat"));
  const sameLevel = fxList.every(c => (c.level ?? 100) === (fxList[0].level ?? 100));
  const sameX = fxList.every(c => (c.xfade || 0) === (fxList[0]?.xfade || 0)) ? fxList[0]?.xfade || 0 : "";
  sidePanel.innerHTML = `<section class="sec">${palette}
    <p class="faint">${fmt(start)} – ${fmt(end)}${barBeat(start) ? ` (bar ${barBeat(start)} to ${barBeat(end)})` : ""} · on ${nTracks} track${nTracks > 1 ? "s" : ""}.
      Picking an effect (here or in the library) changes all of them.</p></section>
    <section class="sec"><div class="eyebrow">Timing</div>
    <div class="sh-two">
      <div class="fld"><label>Fade in (sec)</label><input type="number" data-multi="fadeIn" step="0.1" min="0" value="${esc(String(same("fadeIn")))}" placeholder="mixed"></div>
      <div class="fld"><label>Fade out (sec)</label><input type="number" data-multi="fadeOut" step="0.1" min="0" value="${esc(String(same("fadeOut")))}" placeholder="mixed"></div>
      <div class="fld"><label>Length (sec)</label><input type="number" data-multi="dur" step="0.01" min="${MIN_DUR}" value="${esc(String(same("dur")))}" placeholder="mixed"></div>
      <div class="fld"><label>Move by (sec)</label><input type="number" data-multi="shift" step="0.1" value="0"></div>
    </div>
    ${fxList.length ? `<div class="fld"><label>Crossfade from the effect before (sec)</label><input type="number" data-multi="xfade" step="0.1" min="0" value="${esc(String(sameX))}" placeholder="mixed"></div>
      <p class="faint sh-xfade-note">Each selected effect melts in from the one ending where it starts. Ctrl+A selects every clip, to crossfade all the cuts.</p>` : ""}</section>
    ${fxList.length ? `<section class="sec"><div class="eyebrow">When effects overlap <span class="faint">· all ${fxList.length} effect clips</span></div>
      <div class="fld"><label>Mixing with the effects below</label><select data-multi="blend">${sameBlend ? "" : `<option value="" selected>— mixed —</option>`}${
        Object.entries(BLEND_NAMES).map(([v, l]) => `<option value="${v}" ${sameBlend && (fxList[0]?.blend || "normal") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="sh-two">
        <div class="fld"><label>Intensity</label><select data-multi="curve">${sameCurve ? "" : `<option value="" selected>— mixed —</option>`}${
          Object.entries(CURVE_NAMES).map(([v, l]) => `<option value="${v}" ${sameCurve && (fxList[0]?.curve || "flat") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <label>Level${sameLevel ? "" : ` <span class="mp-mixed">mixed</span>`} <div class="sh-numrow"><input type="range" id="mm-level" min="0" max="100" value="${esc(String(fxList[0]?.level ?? 100))}"><output>${sameLevel ? esc(String(fxList[0]?.level ?? 100)) + "%" : "mixed"}</output></div></label>
      </div>
      <div class="btns"><button class="btn small" data-act="mfront" title="Draw the selected clips above the others they overlap (keeps their order among themselves)">Bring to front</button>
        <button class="btn small" data-act="mback" title="Draw the selected clips below the others they overlap">Send to back</button></div>
    </section>` : ""}
    ${multiParams.length ? `<section class="sec sh-look"><div class="eyebrow">Effect settings <span class="faint">· changes every selected clip that has it</span></div>
      ${multiParams.map(m => multiParamField(m, list.length)).join("")}</section>` : ""}
    <section class="sec"><div class="btns">
      <button class="btn small" data-act="dup" title="Ctrl+D">Duplicate</button>
      <button class="btn small" data-act="split" title="Cut every selected clip under the playhead in two (S)">Split</button>
      <button class="btn small" data-act="start" title="Move the selection so it starts at the playhead">Move to playhead</button>
      <button class="btn small danger" data-act="del" title="Del">Delete</button>
      <button class="btn small" data-act="pastelook" title="Ctrl+Shift+V" ${S.lookClipboard ? "" : "disabled"}>Paste look</button>
    </div></section>`;

  sidePanel.querySelectorAll<Field>("[data-multi]").forEach(inp => inp.addEventListener("change", () => {
    const k = inp.dataset.multi, v = +inp.value || 0;
    if (inp.value === "") return;      // a blank field (the picks differ) changes nothing, so no undo step either
    pushUndo(serialize());
    if (k === "blend") for (const c of fxList) c.blend = inp.value as BlendMode;
    else if (k === "curve") for (const c of fxList) c.curve = inp.value as IntensityCurve;
    else if (k === "level") { for (const c of fxList) c.level = Math.max(0, Math.min(100, v)); }
    else if (k === "shift") shiftClips(list, v);
    else if (k === "dur") for (const c of list) c.dur = +Math.max(MIN_DUR, v).toFixed(3);
    else if (k === "fadeIn" || k === "fadeOut") for (const c of fxList) c[k] = +Math.max(0, v).toFixed(3);
    else if (k === "xfade") for (const c of fxList) setCrossfade(c, v);
    changed(true);
  }));
  bindMultiParams(multiParams);
  const lvl = $<Field>("#mm-level", sidePanel);
  if (lvl) lvl.oninput = () => {
    for (const c of fxList) c.level = +lvl.value;
    lvl.nextElementSibling!.textContent = lvl.value + "%";
    lvl.closest<HTMLElement>("label")?.querySelector(".mp-mixed")?.remove();
    edited();
  };
  const restackMany = (dir: number) => {   // move the selection above / below every other clip it overlaps, keeping its own order
    if (!fxList.length) return;
    pushUndo(serialize());
    const ids = new Set(fxList.map(c => c.id)), L = (c: Clip) => c.layer || 0;
    const others = cur().clips.filter(o => !ids.has(o.id) && !isAuto(o) &&
      fxList.some(c => o.track === c.track && o.start < c.start + c.dur && o.start + o.dur > c.start)).map(L);
    const lo = Math.min(...fxList.map(L)), hi = Math.max(...fxList.map(L));
    if (dir > 0) { const base = Math.max(0, ...others) + 1; for (const c of fxList) c.layer = base + (L(c) - lo); }
    else { const base = Math.min(0, ...others) - 1; for (const c of fxList) c.layer = base - (hi - L(c)); }
    changed(true);
  };
  $('[data-act="mfront"]', sidePanel)?.addEventListener("click", () => restackMany(1));
  $('[data-act="mback"]', sidePanel)?.addEventListener("click", () => restackMany(-1));
  $('[data-act="dup"]', sidePanel).onclick = duplicateSelected;
  $('[data-act="split"]', sidePanel).onclick = splitSelected;
  $('[data-act="del"]', sidePanel).onclick = deleteSelected;
  $('[data-act="start"]', sidePanel).onclick = () => { pushUndo(serialize()); shiftClips(list, S.playhead - start); changed(true); };
  $('[data-act="pastelook"]', sidePanel).onclick = pasteLook;
}

// ---- every effect setting of a multi-selection: one control per setting, applied to all the clips that have it
/** One effect setting across a multi-selection: the clips that have it, its first value, whether they all agree. */
interface MultiParam { par: EffectParamDef; clips: EffectClip[]; value: any; same: boolean; cur?: string[] }
const sameChoices = (a: EffectParamDef, b: EffectParamDef) => JSON.stringify([a.options, a.min, a.max, a.step]) === JSON.stringify([b.options, b.min, b.max, b.step]);
export function gatherMultiParams(list: Clip[]): MultiParam[] {
  const byKey = new Map<string, { par: EffectParamDef; clips: EffectClip[] }>();
  for (const c of list) {
    if (isAuto(c)) continue;
    const def = S.effectById[c.effect];
    for (const par of def?.params || []) {
      if (!paramShown(def, par.key, c.params || {})) continue;     // (what a single clip's panel hides, a selection hides too)
      const m = byKey.get(par.key);
      if (!m) byKey.set(par.key, { par, clips: [c] });
      else if (m.par.type === par.type && sameChoices(m.par, par)) m.clips.push(c);     // (same name, other choices or range: not the same setting)
    }
  }
  return [...byKey.values()].map(m => {
    const vals = m.clips.map(c => c.params?.[m.par.key] ?? m.par.default);
    const same = vals.every(v => JSON.stringify(v) === JSON.stringify(vals[0]));
    return { ...m, value: vals[0], same };
  });
}
export function multiParamField(m: MultiParam, total: number) {
  const { par, value, same } = m, key = esc(par.key);
  const note = (m.clips.length < total ? ` <span class="sub">(${m.clips.length} of ${total})</span>` : "") + (same ? "" : ` <span class="mp-mixed">mixed</span>`);
  if (par.type === "color") return `<label>${esc(par.label)}${note} ${colorBox(`data-mparam="${key}"`, value)}</label>`;
  if (par.type === "colors") {
    return `<label>${esc(par.label)}${note}</label><div class="sh-colors" style="margin:-4px 0 10px">${(value as string[]).map((c, i) =>
      colorBox(`data-mparam="${key}" data-idx="${i}"`, c, true) + (value.length > 1 ? `<button class="x" title="Remove" data-mrmcolor="${key}:${i}">✕</button>` : "")).join("")}
      <button class="btn small" data-maddcolor="${key}">+</button></div>${same ? "" : `<p class="sub" style="margin:-6px 0 8px">Changing these colors gives every clip this same list.</p>`}`;
  }
  if (par.type === "select") {
    return `<label>${esc(par.label)}${m.clips.length < total ? ` <span class="sub">(${m.clips.length} of ${total})</span>` : ""} <select data-mparam="${key}">${same ? "" : `<option value="" selected>— mixed —</option>`}${(par.options || []).map(([v, l]) =>
      `<option value="${v}" ${same && v === value ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
  }
  return `<label>${esc(par.label)}${note} <div class="sh-numrow"><input type="range" data-mparam="${key}" min="${par.min}" max="${par.max}" step="${par.step}" value="${value}"><output>${same ? value : "mixed"}</output></div></label>`;
}
export function bindMultiParams(multiParams: MultiParam[]) {
  const find = (k: string | undefined) => multiParams.find(m => m.par.key === k);
  const colorsOf = (m: MultiParam) => [...(m.cur ||= [...m.value])];
  const setAll = (m: MultiParam, v: string | number | string[]) => { for (const c of m.clips) (c.params ||= {})[m.par.key] = Array.isArray(v) ? [...v] : v; };
  sidePanel.querySelectorAll<Field>("[data-mparam]").forEach(inp => {
    const m = find(inp.dataset.mparam);
    if (!m) return;
    inp.addEventListener(inp.tagName === "SELECT" ? "change" : "input", () => {
      if (inp.dataset.idx != null) { const l = colorsOf(m); l[+inp.dataset.idx] = colorVal(inp); m.cur = l; setAll(m, l); }
      else if (inp.tagName === "SELECT") { if (!inp.value) return; setAll(m, inp.value); $('option[value=""]', inp)?.remove(); }
      else if (inp.type === "range") { setAll(m, +inp.value); inp.nextElementSibling!.textContent = inp.value; }
      else setAll(m, colorVal(inp));
      inp.closest<HTMLElement>("label")?.querySelector(".mp-mixed")?.remove();
      edited();
    });
  });
  sidePanel.querySelectorAll<HTMLElement>("[data-maddcolor]").forEach(b => b.onclick = () => {
    const m = find(b.dataset.maddcolor);
    if (!m) return;
    pushUndo(serialize());
    setAll(m, [...colorsOf(m), "#ffffff"]);
    changed(true);
  });
  sidePanel.querySelectorAll<HTMLElement>("[data-mrmcolor]").forEach(b => b.onclick = () => {
    const [k, i] = (b.dataset.mrmcolor || ":").split(":"), m = find(k);
    if (!m) return;
    const l = colorsOf(m);
    if (l.length <= 1) return;
    pushUndo(serialize());
    l.splice(+i, 1);
    setAll(m, l);
    changed(true);
  });
}

/** Move clips in time together, never before 0:00. */
export function shiftClips(list: Clip[], dt: number) {
  const min = Math.min(...list.map(c => c.start));
  dt = Math.max(-min, dt);
  for (const c of list) c.start = +(c.start + dt).toFixed(3);
}

// ---- color pickers with a "Clear" checkbox: a clear color is see-through, so the effects below shine through
// ---- color pickers with an opacity %: 0% is clear (see-through), so the effects below shine through.
// The opacity is stored in the color itself as #rrggbbaa (plain #rrggbb when it's 100%).
export function colorVal(inp: Field) {
  if (inp.type !== "color") return inp.value;
  const pct = inp.closest<HTMLElement>(".clr")?.querySelector<Field>(".clr-pct");
  const op = pct ? Math.max(0, Math.min(100, Math.round(+pct.value))) : 100;
  if (!pct || pct.value === "" || isNaN(op) || op >= 100) return inp.value;
  return inp.value + Math.round(op * 2.55).toString(16).padStart(2, "0");
}
export function colorBox(attrs: string, value: string, small?: boolean) {
  const op = colorOp(value), hex = isHex((value || "").slice(0, 7)) ? value.slice(0, 7) : "#000000";
  return `<span class="clr${op < 100 ? " is-faded" : ""}${small ? " small" : ""}" style="--op:${Math.max(op, 15) / 100}">` +
    `<input type="color" aria-label="Color" ${attrs} value="${hex}">` +
    `<span class="clr-op" title="Opacity: 100% covers what's below, 0% is clear (see-through)"><input type="number" class="clr-pct" min="0" max="100" step="5" value="${op}">%<small class="clr-word"> opacity</small>` +
    `<button type="button" class="clr-fav" title="Your colors">★</button></span></span>`;
}

/** Settings that only do something for certain choices: hidden the rest of the time, so the panel shows what matters. */
const SHOWS_OTHERS = new Set(["direction", "sync", "style"]);
export function paramShown(e: EffectDef, key: string, p: Record<string, unknown>) {
  const val = (k: string) => p[k] ?? e.params.find(x => x.key === k)?.default;
  if (key === "middle" || key === "middle_y") return false;   // set by dragging the center on the preview (direction.ts)
  if (key === "speed" && e.params.some(x => x.key === "sync")) return val("sync") === "free";   // else the beat sets the speed
  if (key === "background" && e.id === "jump") return val("style") === "single";
  return true;
}
export function paramField(par: EffectParamDef, value: any) {
  if (par.type === "color") {
    return `<label>${esc(par.label)} ${colorBox(`data-param="${par.key}"`, value)}</label>`;
  }
  if (par.type === "colors") {
    return `<label>${esc(par.label)}</label><div class="sh-colors" style="margin:-4px 0 10px">${(value as string[]).map((c, i) =>
      colorBox(`data-param="${par.key}" data-idx="${i}"`, c, true) + (value.length > 1 ? `<button class="x" title="Remove" data-rmcolor="${par.key}:${i}">✕</button>` : "")).join("")}
      <button class="btn small" data-addcolor="${par.key}">+</button></div>`;
  }
  if (par.type === "select") {
    return `<label>${esc(par.label)} <select data-param="${par.key}">${(par.options || []).map(([v, l]) =>
      `<option value="${v}" ${v === value ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
  }
  return `<label>${esc(par.label)} <div class="sh-numrow"><input type="range" data-param="${par.key}" min="${par.min}" max="${par.max}" step="${par.step}" value="${esc(String(value))}"><output>${esc(String(value))}</output></div></label>`;
}
export function edited() {
  if (S.pendingUndo) { pushUndo(S.pendingUndo); S.pendingUndo = null; }
  renderClips();
  scheduleSave();
  if (!S.playing) renderFrame();
}

/** Connects each label in the panel to the box under it: clicking the label goes to the box, and it has a name. */
let fieldN = 0;
function nameFields() {
  sidePanel.querySelectorAll<HTMLLabelElement>("label").forEach(l => {
    if (l.control) return;
    const next = l.nextElementSibling;
    const box = next?.matches("input, select") ? next : next?.querySelector("input:not([type=color]), select");
    if (box) l.htmlFor = box.id ||= `sh-field-${++fieldN}`;
  });
  sidePanel.querySelectorAll<HTMLInputElement>(".clr-pct:not([aria-label])").forEach(i => i.setAttribute("aria-label", "Opacity, percent"));
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initSidepanel() {
  initCenter({
    begin: () => { if (S.show) S.pendingUndo = serialize(); },
    move: () => { if (!S.playing) renderFrame(); },
    done: () => { edited(); renderSide(); },
  });
  new MutationObserver(nameFields).observe(sidePanel, { childList: true });   // (a redraw only: not the readouts that tick while playing)
  document.addEventListener("pointerdown", ev => {
    if (S.fxMenuOpen && !(ev.target as HTMLElement).closest?.<HTMLElement>(".fx-dd")) { S.fxMenuOpen = false; $(".fx-dd", sidePanel)?.classList.remove("open"); }
  });
  sidePanel.addEventListener("click", ev => {   // ★ beside a colour: your colours, to drop one into it
    const star = (ev.target as HTMLElement).closest?.<HTMLElement>(".clr-fav");
    const inp = star?.closest(".clr")?.querySelector<HTMLInputElement>('input[type="color"]');
    if (!star || !inp) return;
    ev.preventDefault();
    openFavPicker(star, hex => {
      inp.value = hex;
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new Event("change", { bubbles: true }));
    }, () => inp.value);
  });
  sidePanel.addEventListener("input", ev => {   // typing an opacity re-applies that color
    const pct = (ev.target as HTMLElement).closest?.<Field>(".clr-pct");
    if (!pct || pct.value === "") return;
    const box = pct.closest<HTMLElement>(".clr"), op = Math.max(0, Math.min(100, +pct.value || 0));
    if (!box) return;
    box.classList.toggle("is-faded", op < 100);
    box.style.setProperty("--op", String(Math.max(op, 15) / 100));
    $('input[type="color"]', box).dispatchEvent(new Event("input", { bubbles: true }));
  });
  sidePanel.addEventListener("change", ev => {   // tidy out-of-range numbers when you leave the box
    const pct = (ev.target as HTMLElement).closest?.<Field>(".clr-pct");
    if (pct) pct.value = String(Math.max(0, Math.min(100, Math.round(+pct.value || 0))));
  });
  
  sidePanel.addEventListener("focusin", () => { if (S.show) S.pendingUndo = serialize(); });
  sidePanel.addEventListener("pointerdown", () => { if (S.show) S.pendingUndo = serialize(); });
}

/** Seconds the end of a repeating show blends into its start: its own setting, else 1 s without music, none with (as the server). */
export const loopFade = (sh: { loopFade?: number; audio?: string | null }) => sh.loopFade ?? (sh.audio ? 0 : 1);
const fadeText = (v: number) => (v > 0 ? `${v} s` : "Off");
