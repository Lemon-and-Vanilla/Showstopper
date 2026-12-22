/* Show night: one box for "play these shows from then until then". The left half says it (shows, start, stop,
   afterwards, a sentence); the right half draws the evening, one line per light. Saving makes (or updates) one show
   list and one timed rule, the same ones the Schedule screen lists and edits. They are told apart from the owner's
   own by a `night` field the server keeps: "show" on the rule, true on the list, "off" on the lights-off rule the
   warning's button makes. */
import "./night.css";
import { $, api, devices, esc, openSettings, scenes, takeOverWarning, toast } from "./app";
import { addCommands } from "./commands";
import { DAYS, fmtMinutes, fmtTime, eveningAt, triggerText } from "./sched";
import type { Automation, Playlist, Sun, Trigger } from "./sched";
import { tonight, isoDay } from "./schedweek";
import { DAY, NOON, hm, toHHMM, planEvening } from "./nightplan";
import type { World } from "./nightplan";
import type { ShowSummary } from "./types";

interface Draft {
  items: string[]; mode: "sunset" | "sunrise" | "time"; offset: number; time: string; stop: string; end: string; days: number[];
}

const RULE_NAME = "Show night", OFF_NAME = "Lights off after the show night";
let autos: Automation[] = [], lists: Playlist[] = [], shows: ShowSummary[] = [], placed: string[] = [];
let sunDays = new Map<string, Sun>(), todaySun: Sun = null;
let draft: Draft, adopted = "", dirty = false, busy = false, offAt = "", ready = false;
let axis = { from: 16 * 60, to: 25 * 60 };

const dlg = document.createElement("dialog");
dlg.className = "sn";
dlg.id = "dlg-night";
dlg.setAttribute("aria-labelledby", "sn-title");
dlg.innerHTML = `<div class="sn-h"><h3 id="sn-title">Show night</h3><button type="button" class="btn small ghost" id="sn-close">Close</button></div>
  <div class="sn-cols">
    <form id="sn-form" class="sn-col" novalidate>
      <div class="sn-sec"><div class="eyebrow">Shows, in this order</div><div id="sn-shows"></div>
        <select id="sn-add" aria-label="Add a show"></select></div>
      <div class="sn-sec">
        <div class="sn-two">
          <label class="fld"><span>Start</span><select id="sn-mode"></select></label>
          <label class="fld"><span>Stop</span><input type="time" id="sn-stop" step="300" required></label>
        </div>
        <div class="sn-two sn-offset"><label class="fld"><span>Minutes</span><input type="number" id="sn-off" min="0" max="240" step="5"></label>
          <label class="fld"><span>Before or after</span><select id="sn-dir"><option value="-1">before sunset</option><option value="1">after sunset</option></select></label></div>
        <label class="fld sn-clock"><span>Start time</span><input type="time" id="sn-time" step="300"></label>
        <div id="sn-noloc" class="faint">Sunset needs your location. <button type="button" class="btn small" id="sn-loc">Set location</button></div>
        <label class="fld"><span>Afterwards</span><select id="sn-end"></select></label>
        <div class="sn-days" id="sn-days" role="group" aria-label="Days">${DAYS.map((d, i) => `<label><input type="checkbox" value="${i}"><span>${d}</span></label>`).join("")}</div>
      </div>
      <div class="sn-sec">
        <div class="sn-say" id="sn-say"></div>
        <div id="sn-notes"></div>
        <p id="sn-err" class="sn-err" role="alert"></p>
        <div class="sn-btns"><button type="button" class="btn" id="sn-try" title="Plays the saved list now, on the real lights">Try it now</button>
          <button type="submit" class="btn primary" id="sn-save">Save show night</button></div>
      </div>
    </form>
    <div class="sn-col">
      <div class="sn-sec"><div class="sn-row"><div class="eyebrow" id="sn-eve">Tonight</div><span class="muted" id="sn-when"></span></div>
        <div class="sn-line sn-main"><span>Shows</span><div class="sn-bar" id="sn-bar"><div class="sn-block" id="sn-block" tabindex="0" role="slider"
          aria-label="Show time. Arrow keys move it, Shift and arrow keys change the stop time"><i id="sn-grip"></i></div></div></div>
        <div class="sn-line sn-axis"><span></span><div id="sn-hours"></div></div>
        <div class="sn-row sn-short"><button type="button" class="btn small" id="sn-shorter">Shorter</button><button type="button" class="btn small" id="sn-longer">Longer</button>
          <span class="faint">Drag the block to move it, or its right edge to change the stop.</span></div></div>
      <div class="sn-sec"><div class="eyebrow">What each light does</div><div id="sn-rows"></div>
        <div class="sn-legend"><span><i class="on"></i>On</span><span><i class="show"></i>Playing the shows</span></div>
        <div id="sn-warn"></div></div>
    </div>
  </div>`;
document.body.appendChild(dlg);

const el = <T extends HTMLElement = HTMLInputElement>(id: string) => $<T>("#sn-" + id, dlg);

// ------------------------------------------------------------ what there is
const nightRule = () => autos.find(a => a.id === adopted) || autos.find(a => a.night === "show" && a.actions.some(x => x.type === "playlist"));
const offRule = () => autos.find(a => a.night === "off");
const listOf = (rule: Automation | undefined) => {
  const id = rule?.actions.find(x => x.type === "playlist")?.playlist_id;
  return lists.find(p => p.id === id) || lists.find(p => p.night);
};
/** The owner's own rules that also play a show list. */
const otherListRules = () => autos.filter(a => a !== nightRule() && a.enabled && a.actions.some(x => x.type === "playlist"));
const showName = (id: string) => shows.find(s => s.id === id)?.name || "(deleted show)";

async function load() {
  const [au, pl, sh, lay] = await Promise.all([api("GET", "/api/automations"), api("GET", "/api/playlists"), api("GET", "/api/shows"), api("GET", "/api/layout")]);
  autos = au.automations || []; lists = pl.playlists || []; shows = sh || [];
  todaySun = au.sun || null;
  sunDays = new Map((au.sun_days || []).map((d: { date: string; sunrise: string | null; sunset: string | null }) =>
    [d.date, d.sunrise && d.sunset ? { sunrise: d.sunrise, sunset: d.sunset } : null]));
  placed = [...new Set<string>((lay.fixtures || []).map((f: { deviceId?: string }) => f.deviceId || ""))].filter(id => devices.some(d => d.id === id));
}

function fromSaved(): Draft {
  const rule = nightRule(), list = listOf(rule), t = rule?.trigger;
  const step = rule?.actions.find(x => x.type === "playlist");
  return {
    // a first show night starts from the shows of a list already made (that list itself is left as it is)
    items: [...(list || lists[0])?.items || []].filter(id => shows.some(s => s.id === id)),
    mode: t?.type || (todaySun ? "sunset" : "time"), offset: t?.offset || 0, time: t?.time && t.type === "time" ? t.time : "18:00",
    stop: step?.until || "22:00", end: list?.end || "stop", days: t?.days || [0, 1, 2, 3, 4, 5, 6],
  };
}

// ------------------------------------------------------------ the evening being drawn
const sunOn = (d: Date) => sunDays.get(isoDay(d)) ?? todaySun;
const trigger = (): Trigger => draft.mode === "time" ? { type: "time", time: draft.time, days: draft.days }
  : { type: draft.mode, offset: draft.offset, days: draft.days };
const evenings = () => Array.from({ length: 7 }, (_, i) => { const d = tonight(); d.setDate(d.getDate() + i); return d; });
/** The next evening the show night runs, and its start and stop in minutes after that day's midnight. */
function span() {
  const day = evenings().find(d => eveningAt(trigger(), sunOn, d, NOON) != null) || tonight();
  const start = eveningAt(trigger(), sunOn, day, NOON);
  if (start == null || !draft.stop) return { day, start, stop: null };
  let stop = hm(draft.stop);
  while (stop <= start) stop += DAY;
  return { day, start, stop };
}
/** Why this can't be saved yet, or "". */
function problem(): string {
  const { start, stop } = span();
  if (!draft.items.length) return shows.length ? "Add at least one show." : "Make a show on the Shows screen first.";
  if (!draft.days.length) return "Pick at least one day.";
  if (draft.mode === "time" && !draft.time) return "Enter a start time.";
  if (draft.mode !== "time" && !todaySun) return "Set your location, or pick a clock time.";
  if (start == null) return "That start time never comes this week.";
  if (stop == null) return "Enter a stop time.";
  // the server stops at the next time the clock shows it: a stop before the start would play until the next day
  if (stop - start > 12 * 60) return "The stop time is before the start.";
  return "";
}

/** The rule's playlist step is the only part of it this box changes; other steps added on Schedule stay. */
function draftRule(listId: string): Automation {
  const rule = nightRule(), step = { type: "playlist", playlist_id: listId, until: draft.stop };
  const actions = [...rule?.actions || []], i = actions.findIndex(x => x.type === "playlist");
  if (i >= 0) actions[i] = step; else actions.push(step);
  return { ...rule, id: rule?.id || "", name: rule?.name || RULE_NAME, enabled: true, night: "show", trigger: trigger(), actions };
}
function draftList(): Playlist {
  const list = listOf(nightRule());
  return { ...list, id: list?.id || "", name: list?.name || RULE_NAME, items: draft.items, loop: true, shuffle: !!list?.shuffle,
    gap: list ? list.gap : 0, intermission: list?.intermission ?? null, end: draft.end, night: true };
}

function world(): World {
  const list = draftList();
  return { ids: devices.map(d => d.id), placed, rooms: new Map(devices.map(d => [d.id, d.room || "Other"])), shows, scenes,
    playlists: [...lists.filter(p => p.id !== list.id), list], sunOn };
}
/** The rules as they would be after Save. */
function rules(): Automation[] {
  const saved = nightRule(), list = draftList();
  return [...autos.filter(a => a !== saved), ...problem() ? [] : [draftRule(list.id)]];
}

// ------------------------------------------------------------ drawing
function renderForm(keepAxis = false) {
  const rise = draft.mode === "sunrise";
  el("mode").innerHTML = `<option value="sunset" ${todaySun ? "" : "disabled"}>At sunset${todaySun ? ` (${fmtTime(todaySun.sunset)})` : ""}</option>
    <option value="offset" ${todaySun ? "" : "disabled"}>Before or after sunset</option><option value="time">At a clock time</option>
    ${rise ? `<option value="sunrise">Around sunrise (set on Schedule)</option>` : ""}`;
  el("add").innerHTML = `<option value="">+ Add a show…</option>` + shows.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  const keep = shows.map(s => `<option value="${esc(s.id)}">Keep “${esc(s.name)}” playing</option>`).join("");
  el("end").innerHTML = `<option value="stop">Go back to how it was</option><option value="warm">Leave the house lights on, warm white</option>
    <option value="off">Turn every light off</option>${keep}`;
  el("shows").innerHTML = draft.items.map((id, i) => `<div class="sn-sh"><span>${i + 1}. ${esc(showName(id))}</span><span class="sn-mv">
      <button type="button" class="btn small" data-up="${i}" aria-label="Move ${esc(showName(id))} up" ${i ? "" : "disabled"}>↑</button>
      <button type="button" class="btn small" data-down="${i}" aria-label="Move ${esc(showName(id))} down" ${i < draft.items.length - 1 ? "" : "disabled"}>↓</button>
      <button type="button" class="btn small" data-rm="${i}">Remove</button></span></div>`).join("") || `<div class="faint">No shows picked.</div>`;
  el("mode").value = draft.mode === "sunset" && draft.offset ? "offset" : draft.mode;
  el("off").value = String(Math.abs(draft.offset));
  el("dir").value = draft.offset > 0 ? "1" : "-1";
  el("time").value = draft.time;
  el("stop").value = draft.stop;
  el("end").value = draft.end;
  el("days").querySelectorAll<HTMLInputElement>("input").forEach(i => (i.checked = draft.days.includes(+i.value)));
  offsetRows();
  render(keepAxis);
}
function offsetRows() {
  const mode = el("mode").value;
  $(".sn-offset", dlg).classList.toggle("hidden", mode !== "offset");
  $(".sn-clock", dlg).classList.toggle("hidden", mode !== "time");
  el("noloc").classList.toggle("hidden", !!todaySun);
}

function sentence(): string {
  const { start, stop } = span(), why = problem();
  if (why || start == null || stop == null) return why;
  const names = draft.items.map(showName), list = draftList();
  const when = draft.days.length === 7 ? "Every day" : "On " + draft.days.map(d => DAYS[d]).join(", ");
  const off = draft.offset ? `${Math.abs(draft.offset)} minutes ${draft.offset < 0 ? "before" : "after"} ${draft.mode}` : `at ${draft.mode}`;
  const from = draft.mode === "time" ? `at ${fmtTime(draft.time)}` : `${off} (${fmtMinutes(start % DAY)} today, it moves with the sun)`;
  const stopT = fmtMinutes(stop % DAY);
  const after = draft.end === "stop" ? "the lights go back to how they were" : draft.end === "off" ? "every light is turned off, inside ones too"
    : draft.end === "warm" ? "the lights on your house stay on, warm white" : `“${showName(draft.end)}” keeps playing until something stops it`;
  return `${when}, ${from}, ${list.shuffle ? "shuffle" : "play"} ${names.join(list.shuffle ? " and " : " then ")} over and over until ${stopT}`
    + `${list.gap ? `, with a ${list.gap} second pause between shows` : ""}. The show playing at ${stopT} finishes first. Then ${after}.`;
}

/** Things worth knowing before saving, each about something this box won't change by itself. */
function renderNotes() {
  const { day, start, stop } = span(), rule = nightRule();
  const out: string[] = [];
  if (rule && !rule.enabled) out.push(`<p>“${esc(rule.name)}” is turned off. Saving turns it on again.</p>`);
  for (const a of otherListRules()) out.push(`<p>Your rule “${esc(a.name)}” also plays a show list (${esc(triggerText(a.trigger))}). It will still run.
    ${rule ? "" : `<button type="button" class="btn small" data-adopt="${esc(a.id)}">Use it as the show night (Save will change it)</button>`}</p>`);
  if (!problem() && start != null && stop != null) {
    for (const a of autos) {
      if (a === rule || !a.enabled || !a.actions.some(x => ["power", "scene", "stop_show", "show", "playlist"].includes(x.type))) continue;
      const at = eveningAt(a.trigger, sunOn, day, NOON);
      if (at != null && at > start && at < stop) out.push(`<p class="sn-bad">“${esc(a.name)}” runs at ${fmtMinutes(at % DAY)} and will stop the shows early.</p>`);
    }
  }
  el("notes").innerHTML = out.join("");
}

const hourLabel = (m: number) => { const h = Math.floor(m / 60) % 24; return `${((h + 11) % 12) + 1}${h % 12 ? "" : h ? " PM" : " AM"}`; };
const pc = (m: number) => `${(((Math.min(axis.to, Math.max(axis.from, m)) - axis.from) / (axis.to - axis.from)) * 100).toFixed(3)}%`;
const box = (from: number, to: number) => `left:${pc(from)};width:calc(${pc(to)} - ${pc(from)})`;

/** The lights a rule leaves on with nothing to turn them off, over the coming week. */
function leftOn() {
  const w = world(), all = rules(), ids = new Set<string>();
  for (const d of evenings()) for (const [id, l] of planEvening(d, all, w).lights) if (l.stays) ids.add(id);
  return w.ids.filter(id => ids.has(id));
}

function render(keepAxis = false) {
  const { day, start, stop } = span(), ok = !problem();
  const plan = planEvening(day, rules(), world());
  if (!keepAxis) {
    const at = [...plan.lights.values()].flatMap(l => l.segs.flatMap(s => [s.from, s.to < NOON + DAY ? s.to : s.from]));
    if (start != null) at.push(start);
    if (ok && stop != null) at.push(stop);
    const lo = at.length ? Math.min(...at) : 17 * 60, hi = at.length ? Math.max(...at) : 23 * 60;
    axis = { from: Math.max(NOON, Math.floor((lo - 45) / 60) * 60), to: Math.min(NOON + DAY, Math.max(24 * 60, Math.ceil((hi + 45) / 60) * 60)) };
  }
  const first = isoDay(day) === isoDay(tonight());
  el("eve").textContent = first ? "Tonight" : day.toLocaleDateString(undefined, { weekday: "long" }) + " evening";
  const block = el("block");
  block.classList.toggle("hidden", !ok);
  if (ok && start != null && stop != null) {
    block.style.cssText = box(start, stop);
    const text = `${fmtMinutes(start % DAY)} to ${fmtMinutes(stop % DAY)}`;
    el("when").textContent = text;
    block.setAttribute("aria-valuetext", text);
  } else el("when").textContent = "";
  const hours = (axis.to - axis.from) / 60, every = hours > 12 ? 2 : 1;
  el("hours").innerHTML = Array.from({ length: hours }, (_, i) => i).filter(i => i % every === 0)
    .map(i => `<span style="left:${pc(axis.from + i * 60)}">${i ? hourLabel(axis.from + i * 60) : fmtMinutes(axis.from % DAY).replace(":00", "")}</span>`).join("");
  el("rows").innerHTML = devices.map(d => {
    const l = plan.lights.get(d.id);
    return `<div class="sn-line" data-light="${esc(d.id)}"><span title="${esc(d.name)}">${esc(d.name)}</span><div class="sn-bar">${(l?.segs || [])
      .map(s => `<i class="${s.kind}" style="${box(s.from, s.to)}" title="${s.kind === "show" ? "Playing the shows" : "On"} from ${fmtMinutes(s.from % DAY)}${
        s.to < NOON + DAY ? " to " + fmtMinutes(s.to % DAY) : " and left on"}"></i>`).join("")}</div></div>`;
  }).join("") || `<p class="muted">No lights yet. Find them on the Lights screen.</p>`;
  renderWarning();
  el("say").textContent = sentence();
  renderNotes();
  el<HTMLButtonElement>("save").disabled = !ready || busy || !!problem();
  const saved = !dirty && !!nightRule() && !!listOf(nightRule());
  el<HTMLButtonElement>("try").disabled = !ready || busy || !saved;
  el("try").title = saved ? "Plays the saved list now, on the real lights" : "Save first, then try it";
}

/** The off time offered: the latest "off" already in the schedule if it is late enough, else an hour after the stop. */
function suggestedOff(stop: number): string {
  const later = autos.filter(a => a.enabled && a.trigger.type === "time" && a.actions.some(x => x.type === "power" && x.on === false))
    .map(a => eveningAt(a.trigger, sunOn, span().day, NOON)).filter((m): m is number => m != null && m >= stop + 15 && m < NOON + DAY);
  return toHHMM(later.length ? Math.max(...later) : Math.ceil((stop + 60) / 30) * 30);
}
function renderWarning() {
  const warn = el("warn"), ids = leftOn(), { start, stop } = span();
  if (!ids.length || start == null) { warn.innerHTML = ""; return; }
  const over = !problem() && stop != null ? stop : start;       // when the shows end, if the box says so yet
  const names = ids.map(id => devices.find(d => d.id === id)?.name || id);
  const time = offAt || suggestedOff(over);
  let at = hm(time);
  while (at <= start) at += DAY;
  const early = !problem() && at < over + 10;
  warn.innerHTML = `<div class="sn-warn"><b>${names.length === 1 ? "1 light is" : `${names.length} lights are`} turned on but never turned off.</b>
    <span>${esc(names.join(", "))} ${names.length === 1 ? "stays" : "stay"} on all night.</span>
    <label class="sn-offat">Turn ${names.length === 1 ? "it" : "them"} off at <input type="time" id="sn-offat" value="${time}"></label>
    ${early ? `<span class="sn-bad">That is before the shows are over. Pick a later time.</span>` : ""}
    <button type="button" class="btn small" id="sn-fix" ${early || busy ? "disabled" : ""}>${offRule() ? "Change" : "Add"} the rule: off at ${fmtTime(time)}</button>
    <span class="faint">Saved straight away as “${esc(offRule()?.name || OFF_NAME)}”, every day. Your other rules stay as they are.</span></div>`;
}

// ------------------------------------------------------------ saving
const changed = () => { dirty = true; el("err").textContent = ""; render(); };
/** Tells the screens behind the box to read the schedule again. */
const announce = () => document.dispatchEvent(new Event("lc-schedule-changed"));

async function save() {
  if (busy || !ready || problem()) return;
  busy = true; el("err").textContent = ""; render();
  try {
    await load();                     // as they are now: another screen may have saved since this box opened
    const list = draftList();
    const savedList = await api(list.id ? "PUT" : "POST", "/api/playlists" + (list.id ? "/" + list.id : ""), list);
    const newList: Playlist = { ...list, id: savedList?.id || list.id };
    lists = [...lists.filter(p => p.id !== newList.id), newList];    // if the rule fails, a second Save reuses it
    const rule = draftRule(newList.id);
    const savedRule = await api(rule.id ? "PUT" : "POST", "/api/automations" + (rule.id ? "/" + rule.id : ""), rule);
    const newRule: Automation = { ...rule, id: savedRule?.id || rule.id };
    autos = [...autos.filter(a => a.id !== newRule.id), newRule];
    adopted = newRule.id;
    dirty = false;
    toast("Show night saved. It is on the Schedule screen.");
    announce();
  } catch (err) { el("err").textContent = err.message; }
  busy = false; render();
}

/** The warning's button: one rule of its own that turns those lights off. */
async function addOffRule() {
  if (busy) return;
  busy = true; render();
  try {
    await load();
    const ids = leftOn(), old = offRule(), time = $<HTMLInputElement>("#sn-offat", dlg).value;
    if (!ids.length || !time) return;
    const before = old?.actions.find(x => x.type === "power" && x.on === false && x.scope === "lights");
    const step = { type: "power", on: false, scope: "lights", ids: [...new Set([...before?.ids || [], ...ids])] };
    const body = { ...old, name: old?.name || OFF_NAME, enabled: true, night: "off", trigger: { type: "time" as const, time, days: [0, 1, 2, 3, 4, 5, 6] },
      actions: [step, ...(old?.actions || []).filter(x => x !== before)] };
    const saved = await api(old ? "PUT" : "POST", "/api/automations" + (old ? "/" + old.id : ""), body);
    autos = [...autos.filter(a => a !== old), { ...body, id: saved?.id || old?.id || "" }];
    offAt = "";
    toast(`Saved: off at ${fmtTime(time)}`);
    announce();
  } catch (err) { el("err").textContent = err.message; }
  finally { busy = false; render(); }
}

async function tryNow() {
  const list = listOf(nightRule());
  if (!list || !confirm(`${await takeOverWarning()}Play “${list.name}” on the real lights now, until ${fmtTime(draft.stop)}?`)) return;
  try {
    await api("POST", `/api/playlists/${list.id}/play`, { until: draft.stop });
    toast(`Playing “${list.name}”`);
    announce();
  } catch (err) { el("err").textContent = err.message; }
}

export async function openShowNight() {
  if (dlg.open) return;
  ready = false; adopted = ""; dirty = false; offAt = ""; busy = false;
  el("err").textContent = "";
  draft = { items: [], mode: "time", offset: 0, time: "18:00", stop: "22:00", end: "stop", days: [0, 1, 2, 3, 4, 5, 6] };
  dlg.showModal();
  try {
    await load();
    ready = true;
    draft = fromSaved();
    dirty = !nightRule();
    renderForm();
  } catch (err) { el("err").textContent = "Could not load the schedule: " + err.message; }
}

// ------------------------------------------------------------ the controls
el<HTMLButtonElement>("close").onclick = () => dlg.close();
el<HTMLFormElement>("form").onsubmit = e => { e.preventDefault(); save(); };
el<HTMLButtonElement>("try").onclick = tryNow;
el<HTMLButtonElement>("loc").onclick = () => { dlg.close(); openSettings("#st-lat"); };
el("add").onchange = () => { if (el("add").value) { draft.items.push(el("add").value); dirty = true; renderForm(); } };
el("shows").onclick = ev => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!b) return;
  const { up, down, rm } = b.dataset, items = draft.items;
  if (rm != null) items.splice(+rm, 1);
  else { const i = +(up ?? down)!, j = up != null ? i - 1 : i + 1; [items[i], items[j]] = [items[j], items[i]]; }
  dirty = true; renderForm();
};
el("mode").onchange = () => {
  const m = el("mode").value;
  draft.mode = m === "offset" ? "sunset" : m as Draft["mode"];
  if (m === "offset") draft.offset ||= 30;
  if (m === "sunset" || m === "time") draft.offset = 0;
  dirty = true; renderForm();
};
const readOffset = () => { draft.offset = Math.min(240, Math.abs(Math.round(+el("off").value || 0))) * +el("dir").value; changed(); };
el("off").oninput = readOffset;
el("dir").onchange = readOffset;
el("time").oninput = () => { draft.time = el("time").value; changed(); };
el("stop").oninput = () => { draft.stop = el("stop").value; changed(); };
el("end").onchange = () => { draft.end = el("end").value; changed(); };
el("days").onchange = () => { draft.days = [...el("days").querySelectorAll<HTMLInputElement>("input:checked")].map(i => +i.value); changed(); };
el("notes").onclick = ev => {
  const id = (ev.target as HTMLElement).closest<HTMLElement>("[data-adopt]")?.dataset.adopt;
  if (!id) return;
  adopted = id; dirty = true;
  draft = fromSaved();
  renderForm();
};
el("warn").onclick = ev => { if ((ev.target as HTMLElement).id === "sn-fix") addOffRule(); };
el("warn").onchange = ev => { offAt = (ev.target as HTMLInputElement).value; renderWarning(); };

/** Puts the block at these minutes: Start and Stop follow. A sunset start stays tied to sunset while it can. */
function setSpan(start: number, stop: number, keepAxis: boolean) {
  const { day, start: was } = span();
  if (start !== was) {
    const sun = draft.mode === "time" ? null : sunOn(day)?.[draft.mode];
    if (sun && Math.abs(start - hm(sun)) <= 240) draft.offset = Math.round((start - hm(sun)) / 5) * 5;
    else { draft.mode = "time"; draft.offset = 0; draft.time = toHHMM(start); }
  }
  draft.stop = toHHMM(stop);
  dirty = true; el("err").textContent = "";
  renderForm(keepAxis);
}
/** Moves or stretches by `d` minutes from (start, stop), staying on the drawn evening. */
function shift(start: number, stop: number, d: number, stretch: boolean, keepAxis = false) {
  d = Math.round(d / 5) * 5;
  if (stretch) setSpan(start, Math.min(start + 12 * 60, NOON + DAY, Math.max(start + 15, stop + d)), keepAxis);
  else { d = Math.max(NOON - start, Math.min(NOON + DAY - stop, d)); if (d) setSpan(start + d, stop + d, keepAxis); }
}
const nudge = (d: number, stretch: boolean) => { const { start, stop } = span(); if (start != null && stop != null && !problem()) shift(start, stop, d, stretch); };
el<HTMLButtonElement>("shorter").onclick = () => nudge(-30, true);
el<HTMLButtonElement>("longer").onclick = () => nudge(30, true);
el("block").onkeydown = ev => {
  const d = ev.key === "ArrowLeft" ? -5 : ev.key === "ArrowRight" ? 5 : 0;
  if (d) { ev.preventDefault(); nudge(d, ev.shiftKey); }
};
el("block").onpointerdown = ev => {
  const { start, stop } = span();
  if (start == null || stop == null) return;
  const block = el("block"), x0 = ev.clientX, stretch = (ev.target as HTMLElement).id === "sn-grip";
  const perPx = (axis.to - axis.from) / el("bar").clientWidth;
  block.setPointerCapture(ev.pointerId);
  block.onpointermove = m => shift(start, stop, (m.clientX - x0) * perPx, stretch, true);
  block.onpointerup = block.onpointercancel = () => { block.onpointermove = null; render(); };
};

// ------------------------------------------------------------ ways in
document.addEventListener("click", ev => { if ((ev.target as HTMLElement).closest?.("[data-night]")) openShowNight(); });
addCommands([{ id: "show-night", group: "Schedule", label: "Plan a show night", keywords: "evening sunset shows list playlist every night", run: openShowNight }]);
