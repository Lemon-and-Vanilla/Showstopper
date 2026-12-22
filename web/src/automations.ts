/* The Schedule screen: what the lights do on their own. On top, the week drawn evening by evening from the real
   automations and playlists (schedweek.ts works it out); under it the rules (automations) with their on/off switches;
   beside them the lights check, the show lists (playlists) and the clock and sun. Clicking a rule, a show list or
   anything on the week shows it in the right-hand panel with its real settings and buttons; changing one opens the
   editor dialog, which keeps every field the server takes. Everything comes from the server: with nothing scheduled
   the week still shows each evening's sunset and "now", and says how to start. */
import { plural } from "./text";
import { $, api, devices, esc, fromHex, openSettings, refreshStates, scenes, takeOverWarning, toHex, toast } from "./app";
import type { ShowSummary } from "./types";
import { addCommands, addCommandSource } from "./commands";
import { appInspector } from "./inspector";
import { DAYS, PRECHECK_MIN, actionHtml, actionText, fmtDur, fmtMinutes, fmtTime, fmtWhen, untilText, isToday, todayAt, triggerText } from "./sched";
import type { Action, Alert, Automation, Health, Playlist, Running, Sun, Trigger } from "./sched";
import { buildWeek, isoDay, weekHtml } from "./schedweek";
import type { Pick, Week } from "./schedweek";

/** A dialog's form: its named fields are reachable by name (form.name.value is the field called "name"). */
type Fields = Record<string, any>;
/** GET /api/automations, besides the list. sun_days: a week of sun times (from a week back), for the week's sunsets. */
interface AutoData {
  automations: Automation[]; location: { lat: number; lon: number } | null; now: string; tz?: string; sun?: Sun;
  sun_days?: { date: string; sunrise: string | null; sunset: string | null }[];
}

const I = appInspector;
let autos: Automation[] = [], shows: ShowSummary[] = [], playlists: Playlist[] = [];
let running: Running | null = null, health: Health | null = null, alerts: Alert[] = [];
let location_: AutoData["location"] = null, sun: Sun = null, sunDays = new Map<string, Sun>(), clock = "";
let editing: Automation | null = null, plEditing: Playlist | null = null, visible = false, loaded = false;
let picked: Pick | null = null, week: Week | null = null;

const sw = (on: boolean, attrs: string) => `<label class="switch"><input type="checkbox" ${attrs} ${on ? "checked" : ""}><span></span></label>`;
const plain = (a: Action) => actionText(a, shows, playlists).replace(/<[^>]+>/g, "").trim();
const showName = (id: string | null | undefined) => shows.find(s => s.id === id)?.name || "(deleted show)";
const endText = (e: string | undefined) => e === "off" ? "then all lights off" : e === "warm" ? "then the house lights on, warm white" : e && e !== "stop" ? `then “${showName(e)}” stays on` : "then stop";
const pickKey = () => picked ? `${picked.kind}:${picked.id}` : "";

// ------------------------------------------------------------ loading
async function load() {
  try {
    const [data, sh, pl, hl]: [AutoData, ShowSummary[], { playlists: Playlist[]; running: Running | null }, { health: Health | null; alerts: Alert[] }] =
      await Promise.all([api("GET", "/api/automations"), api("GET", "/api/shows"), api("GET", "/api/playlists"), api("GET", "/api/health")]);
    shows = sh || [];
    autos = data.automations || [];
    location_ = data.location || null;
    sun = data.sun || null;
    sunDays = new Map((data.sun_days || []).map(d => [d.date, d.sunrise && d.sunset ? { sunrise: d.sunrise, sunset: d.sunset } : null]));
    clock = `Server time ${fmtWhen(data.now)} ${data.tz || ""}`.trim();
    playlists = pl.playlists || []; running = pl.running || null;
    health = hl.health || null; alerts = hl.alerts || [];
    loaded = true;
  } catch (e) { toast("Could not load the schedule: " + e.message, true); }
  render();
}

function render() {
  if (!visible) return;
  renderHeader(); renderWeek(); renderRules(); renderHealth(); renderPlaylists(); renderPanel();
}

function replace(a: Automation) {
  const i = autos.findIndex(x => x.id === a.id);
  if (i >= 0) autos[i] = a; else autos.push(a);
  render();
}

// ------------------------------------------------------------ header and clock
function renderHeader() {
  $("#au-sub").textContent = "What the lights do on their own." + (sun ? ` Sunrise ${fmtTime(sun.sunrise)} · Sunset ${fmtTime(sun.sunset)}` : "");
  $("#au-clock").textContent = clock;
  $("#au-sun").innerHTML = sun
    ? `<div class="kv"><span>Sunrise today</span><span class="num">${fmtTime(sun.sunrise)}</span></div>
       <div class="kv"><span>Sunset today</span><span class="num">${fmtTime(sun.sunset)}</span></div>`
    : `<p class="muted">Set your location in Settings to use sunrise and sunset.</p>`;
}
$("#au-loc-open").onclick = () => openSettings("#st-lat");
window.onLocationSaved = () => load();

// ------------------------------------------------------------ the week
function renderWeek() {
  week = buildWeek(autos, playlists, shows, sunDays, sun);
  const on = autos.filter(a => a.enabled).length;
  const noPlace = !location_ && autos.some(a => a.enabled && (a.trigger.type === "sunset" || a.trigger.type === "sunrise"));
  const empty = !loaded ? `<div class="wk-empty"><span class="spin"></span> Loading…</div>`
    : week.anything ? ""
    : noPlace ? `<div class="wk-empty"><b>Where is your house?</b><span>Sunrise and sunset rules can't run until Showstopper knows your location.</span>
        <div class="btns"><button class="btn small primary" data-new="loc">Set location</button></div></div>`
    : `<div class="wk-empty"><b>${autos.length ? "Nothing runs this week" : "Nothing scheduled yet"}</b>
        <span>${autos.length ? (on ? `Your ${plural(on, "rule")} that ${on === 1 ? "is" : "are"} turned on ${on === 1 ? "doesn't" : "don't"} run on these days.`
          : `All ${plural(autos.length, "rule")} ${autos.length === 1 ? "is" : "are"} turned off.`)
          : "Turn the lights on at sunset, play your shows every evening, switch everything off at midnight."}</span>
        <div class="btns"><button class="btn small primary" data-new="auto"><svg class="ic"><use href="#i-plus"/></svg>Add a timed action</button>
          <button class="btn small" data-new="pl"><svg class="ic"><use href="#i-plus"/></svg>Add a show list</button></div></div>`;
  $("#sc-week").innerHTML = weekHtml(week, pickKey()) + empty;
  $("#sc-week").classList.toggle("empty", !!empty);
}

// ------------------------------------------------------------ rules
/** What kind of rule this is, from its first step: its icon and its tag. */
function kind(a: Automation): { icon: string; tag: string } {
  const x = a.actions[0];
  if (!x) return { icon: "schedule", tag: "Empty" };
  if (x.type === "playlist") return { icon: "list", tag: "Show list" };
  if (x.type === "show") return { icon: "shows", tag: "Show" };
  if (x.type === "stop_show") return { icon: "stop", tag: "Stop" };
  if (x.type === "scene") return { icon: "lights", tag: "Scene" };
  if (x.type === "power" && !x.on) return { icon: "power", tag: "Off" };
  return { icon: a.trigger.type === "time" ? "lights" : "sunset", tag: "Lights on" };
}
/** "Every day at sunset (5:20 PM today)" and how it went last time. */
function whenLine(a: Automation) {
  let s = triggerText(a.trigger);
  if (a.trigger.type !== "time") {
    const m = todayAt(a.trigger, sun);
    s += m != null ? ` (${fmtMinutes(m)} today)` : !location_ ? " · needs your location" : "";
  }
  return s;
}
function statusLine(a: Automation) {
  const failed = a.last_result && a.last_result !== "ok";
  const next = a.enabled ? (a.next_run ? "Next: " + fmtWhen(a.next_run) : a.trigger.type !== "time" && !location_ ? "Needs your location" : "Not scheduled") : "Turned off";
  return `${esc(next)}${a.last_run ? ` · Last: ${esc(fmtWhen(a.last_run))}${failed ? ` <span class="au-err" title="${esc(a.last_result)}">failed</span>` : ""}` : ""}`;
}

function renderRules() {
  const box = $("#au-list"), on = autos.filter(a => a.enabled).length;
  $("#au-count").textContent = autos.length ? `${on} of ${autos.length} turned on` : "";
  if (!autos.length) {
    box.innerHTML = `<div class="sc-empty"><b>No rules yet.</b><span class="muted">A rule does something at a time of day, or at sunrise or sunset:
      turn the porch lights on, play your show list, switch everything off at midnight.</span>
      <button class="btn small" data-new="auto"><svg class="ic"><use href="#i-plus"/></svg>New timed action</button></div>`;
    return;
  }
  const sel = pickKey();
  box.innerHTML = autos.map(a => {
    const k = kind(a);
    return `<div class="arow${a.enabled ? "" : " off"}${sel === "auto:" + a.id ? " sel" : ""}" data-pick="auto:${esc(a.id)}" data-id="${esc(a.id)}" tabindex="0" role="button">
      <span class="ico"><svg class="ic"><use href="#i-${k.icon}"/></svg></span>
      <div class="ar-t"><b>${esc(a.name)}</b><span class="muted">${esc(whenLine(a))}</span><span class="faint">${statusLine(a)}</span></div>
      <span class="tag sc-hide-s">${k.tag}</span>${sw(a.enabled, `class="au-en" aria-label="${esc(a.name)} on or off"`)}</div>`;
  }).join("");
}

async function setEnabled(a: Automation, on: boolean) {
  try {
    const saved: Automation = await api("PATCH", `/api/automations/${a.id}`, { enabled: on });
    if (saved?.id) replace(saved);
    else { a.enabled = on; render(); }                 // the browser tests answer saves with {}
    toast(`${a.name} is turned ${on ? "on" : "off"}`);
  } catch (err) { toast(err.message, true); render(); }
}
async function runNow(a: Automation, btn?: HTMLButtonElement) {
  if (btn) btn.disabled = true;
  try {
    const warn = await takeOverWarning();
    if (warn && !confirm(`${warn}Run “${a.name}” anyway?`)) return;
    const r = await api("POST", `/api/automations/${a.id}/run`);
    if (r?.id) replace(r);
    const bad = !!r?.last_result && r.last_result !== "ok";
    toast(bad ? r.last_result : `Ran “${a.name}”`, bad);
    refreshStates?.();
  } catch (err) { toast(err.message, true); }
  finally { if (btn) btn.disabled = false; }
}
async function removeAuto(a: Automation) {
  if (!confirm(`Delete the rule “${a.name}”?`)) return;
  try {
    await api("DELETE", `/api/automations/${a.id}`);
    autos = autos.filter(x => x.id !== a.id);
    if (picked?.id === a.id) picked = null;
    render();
  } catch (err) { toast(err.message, true); }
}

// ------------------------------------------------------------ lights check and alerts
/** Asks every light to answer now (the same check that runs before scheduled shows). Changes nothing on the lights. */
async function checkNow() {
  const btns = document.querySelectorAll<HTMLButtonElement>("#hl-check, #au-p-check");
  btns.forEach(b => { b.disabled = true; b.innerHTML = `<span class="spin"></span>Checking…`; });
  try {
    const r = await api("POST", "/api/health/check", {});
    if (r?.health) { health = r.health; alerts = r.alerts || alerts; }
    toast("Lights checked");
  } catch (err) { toast(err.message, true); }
  render();
}

function renderHealth() {
  const box = $("#au-health"), devs = health?.devices || [];
  const state = !health ? "unknown" : health.ok ? "ok" : "bad";
  const off = devs.filter(d => !d.online && !d.needs_key).length;
  box.className = "card sc-card au-health " + state;
  box.innerHTML = `
    <div class="sc-card-row"><h2>Lights check</h2><button class="btn small" id="hl-check" title="Asks every light to answer (changes nothing)">Check now</button></div>
    <button class="sc-check" data-pick="check:health">
      <span class="led ${state === "ok" ? "ok" : state === "bad" ? "warn" : ""}"></span>
      <span><b>${state === "ok" ? "All lights answering" : state === "bad" ? esc(health?.problems.join(" · ")) : "Not checked yet"}</b>
        <span class="muted">${health ? `${devs.length - off} of ${plural(devs.length, "light")} answered · ${esc(health.reason)} · ${esc(fmtWhen(health.time))}`
          : `Runs on its own ${PRECHECK_MIN} minutes before each scheduled show and when a show list starts.`}</span></span></button>
    ${devs.length ? `<div class="au-devs">${devs.map(d => `<span class="au-dev ${d.online ? "on" : "off"}" title="${esc(d.needs_key ? "Needs its local key: Edit the light to add it" : d.error || (d.online ? "Answering" : "Not answering"))}">
      <i></i>${esc(d.name)}${d.in_shows ? "" : ` <span class="faint">(not in shows)</span>`}</span>`).join("")}</div>` : ""}
    ${alerts.length ? `<div class="au-alerts"><div class="kv"><b>Recent alerts</b><button class="btn small ghost" id="hl-clear">Clear</button></div>
      ${alerts.slice(0, 6).map(a => `<div class="au-alert ${esc(a.level)}"><span class="faint">${esc(fmtWhen(a.time))}</span> ${esc(a.message)}${a.count > 1 ? ` <span class="faint">×${a.count}</span>` : ""}</div>`).join("")}</div>` : ""}`;
  $("#hl-check").onclick = checkNow;
  document.getElementById("hl-clear")?.addEventListener("click", async () => {
    try { await api("DELETE", "/api/alerts"); alerts = []; render(); } catch (err) { toast(err.message, true); }
  });
}

// ------------------------------------------------------------ show lists (playlists)
/** One time through the list: its shows plus the pauses between them. */
const roundSecs = (p: Playlist) => p.items.reduce((t, id) => t + (shows.find(s => s.id === id)?.duration || 0), 0) + p.gap * Math.max(0, p.items.length - 1);
const betweenText = (p: Playlist) => p.gap ? `${p.gap} s${p.intermission ? ` of “${showName(p.intermission)}”` : ", lights as they were"}` : "Straight into the next show";

async function playList(p: Playlist, until: string | null) {
  try {
    const r = await api("POST", `/api/playlists/${p.id}/play`, { until });
    if (r?.name) running = r;
    toast(`Playing “${p.name}”`);
  } catch (e) { toast(e.message, true); }
  render();
}
async function stopList() {
  try { await api("POST", "/api/playlists/stop", {}); running = null; toast("Show list stopped"); }
  catch (e) { toast(e.message, true); }
  render();
}
async function removeList(p: Playlist) {
  if (!confirm(`Delete the show list “${p.name}”? (The shows stay.)`)) return;
  try {
    await api("DELETE", `/api/playlists/${p.id}`);
    playlists = playlists.filter(x => x.id !== p.id);
    if (picked?.id === p.id) picked = null;
    render();
  } catch (e) { toast(e.message, true); }
}

function renderPlaylists() {
  const run = $("#pl-running");
  run.classList.toggle("hidden", !running);
  if (running) {
    const r = running;
    run.innerHTML = `<span class="pl-live"></span><div style="flex:1;min-width:0"><b>${esc(r.name)}</b> is playing:
      ${r.state === "intermission" ? "pause between shows" : `show ${r.index} of ${r.count}, ${esc(r.show || "")}`}
      ${r.until ? ` · stops at ${untilText(r)}` : ""}</div><button class="btn small" id="pl-next" title="Skips to the next show in the list">Next song</button>
      <button class="btn small" id="pl-stop"><svg class="ic"><use href="#i-stop"/></svg>Stop</button>`;
    $("#pl-stop").onclick = stopList;
    $("#pl-next").onclick = async () => {
      try { await api("POST", "/api/playlists/next", {}); toast("Skipping to the next show"); } catch (e) { toast(e.message, true); }
    };
  }
  const box = $("#pl-list"), sel = pickKey();
  if (!playlists.length) {
    box.innerHTML = `<div class="sc-empty"><span class="muted">No show lists yet. Put your shows in order, choose what plays between them,
      then give it a rule (for example every evening at sunset until 10 PM).</span></div>`;
    return;
  }
  box.innerHTML = playlists.map(p => {
    const now = running?.playlist_id === p.id, secs = roundSecs(p);
    return `<div class="sc-pl${sel === "playlist:" + p.id ? " sel" : ""}" data-id="${esc(p.id)}">
      <button class="sc-pl-h" data-pick="playlist:${esc(p.id)}"><b>${esc(p.name)}</b>
        <span class="faint num">${now ? `<span class="tag ok">Playing</span> ` : ""}${secs ? `${fmtDur(secs)} a round` : plural(p.items.length, "show")}</span></button>
      ${p.items.map((id, i) => `<div class="pli${now && running?.index === i + 1 ? " cur" : ""}"><span class="faint num">${i + 1}</span><span>${esc(showName(id))}</span>
        <span class="faint num">${fmtDur(shows.find(s => s.id === id)?.duration)}</span></div>`).join("")}
      <div class="kv sc-pl-m"><span>Between shows</span><span>${esc(betweenText(p))}</span></div>
      <div class="kv sc-pl-m"><span>At the end</span><span>${p.loop && !p.night ? "Starts again" : esc(endText(p.end).replace(/^then /, ""))}${p.shuffle ? " · shuffled" : ""}</span></div>
      <div class="btns">${now ? `<button class="btn small pl-stop-one"><svg class="ic"><use href="#i-stop"/></svg>Stop</button>`
        : `<button class="btn small pl-play"><svg class="ic"><use href="#i-play"/></svg>Play it now</button>`}
        <button class="btn small pl-edit">Change…</button></div></div>`;
  }).join("");
}
$("#pl-list").addEventListener("click", ev => {
  const t = ev.target as HTMLElement, p = playlists.find(x => x.id === t.closest<HTMLElement>(".sc-pl")?.dataset.id);
  if (!p) return;
  if (t.closest(".pl-play")) playList(p, null);
  else if (t.closest(".pl-stop-one")) stopList();
  else if (t.closest(".pl-edit")) openPlaylist(p);
});

// ------------------------------------------------------------ the right-hand panel
function pick(p: Pick | null) {
  picked = p;
  render();
  if (p) I.open();
}

function sunSection(day?: string) {
  const d = day ? new Date(day + "T12:00") : null, own = day ? sunDays.get(day) ?? null : sun;
  const s = I.section(!d || day === isoDay(new Date()) ? "Sun times today" : `Sun times ${d.toLocaleDateString(undefined, { weekday: "long" })}`);
  s.insertAdjacentHTML("beforeend", own
    ? `<div class="kv"><span>Sunrise</span><span class="num">${fmtTime(own.sunrise)}</span></div>
       <div class="kv"><span>Sunset</span><span class="num">${fmtTime(own.sunset)}</span></div>
       <div class="btns"><button class="btn small" data-loc>Change location</button></div>`
    : `<p class="muted">Set your location so the schedule knows when the sun rises and sets.</p><div class="btns"><button class="btn small" data-loc>Set location</button></div>`);
  $("[data-loc]", s).onclick = () => openSettings("#st-lat");
}

let typedFor = "";   // which panel the "stop at" box was last drawn for
function renderPanel() {
  if (!visible) return;
  // The panel is drawn again every 30 s (and when the running list moves on): a time typed into a show list's "stop
  // at" box, not sent yet, is kept as long as it is the same list's panel
  const key = picked ? `${picked.kind}:${picked.id}` : "", typed = typedFor === key ? document.getElementById("pl-p-until") as HTMLInputElement | null : null;
  const kept = typed?.value || "";
  I.clear();
  typedFor = key;
  const p = picked, a = p?.kind === "auto" && autos.find(x => x.id === p.id), pl = p?.kind === "playlist" && playlists.find(x => x.id === p.id);
  if (a) return panelAuto(a);
  if (pl) { panelList(pl); const box = document.getElementById("pl-p-until") as HTMLInputElement | null; if (box && kept) box.value = kept; return; }
  if (p?.kind === "check") return panelCheck(p.id);
  if (p?.kind === "sun") {
    I.head("Sunset", new Date(p.id + "T12:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }));
    sunSection(p.id);
    I.section().insertAdjacentHTML("beforeend", `<p class="faint">Rules can run at sunset or sunrise, or minutes before or after. They follow the sun as it moves through the year.</p>`);
    return;
  }
  picked = null;
  panelWeek();
}

/** Nothing picked: what is coming up. */
function panelWeek() {
  I.head("Schedule", "This week");
  const s = I.section("Coming up");
  const next = autos.filter(a => a.enabled && a.next_run).sort((x, y) => (x.next_run || "").localeCompare(y.next_run || "")).slice(0, 4);
  s.insertAdjacentHTML("beforeend", next.length
    ? next.map(a => `<button class="btn small wide" data-pick="auto:${esc(a.id)}"><span class="num">${esc(fmtWhen(a.next_run))}</span>&nbsp;· ${esc(a.name)}</button>`).join("")
    : `<p class="muted">${autos.length ? "None of your rules is due to run." : "Nothing is scheduled yet."}</p>`);
  const c = I.section("In this schedule");
  c.insertAdjacentHTML("beforeend", `<div class="kv"><span>Rules</span><span>${autos.length ? `${autos.length} (${autos.filter(a => a.enabled).length} turned on)` : "None yet"}</span></div>
    <div class="kv"><span>Show lists</span><span>${playlists.length || "None yet"}</span></div>
    <div class="btns"><button class="btn small" data-new="auto"><svg class="ic"><use href="#i-plus"/></svg>New timed action</button>
      <button class="btn small" data-new="pl"><svg class="ic"><use href="#i-plus"/></svg>New show list</button></div>`);
  sunSection();
  I.section().insertAdjacentHTML("beforeend", `<p class="faint">Click a rule, a show list or a block on the week to see it here.</p>`);
}

function panelAuto(a: Automation) {
  I.head("Rule", a.name);
  const top = I.section();
  top.insertAdjacentHTML("beforeend", `<p class="muted">${esc(triggerText(a.trigger))}: ${a.actions.map(x => esc(plain(x))).join(", then ") || "does nothing yet"}.</p>
    <div class="kv"><b>${a.enabled ? "Turned on" : "Turned off"}</b>${sw(a.enabled, `id="au-p-on" aria-label="Turn ${esc(a.name)} on or off"`)}</div>`);
  $<HTMLInputElement>("#au-p-on").onchange = ev => setEnabled(a, (ev.target as HTMLInputElement).checked);
  const w = I.section("When");
  const failed = a.last_result && a.last_result !== "ok", days = a.trigger.days;
  w.insertAdjacentHTML("beforeend", `<div class="kv"><span>Runs</span><span>${esc(whenLine(a))}</span></div>
    <div class="sc-days">${DAYS.map((d, i) => `<span class="${!days || days.includes(i) ? "on" : ""}" title="${d}">${d[0]}</span>`).join("")}</div>
    <div class="kv"><span>Next</span><span>${a.enabled ? esc(fmtWhen(a.next_run) || (a.trigger.type !== "time" && !location_ ? "Needs your location" : "Not scheduled")) : "Turned off"}</span></div>
    ${a.last_run ? `<div class="kv"><span>Last</span><span>${esc(fmtWhen(a.last_run))} ${failed ? `<span class="tag warn" title="${esc(a.last_result)}">Failed</span>` : `<span class="tag ok">OK</span>`}</span></div>` : ""}
    ${failed ? `<p class="faint">${esc(a.last_result)}</p>` : ""}`);
  const h = I.section("What happens");
  h.insertAdjacentHTML("beforeend", `<ol class="hm-steps">${a.actions.map(x => `<li>${actionHtml(x, shows, playlists)}</li>`).join("")}</ol>`);
  for (const x of a.actions) {
    if (x.type === "playlist" && playlists.some(p => p.id === x.playlist_id))
      h.insertAdjacentHTML("beforeend", `<button class="btn small wide" data-pick="playlist:${esc(x.playlist_id)}">The list: ${esc(playlists.find(p => p.id === x.playlist_id)?.name)}</button>`);
    if ((x.type === "playlist" || x.type === "show") && a.enabled)
      h.insertAdjacentHTML("beforeend", `<p class="faint">${PRECHECK_MIN} minutes before, the app checks that every light answers.</p>`);
  }
  if (a.trigger.type !== "time") sunSection();
  if (a.night === "show") I.section().insertAdjacentHTML("beforeend", `<button class="btn small wide" data-night>Change in Show night</button>`);
  I.section().insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn small" id="au-p-run" title="Does it now, on the real lights">Run now</button>
    <button class="btn small" id="au-p-edit">Change…</button><button class="btn small danger" id="au-p-del">Delete</button></div>`);
  $("#au-p-run").onclick = ev => runNow(a, ev.currentTarget as HTMLButtonElement);
  $("#au-p-edit").onclick = () => openEditor(a);
  $("#au-p-del").onclick = () => removeAuto(a);
}

function panelList(p: Playlist) {
  const now = running?.playlist_id === p.id;
  I.head("Show list", p.name);
  const top = I.section();
  top.insertAdjacentHTML("beforeend", now && running
    ? `<div class="kv"><b>Playing now</b><button class="btn small" id="pl-p-stop"><svg class="ic"><use href="#i-stop"/></svg>Stop</button></div>
       <p class="faint">Show ${running.index || 1} of ${running.count}${running.until ? ` · stops at ${untilText(running)}` : ""}</p>`
    : `<div class="fld"><span>Play it now on the real lights, and stop at</span>
         <div class="btns"><input type="time" id="pl-p-until" aria-label="Stop at (empty: play the list through)" style="width:auto">
         <button class="btn small primary" id="pl-p-play"><svg class="ic"><use href="#i-play"/></svg>Play now</button></div></div>
       <p class="faint">Leave the stop time empty to play the list once (or on and on, if it repeats).</p>`);
  document.getElementById("pl-p-stop")?.addEventListener("click", stopList);
  document.getElementById("pl-p-play")?.addEventListener("click", () => playList(p, $<HTMLInputElement>("#pl-p-until").value || null));
  const s = I.section("Shows, in order");
  s.insertAdjacentHTML("beforeend", p.items.map((id, i) => `<div class="kv${now && running?.index === i + 1 ? " hm-curshow" : ""}"><span><span class="faint num">${i + 1}</span> ${esc(showName(id))}</span>
      <span class="faint num">${fmtDur(shows.find(x => x.id === id)?.duration)}</span></div>`).join("") || `<p class="muted">No shows in this list.</p>`);
  const secs = roundSecs(p);
  const o = I.section("How it plays");
  o.insertAdjacentHTML("beforeend", `${secs ? `<div class="kv"><span>One round</span><span class="num">${fmtDur(secs)}</span></div>` : ""}
    <div class="kv"><span>Between shows</span><span>${esc(betweenText(p))}</span></div>
    <div class="kv"><span>Order</span><span>${p.shuffle ? "Shuffled" : "As listed"}</span></div>
    <div class="kv"><span>At the end</span><span>${p.loop && !p.night ? "Starts again" : esc(endText(p.end).replace(/^then /, ""))}</span></div>`);
  const by = autos.filter(a => a.actions.some(x => x.type === "playlist" && x.playlist_id === p.id));
  const b = I.section("Played by");
  b.insertAdjacentHTML("beforeend", by.length ? by.map(a => `<button class="btn small wide" data-pick="auto:${esc(a.id)}">${esc(a.name)} · ${esc(triggerText(a.trigger))}</button>`).join("")
    : `<p class="muted">No rule plays this list yet.</p><div class="btns"><button class="btn small" id="pl-p-sched">Give it a rule…</button></div>`);
  document.getElementById("pl-p-sched")?.addEventListener("click", () => openEditor(null, [{ type: "playlist", playlist_id: p.id, until: null }], p.name));
  if (p.night) I.section().insertAdjacentHTML("beforeend", `<button class="btn small wide" data-night>Change in Show night</button>`);
  I.section().insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn small" id="pl-p-edit">Change…</button>
    <button class="btn small danger" id="pl-p-del">Delete</button></div>`);
  $("#pl-p-edit").onclick = () => openPlaylist(p);
  $("#pl-p-del").onclick = () => removeList(p);
}

/** The lights check: the last result, or the one before a rule's show (id = that rule). */
function panelCheck(id: string) {
  const a = autos.find(x => x.id === id);
  I.head("Lights check", a ? `Before ${a.name}` : "Every light answering?");
  const s = I.section();
  s.insertAdjacentHTML("beforeend", `<p class="muted">${a ? `${PRECHECK_MIN} minutes before “${esc(a.name)}”` : `${PRECHECK_MIN} minutes before each scheduled show, and when a show list starts`},
    the app asks every light to answer and adds any that don't to the alerts.</p>`);
  if (health) {
    const devs = health.devices || [];
    const r = I.section(isToday(health.time) ? "Last check" : `Last check · ${fmtWhen(health.time)}`);
    r.insertAdjacentHTML("beforeend", `<div class="kv"><span>Result</span>${health.ok ? `<span class="tag ok">All answering</span>` : `<span class="tag warn">${plural(health.problems.length, "problem")}</span>`}</div>
      <div class="kv"><span>Why it ran</span><span>${esc(health.reason)}</span></div>
      ${health.problems.map(p => `<p class="faint">${esc(p)}</p>`).join("")}
      ${devs.map(d => `<div class="kv"><span><span class="led ${d.online ? "ok" : "warn"}"></span> ${esc(d.name)}</span><span class="faint">${d.online ? "Answered" : esc(d.error || "No answer")}</span></div>`).join("")}`);
  } else s.insertAdjacentHTML("beforeend", `<p class="muted">No check has run since the app started.</p>`);
  I.section().insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn small" id="au-p-check" title="Asks every light to answer (changes nothing)">Check now</button></div>`);
  $("#au-p-check").onclick = checkNow;
}

// ------------------------------------------------------------ clicks and keys anywhere on the screen or its panel
for (const root of [$("#view-automations"), I.el]) {
  root.addEventListener("click", ev => {
    if (root === I.el && !visible) return;
    const t = ev.target as HTMLElement;
    if (t.closest(".switch")) return;                     // a rule's switch turns it on/off without picking it
    const n = t.closest<HTMLElement>("[data-new]");
    if (n) return n.dataset.new === "loc" ? openSettings("#st-lat") : n.dataset.new === "pl" ? openPlaylist(null) : openEditor(null);
    const pk = t.closest<HTMLElement>("[data-pick]");
    if (pk) { const [k, ...id] = (pk.dataset.pick || "").split(":"); pick({ kind: k as Pick["kind"], id: id.join(":") }); }
  });
}
$("#au-list").addEventListener("change", ev => {
  const inp = ev.target as HTMLInputElement, a = autos.find(x => x.id === inp.closest<HTMLElement>(".arow")?.dataset.id);
  if (a && inp.classList.contains("au-en")) setEnabled(a, inp.checked);
});
$("#au-list").addEventListener("keydown", ev => {
  const row = (ev.target as HTMLElement).closest<HTMLElement>(".arow");
  if (row && ev.target === row && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); row.click(); }
});

// ------------------------------------------------------------ the rule editor (dialog)
const form: Fields = $<HTMLFormElement>("#au-form"), dlg = $<HTMLDialogElement>("#dlg-auto");
$("#au-days").innerHTML = DAYS.map((d, i) => `<label class="au-day"><input type="checkbox" value="${i}" checked><span>${d}</span></label>`).join("");
form.ttype.onchange = () => {
  const t = form.ttype.value === "time";
  $(".au-time", form as HTMLFormElement).classList.toggle("hidden", !t);
  $(".au-offset", form as HTMLFormElement).classList.toggle("hidden", t);
  sunHint();
};
/** "At sunset, 15 before" as a time on the clock: today's, under the boxes, following what is typed. */
function sunHint() {
  const type = form.ttype.value, box = $("#au-sunhint");
  const at = type === "time" ? null : sun?.[type as "sunrise" | "sunset"];
  box.classList.toggle("hidden", !at);
  if (!at) return;
  const n = +form.offset.value || 0, off = n < 0 ? n : n * +form.offsetdir.value;
  const [h, m] = at.split(":").map(Number);
  box.textContent = `Today that's ${fmtMinutes((h * 60 + m + off + 1440) % 1440)}. It moves with the sun through the year.`;
}
form.offset.addEventListener("input", sunHint);
form.offsetdir.addEventListener("change", sunHint);

function actionRow(a: Action) {
  const row = document.createElement("div");
  row.className = "au-act";
  row.dataset.type = a.type;
  const rooms = [...new Set(devices.map(d => d.room || "Other"))].sort();
  let body = "";
  if (a.type === "scene") {
    body = scenes.length
      ? `<select class="a-scene">${scenes.map(s => `<option value="${s.id}" ${s.id === a.scene_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>`
      : `<span class="sub">No scenes yet – save one on the Lights screen.</span>`;
  } else if (a.type === "show") {
    body = shows.length
      ? `<select class="a-show">${shows.map(s => `<option value="${s.id}" ${s.id === a.show_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
         <label class="lt-check"><input type="checkbox" class="a-loop" ${a.loop ? "checked" : ""}> Loop until stopped</label>`
      : `<span class="sub">No shows yet – make one on the Shows screen.</span>`;
  } else if (a.type === "playlist") {
    body = playlists.length
      ? `<div class="au-grid"><select class="a-pl">${playlists.map(p => `<option value="${p.id}" ${p.id === a.playlist_id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
         <label class="au-until">Stop at <input type="time" class="a-until" value="${a.until || ""}"></label></div>
         <span class="sub">Leave “Stop at” empty to play the list once (or forever, if it repeats). The song playing at the stop time finishes first.</span>`
      : `<span class="sub">No playlists yet – make one under “Show lists”.</span>`;
  } else if (a.type === "stop_show") {
    body = `<span class="sub">Stops whatever show or playlist is playing and hands the lights back.</span>`;
  } else {
    const scope = a.scope || "all";
    body = `
      <div class="au-grid">
        <select class="a-on" aria-label="Turn on or off"><option value="1" ${a.on !== false ? "selected" : ""}>Turn on</option><option value="0" ${a.on === false ? "selected" : ""}>Turn off</option></select>
        <select class="a-scope" aria-label="Which lights"><option value="all">All lights</option><option value="room" ${scope === "room" ? "selected" : ""}>A room</option>
          <option value="lights" ${scope === "lights" ? "selected" : ""}>Pick lights</option></select>
        <select class="a-room ${scope === "room" ? "" : "hidden"}">${rooms.map(r => `<option ${r === a.room ? "selected" : ""}>${esc(r)}</option>`).join("")}</select>
      </div>
      <div class="a-ids au-picks ${scope === "lights" ? "" : "hidden"}">${devices.map(d =>
        `<label class="lt-check"><input type="checkbox" value="${d.id}" ${(a.ids || []).includes(d.id) ? "checked" : ""}> ${esc(d.name)}</label>`).join("") ||
        `<span class="sub">No lights yet.</span>`}</div>
      <div class="a-onopts ${a.on === false ? "hidden" : ""}">
        <div class="row"><label class="lt-check"><input type="checkbox" class="a-setbri" ${a.brightness ? "checked" : ""}> Brightness</label>
          <input type="range" class="knob a-bri" aria-label="Brightness level" min="1" max="100" value="${a.brightness || 80}"><span class="val a-bri-val">${a.brightness || 80}%</span></div>
        <div class="row"><select class="a-colmode" aria-label="Color">
            <option value="">Keep current color</option><option value="color" ${a.color ? "selected" : ""}>Color</option>
            <option value="kelvin" ${a.kelvin && !a.color ? "selected" : ""}>White</option></select>
          <input type="color" class="a-color ${a.color ? "" : "hidden"}" value="${a.color ? toHex(a.color) : "#ffb347"}">
          <input type="range" class="kelvin a-kelvin ${a.kelvin && !a.color ? "" : "hidden"}" min="2000" max="9000" step="100" value="${a.kelvin || 3000}">
        </div>
      </div>`;
  }
  const titles: Record<string, string> = { power: "Turn lights on / off", scene: "Apply a scene", show: "Play a show", playlist: "Play a show list",
    stop_show: "Stop the show / show list" };
  row.innerHTML = `<div class="au-act-head"><b>${titles[a.type]}</b><span class="spacer"></span>
    <button type="button" class="btn small au-up" title="Move up">↑</button>
    <button type="button" class="btn small danger au-rm" title="Remove">✕</button></div>${body}`;
  $(".au-rm", row).onclick = () => row.remove();
  $(".au-up", row).onclick = () => row.previousElementSibling && row.parentNode?.insertBefore(row, row.previousElementSibling);
  if (a.type === "power") {
    const q = (s: string) => $<HTMLInputElement>(s, row);
    q(".a-scope").onchange = () => {
      q(".a-room").classList.toggle("hidden", q(".a-scope").value !== "room");
      q(".a-ids").classList.toggle("hidden", q(".a-scope").value !== "lights");
    };
    q(".a-on").onchange = () => q(".a-onopts").classList.toggle("hidden", q(".a-on").value === "0");
    q(".a-bri").oninput = () => { q(".a-bri-val").textContent = q(".a-bri").value + "%"; q(".a-setbri").checked = true; };
    q(".a-colmode").onchange = () => {
      q(".a-color").classList.toggle("hidden", q(".a-colmode").value !== "color");
      q(".a-kelvin").classList.toggle("hidden", q(".a-colmode").value !== "kelvin");
    };
  }
  return row;
}

function readAction(row: HTMLElement): Action {
  const q = (s: string) => $<HTMLInputElement>(s, row), type = row.dataset.type || "";
  if (type === "scene") return { type, scene_id: q(".a-scene")?.value };
  if (type === "show") return { type, show_id: q(".a-show")?.value, loop: !!q(".a-loop")?.checked };
  if (type === "stop_show") return { type };
  if (type === "playlist") return { type, playlist_id: q(".a-pl")?.value, until: q(".a-until")?.value || null };
  const a: Action = { type, on: q(".a-on").value === "1", scope: q(".a-scope").value };
  if (a.scope === "room") a.room = q(".a-room").value;
  if (a.scope === "lights") a.ids = [...row.querySelectorAll<HTMLInputElement>(".a-ids input:checked")].map(i => i.value);
  if (a.on) {
    if (q(".a-setbri").checked) a.brightness = +q(".a-bri").value;
    const mode = q(".a-colmode").value;
    if (mode === "color") a.color = fromHex(q(".a-color").value);
    if (mode === "kelvin") a.kelvin = +q(".a-kelvin").value;
  }
  return a;
}

$("#au-add-action").onchange = e => {
  if (!(e.target as HTMLInputElement).value) return;
  $("#au-actions").appendChild(actionRow({ type: (e.target as HTMLInputElement).value }));
  (e.target as HTMLInputElement).value = "";
};

/** Opens the rule editor on a rule, or on a new one (optionally with its first steps and name filled in). */
function openEditor(a: Automation | null, steps?: Action[], name = "") {
  editing = a || null;
  form.reset();
  $("#au-form-err").textContent = "";
  $("#au-dlg-title").textContent = a ? "Change timed action" : "New timed action";
  const t: Trigger = a?.trigger || { type: "sunset", offset: 0, days: [0, 1, 2, 3, 4, 5, 6] };
  form.name.value = a?.name || name;
  form.ttype.value = t.type;
  form.time.value = t.time || "18:00";
  form.offset.value = Math.abs(t.offset || 0);
  form.offsetdir.value = (t.offset || 0) < 0 ? "-1" : "1";
  form.ttype.onchange();
  $("#au-days").querySelectorAll<HTMLInputElement>("input").forEach(i => (i.checked = (t.days || []).includes(+i.value)));
  const box = $("#au-actions");
  box.innerHTML = "";
  (a?.actions || steps || [{ type: "power", on: true, scope: "all" }]).forEach((x: Action) => box.appendChild(actionRow(x)));
  dlg.returnValue = "cancel";
  dlg.showModal();
}
$("#au-new").onclick = () => openEditor(null);

let saving = false;
form.addEventListener("submit", async (e: SubmitEvent) => {
  if ((e.submitter as HTMLButtonElement | null)?.value !== "ok") return;
  e.preventDefault();      // keep the dialog open until the server accepts it
  const body = {
    name: form.name.value.trim(),
    enabled: editing ? (autos.find(a => a.id === editing!.id) ?? editing).enabled : true,    // (switched elsewhere meanwhile: as it is now)
    trigger: {
      type: form.ttype.value, time: form.time.value, offset: (+form.offset.value || 0) < 0 ? +form.offset.value : (+form.offset.value || 0) * +form.offsetdir.value,   // (a typed -15 means before too)
      days: [...$("#au-days").querySelectorAll<HTMLInputElement>("input:checked")].map(i => +i.value),
    },
    actions: [...$("#au-actions").children].map(r => readAction(r as HTMLElement)),
  };
  if (body.actions.some(x => x.scope === "lights" && !x.ids?.length)) { $("#au-form-err").textContent = "Tick at least one light, or choose All lights"; return; }
  if (saving) return;      // (a double click would save a new rule twice: two rules, every action run twice a night)
  saving = true;
  try {
    const saved = editing ? await api("PUT", `/api/automations/${editing.id}`, body) : await api("POST", "/api/automations", body);
    dlg.close("ok");
    if (saved?.id) { replace(saved); picked = { kind: "auto", id: saved.id }; render(); }   // the tests' guard answers {}
    toast(`Saved “${body.name}”`);
  } catch (err) { $("#au-form-err").textContent = err.message; } finally { saving = false; }
});


// ------------------------------------------------------------ the show list editor (dialog)
const plForm: Fields = $<HTMLFormElement>("#pl-form"), plDlg = $<HTMLDialogElement>("#dlg-pl");
function plItemRow(id: string) {
  const row = document.createElement("div");
  row.className = "pl-item"; row.dataset.id = id;
  row.innerHTML = `<span class="pl-grip">≡</span><span style="flex:1">${esc(showName(id))}</span>
    <button type="button" class="btn small" data-up>↑</button><button type="button" class="btn small" data-down>↓</button>
    <button type="button" class="btn small danger" data-rm>✕</button>`;
  $("[data-up]", row).onclick = () => row.previousElementSibling && row.parentNode?.insertBefore(row, row.previousElementSibling);
  $("[data-down]", row).onclick = () => row.nextElementSibling && row.parentNode?.insertBefore(row.nextElementSibling, row);
  $("[data-rm]", row).onclick = () => row.remove();
  return row;
}
function openPlaylist(p: Playlist | null) {
  plEditing = p || null;
  plForm.reset();
  $("#pl-form-err").textContent = "";
  $("#pl-dlg-title").textContent = p ? "Change show list" : "New show list";
  const opts = shows.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("");
  $("#pl-add").innerHTML = `<option value="">+ Add a show…</option>${opts}`;
  plForm.intermission.innerHTML = `<option value="">Nothing (lights go back to normal)</option>${opts}`;
  plForm.end.innerHTML = `<option value="stop">Stop (lights go back to normal)</option><option value="off">Turn all lights off</option><option value="warm">Leave the house lights on, warm white</option>
    <optgroup label="Keep a show playing">${opts}</optgroup>`;
  plForm.name.value = p?.name || "";
  plForm.loop.checked = p ? !!p.loop : true;
  plForm.shuffle.checked = !!p?.shuffle;
  plForm.gap.value = p ? p.gap : 10;
  plForm.intermission.value = p?.intermission || "";
  plForm.end.value = p?.end || "stop";
  const box = $("#pl-items");
  box.innerHTML = "";
  (p?.items || []).forEach(id => box.appendChild(plItemRow(id)));
  plDlg.returnValue = "cancel";
  plDlg.showModal();
}
$("#pl-add").onchange = e => { if ((e.target as HTMLInputElement).value) $("#pl-items").appendChild(plItemRow((e.target as HTMLInputElement).value)); (e.target as HTMLInputElement).value = ""; };
$("#pl-new").onclick = () => openPlaylist(null);
plForm.addEventListener("submit", async (e: SubmitEvent) => {
  if ((e.submitter as HTMLButtonElement | null)?.value !== "ok") return;
  e.preventDefault();
  const body = { name: plForm.name.value.trim(), items: [...$("#pl-items").children].map(r => (r as HTMLElement).dataset.id || ""),
    loop: plForm.loop.checked, shuffle: plForm.shuffle.checked, gap: +plForm.gap.value || 0,
    intermission: plForm.intermission.value || null, end: plForm.end.value || "stop" };
  if (!body.items.length) { $("#pl-form-err").textContent = "Add at least one show"; return; }
  if (saving) return;
  saving = true;
  try {
    const saved = plEditing ? await api("PUT", `/api/playlists/${plEditing.id}`, body) : await api("POST", "/api/playlists", body);
    plDlg.close("ok");
    if (saved?.id) {                                       // the tests' guard answers {}
      const i = playlists.findIndex(x => x.id === saved.id);
      if (i >= 0) playlists[i] = saved; else playlists.push(saved);
      picked = { kind: "playlist", id: saved.id };
    }
    render();
    toast(plEditing ? `Saved “${body.name}”` : `Saved “${body.name}”. Give it a rule to play it on its own.`);
  } catch (err) { $("#pl-form-err").textContent = err.message; } finally { saving = false; }
});

// ------------------------------------------------------------ visibility and polling
let timers: number[] = [];
document.addEventListener("lc-view", ev => {
  timers.forEach(clearInterval);
  timers = [];
  visible = (ev as CustomEvent<string>).detail === "automations";
  if (!visible) return;
  I.show();
  render();
  load();
  timers = [
    window.setInterval(() => { if (!document.hidden && !dlg.open && !plDlg.open) load(); }, 30_000),
    window.setInterval(async () => {   // the running show list moves on every few minutes; keep its banner fresh
      if (document.hidden || !running) return;
      try { running = (await api("GET", "/api/playlists")).running; renderPlaylists(); } catch { /* next time */ }
    }, 5_000),
  ];
});

document.addEventListener("lc-schedule-changed", () => { if (visible) load(); });   // saved from the Show night box

// ------------------------------------------------------------ Schedule actions for Ctrl+K
const toSchedule = () => { if (!visible) window.showView?.("automations"); };
addCommands([
  { id: "sched-new", group: "Schedule", label: "New timed action (rule)", keywords: "automation sunset sunrise time rule timer every night daily evening",
    run: () => { toSchedule(); openEditor(null); } },
  { id: "sched-playlist", group: "Schedule", label: "New show list (playlist)", keywords: "show night playlist queue",
    run: () => { toSchedule(); openPlaylist(null); } },
  { id: "sched-check", group: "Schedule", label: "Check that every light answers now", keywords: "health lights check not working offline dead unreachable help", run: () => { toSchedule(); return checkNow(); } },
  { id: "sched-week", group: "Schedule", label: "This week's schedule", keywords: "evening calendar week automations", run: () => { toSchedule(); pick(null); } },
  { id: "sched-stop", group: "Schedule", label: "Stop the show list that is playing", keywords: "playlist halt end", when: () => !!running, run: stopList },
  { id: "sched-location", group: "Schedule", label: "Change location (sunrise and sunset)", keywords: "sun city latitude", run: () => openSettings("#st-lat") },
]);
addCommandSource(() => autos.flatMap(a => [
  { id: "auto-edit-" + a.id, group: "Schedule", label: `Change timed action: ${a.name}`, keywords: "automation rule edit",
    run: () => { toSchedule(); pick({ kind: "auto", id: a.id }); openEditor(a); } },
  { id: "auto-toggle-" + a.id, group: "Schedule", label: `Turn ${a.enabled ? "off" : "on"}: ${a.name}`, keywords: "automation rule enable disable pause",
    run: () => setEnabled(a, !a.enabled) },
]));
addCommandSource(() => playlists.flatMap(p => [
  { id: "pl-edit-" + p.id, group: "Schedule", label: `Change show list: ${p.name}`, keywords: "playlist edit order",
    run: () => { toSchedule(); pick({ kind: "playlist", id: p.id }); openPlaylist(p); } },
  { id: "pl-play-" + p.id, group: "Schedule", label: `Play show list now: ${p.name}`, keywords: "playlist start",
    when: () => running?.playlist_id !== p.id, run: () => playList(p, null) },
]));
// Home's "Change in Schedule": open this screen on that rule / show list, with its editor
const openFromElsewhere = (k: "auto" | "playlist") => async (ev: Event) => {
  const id = (ev as CustomEvent<string>).detail;
  window.showView?.("automations");
  await load();
  picked = { kind: k, id };
  render();
  if (k === "auto") { const a = autos.find(x => x.id === id); if (a) openEditor(a); }
  else { const p = playlists.find(x => x.id === id); if (p) openPlaylist(p); }
};
document.addEventListener("lc-edit-automation", openFromElsewhere("auto"));
document.addEventListener("lc-edit-playlist", openFromElsewhere("playlist"));

export {};
