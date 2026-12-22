/* Home: the evening at a glance. A greeting with the date, time and sunset; the owner's house lit the way it is now (or
   live, frame by frame, while a show plays on it) with what is playing; "Tonight", built from the real automations,
   playlists, lights check and today's sun times; quick looks (the saved scenes); a few tiles (lights on, lights check,
   last edited show); and the lights that are not on the house, with switches. Clicking something under Tonight shows
   it in the right-hand panel with its real on/off switch; with nothing picked the panel is a quiet summary of the day.
   Everything comes from the server; where there is nothing yet, Home says so and offers the screen that sets it up.
   Above it all, until all four are done or it is hidden, the getting-started card: the four steps from no lights to a
   scheduled show, ticked off from that same data. */
import { plural } from "./text";
import { $, api, applyScene, cards, controlMany, devices, esc, findLights, openSettings, pct, rgbCss, scenes, takeOverWarning, toast } from "./app";
import type { ShowSummary } from "./types";
import { addCommands, addCommandSource } from "./commands";
import { appInspector } from "./inspector";
import { LayoutPreview } from "./layout";
import { followLive, lightRgb, lightsFrame, lit, sceneBar, withLight } from "./lightcolor";
import { deadText, gone } from "./app";
import { select as selectLight } from "./lights";
import {
  PRECHECK_MIN, actionBrief, actionHtml, actionText, eveningAt, fmtDur, fmtMinutes, fmtTime, fmtWhen, untilText, isToday, triggerText,
} from "./sched";
import type { Automation, Health, Playlist, Running, Sun } from "./sched";

/** GET /api/player: what the show engine is doing. `output` false = a preview in the show editor, not on the lights. */
interface Player { playing: boolean; t: number; output: boolean; show_id: string | null; playlist: Running | null; others?: Player[] }
/** Something under Tonight, as drawn and as picked. */
interface Ev {
  key: string; kind: "auto" | "playlist" | "check" | "sun"; id: string; at: number; title: string; sub: string;
  done?: boolean; cur?: boolean; off?: boolean;
}

const I = appInspector;
const visible = () => !$("#view-home").classList.contains("hidden");
const go = (screen: string) => window.showView?.(screen);
const sw = (on: boolean, attrs: string) => `<label class="switch"><input type="checkbox" ${attrs} ${on ? "checked" : ""}><span></span></label>`;

let autos: Automation[] = [], playlists: Playlist[] = [], shows: ShowSummary[] = [];
let sun: Sun = null, hasLocation = false, health: Health | null = null, running: Running | null = null;
let player: Player | null = null, playerAt = 0, loaded = false;
let picked: { kind: Ev["kind"]; id: string } | null = null;
let events: Ev[] = [];

// ------------------------------------------------------------ loading
async function load() {
  try {
    const [au, pl, hl, sh] = await Promise.all([api("GET", "/api/automations"), api("GET", "/api/playlists"),
      api("GET", "/api/health"), api("GET", "/api/shows")]);
    autos = au.automations || []; sun = au.sun || null; hasLocation = !!au.location;
    playlists = pl.playlists || []; running = pl.running || null;
    health = hl.health || null;
    shows = sh || [];
    loaded = true;
  } catch (e) { toast("Could not load Home: " + e.message, true); }
  await pollPlayer();
  renderAll();
}

async function pollPlayer() {
  try {
    player = await api("GET", "/api/player");
    playerAt = performance.now();
    if (player) running = player.playlist;
  } catch { /* keep the last answer */ }
}

/** A show (or a playlist, also between its shows) is playing on the real lights. */
const onHouse = () => !!(player?.playing && player.output) || !!running
  || !!player?.others?.some(o => o.playing && o.output);   // (a show in another set)

// ------------------------------------------------------------ getting started
const START_HIDDEN = "lc-start-hidden";
let startHidden = false, devicesKnown = false, finding = false;
try { startHidden = localStorage.getItem(START_HIDDEN) === "1"; } catch { /* storage blocked */ }

const STEPS: { title: string; about: string; button: string; icon: string; done: () => boolean }[] = [
  { title: "Find your lights", about: "Searches your network for WLED, Govee and Tuya lights.", button: "Find lights",
    icon: `<circle cx="26" cy="28" r="10"/><path d="M33 35l9 9M58 14a18 18 0 0 1 0 28M66 8a28 28 0 0 1 0 40"/>`,
    done: () => devices.length > 0 },
  { title: "Put them on your house", about: "Add a photo, trace each run and match it to a real light.", button: "Open Sets",
    icon: `<path d="M10 48V28L40 10l30 18v20zM18 32h44M32 48V38h16v10"/>`,
    done: () => LayoutPreview.fixtures().some(f => f.deviceId && (f.points?.length || 0) >= 2) },
  { title: "Make a show", about: "Add a song and drop effects on it.", button: "New show",
    icon: `<path d="M12 44V14l30-6v30M12 44a5 4 0 1 1-1 0M42 38a5 4 0 1 1-1 0M52 20h18M52 30h14M52 40h18"/>`,
    done: () => shows.some(s => (s.clips || 0) > 0) },
  { title: "Choose when it plays", about: "Play a show or a show list at a set time or at sunset.", button: "Plan a show night",
    icon: `<circle cx="40" cy="28" r="18"/><path d="M40 16v12l9 6"/>`,
    done: () => autos.some(isPlayback) },
];
const STEP_ACTIONS = [
  async () => {
    if (finding) return;
    finding = true; renderStart();
    try { await findLights(); } finally { finding = false; renderStart(); }
  },
  () => go("house"),
  () => { go("shows"); $("#sh-new").click(); },
  () => {},                  // data-night on the button opens the Show night box (night.ts)
];

let startHtml = "";
function renderStart() {
  const box = $("#hm-start"), done = STEPS.map(s => s.done()), n = done.filter(Boolean).length, cur = done.indexOf(false);
  // not before the data is in: a finished display must not flash "0 of 4"
  const show = !startHidden && loaded && devicesKnown && cur >= 0;
  box.classList.toggle("hidden", !show);
  if (!show) return;
  const html = `<div class="hm-st-h"><h2>Set up your display</h2><button class="btn small" data-st-hide>Hide</button></div>
    <div class="hm-prog" role="progressbar" aria-label="Setup steps done" aria-valuemin="0" aria-valuemax="4" aria-valuenow="${n}"><i style="width:${n * 25}%"></i></div>
    <p class="faint"><b>${n} of 4 done</b> · Next: ${STEPS[cur].about}</p>
    <ol class="hm-st-steps">${STEPS.map((s, i) => `<li class="hm-st-step${done[i] ? " done" : ""}${i === cur ? " cur" : ""}">
      <span class="hm-st-n">${done[i] ? `<svg class="ic" role="img" aria-label="Done"><use href="#i-check"/></svg>` : i + 1}</span>
      <svg class="hm-st-pic" viewBox="0 0 80 56" aria-hidden="true">${s.icon}</svg>
      <b>${s.title}</b>
      ${done[i] ? `<span class="hm-st-ok">Done</span>`
        : `<button class="btn small${i === cur ? " primary" : ""}" data-st="${i}"${i === 3 ? " data-night" : ""}${i === 0 && finding ? " disabled" : ""}>${
          i === 0 && finding ? `<span class="spin"></span>Searching…` : s.button}</button>`}</li>`).join("")}</ol>`;
  if (html !== startHtml) box.innerHTML = startHtml = html;     // unchanged: leave it, so keyboard focus stays put
}
$("#hm-start").addEventListener("click", ev => {
  const t = ev.target as HTMLElement;
  if (t.closest("[data-st-hide]")) {
    startHidden = true;
    try { localStorage.setItem(START_HIDDEN, "1"); } catch { /* storage blocked: hidden until reload */ }
    return renderStart();
  }
  const b = t.closest<HTMLElement>("[data-st]");
  if (b) STEP_ACTIONS[+(b.dataset.st || 0)]();
});

// ------------------------------------------------------------ the greeting
function renderHead() {
  const now = new Date(), h = now.getHours();
  $("#hm-hello").textContent = h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 17 ? "Good afternoon" : "Good evening";
  const day = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const time = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  let sunTxt = "";
  if (sun?.sunset) {
    const [sh, sm] = sun.sunset.split(":").map(Number);
    sunTxt = ` · Sunset ${h * 60 + now.getMinutes() >= sh * 60 + sm ? "was " : ""}at ${fmtTime(sun.sunset)}`;
  }
  $("#hm-date").textContent = `${day} · ${time}${sunTxt}`;
}

// ------------------------------------------------------------ the house and what is playing
let house: { update(frame: Record<string, string> | null, fastFrame?: boolean): void } | null = null;
let liveFrame: Record<string, string> | null = null;      // a show playing on the lights
let nowFrame: Record<string, string> | null = null;       // else the lights as the server sees them, bulb by bulb

function buildHouse() {
  const has = LayoutPreview.fixtures().length > 0;
  $("#hm-none").classList.toggle("hidden", has);
  if (has) house = LayoutPreview.build($("#hm-svg"), "hm-glow", "front");
  else { house = null; $("#hm-svg").innerHTML = ""; }
  paintHouse();
}
function paintHouse() {
  const cap = $("#hm-cap");
  cap.classList.toggle("live", !!liveFrame);
  cap.innerHTML = liveFrame ? `<span class="livedot"></span>Live: what the house is doing now` : "What the house is doing now";
  const frame = liveFrame || nowFrame;    // the same picture as Live in the show editor
  house?.update(frame || lightsFrame(), !!frame);
}
const liveLoop = followLive(visible, live => {
  const was = !!liveFrame;
  liveFrame = live.source === "show" ? live.frame : null;
  nowFrame = live.source === "lights" ? live.frame : null;
  paintHouse();
  if (was !== !!liveFrame) pollPlayer().then(renderNow);     // a show started or ended: the card follows at once
});

function nextShow(): { a: Automation; when: string } | null {
  const list = autos.filter(a => a.enabled && a.next_run && a.actions.some(x => x.type === "show" || x.type === "playlist"))
    .sort((a, b) => (a.next_run || "").localeCompare(b.next_run || ""));
  return list[0] ? { a: list[0], when: list[0].next_run || "" } : null;
}

function renderNow() {
  const box = $("#hm-nowb");
  if (onHouse()) {
    const show = shows.find(s => s.id === player?.show_id), pl = running;
    const between = !!pl && (pl.state === "intermission" || pl.state === "starting" || !player?.playing);
    const title = between ? (pl?.state === "starting" ? "Starting…" : "Pause between shows") : show?.name || pl?.show || "A show";
    const where = pl ? `Show ${pl.index || 1} of ${pl.count}${pl.until ? ` · list stops at ${untilText(pl)}`
      : playlists.find(p => p.id === pl.playlist_id)?.loop ? " · list repeats" : ""}` : "";
    box.innerHTML = `<div class="hm-row"><div class="hm-what"><div class="eyebrow">Playing now · ${esc(pl ? pl.name : "Show")}</div>
        <h2 title="${esc(title)}">${esc(title)}</h2></div>
        <div class="btns">${pl ? `<button class="btn" id="hm-next" title="Skips to the next show in the list (or ends the pause between shows)">Next song</button>` : ""}<button class="btn" id="hm-stop" title="${pl ? "Stops the playlist; the lights go back to how they were" : "Stops the show; the lights go back to how they were"}">
          <svg class="ic"><use href="#i-stop"/></svg>Stop show</button></div></div>
      ${between ? "" : `<div class="hm-prog"><i id="hm-prog"></i></div>`}
      <div class="hm-row hm-small"><span class="num" id="hm-time"></span><span>${esc(where)}</span></div>`;
    $("#hm-stop").onclick = stopShow;
    document.getElementById("hm-next")?.addEventListener("click", nextSong);
    tick();
    return;
  }
  const n = [...cards.values()].filter(c => lit(c.state)).length, N = devices.length;
  const nx = nextShow();
  const preview = player?.playing && !player.output ? shows.find(s => s.id === player?.show_id) : null;
  box.innerHTML = `<div class="hm-row"><div class="hm-what"><div class="eyebrow">Right now</div>
      <h2>${!N ? "No lights yet" : n ? `${n} of ${plural(N, "light")} on` : "All lights are off"}</h2></div>
      <div class="btns">${N ? `<button class="btn" data-all="1">All on</button><button class="btn" data-all="0">All off</button>`
        : `<button class="btn" data-go="lights">Find lights</button>`}</div></div>
    <div class="hm-row hm-small">${preview ? `<span>The show editor is previewing “${esc(preview.name)}” (not on the lights)</span>`
      : nx ? `<span>Next show: ${esc(nx.a.name)} · ${esc(fmtWhen(nx.when))}</span><button class="btn small" data-pick="auto:${esc(nx.a.id)}">Details</button>`
      : `<span>No show is scheduled</span><button class="btn small" data-night>Plan a show night</button>`}</div>`;
  box.querySelectorAll<HTMLElement>("[data-all]").forEach(b => b.onclick = () => controlMany(devices.map(d => d.id), { on: b.dataset.all === "1" }));
}

/** Moves the progress bar between the 2-second polls, from the engine's last reported time. */
function tick() {
  const bar = document.getElementById("hm-prog"), txt = document.getElementById("hm-time");
  if (!player || !txt) return;
  const show = shows.find(s => s.id === player?.show_id), dur = show?.duration || 0;
  const t = Math.min(dur || Infinity, player.t + (player.playing ? (performance.now() - playerAt) / 1000 : 0));
  if (bar) bar.style.width = dur ? `${Math.min(100, (t / dur) * 100)}%` : "0";
  txt.textContent = !player.playing ? "" : dur ? `${fmtDur(t)} of ${fmtDur(dur)}` : fmtDur(t);
}

async function nextSong() {
  try { await api("POST", "/api/playlists/next", {}); toast("Skipping to the next show"); }
  catch (e) { toast(e.message, true); }
  setTimeout(async () => { await pollPlayer(); renderNow(); renderTonight(); renderInspector(); }, 600);
}

async function stopShow() {
  try {
    if (running) await api("POST", "/api/playlists/stop", {}); else await api("POST", "/api/player/stop", {});
    toast("Show stopped");
  } catch (e) { toast(e.message, true); }
  await pollPlayer();
  renderNow(); renderTonight(); renderInspector();
}

// ------------------------------------------------------------ Tonight
/** The evening runs from 4 AM to 4 AM, so "Everything off at 12:30 AM" belongs to tonight, and at 1 AM tonight is
 *  still the evening that started yesterday. Times are minutes after the evening's own midnight (so 12:30 AM = 1470). */
function evening() {
  const now = new Date(), base = new Date(now);
  if (now.getHours() < 4) base.setDate(base.getDate() - 1);
  base.setHours(0, 0, 0, 0);
  // clock minutes, like the events (real minutes since midnight are an hour off on the days the clocks change)
  return { base, now: now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60 + (now.getHours() < 4 ? 1440 : 0) };
}
const sunrisePast = () => { const [h, m] = (sun?.sunrise || "0:0").split(":").map(Number), d = new Date(); return d.getHours() * 60 + d.getMinutes() >= h * 60 + m; };
const isPlayback = (a: Automation) => a.actions.some(x => x.type === "show" || x.type === "playlist");
const plName = (id?: string | null) => playlists.find(p => p.id === id)?.name || "(deleted playlist)";
const showName = (id?: string | null) => shows.find(s => s.id === id)?.name || "(deleted show)";
const endText = (e: string | undefined) => e === "off" ? "then all lights off" : e === "warm" ? "then the house lights on, warm white" : e && e !== "stop" ? `then “${showName(e)}” stays on` : "then the lights go back to how they were";

function buildEvents(): Ev[] {
  const { base, now } = evening(), out: Ev[] = [];
  const at = (a: Automation) => eveningAt(a.trigger, () => sun, base, 720);   // tomorrow morning belongs to tonight (the sunrise rule that ends it), like the week
  let sunsetFolded = false;
  for (const a of autos) {
    const m = at(a);
    if (m == null) continue;
    const first = actionBrief(a.actions[0] || { type: "" }, shows, playlists).replace(/<[^>]+>/g, "").trim();
    const more = a.actions.length > 1 ? ` and ${a.actions.length - 1} more` : "";
    const atSunset = a.trigger.type === "sunset" && !+(a.trigger.offset ?? 0);
    sunsetFolded ||= atSunset;
    const pl = a.actions.find(x => x.type === "playlist");
    const cur = !!pl && !!running && running.playlist_id === pl.playlist_id && m <= now;
    out.push({ key: "auto:" + a.id, kind: "auto", id: a.id, at: m, title: (atSunset ? "Sunset: " : "") + a.name,
      sub: (a.enabled ? "" : "Turned off · ") + first + more, done: m < now && !cur, cur, off: !a.enabled });
    // the server asks every light to answer before a scheduled show or playlist
    if (a.enabled && isPlayback(a) && m - PRECHECK_MIN > now)
      out.push({ key: "check:" + a.id, kind: "check", id: a.id, at: m - PRECHECK_MIN, title: "Lights check",
        sub: `Every light is asked to answer before ${a.name}` });
    // a playlist that stops at a set time
    if (pl?.until) {
      const [uh, um] = pl.until.split(":").map(Number);
      let u = uh * 60 + um;
      if (u < m) u += 1440;
      out.push({ key: "end:" + a.id, kind: "auto", id: a.id, at: u, title: `${plName(pl.playlist_id)} stops`,
        sub: a.enabled ? endText(playlists.find(p => p.id === pl.playlist_id)?.end) : "Turned off", done: u < now, off: !a.enabled });
    }
  }
  if (running && !out.some(e => e.cur))
    out.push({ key: "playlist:" + running.playlist_id, kind: "playlist", id: running.playlist_id || "", at: now, title: running.name,
      sub: `Playing now · show ${running.index || 1} of ${running.count}`, cur: true });
  const hm = health ? (new Date(health.time.replace(" ", "T")).getTime() - base.getTime()) / 60000 : NaN;
  if (health && hm >= 240 && hm < 1440 + 240) {         // a check ran this evening
    const devs = health.devices || [], off = devs.filter(d => !d.online && !d.needs_key).length, m = hm;
    out.push({ key: "health", kind: "check", id: "health", at: m, title: "Lights check", done: true,
      sub: health.ok ? `${devs.length - off} of ${plural(devs.length, "light")} answered` : health.problems.join(" · ") });
  }
  if (sun?.sunset && !sunsetFolded) {
    const [sh, sm] = sun.sunset.split(":").map(Number);
    out.push({ key: "sun", kind: "sun", id: "sunset", at: sh * 60 + sm, title: "Sunset",
      sub: hasLocation ? `Sunrise ${sunrisePast() ? "was" : "is"} at ${fmtTime(sun.sunrise)}` : "", done: sh * 60 + sm < now });
  }
  return out.sort((a, b) => a.at - b.at);
}

function renderTonight() {
  events = buildEvents();
  const box = $("#hm-tl"), sel = picked ? `${picked.kind}:${picked.id}` : "";
  const rows = events.map(e => `<button class="ev${e.done ? " done" : ""}${e.cur ? " cur" : ""}${e.off ? " off" : ""}${e.key === sel || (e.kind + ":" + e.id) === sel ? " sel" : ""}"
      data-key="${esc(e.key)}"><time>${fmtMinutes(e.at % 1440)}</time><span class="pt"></span>
      <span class="ev-t"><b>${esc(e.title)}</b><small>${esc(e.sub)}</small></span></button>`).join("");
  const only = events.every(e => e.kind === "sun" || e.key === "health");
  const empty = !loaded ? `<p class="hm-empty"><span class="spin"></span> Loading…</p>`
    : !autos.length ? `<div class="hm-empty"><p>Nothing is scheduled yet. Turn the house on at sunset, play your shows every evening,
        switch everything off at midnight.</p><button class="btn small" data-go="schedule">Set up the schedule</button></div>`
    : only ? `<div class="hm-empty"><p>None of your ${plural(autos.length, "timed action")} runs tonight.</p>
        <button class="btn small" data-go="schedule">Open Schedule</button></div>` : "";
  box.innerHTML = rows + empty;
}
$("#hm-tl").addEventListener("click", ev => {
  const row = (ev.target as HTMLElement).closest<HTMLElement>(".ev[data-key]");
  const e = row && events.find(x => x.key === row.dataset.key);
  if (!e) return;
  pick({ kind: e.kind, id: e.id });
});

function pick(p: typeof picked) {
  picked = p;
  renderTonight();
  renderInspector();
  if (p) I.open();
}

// ------------------------------------------------------------ quick looks
function renderLooks() {
  $("#hm-looks").innerHTML = scenes.length
    ? scenes.map(s => `<button class="chip hm-look" data-scene="${esc(s.id)}" title="Set the lights to “${esc(s.name)}”">
        <span class="d" style="--c:${sceneBar(s)}"></span>${esc(s.name)}</button>`).join("")
    : `<div class="hm-empty"><p>No saved looks yet. Set the lights how you like them on the Lights screen, then save it as a scene.</p>
        <button class="btn small" data-go="lights">Go to Lights</button></div>`;
}
$("#hm-looks").addEventListener("click", ev => {
  const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-scene]");
  const s = b && scenes.find(x => x.id === b.dataset.scene);
  if (s) applyScene(s);
});

// ------------------------------------------------------------ at a glance
/** Lights placed on the House screen are the outside ones; the rest are inside. */
const onTheHouse = () => new Set(LayoutPreview.fixtures().map(f => f.deviceId).filter(Boolean));

/** The show saved last (the server stamps each save). Until one has been saved since the stamp was added: the show the
 *  editor opens in this browser (the one last open there), labelled as that. */
function lastShow(): { show: ShowSummary; edited: boolean } | null {
  const stamped = shows.filter(s => s.updated).sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
  if (stamped) return { show: stamped, edited: true };
  let id: string | null = null;
  try { id = localStorage.getItem("lc-show"); } catch { /* storage blocked */ }
  const opened = shows.find(s => s.id === id);
  return opened ? { show: opened, edited: false } : null;
}
function ago(sec: number) {
  const m = Math.max(0, Math.round((Date.now() / 1000 - sec) / 60));
  if (m < 1) return "just now";
  if (m < 60) return `${plural(m, "minute")} ago`;
  if (m < 24 * 60) return `${plural(Math.round(m / 60), "hour")} ago`;
  return new Date(sec * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function renderMini() {
  const N = devices.length, outside = onTheHouse();
  const litIds = devices.filter(d => { const c = cards.get(d.id); return c && lit(c.state); }).map(d => d.id);
  const dead = devices.filter(d => gone(cards.get(d.id)?.state)).length;
  const out = litIds.filter(id => outside.has(id)).length, inside = litIds.length - out;
  const lightsTile = N ? `<button class="card hm-tile" data-go="lights"><span class="muted">Lights on</span><b class="num">${litIds.length} of ${N}</b>
      <span class="faint">${outside.size ? `${out} on the house, ${inside} inside` : dead ? `${dead} not answering` : "All answering"}</span></button>`
    : `<div class="card hm-tile"><span class="muted">Lights on</span><b>No lights yet</b><button class="btn small" data-go="lights">Find lights</button></div>`;

  let check: string;
  if (!health) check = `<div class="card hm-tile"><span class="muted">Lights check</span><b>Not run yet</b>
      <span class="faint">Runs ${PRECHECK_MIN} min before each scheduled show</span><button class="btn small" data-go="schedule">Open Schedule</button></div>`;
  else if (health.ok) check = `<button class="card hm-tile" data-go="schedule"><span class="muted">Lights check</span><b>All answering</b>
      <span class="faint">${plural((health.devices || []).length, "light")} · ${esc(fmtWhen(health.time))}</span></button>`;
  else check = `<button class="card hm-tile" data-go="schedule"><span class="muted">Lights check</span>
      <b>${plural(health.problems.length, "problem")}</b><span class="faint">${esc(health.problems[0] || "")}</span></button>`;

  const last = lastShow();
  const showTile = last ? `<button class="card hm-tile" data-show="${esc(last.show.id)}" title="Open “${esc(last.show.name)}” in the show editor">
      <span class="muted">${last.edited ? "Last edited show" : "In the show editor"}</span><b class="hm-tile-name">${esc(last.show.name)}</b>
      <span class="faint">${[last.edited && last.show.updated ? ago(last.show.updated) : "", fmtDur(last.show.duration)].filter(Boolean).join(" · ")}</span></button>`
    : `<div class="card hm-tile"><span class="muted">Last edited show</span><b>No shows yet</b><button class="btn small" data-go="shows">Make a show</button></div>`;
  $("#hm-mini").innerHTML = lightsTile + check + showTile;
}
$("#hm-mini").addEventListener("click", ev => {
  const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-show]");
  if (b) document.dispatchEvent(new CustomEvent("lc-open-show", { detail: b.dataset.show }));
});

// ------------------------------------------------------------ the lights inside
const MAX_INSIDE = 6;
const insideLights = () => { const out = onTheHouse(); return devices.filter(d => !out.has(d.id)).sort((a, b) => a.name.localeCompare(b.name)); };

function renderInside() {
  const list = insideLights(), rooms = [...new Set(list.map(d => d.room || "Other"))];
  $("#hm-in-h").textContent = rooms.length === 1 ? rooms[0] : "Inside";
  const box = $("#hm-inside");
  if (!devices.length) {
    box.innerHTML = `<div class="hm-empty"><p>No lights yet. Find your WLED and Govee lights on the Lights screen.</p>
      <button class="btn small" data-go="lights">Go to Lights</button></div>`;
    return;
  }
  if (!list.length) {
    box.innerHTML = `<div class="hm-empty"><p>Every light is placed on the house.</p><button class="btn small" data-go="lights">All lights</button></div>`;
    return;
  }
  box.innerHTML = `<div class="card hm-lights">${list.slice(0, MAX_INSIDE).map(d => `<div class="hm-lrow" data-id="${esc(d.id)}">
      <span class="dot"></span><button class="hm-lname" title="${esc(d.name)}: color, white tone and more on the Lights screen">${esc(d.name)}</button>
      <span class="tag warn hm-dead">Not answering</span>${sw(false, `class="hm-on" aria-label="${esc(d.name)} on or off"`)}</div>`).join("")}
    ${list.length > MAX_INSIDE ? `<button class="hm-lmore" data-go="lights">${list.length - MAX_INSIDE} more on the Lights screen</button>` : ""}</div>`;
  box.querySelectorAll<HTMLElement>(".hm-lrow").forEach(syncRow);
}
function syncRow(row: HTMLElement) {
  const st = cards.get(row.dataset.id || "")?.state;
  if (!st) return;
  const dead = st.online === false, on = lit(st);
  row.classList.toggle("off", !on);
  row.classList.toggle("dead", dead);
  row.style.setProperty("--c", on ? rgbCss(lightRgb(st)) : "var(--line2)");
  row.title = dead ? (st.needs_key ? "Needs its local key: Edit the light on the Lights screen" : st.error ? `Not answering: ${st.error}` : "Not answering") : on ? `On · ${pct(st.brightness)}%` : "Off";
  const tag = row.querySelector(".hm-dead");
  if (tag) tag.textContent = deadText(st);
  $<HTMLInputElement>(".hm-on", row).checked = !!st.on;
}
$("#hm-inside").addEventListener("change", ev => {
  const inp = ev.target as HTMLInputElement, id = inp.closest<HTMLElement>(".hm-lrow")?.dataset.id;
  if (inp.classList.contains("hm-on") && id) cards.get(id)?.send({ on: inp.checked });
});
$("#hm-inside").addEventListener("click", ev => {
  const id = (ev.target as HTMLElement).closest(".hm-lname")?.closest<HTMLElement>(".hm-lrow")?.dataset.id;
  if (id) { go("lights"); selectLight(id); }
});

// ------------------------------------------------------------ the right-hand panel
function sunSection() {
  const s = I.section("Sun times today");
  s.insertAdjacentHTML("beforeend", sun
    ? `<div class="kv"><span>Sunrise</span><span class="num">${fmtTime(sun.sunrise)}</span></div>
       <div class="kv"><span>Sunset</span><span class="num">${fmtTime(sun.sunset)}</span></div>
       <div class="btns"><button class="btn small" data-loc>Change location</button></div>`
    : `<p class="muted">Set your location so the schedule knows when the sun sets.</p><div class="btns"><button class="btn small" data-loc>Set location</button></div>`);
  $("[data-loc]", s).onclick = () => openSettings("#st-lat");
}

function renderInspector() {
  if (!visible()) return;
  I.clear();
  const p = picked;
  if (p?.kind === "auto" && autos.some(a => a.id === p.id)) return inspectAuto(autos.find(a => a.id === p.id)!);
  if (p?.kind === "playlist" && playlists.some(x => x.id === p.id)) return inspectPlaylist(playlists.find(x => x.id === p.id)!);
  if (p?.kind === "check") return inspectCheck(p.id);
  if (p?.kind === "sun") { I.head("Tonight", "Sunset"); sunSection(); return; }
  picked = null;
  inspectDay();
}

/** Nothing picked: a quiet summary of the day. */
function inspectDay() {
  const now = new Date();
  I.head("Today", now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }));
  const n = [...cards.values()].filter(c => lit(c.state)).length;
  const a = I.section("Right now");
  const show = onHouse() ? (running ? running.name : showName(player?.show_id)) : "Nothing playing";
  a.insertAdjacentHTML("beforeend", `<div class="kv"><span>Lights on</span><b>${devices.length ? `${n} of ${devices.length}` : "No lights yet"}</b></div>
    <div class="kv"><span>Show</span><span>${esc(show)}</span></div>`);
  const b = I.section("Schedule");
  const nx = nextShow(), on = autos.filter(x => x.enabled).length;
  b.insertAdjacentHTML("beforeend", autos.length || playlists.length
    ? `<div class="kv"><span>Timed actions</span><span>${autos.length} (${on} turned on)</span></div>
       <div class="kv"><span>Show lists</span><span>${playlists.length}</span></div>
       ${nx ? `<div class="kv"><span>Next show</span><span>${esc(fmtWhen(nx.when))}</span></div>` : ""}
       <div class="btns"><button class="btn small" data-go="schedule">Open Schedule</button></div>`
    : `<p class="muted">Nothing is scheduled yet.</p><div class="btns"><button class="btn small" data-go="schedule">Set up the schedule</button></div>`);
  sunSection();
  if (events.length) I.section().insertAdjacentHTML("beforeend", `<p class="faint">Click something under Tonight to see it here.</p>`);
}

function inspectAuto(a: Automation) {
  const e = events.find(x => x.kind === "auto" && x.id === a.id);
  I.head(e ? `Tonight · ${fmtMinutes(e.at % 1440)}` : "Timed action", a.name);
  const top = I.section();
  top.insertAdjacentHTML("beforeend", `<p class="muted">${esc(triggerText(a.trigger))}: ${a.actions.map(x => esc(actionText(x, shows, playlists).replace(/<[^>]+>/g, "").trim())).join(", then ") || "does nothing yet"}.</p>
    <div class="kv"><b>${a.enabled ? "Turned on" : "Turned off"}</b>${sw(a.enabled, `id="hm-auto-on" aria-label="Turn ${esc(a.name)} on or off"`)}</div>`);
  $<HTMLInputElement>("#hm-auto-on").onchange = async ev => {
    const inp = ev.target as HTMLInputElement;
    try {
      const saved: Automation = await api("PATCH", `/api/automations/${a.id}`, { enabled: inp.checked });
      if (saved?.id) autos = autos.map(x => x.id === saved.id ? saved : x);
      else a.enabled = inp.checked;           // the browser tests answer saves with {}
      toast(`${a.name} is turned ${inp.checked ? "on" : "off"}`);
    } catch (err) { toast(err.message, true); inp.checked = !inp.checked; }
    renderTonight(); renderNow(); renderInspector();
  };
  const w = I.section("When");
  const failed = a.last_result && a.last_result !== "ok";
  w.insertAdjacentHTML("beforeend", `<div class="kv"><span>Runs</span><span>${esc(triggerText(a.trigger))}</span></div>
    <div class="kv"><span>Next</span><span>${a.enabled ? esc(fmtWhen(a.next_run) || (a.trigger.type !== "time" && !hasLocation ? "Needs your location" : "Not scheduled")) : "Turned off"}</span></div>
    ${a.last_run ? `<div class="kv"><span>Last</span><span>${esc(fmtWhen(a.last_run))} ${failed ? `<span class="tag warn" title="${esc(a.last_result)}">Failed</span>` : `<span class="tag ok">OK</span>`}</span></div>` : ""}
    ${failed ? `<p class="faint">${esc(a.last_result)}</p>` : ""}`);
  const h = I.section("What happens");
  h.insertAdjacentHTML("beforeend", `<ol class="hm-steps">${a.actions.map(x => `<li>${actionHtml(x, shows, playlists)}</li>`).join("")}</ol>`);
  for (const x of a.actions.filter(x => x.type === "playlist")) {
    const pl = playlists.find(p => p.id === x.playlist_id);
    if (pl) h.insertAdjacentHTML("beforeend", `<button class="btn small" data-pl="${esc(pl.id)}">The list: ${esc(pl.name)}</button>`);
  }
  h.querySelectorAll<HTMLElement>("[data-pl]").forEach(b => b.onclick = () => pick({ kind: "playlist", id: b.dataset.pl || "" }));
  if (a.trigger.type !== "time") sunSection();
  const f = I.section();
  f.insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn small" id="hm-run" title="Does it now, on the real lights">Run now</button>
    <button class="btn small" id="hm-edit-auto">Change in Schedule</button></div>`);
  $("#hm-run").onclick = async () => {
    const btn = $<HTMLButtonElement>("#hm-run");
    if (btn.disabled) return;
    btn.disabled = true;      // (a double click would run it twice)
    try {
      const warn = await takeOverWarning();
      if (warn && !confirm(`${warn}Run “${a.name}” anyway?`)) return;
      const r = await api("POST", `/api/automations/${a.id}/run`);
      if (r?.id) autos = autos.map(x => x.id === r.id ? r : x);
      toast(!r?.last_result || r.last_result === "ok" ? `Ran “${a.name}”` : r.last_result, !!r?.last_result && r.last_result !== "ok");
    } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
  };
  $("#hm-edit-auto").onclick = () => document.dispatchEvent(new CustomEvent("lc-edit-automation", { detail: a.id }));
}

function inspectPlaylist(p: Playlist) {
  const now = running?.playlist_id === p.id;
  I.head("Show list", p.name);
  const top = I.section();
  top.insertAdjacentHTML("beforeend", `<div class="kv"><b>${now ? "Playing now" : "Not playing"}</b>${sw(now, `id="hm-pl-on" aria-label="Play or stop ${esc(p.name)}"`)}</div>
    <p class="faint">${now && running ? `Show ${running.index || 1} of ${running.count}${running.until ? ` · stops at ${untilText(running)}` : ""}`
      : "Turning it on plays the list on the real lights now."}</p>`);
  $<HTMLInputElement>("#hm-pl-on").onchange = async ev => {
    const on = (ev.target as HTMLInputElement).checked;
    try {
      if (on) await api("POST", `/api/playlists/${p.id}/play`, { until: null }); else await api("POST", "/api/playlists/stop", {});
      toast(on ? `Playing “${p.name}”` : "Playlist stopped");
    } catch (err) { toast(err.message, true); }
    await pollPlayer();
    renderNow(); renderTonight(); renderInspector();
  };
  const s = I.section("Shows, in order");
  s.insertAdjacentHTML("beforeend", p.items.map((id, i) => {
    const sh = shows.find(x => x.id === id);
    return `<div class="kv${now && running?.index === i + 1 ? " hm-curshow" : ""}"><span><span class="faint num">${i + 1}</span> ${esc(sh?.name || "(deleted show)")}</span>
      <span class="faint num">${fmtDur(sh?.duration)}</span></div>`;
  }).join("") || `<p class="muted">No shows in this list.</p>`);
  const o = I.section("How it plays");
  o.insertAdjacentHTML("beforeend", `<div class="kv"><span>Between shows</span><span>${p.gap ? `${p.gap} s${p.intermission ? ` of “${esc(showName(p.intermission))}”` : ", lights as they were"}` : "Straight on"}</span></div>
    <div class="kv"><span>Order</span><span>${p.shuffle ? "Shuffled" : "As listed"}</span></div>
    <div class="kv"><span>At the end</span><span>${p.loop && !p.night ? "Starts again" : esc(endText(p.end).replace(/^then /, ""))}</span></div>`);
  const by = autos.filter(a => a.actions.some(x => x.type === "playlist" && x.playlist_id === p.id));
  const b = I.section("Scheduled by");
  b.insertAdjacentHTML("beforeend", by.length ? by.map(a => `<button class="btn small wide" data-auto="${esc(a.id)}">${esc(a.name)} · ${esc(triggerText(a.trigger))}</button>`).join("")
    : `<p class="muted">No timed action plays this list yet.</p>`);
  b.querySelectorAll<HTMLElement>("[data-auto]").forEach(x => x.onclick = () => pick({ kind: "auto", id: x.dataset.auto || "" }));
  I.section().insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn small" id="hm-edit-pl">Change in Schedule</button></div>`);
  $("#hm-edit-pl").onclick = () => document.dispatchEvent(new CustomEvent("lc-edit-playlist", { detail: p.id }));
}

/** The lights check: today's result, or the one coming before a scheduled show (id = that automation). */
function inspectCheck(id: string) {
  const a = autos.find(x => x.id === id), e = events.find(x => x.key === (id === "health" ? "health" : "check:" + id));
  I.head(e ? `Tonight · ${fmtMinutes(e.at % 1440)}` : "Lights check", "Lights check");
  const s = I.section();
  if (a) s.insertAdjacentHTML("beforeend", `<p class="muted">${PRECHECK_MIN} minutes before “${esc(a.name)}”, the app asks every light to answer,
    and puts anything that doesn't in the alerts on the Schedule screen.</p>`);
  if (health) {
    const devs = health.devices || [];
    const r = I.section(isToday(health.time) ? "Last check" : `Last check · ${fmtWhen(health.time)}`);
    r.insertAdjacentHTML("beforeend", `<div class="kv"><span>Result</span>${health.ok ? `<span class="tag ok">All answering</span>` : `<span class="tag warn">${plural(health.problems.length, "problem")}</span>`}</div>
      <div class="kv"><span>Why</span><span>${esc(health.reason)}</span></div>
      ${health.problems.map(p => `<p class="faint">${esc(p)}</p>`).join("")}
      ${devs.map(d => `<div class="kv"><span><span class="led ${d.online ? "ok" : "warn"}"></span> ${esc(d.name)}</span><span class="faint">${d.online ? "Answered" : d.needs_key ? "Needs its local key" : "No answer"}</span></div>`).join("")}`);
  } else s.insertAdjacentHTML("beforeend", `<p class="muted">No check has run since the app started.</p>`);
  I.section().insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn small" id="hm-check" title="Asks every light to answer (changes nothing)">Check now</button>
    <button class="btn small" data-go="schedule">Open Schedule</button></div>`);
  $("#hm-check").onclick = checkNow;
}

async function checkNow() {
  const b = document.getElementById("hm-check") as HTMLButtonElement | null;
  if (b) { b.disabled = true; b.innerHTML = `<span class="spin"></span>Checking…`; }
  try {
    const r = await api("POST", "/api/health/check", {});
    if (r?.health) health = r.health;
    toast("Lights checked");
  } catch (err) { toast(err.message, true); }
  renderMini(); renderTonight(); renderInspector();
}

// ------------------------------------------------------------ keeping it all in step
function renderAll() {
  if (!visible()) return;
  renderHead(); renderStart(); renderNow(); renderTonight(); renderLooks(); renderMini(); renderInside(); renderInspector();
}

// "Open Schedule", "Find lights"… anywhere on Home (the panel too): open that screen
for (const root of [$("#view-home"), I.el]) root.addEventListener("click", ev => {
  const g = (ev.target as HTMLElement).closest<HTMLElement>("[data-go]");
  if (g && (root !== I.el || visible())) go(g.dataset.go || "home");
  const pk = (ev.target as HTMLElement).closest<HTMLElement>("[data-pick]");
  if (pk) { const [kind, id] = (pk.dataset.pick || "").split(":"); pick({ kind: kind as Ev["kind"], id }); }
});
$("#hm-open-shows").onclick = () => go("shows");

// Lights change all the time (polls, switches, scenes): redraw what shows them once per frame.
let queued = false;
document.addEventListener("lc-light", ev => {
  if (!visible()) return;
  if (nowFrame) nowFrame = withLight(nowFrame, (ev as CustomEvent<string>).detail);   // shows at once; the server confirms
  liveLoop();
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!visible()) return;
    $("#hm-inside").querySelectorAll<HTMLElement>(".hm-lrow").forEach(syncRow);
    paintHouse(); renderMini();
    if (!onHouse()) renderNow();
    if (!picked) renderInspector();
  });
});
document.addEventListener("lc-devices", () => { devicesKnown = true; if (visible()) { renderStart(); renderInside(); renderMini(); renderNow(); renderLooks(); } });
document.addEventListener("lc-scenes", () => { if (visible()) renderLooks(); });
document.addEventListener("lc-schedule-changed", () => { if (visible()) load(); });

let timers: number[] = [];
document.addEventListener("lc-view", ev => {
  timers.forEach(clearInterval);
  timers = [];
  if ((ev as CustomEvent<string>).detail !== "home") return;
  I.show();
  buildHouse();                     // the House screen may have changed the layout
  renderAll();
  load();
  liveLoop();
  timers = [
    window.setInterval(renderHead, 20_000),
    window.setInterval(() => { if (!document.hidden) load(); }, 30_000),
    window.setInterval(async () => { if (document.hidden) return; const was = onHouse(); await pollPlayer(); if (was || onHouse()) { renderNow(); if (was !== onHouse()) renderTonight(); } }, 2_000),
    window.setInterval(tick, 250),
  ];
});

// ------------------------------------------------------------ Home actions for Ctrl+K
const toHome = () => { if (!visible()) go("home"); };
const insideIds = () => insideLights().map(d => d.id);
addCommands([
  { id: "home-stop", group: "Home", label: "Stop the show playing on the house", keywords: "playlist end halt", when: onHouse, run: stopShow },
  { id: "home-next", group: "Home", label: "Next song in the show list", keywords: "skip playlist forward", when: () => !!running, run: nextSong },
  { id: "home-inside-on", group: "Home", label: "Turn the inside lights on", keywords: "indoor room living", when: () => insideIds().length > 0,
    run: () => controlMany(insideIds(), { on: true }) },
  { id: "home-inside-off", group: "Home", label: "Turn the inside lights off", keywords: "indoor room living", when: () => insideIds().length > 0,
    run: () => controlMany(insideIds(), { on: false }) },
  { id: "home-tonight", group: "Home", label: "What happens tonight", keywords: "schedule today evening sunset", run: () => { toHome(); pick(null); } },
  { id: "home-check", group: "Home", label: "Lights check: see the last result", keywords: "health answering", run: () => { toHome(); pick({ kind: "check", id: "health" }); } },
]);
addCommandSource(() => {
  const last = lastShow();
  return last ? [{ id: "home-last-show", group: "Home", label: `Open ${last.edited ? "the last edited show" : "the show editor on"}: ${last.show.name}`,
    keywords: "recent edit", run: () => document.dispatchEvent(new CustomEvent("lc-open-show", { detail: last.show.id })) }] : [];
});
addCommandSource(() => events.filter(e => e.kind === "auto" && !e.key.startsWith("end:")).map(e => ({
  id: "home-ev-" + e.key, group: "Home", label: `Tonight at ${fmtMinutes(e.at % 1440)}: ${e.title}`, keywords: "schedule automation details",
  run: () => { toHome(); pick({ kind: e.kind, id: e.id }); },
})));

