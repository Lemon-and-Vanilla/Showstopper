/* House screen: tests on the REAL lights, so the owner can see which lights on the house a traced string is.
   Every test is a tiny show played on the real lights through the same player the Shows screen uses (POST
   /api/player/play with output on), with clips only on the light strings being tested: the rest of their controller
   stays dark while it runs. The player reads the saved layout, so the layout is saved first. Short tests (blink, one
   light, direction, each in turn, along the house) end by themselves; colour tests run until Stop. */
import { api, toast } from "./app";
import { House } from "./layout";
import type { Item } from "./layout";
import { currentView, FRONT, inView } from "./views";

/** blink: the string flashes; marker: one light of it lit (li = which, 0 = its first); wipe: fills from its first light
 *  to its last (its direction); solid: one colour; bulbs: red, green, blue on the bulbs of every light; seq: every string
 *  blinks in turn; colors: every run in the set on screen lit in its own color (the one in the list and on the photo)
 *  until Stop; runs: a tree's runs in colours (red down, green up, white on the ground), to hang it by; chase: one light runs along each controller from its first light to its last. */
export type TestKind = "blink" | "marker" | "wipe" | "solid" | "bulbs" | "runs" | "seq" | "chase" | "colors";
export const TEST_SHOW_ID = "__house-test";

interface Clip { id: string; track: string; start: number; dur: number; effect: string; params: Record<string, unknown> }
export interface TestShow { id: string; name: string; duration: number; brightness: number; clips: Clip[]; showGround?: boolean; views?: string[] }
/** One test: the show to play, whether it repeats until Stop, and for "seq" which string blinks when. */
export interface TestPlan { show: TestShow; loop: boolean; order: { id: string; name: string; at: number }[] }

const BLINK_ON = 0.45, BLINK_EVERY = 0.8, SEQ_EACH = 1.6, CHASE_SPEED = 12;   // seconds; lights per second

/** On-off flashes of plain white on one string, from start for dur seconds. */
function blinkClips(f: Item, start: number, dur: number): Clip[] {
  const out: Clip[] = [];
  for (let t = 0; t + BLINK_ON <= dur + 0.01; t += BLINK_EVERY)
    out.push({ id: `b${f.id}${out.length}`, track: f.id, start: +(start + t).toFixed(2), dur: BLINK_ON, effect: "solid", params: { color: "#ffffff" } });
  return out;
}

/** The strings in the order their lights come on their controllers: controller by controller, first light first. */
export function lightOrder(): Item[] {
  return House.controllers().flatMap(d => House.runsOn(d).filter(House.traced).sort((a, b) => (+a.offset || 0) - (+b.offset || 0)));
}

/** Builds the show for one test. f: the string tested (not used by seq / chase); li: the light for "marker". */
export function testPlan(kind: TestKind, f: Item | null, opts: { li?: number; color?: string } = {}): TestPlan {
  const plan = buildPlan(kind, f, opts);
  // the sets of the lights it tests: a show that names none counts as the front's, so a test on the back porch went
  // to the front's player and stopped the show playing there
  plan.show.views = setsOf(plan.show);
  return plan;
}

/** The sets (views) a test's lights are in, the front first. */
function setsOf(show: TestShow): string[] {
  const tracks = new Set(show.clips.map(c => c.track));
  const sets = new Set(House.layout().fixtures.filter(g => tracks.has(g.id)).map(g => (g as { view?: string }).view || FRONT));
  return [...sets].sort((a, b) => (a === FRONT ? -1 : b === FRONT ? 1 : a.localeCompare(b)));
}

/** The player a test plays on: its set's own (the front's if it has any front light). */
const laneOf = (show: TestShow) => (show.views?.includes(FRONT) || !show.views?.length ? FRONT : show.views[0]);

/** Each set's player as /api/player tells it: the front's, then the others that are playing. */
type PlayerState = { playing?: boolean; output?: boolean; show_id?: string | null; session?: string; playlist?: { name: string } | null; others?: PlayerState[] };
const players = (st: PlayerState): PlayerState[] => [{ ...st, session: FRONT }, ...(st.others || [])];

function buildPlan(kind: TestKind, f: Item | null, opts: { li?: number; color?: string }): TestPlan {
  const show = (name: string, duration: number, clips: Clip[]): TestShow =>
    ({ id: TEST_SHOW_ID, name: `Test: ${name}`, duration: +duration.toFixed(2), brightness: 100, clips });
  if (kind === "seq") {
    const order = lightOrder();
    return { show: show("each string in turn", order.length * SEQ_EACH, order.flatMap((g, i) => blinkClips(g, i * SEQ_EACH, SEQ_EACH - 0.2))),
      loop: false, order: order.map((g, i) => ({ id: g.id, name: g.name || "", at: i * SEQ_EACH })) };
  }
  if (kind === "colors") {
    const L = House.layout(), view = currentView(L);
    const here = L.fixtures.filter(g => g.deviceId && House.traced(g) && inView(g as { view?: string }, view));
    return { show: show("each run in its color", 3600, here.map(g => ({ id: `k${g.id}`, track: g.id, start: 0, dur: 3600, effect: "solid",
      params: { color: House.runColor(g) } }))), loop: true, order: [] };
  }
  if (kind === "chase") {
    // one light hops along each controller in turn: each string's clip starts when the hop reaches its first light
    const clips: Clip[] = [];
    let at = 0;
    for (const d of House.controllers()) {
      const total = House.controllerTotal(d);
      for (const g of House.runsOn(d)) {
        const n = Math.max(1, +g.count || 1);
        clips.push({ id: `c${g.id}`, track: g.id, start: +(at + (+g.offset || 0) / CHASE_SPEED).toFixed(3), dur: +(n / CHASE_SPEED).toFixed(3),
          effect: "jump", params: { colors: ["#ffffff"], style: "single", size: 1, speed: CHASE_SPEED, background: "#000000", direction: "forward", group: "light" } });
      }
      at += total / CHASE_SPEED + 0.5;
    }
    return { show: show("along the whole house", at, clips), loop: false, order: [] };
  }
  if (!f) throw new Error("Pick a light string first.");
  const name = f.name || "this light";
  if (kind === "blink") return { show: show(name, 5, blinkClips(f, 0, 5)), loop: false, order: [] };
  if (kind === "marker") {
    // one light lit: a chase whose colour list is dark except for that light, standing still
    const n = Math.max(1, +f.count || 1), li = Math.max(0, Math.min(n - 1, opts.li ?? 0));
    const colors = Array.from({ length: n }, (_, i) => (i === li ? "#ffffff" : "#000000"));
    return { show: show(name, 6, [{ id: "m", track: f.id, start: 0, dur: 6, effect: "chase",
      params: { colors, size: 1, speed: 0, direction: "forward", group: "light" } }]), loop: false, order: [] };
  }
  if (kind === "wipe") {
    const clips = [0, 1, 2].map(i => ({ id: `w${i}`, track: f.id, start: i * 3, dur: 3, effect: "wipe",
      params: { color: "#ffffff", background: "#000000", direction: "forward" } }));
    return { show: show(name, 9, clips), loop: false, order: [] };
  }
  if (kind === "runs") {
    const colors = (House.treeWire(f) || []).map(b => (b.ground ? "#ffffff" : b.pole ? "#ffff00" : b.down ? "#ff0000" : "#00ff00"));
    if (!colors.length) throw new Error("This tree's lights spiral around it: it has no runs to color.");
    // dimmed: it may stay on for hours while the tree is hung. showGround: shows normally keep the ground bulbs dark
    return { show: { ...show(name, 3600, [{ id: "test", track: f.id, start: 0, dur: 3600, effect: "chase",
      params: { colors, size: 1, speed: 0, direction: "forward" } }]), brightness: 40, showGround: true }, loop: true, order: [] };
  }
  if (kind === "bulbs") return { show: show(name, 3600, [{ id: "test", track: f.id, start: 0, dur: 3600, effect: "chase",
    params: { colors: ["#ff0000", "#00ff00", "#0000ff"], size: 1, speed: 0, direction: "forward" } }]), loop: true, order: [] };
  return { show: show(name, 3600, [{ id: "test", track: f.id, start: 0, dur: 3600, effect: "solid", params: { color: opts.color || "#ffffff" } }]),
    loop: true, order: [] };
}

// ------------------------------------------------------------ the test that's running
export interface Running { kind: TestKind; id: string | null; name: string; t0: number; until: number | null; order: TestPlan["order"] }
let running: Running | null = null, endTimer: ReturnType<typeof setTimeout> | undefined, seqTimer: ReturnType<typeof setInterval> | undefined;
const listeners: (() => void)[] = [];
export const currentTest = () => running;
export function onTestChange(fn: () => void) { listeners.push(fn); }
function changed() { for (const fn of listeners) fn(); }
function setRunning(r: Running | null) {
  running = r;
  // remembered, so a reload (or another window) can still show the test and its Stop button: see restoreTest
  if (r?.until == null && r) localStorage.setItem("lc-house-test", JSON.stringify({ kind: r.kind, id: r.id, name: r.name }));
  else localStorage.removeItem("lc-house-test");
  clearTimeout(endTimer); clearInterval(seqTimer);
  if (r?.until) endTimer = setTimeout(() => { running = null; clearInterval(seqTimer); changed(); }, r.until - r.t0);   // (and the banner's clock stops with it)
  if (r?.order.length) seqTimer = setInterval(changed, 400);   // the banner says which string blinks now
  changed();
}
/** For "seq": the string blinking now. */
export function seqNow(): { id: string; name: string } | null {
  if (!running?.order.length) return null;
  const t = (performance.now() - running.t0) / 1000;
  return [...running.order].reverse().find(o => o.at <= t) || null;
}

/** Is something else (a show, a show list) playing on the real lights the test takes? Then ask before taking them
 *  over. Only the player of the test's own set counts: a show on another set plays on. */
async function okToTakeOver(show: TestShow): Promise<boolean> {
  try {
    const st: PlayerState = await api("GET", "/api/player"), lane = laneOf(show);
    const here = players(st).find(p => p.session === lane);
    if (here?.playing && here.output && here.show_id !== TEST_SHOW_ID)
      return confirm(lane === FRONT ? "A show is playing on the lights right now. Stop it to run this test?"
        : "A show is playing on this set's lights right now. Stop it to run this test? (Shows on other sets play on.)");
    if (st?.playlist && lane === FRONT) {      // between two songs of a show list: nothing plays, but the next song would take the lights back
      if (!confirm(`The show list “${st.playlist.name}” is running (between songs). Stop it to run this test?`)) return false;
      await api("POST", "/api/playlists/stop");
    }
  } catch { /* the player will say if it can't */ }
  return true;
}

let markerTimer: ReturnType<typeof setTimeout> | undefined;
/** Runs a test on the real lights. Marker tests from the + / − buttons are held back a moment so quick presses send one. */
export async function runTest(kind: TestKind, f: Item | null, opts: { li?: number; color?: string } = {}): Promise<void> {
  clearTimeout(markerTimer);
  if (kind === "marker") { await new Promise<void>(res => { markerTimer = setTimeout(res, 280); }); }
  if (f && !f.deviceId) { toast("Pick which real light this is first.", true); return; }
  let plan: TestPlan;
  try { plan = testPlan(kind, f, opts); } catch (e) { toast(e.message, true); return; }
  if (!plan.show.clips.length) { toast("No light strings are linked to real lights yet.", true); return; }
  if (!(await okToTakeOver(plan.show))) return;
  try {
    await House.saveNow();   // the player reads the saved layout
    const st = await api("POST", "/api/player/play", { show: plan.show, t: 0, output: true, loop: plan.loop });
    const t0 = performance.now();
    setRunning({ kind, id: f?.id ?? null, name: f?.name || "", t0, until: plan.loop ? null : t0 + plan.show.duration * 1000 + 300, order: plan.order });
    if (st?.warnings?.length) toast(st.warnings.join(" "), true);
    else if (kind === "blink") toast(`Blinking ${f?.name}. Look at the house.`);
  } catch (e) { toast("The test didn't start: " + e.message, true); }
}

/** Stops a test from this screen (never someone's show: the player is only stopped while it plays a test). */
export async function stopTest(): Promise<void> {
  setRunning(null);
  try {
    const st: PlayerState = await api("GET", "/api/player");
    if (players(st).some(p => p.playing && p.show_id === TEST_SHOW_ID)) await api("POST", "/api/player/stop", { keep: true, show_id: TEST_SHOW_ID });
  } catch (e) { toast("Could not stop the test: " + e.message, true); }
}

document.addEventListener("lc-house-esc", () => { if (running) stopTest(); });

/** A colour test runs on the real lights for up to an hour, until Stop. After a reload, or in another window, the
 *  page didn't know it was running, so there was no Stop button while the lights stayed lit: ask the player. */
async function restoreTest() {
  if (running) return;
  try {
    const st: PlayerState = await api("GET", "/api/player");
    if (!players(st).some(p => p.playing && p.output && p.show_id === TEST_SHOW_ID)) { localStorage.removeItem("lc-house-test"); return; }
    const was = JSON.parse(localStorage.getItem("lc-house-test") || "null") || {};
    if (running) return;
    setRunning({ kind: was.kind || "solid", id: was.id ?? "?", name: was.name || "a light test", t0: performance.now(), until: null, order: [] });
  } catch { /* no player: nothing to show */ }
}
restoreTest();
window.addEventListener("focus", restoreTest);

/** Words for the banner on the photo while a test runs. */
export const TEST_WORDS: Record<TestKind, string> = {
  blink: "Blinking", marker: "One light lit on", wipe: "Showing the direction of", solid: "Lighting", bulbs: "Lighting each bulb of", runs: "Coloring the runs of",
  seq: "Blinking each string in turn", chase: "Running a light along", colors: "Showing each run in its color",
};
