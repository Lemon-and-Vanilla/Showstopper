/* The effects library beside the preview: every effect as a little looping picture, then My presets, then the
   automation lanes you can add. Pick an effect, then double-click a track (or use the Add tool) to put it there; with
   effects selected on the timeline, picking one changes them instead. */
import { LayoutPreview } from "../layout";
import { ShowsUI } from "../showsui";
import { $, api, esc, toast } from "../app";
import { S } from "./state";
import { changed, cur, pushUndo, scheduleSave, selectedClips, serialize } from "./core";
import { allAutoTargets, autoInfo, autoParent, autoTarget, isAuto, setAutoOpen } from "./lanes";
import { renderTimeline } from "./timeline";
import { applyLook } from "./editing";
import { fxCard, previews, renderSide } from "./sidepanel";
import type { Look } from "./editing";
import type { Clip, EffectClip, EffectDef } from "../types";

const lib = () => $("#sh-lib-b");
const isEffect = (c: Clip | undefined): c is EffectClip => !!c && !isAuto(c);

// ---- automation lanes you can add (one per track): a drawn curve that steers brightness, color or speed over time
export function automationList() {
  if (!S.show) return "";
  const used = new Set(S.show.clips.map(c => autoTarget(c.track)).filter(Boolean));
  const lanes = new Set([...(S.show.autoLanes || []), ...used]);
  const row = (t: string) => {
    const info = autoInfo(t);
    if (!info) return "";
    const state = used.has(t) ? "in use" : lanes.has(t) ? "on" : "add";
    const tip = used.has(t) ? "Has automation clips — open its track to edit them" : lanes.has(t) ? "Click to remove this automation track" : "Click to add this automation track";
    return `<button class="au-card ${state === "add" ? "" : "on"}" data-sidelane="${esc(t)}" title="${tip}">
      <canvas data-prev="auto:${t === "all" ? "hue" : "dim"}"></canvas>
      <span class="au-txt"><b>${esc(info.name)}</b><small>Brightness · color · saturation · speed</small></span>
      <span class="au-state ${state.replace(" ", "")}">${state === "add" ? "+ Add" : state === "on" ? "✓ On" : "In use"}</span></button>`;
  };
  const grp = S.groups.map(g => row("group:" + g.id)).join("");
  const fx = LayoutPreview.fixtures();
  const open = localStorage.getItem("lc-side-auto") !== "0", lightsOpen = localStorage.getItem("lc-side-auto-lights") === "1";
  return `<details class="sh-autos" ${open ? "open" : ""}>
    <summary class="eyebrow">Automation <span class="faint">${lanes.size ? lanes.size + " on" : "draw how a setting changes over time"}</span></summary>
    <div class="au-list">
      ${row("all")}
      ${grp ? `<div class="fx-dd-group">Groups</div>${grp}` : ""}
      ${fx.length ? `<details class="au-lights" ${lightsOpen ? "open" : ""}><summary class="fx-dd-group">Single lights (${fx.length})</summary>
        ${fx.map(f => row("light:" + f.id)).join("")}</details>` : ""}
    </div></details>`;
}
export function toggleLane(t: string) {
  const sh = cur();
  const used = sh.clips.some(c => autoTarget(c.track) === t);
  const on = new Set(sh.autoLanes || []);
  if (used) {   // already has clips: just make sure its track is showing
    setAutoOpen(autoParent(t), true);
    renderTimeline();
    return toast("That automation track has clips — select one to edit its curve");
  }
  pushUndo(serialize());
  if (on.has(t)) on.delete(t);
  else { on.add(t); setAutoOpen(autoParent(t), true); toast(`Added an automation lane for ${autoInfo(t)?.name} — double-click it to draw a curve, then pick what it controls`); }
  sh.autoLanes = allAutoTargets().filter(x => on.has(x));
  renderTimeline();
  renderLib();
  scheduleSave();
}

// ---- the effect tiles, under headings by how they look. "Follows the music" (every music_ effect) comes first; an effect
// not listed here still shows, under "Other".
const GROUPS: [string, string[]][] = [
  ["Steady and gentle", ["solid", "fade", "pulse", "palette", "off"]],
  ["Moving", ["chase", "candy", "alternate", "jump", "wipe", "sweep", "comet", "bounce", "bars", "spiral", "rainbow", "paint"]],
  ["Sparkly and lively", ["twinkle", "sparkle", "strobe", "flicker", "snow", "fireworks"]],
];
function effectGroups() {
  const music = (e: EffectDef) => e.id.startsWith("music_");
  const listed = new Set(GROUPS.flatMap(g => g[1]));
  const groups: [string, EffectDef[]][] = [
    ["Follows the music", S.effects.filter(music)],
    ...GROUPS.map(([name, ids]): [string, EffectDef[]] => [name, ids.flatMap(id => S.effectById[id] || [])]),
    ["Other", S.effects.filter(e => !music(e) && !listed.has(e.id))],
  ];
  return groups.filter(g => g[1].length).map(([name, list]) =>
    `<div class="eyebrow sh-lib-sub">${name}</div><div class="fx-grid sh-fxgrid">${list.map(e => fxCard(e, false)).join("")}</div>`).join("");
}

// The library is drawn again only when what it lists changes (effects, presets, automation lanes), not on every
// selection: then only the highlighted card and the hint change.
let sig = "";
export function renderLib(force = false) {
  const autos = automationList();
  const s = [S.effects.length, S.presets.map(p => p.id + p.name).join(","), autos].join("|");
  if (!force && s === sig) return syncLib();
  sig = s;
  lib().innerHTML = `${effectGroups()}
    <div class="eyebrow sh-lib-sub">My presets</div>
    <div class="sh-presets">${S.presets.length ? S.presets.map(pr => `<span class="chip sh-preset" data-preset="${pr.id}" title="${esc(S.effectById[pr.effect]?.name || pr.effect)} · click to pick it (with effects selected: to give them this look)">
      <i style="background:${S.effectById[pr.effect]?.color || "#888"}"></i>${esc(pr.name)}<button class="x" data-delpreset="${pr.id}" title="Delete preset">✕</button></span>`).join("")
      : `<span class="faint">Select an effect on the timeline and press “Save as preset” to keep its look here.</span>`}</div>
    ${autos}`;
  const au = $<HTMLDetailsElement>(".sh-autos", lib());
  if (au) au.ontoggle = () => { localStorage.setItem("lc-side-auto", au.open ? "1" : "0"); drawLib(); };
  const al = $<HTMLDetailsElement>(".au-lights", lib());
  if (al) al.ontoggle = () => { localStorage.setItem("lc-side-auto-lights", al.open ? "1" : "0"); drawLib(); };
  syncLib();
  drawLib();
}
/** Animate the pictures in the library and in the right-hand panel. */
export function drawLib() { previews.draw($("#view-shows"), true); }

/** The highlighted card (the selected clips' effect, else the one a double-click adds) and the hint above the cards. */
export function syncLib() {
  const list = selectedClips().filter(isEffect), fxs = new Set(list.map(c => c.effect));
  const current = list.length ? (fxs.size === 1 ? [...fxs][0] : "") : S.brush;
  lib().querySelectorAll<HTMLElement>(".fx-card").forEach(b => b.classList.toggle("active", b.dataset.fx === current));
  const name = S.brushTpl && S.brushTpl.effect === S.brush && S.brushId == null && S.brushTpl.params ? "this preset" : S.effectById[S.brush]?.name || "it";
  $("#sh-lib-hint").textContent = list.length ? `Click one to change the selected effect${list.length > 1 ? "s" : ""}`
    : S.tool === "add" ? `Click a track to drop ${name}` : `Double-click a track to drop ${name}`;
}

function pick(id: string) {
  const list = selectedClips().filter(isEffect);
  if (list.length && S.effectById[id]) {   // change the selected clips' effect, keeping colours that still apply
    pushUndo(serialize());
    for (const c of list) {
      const keep = (c.params || {}) as Record<string, any>;
      c.effect = id;
      c.params = {};
      for (const par of S.effectById[id].params) if (keep[par.key] != null) c.params[par.key] = keep[par.key];
      if (!c.params.color && keep.colors?.[0] && S.effectById[id].params.some(x => x.key === "color")) c.params.color = keep.colors[0];
    }
    changed(true);
  } else {
    S.brush = id; S.brushId = null; S.brushTpl = null;
    syncLib();
    renderSide();
  }
}

/** Hooks this part up to the page; called once at startup, in order. */
export function initLibrary() {
  previews.setPaused(() => !!S.drag);   // no picture redraws while dragging on the timeline
  lib().addEventListener("click", async ev => {
    const el = ev.target as HTMLElement;
    const del = el.closest<HTMLElement>("[data-delpreset]");
    if (del) {
      ev.stopPropagation();
      const pr = S.presets.find(x => x.id === del.dataset.delpreset);
      if (!pr || !confirm(`Delete the preset “${pr.name}”?`)) return;
      await api("DELETE", `/api/presets/${pr.id}`);
      S.presets = S.presets.filter(x => x.id !== pr.id);
      renderLib();
      return;
    }
    const chip = el.closest<HTMLElement>("[data-preset]");
    if (chip) {
      const pr = S.presets.find(x => x.id === chip.dataset.preset);
      if (!pr) return;
      const look: Look = { effect: pr.effect, params: pr.params || {}, blend: pr.blend, level: pr.level, curve: pr.curve };
      if (S.sel.size) { applyLook(selectedClips(), look); toast(`“${pr.name}” applied`); return; }
      S.brush = pr.effect; S.brushId = null;
      S.brushTpl = { ...look, params: structuredClone(pr.params || {}), dur: pr.dur || ShowsUI.get("clipLen") || 2, fadeIn: pr.fadeIn || 0, fadeOut: pr.fadeOut || 0 };
      syncLib();
      toast(`Double-click a track to place “${pr.name}”`);
      return;
    }
    const lane = el.closest<HTMLElement>("[data-sidelane]");
    if (lane && S.show) { toggleLane(lane.dataset.sidelane || ""); return; }
    const fx = el.closest<HTMLElement>("[data-fx]");
    if (fx && !S.show) return toast("Make a show first: press New show", true);
    if (fx) pick(fx.dataset.fx || "");
  });
}
