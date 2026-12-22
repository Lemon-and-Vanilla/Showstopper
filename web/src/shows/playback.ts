/* Playing, seeking, the smooth playhead, volume, keyboard shortcuts. */
import { LayoutPreview } from "../layout";
import { $, api, toast } from "../app";
import { S, laneNow } from "./state";
import { duration, isTyping, redo, undo } from "./core";
import { keepPlayheadVisible, sectionAt, sectionSpans, updatePlayhead } from "./timeline";
import { frameWait, paced, renderFrame, showFrame } from "./preview";
import { addMarker, barStep, copyLook, copySelected, deleteSelected, duplicateSelected, nudgeBars, nudgeSelected, paste, pasteLook, select, selectMany, splitSelected } from "./editing";

/** The play button shows pause while the show plays. */
export function setPlayButton(playing: boolean) {
  const b = $("#sh-play");
  b.innerHTML = `<svg class="ic"><use href="#i-${playing ? "pause" : "play"}"/></svg>`;
  b.classList.toggle("on", playing);
  b.setAttribute("aria-label", playing ? "Pause" : "Play");
  liveCaption();
}
/** "Playing on the real lights" over the preview while the show plays with Real lights on. */
export function liveCaption() {   // (with no real light matched to the house a show reaches no real light: don't say it does)
  $("#sh-cap").classList.toggle("hidden", !(S.playing && $<HTMLInputElement>("#sh-output").checked && LayoutPreview.fixtures().some(f => f.deviceId)));
}

// ---- Repeat part: while it is on, the song part the playhead is in plays over and over (the part follows the playhead
// when you jump elsewhere). A show without song parts repeats as a whole, on the server and in the music.
/** Each set's session keeps its own Repeat (the front keeps the old key). */
export const loopKey = (session: string) => session === "front" ? "lc-show-repeat" : `lc-show-repeat:${session}`;
/** Where Repeat was kept until 2026-12-18, when "off" was the default (a show played once and its lights went dark). */
const oldLoopKey = (session: string) => session === "front" ? "lc-show-loop" : `lc-show-loop:${session}`;
export type RepeatMode = "off" | "part" | "show";
export const repeatMode = () => $<HTMLSelectElement>("#sh-repeat").value as RepeatMode;
/** Repeat part is picked (the song part the playhead is in plays over and over). */
export function repeatOn() { return repeatMode() === "part"; }
/** The show loops at all: a part, or the whole show. */
export const loopOn = () => repeatMode() !== "off";
/** This set's saved Repeat. Not picked here yet: Repeat show (the show keeps playing on the lights until Stop). A
 *  part or show repeat picked before keeps; "off" from before, when it was the default, becomes Repeat show. */
export function savedRepeat(session: string): RepeatMode {
  const v = localStorage.getItem(loopKey(session));
  if (v === "part" || v === "show" || v === "off") return v;
  const old = localStorage.getItem(oldLoopKey(session));
  return old === "part" || old === "1" ? "part" : "show";
}

// ---- this device's sync (Music sync panel, "This device"): the lights run this much ahead of the music played here
// (seconds; + = lights earlier), to make up for the lights' own delay and this device's sound output (Bluetooth adds a
// lot). Each device keeps its own. Only while the music plays here and can be heard.
export const DEVICE_SYNC_KEY = "lc-device-sync";
export function deviceSync() { return Math.max(-0.3, Math.min(0.8, (+(localStorage.getItem(DEVICE_SYNC_KEY) || 0) || 0) / 1000)); }
const heardHere = () => !!S.audio && !S.muted && S.volume > 0;
/** The lights' (engine's) song time for a song time of the music here. */
export function lightsTime(t: number) { return Math.max(0, t + (heardHere() ? deviceSync() : 0)); }

/** Keeps the server's clock (the real lights) on a clock here, calmly. Each reading of the server's clock is off by
 *  some network jitter, and correcting on every reading over 40 ms made the lights jump every half second (and a
 *  light held back to match slower ones missed its frames after each jump). Now: the median of the last readings,
 *  a correction only when that is more than 35 ms off and none in the last second, aimed half a round trip ahead
 *  (when the server gets it). */
export function clockKeeper() {
  let errs: number[] = [], lastFix = 0;
  return {
    /** want: where the server's clock should be now; now: where it is (estimated); rtt: round trip (s). */
    check(want: number, now: number, rtt: number, seek: (t: number) => void, wrap = 0) {
      let e = want - now;
      if (wrap) e = ((e % wrap) + wrap * 1.5) % wrap - wrap / 2;    // a looping test: the short way round
      errs.push(e);
      if (errs.length > 15) errs.shift();
      const t = performance.now();
      if (errs.length < 8 || t - lastFix < 1000) return;
      const med = errs.slice().sort((a, b) => a - b)[errs.length >> 1];
      if (Math.abs(med) <= 0.035) return;
      lastFix = t; errs = [];
      const target = want + rtt / 2;
      seek(wrap ? target % wrap : target);
    },
    reset() { errs = []; lastFix = 0; },
  };
}
/** [ / ]: the playhead to the start of the song part before or after it. A [ just after a part's start goes back
 *  to the part before (as a music player's "previous"), so pressing it again keeps going back. */
export function jumpPart(dir: -1 | 1) {
  const spans = sectionSpans(), at = S.playhead;
  const sp = dir < 0 ? [...spans].reverse().find(s => s.a < at - 0.25) : spans.find(s => s.a > at + 0.01);
  if (sp) seek(sp.a);
  else toast(spans.length ? (dir < 0 ? "No song part before this one" : "No song part after this one") : "This show has no song parts yet");
}
const keeper = clockKeeper();
/** The repeated part for the server, which loops it itself (so it keeps looping while another set is looked at). */
const partForLights = () => S.repeatPart && repeatOn() ? { a: lightsTime(S.repeatPart.a), b: lightsTime(S.repeatPart.b) } : null;
export function pickRepeatPart(t: number) {
  const spans = repeatOn() ? sectionSpans() : [], at = Math.min(t, duration() - 0.01);
  // in a gap between parts (parts can end before the next starts): the next part, else the last one
  const sp = spans.length ? sectionAt(at) || spans.find(s => s.a > at) || spans[spans.length - 1] : null;
  S.repeatPart = sp ? { a: sp.a, b: sp.b, name: sp.name } : null;
}
/** Repeat: true / false (the L key) turn Repeat part on or off. */
export function setRepeat(mode: RepeatMode | boolean) {
  const m: RepeatMode = mode === true ? "part" : mode === false ? "off" : mode;
  $<HTMLSelectElement>("#sh-repeat").value = m;
  localStorage.setItem(loopKey(S.session), m);
  pickRepeatPart(S.playhead);
  if (S.audio) S.audio.loop = m !== "off";
  if (S.playing && S.show) api("POST", "/api/player/play", { show: S.show, t: lightsTime(S.playhead), output: $<HTMLInputElement>("#sh-output").checked, loop: m !== "off", session: laneNow(), part: partForLights() })
    .catch(() => {});   // the server loops (or stops) at the end of the show from now on
  toast(m === "part" && S.repeatPart ? `Repeating “${S.repeatPart.name}”` : m === "off" ? "Repeat off" : "Repeating the whole show");
}

/** Real lights switched on or off while the show plays: the lights pick it up (or are handed back) at once, from where
 *  the playhead is, instead of at the next Play. */
export function realLightsChanged() {
  if (!S.playing || !S.show) return;
  const on = $<HTMLInputElement>("#sh-output").checked;
  api("POST", "/api/player/play", { show: S.show, t: lightsTime(S.playhead), output: on, loop: loopOn(), session: laneNow(), part: partForLights() })
    .then(st => { if (on && st.warnings?.length) toast(st.warnings.join(" · "), true); })
    .catch(e => toast("Could not reach the lights: " + e.message, true));
  toast(on ? "Playing on the real lights" : "Preview only: the real lights are handed back");
}

// ------------------------------------------------------------ playback
let stopping: Promise<any> | null = null;     // the stop being sent: a Play pressed right after waits for it (else the stop could land after the play)
let gen = 0;     // goes up at every seek, play and pause: a frame answer asked for before that is out of date when it arrives
export async function seek(t: number, fromRepeat = false) {
  gen++;
  S.playhead = Math.max(0, Math.min(duration(), t));
  if (!fromRepeat) pickRepeatPart(S.playhead);
  if (S.playing) S.clock = { t: S.playhead, at: performance.now() };   // the smooth playhead jumps here at once
  updatePlayhead();
  if (S.playing) {
    if (S.audio) S.audio.currentTime = S.playhead;
    api("POST", "/api/player/seek", { t: lightsTime(S.playhead), show_id: S.show?.id, session: laneNow(), part: partForLights() }).catch(() => {});
  } else {
    renderFrame();
  }
}

export async function play() {
  if (!S.show) return toast("Make a show first: press New show", true);
  if (S.playing) return;
  const show = S.show, session = laneNow();
  gen++;
  if (S.playhead >= duration() - 0.05) S.playhead = 0;
  try {
    pickRepeatPart(S.playhead);
    if (S.audio) {
      S.audio.currentTime = S.playhead;
      S.audio.loop = loopOn();
      await S.audio.play();
    }
    await stopping?.catch(() => {});
    if (S.show !== show) return;       // (another show was opened meanwhile)
    const st = await api("POST", "/api/player/play",
      { show, t: lightsTime(S.playhead), output: $<HTMLInputElement>("#sh-output").checked, loop: loopOn(), session, part: partForLights() });
    if (S.show !== show) { await api("POST", "/api/player/stop", { keep: true, show_id: show.id, session }); return; }
    if (st.warnings?.length) toast(st.warnings.join(" · "), true);
    S.playing = true;
    setPlayButton(true);
    pollLoop();
  } catch (e) {
    S.audio?.pause();
    toast("Could not start the show: " + e.message, true);
  }
}

export async function pause(toStart = false) {
  gen++;
  if (S.playing) {
    S.playing = false;
    S.audio?.pause();
    try {
      stopping = api("POST", "/api/player/stop", { keep: true, show_id: S.show?.id, session: laneNow() });   // (a show in another set plays on)
      const st = await stopping;
      S.playhead = S.audio ? S.audio.currentTime : st.t;
    } catch { /* ignore */ }
  }
  setPlayButton(false);
  if (toStart) S.playhead = 0;
  S.playhead = Math.min(S.playhead, duration());
  updatePlayhead();
  renderFrame();
}

// ---- smooth playhead: moves every screen frame while playing, timed from the music (or the server's clock when
// there's no music), instead of jumping each time the light preview updates (10 times a second for Govee lights).
export function clockSync(t: number) {
  const now = performance.now();
  if (!S.clock || Math.abs(clockNow(now) - t) > 0.03) S.clock = { t, at: now };   // only re-anchor when we've drifted
}
export function clockNow(now = performance.now()) { return (S.clock ? S.clock.t + (now - S.clock.at) / 1000 : S.playhead); }
export function playheadLoop() {
  S.phRaf = 0;
  if (!S.playing) { S.clock = null; return; }
  if (S.audio && !S.audio.paused) clockSync(S.audio.currentTime);
  S.playhead = Math.max(0, Math.min(duration(), clockNow()));
  const part = S.repeatPart;   // Repeat part: back to the part's start at its end (or if the music wrapped round)
  if (part && repeatOn() && (S.playhead >= part.b - 0.02 || S.playhead < part.a - 0.3)) seek(part.a, true);
  if (S.visible) { if (!S.drag) keepPlayheadVisible(); updatePlayhead(); }   // read the scroll position before any writes: no forced layout each frame
  S.phRaf = requestAnimationFrame(playheadLoop);
}

/** How far the preview is from the playhead (seconds, + = ahead), for the last few hundred frames: read by the
 *  browser tests. engine = where the preview would be if it showed the engine's own clock (as it used to). */
export const previewStats = { lag: [] as number[], engine: [] as number[], music: false };
window.lcPreviewStats = previewStats;
const keep = (list: number[], v: number) => { list.push(v); if (list.length > 300) list.shift(); };

export async function pollLoop() {
  S.clock = null;
  if (!S.phRaf) S.phRaf = requestAnimationFrame(playheadLoop);
  if (S.polling) return;
  S.polling = true;
  let lastWarn = "";
  let rtt = 0.03;                 // round trip to the server in seconds, smoothed
  let sent = 0, shown = 0;        // request numbers: answers arriving out of order are skipped
  let inFlight = 0;
  const MAX_IN_FLIGHT = 4;        // a few requests at once, so a slow connection still gets the lights' frame rate
  S.pacer?.reset();
  keeper.reset();

  const ask = async () => {
    const seq = ++sent, started = performance.now();
    const mine = gen, sess = S.session, sid = S.show?.id;     // (what this answer is for: a seek, another set or another show makes it stale)
    inFlight++;
    try {
      // ask for the frame at the song time the playhead will be at when the answer gets here
      const st = await api("POST", "/api/player/frame", { t: clockNow(started) + rtt, show_id: S.show?.id, session: laneNow() });
      const arrived = performance.now();
      // (not counting the time the server waited for the engine to draw the moment asked for)
      rtt = rtt * 0.8 + Math.max(0.002, (arrived - started) / 1000 - (st.waited || 0)) * 0.2;
      if (!S.playing || seq < shown || mine !== gen || sess !== S.session || sid !== S.show?.id || (st.show_id && st.show_id !== sid)) return;   // stopped, moved, switched meanwhile, or a newer frame is already on screen
      shown = seq;
      if (!st.playing) {   // server reached the end
        S.playing = false;
        S.audio?.pause();
        S.playhead = st.t;
        setPlayButton(false);
        updatePlayhead();
        return;
      }
      let t = st.t + rtt / 2;   // the engine's clock now (it was read half a round trip ago)
      previewStats.music = !!S.audio && !S.audio.paused;
      if (S.audio && !S.audio.paused) {
        // keep the engine's clock (what the real lights and the server's music follow) close to the music here
        keeper.check(lightsTime(S.audio.currentTime), t, rtt, to => { api("POST", "/api/player/seek", { t: to, show_id: S.show?.id, session: laneNow() }).catch(() => {}); });
        t = S.audio.currentTime;
      }
      clockSync(t);                       // the smooth playhead follows this
      const now = clockNow(arrived);
      keep(previewStats.lag, st.frame_t - now);
      keep(previewStats.engine, st.t + rtt / 2 - now);
      if (S.visible && !S.liveMode) showFrame(paced(st.frame));   // the light preview keeps the real lights' own rate (Live paints its own, with its own pacer)
      const w = (st.warnings || []).join(" · ");
      if (w && w !== lastWarn) { toast(w, true); lastWarn = w; }
    } catch { /* server hiccup */ }
    finally { inFlight--; }
  };

  while (S.playing) {
    const started = performance.now();
    if (inFlight < MAX_IN_FLIGHT) ask();   // don't wait for the answer: the next one goes out on time regardless
    await new Promise(r => setTimeout(r, frameWait(started)));
  }
  S.polling = false;
}

// music volume in the editor (remembered on this device); the server's own volume is in Settings
export function applyVolume() {
  // the slider and mute button live in the right-hand panel's show settings, so they may not be on screen
  const vol = $<HTMLInputElement>("#sh-volume"), val = $("#sh-volume-val"), mute = $("#sh-mute");
  if (vol) vol.value = String(S.volume);
  if (val) val.textContent = S.muted ? "muted" : S.volume + "%";
  if (mute) mute.textContent = S.muted || S.volume === 0 ? "Unmute" : "Mute";
  if (S.audio) { S.audio.volume = (S.volume / 100) ** 2; S.audio.muted = S.muted; }   // squared: feels even across the slider
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initPlayback() {
  
  $("#sh-play").onclick = () => (S.playing ? pause() : play());
  $("#sh-stop").onclick = () => pause(true);
  $("#sh-marker").onclick = addMarker;
  $("#sh-undo").onclick = undo;
  $("#sh-redo").onclick = redo;
  // remember "Real lights" and "Repeat part" between visits (saved in this browser)
  $<HTMLSelectElement>("#sh-repeat").value = savedRepeat(S.session);
  for (const [id, key] of [["#sh-output", "lc-show-output"]]) {
    const saved = localStorage.getItem(key);
    const box = $<HTMLInputElement>(id);
    if (saved !== null) box.checked = saved === "1";
    box.addEventListener("change", () => localStorage.setItem(key, box.checked ? "1" : "0"));
  }
  $("#sh-output").addEventListener("change", liveCaption);
  $("#sh-output").addEventListener("change", realLightsChanged);
  $("#sh-repeat").onchange = () => { setRepeat(repeatMode()); $("#sh-repeat").blur(); };   // (a box with focus would swallow Space, L, Delete…)
  setPlayButton(false);
  
  document.addEventListener("keydown", ev => {
    if (S.visible && !S.show && ev.key === " " && ev.target === document.body) { ev.preventDefault(); play(); }   // (says to make a show)
    if (!S.visible || !S.show || isTyping(ev)) return;
    const k = ev.key.toLowerCase(), mod = ev.ctrlKey || ev.metaKey;
    if (k === " ") { ev.preventDefault(); if (!ev.repeat) S.playing ? pause() : play(); }   // held: once, not over and over
    else if (mod && k === "z") { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
    else if (mod && k === "y") { ev.preventDefault(); redo(); }
    else if (mod && ev.shiftKey && k === "c") { ev.preventDefault(); copyLook(); }
    else if (mod && ev.shiftKey && k === "v") { ev.preventDefault(); pasteLook(); }
    else if (mod && k === "c") copySelected();
    else if (mod && k === "x") { ev.preventDefault(); copySelected(true); }
    else if (mod && k === "v") { ev.preventDefault(); paste(); }
    else if (mod && (k === "d" || k === "b")) { ev.preventDefault(); duplicateSelected(); }
    else if (mod && k === "a") { ev.preventDefault(); selectMany(S.show.clips.map(c => c.id)); }
    else if (k === "delete" || k === "backspace") { ev.preventDefault(); deleteSelected(); }
    else if (k === "m" && !mod) addMarker();
    else if (k === "s" && !mod) splitSelected();
    else if (k === "l" && !mod && !ev.altKey) setRepeat(loopOn() ? "off" : "part");
    else if ((k === "[" || k === "]") && !mod) { ev.preventDefault(); jumpPart(k === "[" ? -1 : 1); }
    else if (k === "home") seek(0);
    else if (k === "end") seek(duration());
    else if (k === "escape") select(null);
    else if ((k === "arrowleft" || k === "arrowright") && !mod) {
      // one bar (in the song's own bars); Shift = 1 second, Alt = a tenth of a second (both, without the song's beats)
      ev.preventDefault();
      const dir = k === "arrowleft" ? -1 : 1;
      const bar = !ev.shiftKey && !ev.altKey ? barStep(S.playhead, dir) : null;
      if (S.sel.size) { if (bar != null) nudgeBars(dir); else nudgeSelected((ev.shiftKey ? 1 : 0.1) * dir, 0); }
      else seek(bar ?? S.playhead + (ev.shiftKey ? 1 : 0.1) * dir);
    } else if ((k === "arrowup" || k === "arrowdown") && !mod && S.sel.size) {
      ev.preventDefault();
      nudgeSelected(0, k === "arrowup" ? -1 : 1);
    }
  });
}

