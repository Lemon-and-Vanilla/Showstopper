/* House screen, right-hand panel: the thing picked on the photo. A light string: find it on the house (blink), which
   real light it is, where it starts and how many lights (the + and − walk one lit light along the real string),
   which end light 1 is, a nudge pad, its name, and under "More settings and tests" everything else (bulbs in each
   light, the controller's total, how it plays in shows, bulb size, how far in front, colour tests, the whole
   controller). Shapes and labels: all their settings. Nothing picked: a summary and tests across the house.
   On a phone the panel replaces the list under the photo, with a Back to list button. */
import { $, api, cards, devices, esc, kindName, makeSender, swatchRow, toast } from "./app";
import { House } from "./layout";
import type { Item } from "./layout";
import { View3D } from "./view3d";
import { makeInspector } from "./inspector";
import { currentTest, onTestChange, runTest, stopTest } from "./housetest";
import type { TestKind } from "./housetest";

const view = $("#view-layout");
const insp = makeInspector($("#lt-props"));
const props = insp.body;
const ic = (name: string) => `<svg class="ic"><use href="#i-${name}"/></svg>`;
let moreOpen = false;
// on a phone the panel takes the list's place under the photo: its close button goes back to the list
const back = insp.el.querySelector<HTMLElement>(".insp-x")!;
back.className = "btn small ghost insp-x";
back.textContent = "Back to list";
back.onclick = () => House.select(null);

props.addEventListener("focusin", () => House.beginEdit());
props.addEventListener("pointerdown", ev => {
  if ((ev.target as HTMLElement).matches("input[type=range], input[type=checkbox], select")) House.beginEdit();
}, true);
props.addEventListener("toggle", ev => { if ((ev.target as HTMLElement).matches("details.more")) moreOpen = (ev.target as HTMLDetailsElement).open; }, true);

const deviceOptions = (current: string | undefined) => `<option value="">Not linked yet</option>` + devices.map(d =>
  `<option value="${d.id}" ${d.id === current ? "selected" : ""}>${esc(d.name)} (${kindName(d)})</option>`).join("");

const stepper = (key: string, value: number, min: number, label: string) => `<div class="fld"><span>${label}</span><div class="stp">
  <button type="button" data-bump="${key}" data-d="-1" aria-label="${label}: one less">−</button>
  <input type="number" data-step="${key}" min="${min}" max="5000" value="${value}" aria-label="${label}">
  <button type="button" data-bump="${key}" data-d="1" aria-label="${label}: one more">+</button></div></div>`;
const zField = (item: Item) => `<label class="fld">How far in front of the house it sits
    <input type="number" data-k="z" min="-3000" max="3000" step="10" value="${View3D.itemZ(item as any)}">
    <span class="faint">0 is flat on the house front. Negative sits behind it. Seen in 3D.</span></label>`;
const orderButtons = () => `<section class="sec"><div class="btns">
    <button class="btn small" data-act="front">Bring to front</button><button class="btn small" data-act="back">Send to back</button>
    <button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="delete">Delete</button></div></section>`;
/** A section with a big bold title: the right-hand panel is a stack of these. */
const sec2 = (title: string, body: string, note = "") => `<section class="sec sec2"><h3 class="sec-t">${title}</h3>${note ? `<p class="faint sec-note">${note}</p>` : ""}${body}</section>`;
const sec = (eyebrow: string, body: string) => `<section class="sec">${eyebrow ? `<div class="eyebrow">${eyebrow}</div>` : ""}${body}</section>`;

/** Which end of a run (as drawn) its first light is at, in words. */
function ends(f: Item): [string, string] {
  const a = f.points[0], b = f.points[f.points.length - 1];
  if (Math.abs(a[0] - b[0]) >= Math.abs(a[1] - b[1])) return a[0] <= b[0] ? ["Left end", "Right end"] : ["Right end", "Left end"];
  return a[1] <= b[1] ? ["Top end", "Bottom end"] : ["Bottom end", "Top end"];
}

function renderSummary() {
  const L = House.layout(), runs = L.fixtures, tr = runs.filter(House.traced);
  insp.head("Sets", "Nothing selected");
  props.innerHTML = sec("", `<p class="faint">Click a string of lights, a shape or a label, on the photo or in the list, to change it here.</p>`)
    + sec("On the photo", `<div class="kv"><span>Photo</span><span>${L.background ? "Your photo" : "None yet"}</span></div>
      <div class="kv"><span>Light strings traced</span><b>${runs.length ? `${tr.length} of ${runs.length}` : "None yet"}</b></div>
      <div class="kv"><span>Bulbs</span><b>${tr.reduce((n, f) => n + House.pixelCount(f), 0)}</b></div>
      ${runs.some(f => !f.deviceId) ? `<div class="kv"><span>Not linked to a real light</span><b>${runs.filter(f => !f.deviceId).length}</b></div>` : ""}`)
    + (runs.some(f => f.deviceId && House.traced(f)) ? sec("Try it on the real lights", `
      <button class="btn" data-test="seq">${ic("blink")}Blink each one in turn</button>
      <button class="btn" data-test="chase">Run along the whole house</button>
      <button class="btn" data-test="colors" title="Every run in this set lights up in the color it has in the list, until you stop it">Show each run in its color</button>
      ${currentTest() ? `<button class="btn danger" data-test="stop">Stop the test</button>` : ""}`) : "");
}

function renderLight(item: Item) {
  const dev = House.deviceById(item.deviceId), tree = item.type === "tree", tr = House.traced(item);
  const wled = dev?.kind === "wled", unit = wled || tree ? "LED" : "light", single = !!item.single;
  const from = (+item.offset || 0) + 1, count = Math.max(1, +item.count || 1), last = from + count - 1;
  const total = dev ? House.controllerTotal(dev.id) : 0, pl = House.perLight(item);
  const problems = dev ? House.rangeProblems(dev.id).filter(p => p.ids.includes(item.id)) : [];
  const setup3 = House.mode === "setup" && House.step === 3;
  const nxt = House.layout().fixtures.find(f => f.id !== item.id && House.traced(f) && !(f.confirmed && f.deviceId));
  insp.head(tree ? "Light tree" : single ? "Single light" : "Light string", item.name || "");
  const find = tr ? sec2("Find it on the house", `
      <button class="btn primary big" data-test="blink" ${dev ? "" : "disabled"}>${ic("blink")}Blink this light</button>
      ${dev ? (item.confirmed
        ? `<div class="row sb"><span class="tag ok">Seen blinking: these are the right lights</span><button class="link" data-act="unconfirm">Not right?</button></div>`
        : `<p class="faint">Look outside. Did <b>${esc(item.name)}</b> blink, and nothing else?</p>
           <div class="row"><button class="btn good" data-act="confirm">${ic("check")}Yes, that is it</button><span class="faint">No? Change the numbers below.</span></div>`)
        : `<p class="faint">Pick which real light this is first.</p>`}`)
    : sec("", `<p class="faint">This one is not on the photo yet.</p><button class="btn primary" data-act="trace">Trace it on the photo</button>`);
  const e = tr && !tree && !single ? ends(item) : null;
  const runs = tree && House.treeWire(item) ? +item.runs : 0;
  const side = item.firstSide || "back";
  const own = runs > 0 && Array.isArray(item.runBulbs) && item.runBulbs.length === runs;
  const listText = typeof item.runListText === "string" ? item.runListText : (item.runBulbs || []).join(", ");
  const listWhy = !runs ? "" : own ? `${item.runBulbs.reduce((t: number, n: number) => t + n, 0)} bulbs in the runs.`
    : listText.trim() ? `That is ${parseRunList(listText).length} numbers, but there are ${runs} runs, so every run has ${+item.perRun || 1} bulbs for now.`
    : `Leave empty when every run has the same number.`;
  const treeShape = !tree ? "" : sec("How its lights are hung", `
    <div class="seg full" id="hg-hang"><button class="${runs ? "" : "on"}" data-hang="spiral">Spiral around</button><button class="${runs ? "on" : ""}" data-hang="runs">Up and down</button></div>
    ${runs ? `<div class="two">${stepper("runs", runs, 2, "Runs")}${own ? "" : stepper("perRun", +item.perRun || 1, 1, "Bulbs in each run")}</div>
      <label class="fld">Bulbs in each run, if they differ<input data-runlist value="${esc(listText)}" placeholder="e.g. 29, 29, 28, … one number for each run" inputmode="numeric">
        <span class="faint" id="hg-runlist-why">${listWhy}</span></label>
      <div class="two">${stepper("ground", +item.ground || 0, 0, "Bulbs across the ground")}
        <label class="fld">First run is at the<select data-k="firstSide">${["back", "front", "left", "right"].map(s =>
          `<option value="${s}" ${s === side ? "selected" : ""}>${s[0].toUpperCase() + s.slice(1)}</option>`).join("")}</select></label></div>
      <div class="fld"><span>Seen from above, the runs go</span><div class="seg full" id="hg-round"><button class="${item.ccw ? "" : "on"}" data-ccw="0">Clockwise</button><button class="${item.ccw ? "on" : ""}" data-ccw="1">Counterclockwise</button></div></div>
      <div class="two">${stepper("toPole", +item.toPole || 0, 0, "In to the pole")}${stepper("pole", +item.pole || 0, 0, "Up the pole")}</div>
      <span class="faint">After the last run, the bulbs that cross the ground to the pole in the middle, and the ones wound around it. 0 if the wire ends at the last stake.</span>
      <label class="lt-check"><input type="checkbox" data-k="groundLit" ${item.groundLit ? "checked" : ""}> Light the ground bulbs in shows</label>
      <button class="btn" data-test="runs" ${dev ? "" : "disabled"}>Color the runs</button>
      <span class="faint">To hang it by: red goes down, white lies on the ground, green goes up, yellow is on the pole. It stays on until you stop it.</span>
      ${currentTest()?.kind === "runs" ? `<button class="btn danger" data-test="stop">Stop the test</button>` : ""}` : ""}`);
  const match = sec2("Real lights", `
    <label class="fld">Which real light is this<select data-k="deviceId">${deviceOptions(item.deviceId)}</select></label>
    ${single && (!dev || dev.kind === "tuya") ? "" : `<div class="two">${dev ? stepper("from", from, 1, single ? (wled ? "Which LED" : "Which light") : tree || wled ? "First LED" : "Starts at light") : ""}${runs || single ? "" : stepper("count", count, 1, tree || wled ? "How many LEDs" : "How many lights")}</div>`}
    <span class="faint">${single ? (dev?.kind === "tuya" ? "One light, one color at a time." : dev ? `${unit[0].toUpperCase() + unit.slice(1)} ${from} of ${total}` : "One light")
      : dev ? `${unit[0].toUpperCase() + unit.slice(1)}s ${from} to ${last} of ${total}` : `${count} ${unit}s`}${!tree && pl > 1 ? ` · ${pl} bulbs in each, ${count * pl} bulbs` : ""}.
      ${dev && tr ? "The + and − light one bulb at that end so you can walk it to the right spot." : ""}</span>
    ${problems.length ? `<div class="warn">${problems.map(p => esc(p.text)).join("<br>")}</div>` : ""}
    ${e ? `<div class="fld"><span>${unit[0].toUpperCase() + unit.slice(1)} ${from} is at the</span><div class="seg full" id="hg-dir">
        <button class="${item.reverse ? "" : "on"}" data-dir="0">${e[0]}</button><button class="${item.reverse ? "on" : ""}" data-dir="1">${e[1]}</button></div></div>
      <button class="btn small fit" data-test="wipe" ${dev ? "" : "disabled"}>Show direction</button>`
      : tree ? `<label class="lt-check"><input type="checkbox" data-k="reverse" ${item.reverse ? "checked" : ""}> ${runs ? "The wire starts" : "LEDs start"} at the top</label>` : ""}`);
  // lights on each side of the string (between two corners), when they aren't spread evenly along it
  const sides = (item.points?.length || 0) - 1;
  const sideText = typeof item.segCountsText === "string" ? item.segCountsText : (item.segCounts || []).join(", ");
  const sideOk = Array.isArray(item.segCounts) && item.segCounts.length === sides && item.segCounts.reduce((a: number, b: number) => a + b, 0) === count;
  const sideNote = !sideText.trim() ? `Leave empty to space the lights evenly along the string.`
    : sideOk ? `Using these: the first light of each side sits on its corner.`
    : `${parseRunList(sideText).length} numbers adding up to ${parseRunList(sideText).reduce((a, b) => a + b, 0)}, but this string has ${sides} side${sides === 1 ? "" : "s"} and ${count} lights, so they are spaced evenly for now.`;
  const sideField = tr && !tree && !single && sides >= 2 ? (`<label class="fld">Lights on each side, if they differ
      <input data-sidelist value="${esc(sideText)}" placeholder="e.g. 12, 4, 12: one number for each side" inputmode="numeric">
      <span class="faint" id="hg-sidelist-why">${sideNote}</span></label>`) : "";
  const corners = item.points?.length || 0;
  const picking = !!pick && pick.id === item.id && corners >= 2;
  const cornerOpts = (cur: number) => Array.from({ length: corners }, (_, i) => `<option value="${i}" ${i === cur ? "selected" : ""}>Corner ${i + 1}</option>`).join("");
  const pickInfo = () => {
    const sd = House.lightSides(item) || [], inRun = sd.map((s, k) => (s >= pick!.from && s < pick!.to ? k : -1)).filter(k => k >= 0);
    if (!inRun.length) return "There are no lights between those corners yet.";
    const led = (k: number) => (item.reverse ? sd.length - 1 - k : k) + (+item.offset || 0) + 1;
    const lo = Math.min(led(inRun[0]), led(inRun[inRun.length - 1])), hi = Math.max(led(inRun[0]), led(inRun[inRun.length - 1]));
    return `${inRun.length} light${inRun.length === 1 ? "" : "s"}: ${lo} to ${hi}. It becomes its own string, so it can be moved and tested alone.`;
  };
  const runField = tr && !tree && !single && corners >= 2 ? (picking
    ? `<div class="fld"><span>Add a run: the lights from one corner to another</span>
        <div class="two"><label class="fld">From<select data-pick="from">${cornerOpts(pick!.from)}</select></label>
          <label class="fld">To<select data-pick="to">${cornerOpts(pick!.to)}</select></label></div>
        <span class="faint" id="hg-pick-info">${pickInfo()}</span>
        <span class="faint">The numbers are on the photo. Shows that use this string keep only its first part until you add the new parts to them.</span>
        <div class="btns"><button class="btn small primary" data-act="run-make">Make this a run</button><button class="btn small" data-act="run-cancel">Cancel</button></div></div>`
    : `<button class="btn small" data-act="run-start">Add a run…</button>`) : "";
  const nudgeBody = tr ? (`<div class="fld"><span>Nudge it on the photo</span></div><div class="row top">
      <div class="npad"><button class="btn u" data-nudge="0,-1" title="Up">${ic("arr-up")}</button><button class="btn l" data-nudge="-1,0" title="Left">${ic("arr-left")}</button>
        <button class="btn d" data-nudge="0,1" title="Down">${ic("arr-down")}</button><button class="btn r" data-nudge="1,0" title="Right">${ic("arr-right")}</button></div>
      <span class="faint">${single ? "Or drag it." : "Or drag it. Drag a white dot to move one corner; double-click the line to add a corner, Alt-click a dot to remove it. Hold Shift or Ctrl and drag a box to pick several corners and move them together."}</span></div>`) : "";
  const nudge = tr ? sec2(single || tree ? "Position on the photo" : "Shape on the photo", [sideField, runField, nudgeBody].filter(Boolean).join("")) : "";
  const card = dev && cards.get(dev.id);
  const kind = tr && !tree && !single ? `<div class="fld"><span>This is a</span><div class="seg full" id="hg-kind">
      <button class="${item.jump ? "" : "on"}" data-kind="0">Run</button><button class="${item.jump ? "on" : ""}" data-kind="1">Jump</button></div>
      <span class="faint">${item.jump ? "A jump connects one run to the next. It is drawn dashed, and shows can use it like any run." : "A run is a stretch of lights on a string."}</span></div>` : "";
  const nameSec = sec2("Name", `<label class="fld">Name<input data-k="name" value="${esc(item.name)}"></label>${kind}`);
  const more = sec("", `
    <details class="tuck more" ${moreOpen ? "open" : ""}><summary>More settings and tests</summary><div class="in">
      ${dev ? `<h4 class="sec-sub">Try it on the real lights</h4><div class="fld"><span>Try a color on just this ${tree ? "tree" : single ? "light" : "run"}</span><div class="btns">
        ${[["Red", "#ff0000"], ["Green", "#00ff00"], ["Blue", "#0000ff"], ["White", "#ffffff"]].map(([n, c]) =>
          `<button class="chip" data-test="solid" data-color="${c}"><span class="d" style="--c:${c}"></span>${n}</button>`).join("")}
        ${tree || single ? "" : `<button class="chip" data-test="bulbs" title="Red, green, blue on the bulbs of every light">Each bulb</button>
        <button class="chip" data-test="wipe" title="Fills from the first light to the last">Show direction</button>`}
        <button class="chip danger" data-test="stop">Stop test</button></div>
        <span class="faint">Lights just this ${tree ? "tree" : single ? "light" : "run"} on the real lights; the rest of ${esc(dev.name)} goes dark until the test ends.</span></div>` : ""}
      <h4 class="sec-sub">Bulbs and look</h4>
      ${tree || single ? "" : `<div class="fld half">${stepper("perLight", pl, 1, "Bulbs in each light")}<span class="faint">Govee Prism lights have 3, each colored on its own.</span></div>`}
      ${dev && !tree && dev.kind !== "tuya" ? `<label class="fld">${wled ? "LEDs" : "Lights"} on ${esc(dev.name)} in total
        <input type="number" data-ctl="lights" min="1" max="5000" value="${House.layout().controllers?.[dev.id]?.lights || ""}" placeholder="${total} (not set)">
        <span class="faint">Every run on this controller together.</span></label>` : ""}
      ${dev?.kind === "govee" ? `<label class="fld">In light shows<select data-k="goveeMode">
        <option value="segments" ${item.goveeMode !== "whole" ? "selected" : ""}>Color each segment (DreamView)</option>
        <option value="whole" ${item.goveeMode === "whole" ? "selected" : ""}>Whole light one color</option></select></label>` : ""}
      <label class="fld">Bulb size in the picture<input type="range" data-k="size" min="2" max="16" value="${item.size || (tree ? 5 : 7)}"></label>
      ${zField(item)}
      ${dev ? `<h4 class="sec-sub">Whole controller</h4><div class="fld"><span>${esc(dev.name)}</span>
        <div class="row"><label class="switch"><input type="checkbox" class="q-power" aria-label="On / off" ${card?.state.on ? "checked" : ""}><span></span></label>
        <input type="range" class="q-bri" aria-label="Brightness" min="1" max="100" value="${card?.state.brightness ?? 80}"></div>
        <div class="swatches q-sw"></div></div>` : `<p class="faint">Link this to one of your lights to see and control it here.</p>`}
    </div></details>`);
  const acts = sec("", `<div class="btns">${tr && !tree && !single ? `<button class="btn small" data-act="trace">Trace again</button>` : ""}
      <button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="delete">Remove</button></div>
    ${setup3 && nxt ? `<button class="btn" data-act="next" data-id="${nxt.id}">Next run: ${esc(nxt.name)}</button>` : ""}`);
  const phone = matchMedia("(max-width: 760px)").matches;
  props.innerHTML = (phone ? find + nameSec : nameSec + find) + (phone ? nudge + match + treeShape : match + treeShape + nudge) + more + acts;

  if (dev) {
    const send = makeSender(async cmd => {
      const st = await api("POST", `/api/devices/${dev.id}/control`, cmd);
      cards.get(dev.id)?.update(st, true);
    }, dev.kind === "govee" && !dev.lan ? 700 : 150);
    $(".q-power", props).onchange = e => send({ on: (e.target as HTMLInputElement).checked });
    $(".q-bri", props).oninput = e => send({ brightness: +(e.target as HTMLInputElement).value });
    swatchRow($(".q-sw", props), c => send({ color: c }));
  }
}

function renderLabel(item: Item) {
  insp.head("Label", item.text || "");
  props.innerHTML = sec("", `<label class="fld">Text<input data-k="text" value="${esc(item.text)}"></label>
      <label class="fld">Size<input type="range" data-k="size" min="12" max="80" value="${item.size || 28}"></label>
      <label class="fld">Color<input type="color" data-k="color" value="${item.color || "#e9ebf2"}"></label>${zField(item)}`) + orderButtons();
}

function renderShape(item: Item) {
  insp.head(item.closed ? "Shape" : "Line", item.name || "");
  props.innerHTML = sec("", `<div class="two"><label class="fld">Line color<input type="color" data-k="stroke" value="${item.stroke || "#c9d2e6"}"></label>
      <label class="fld">Line width<input type="range" data-k="width" min="1" max="16" value="${item.width || 3}"></label></div>
      <label class="lt-check"><input type="checkbox" data-k="closed" ${item.closed ? "checked" : ""}> Closed shape</label>
      ${item.closed ? `<label class="lt-check"><input type="checkbox" data-k="hasFill" ${item.fill ? "checked" : ""}> Filled in</label>
        ${item.fill ? `<label class="fld">Fill color<input type="color" data-k="fill" value="${item.fill}"></label>` : ""}` : ""}
      <span class="faint">${item.points.length} corners. Double-click the line to add one; Alt-click a dot to remove it.</span>`)
    + sec("In 3D", `${zField(item)}
      ${item.closed ? `<label class="fld">How deep it is<input type="number" data-k="depth" min="0" max="3000" step="10" value="${View3D.shapeDepth(item as any)}">
          <span class="faint">0 is flat, like a window.</span></label>
        <label class="fld">Roof on top<select data-k="roof">
          <option value="" ${!item.roof ? "selected" : ""}>None, use the outline as drawn</option>
          <option value="hip" ${item.roof === "hip" ? "selected" : ""}>Hip roof (slopes on every side)</option>
          <option value="gable" ${item.roof === "gable" ? "selected" : ""}>Gable roof (ridge runs left to right)</option></select></label>
        <div class="two">${item.roof ? `<label class="fld">Roof height<input type="number" data-k="roofHeight" min="0" max="2000" step="10" value="${item.roofHeight || 0}"></label>` : ""}
          <label class="fld">Roof color<input type="color" data-k="roofColor" value="${item.roofColor || "#2b2c31"}"></label></div>` : ""}`)
    + orderButtons();
}

/** A tree hung in runs: its bulb count follows from them (the wire crosses the ground after every run that goes down). */
function countRuns(item: Item) {
  item.count = 1;
  item.count = House.treeWire(item)?.length || 1;
}

/** "29, 29, 28 …" (commas, spaces or both) as numbers. */
function parseRunList(text: string): number[] {
  return text.split(/[\s,;]+/).filter(Boolean).map(Number).filter(n => Number.isFinite(n) && n >= 1).map(n => Math.min(500, Math.floor(n)));
}

/** A light's range changed: it may not be the lights someone saw blink any more. */
function unconfirm(item: Item) { if (item.confirmed) item.confirmed = false; }

function setCount(item: Item, key: string, v: number) {
  v = Math.floor(v || 0);
  if (key === "from") { item.offset = Math.max(0, v - 1); unconfirm(item); }          // moving the start keeps its size
  else if (key === "count") { item.count = Math.max(1, v); unconfirm(item); }
  else if (key === "perLight") item.perLight = Math.max(1, Math.min(10, v));
  else if (key === "runs" || key === "perRun" || key === "ground" || key === "toPole" || key === "pole") {
    item[key] = Math.max(key === "runs" ? 2 : key === "perRun" ? 1 : 0, Math.min(key === "runs" ? 100 : 500, v));
    if (key === "runs" && typeof item.runListText === "string") {   // a list that was one short may fit now
      const list = parseRunList(item.runListText);
      if (list.length === item.runs) { item.runBulbs = list; delete item.runListText; }
    }
    countRuns(item); unconfirm(item);
  }
}

/** The "Add a run" picker for the string shown: which corners the run goes between (0-based here, 1-based on screen). */
let pick: { id: string; from: number; to: number } | null = null;

/** Several runs picked with the selection box: what can be changed on all of them at once. */
function renderMulti(ids: string[]) {
  const items = ids.map(i => House.item(i)).filter(Boolean) as Item[], n = items.length;
  const jumps = items.filter(f => f.jump).length, sizes = new Set(items.map(f => f.size || (f.type === "tree" ? 5 : f.jump ? 5.5 : 7)));
  insp.head("Several runs", `${n} selected`);
  props.innerHTML = sec2("Selected", `<div class="multi-list">${items.map(f => `<span class="chip"><span class="d" style="--c:${House.runColor(f)}"></span>${esc(f.name || "Light")}</span>`).join("")}</div>
      <div class="btns"><button class="btn small" data-multi="clear">Select none</button></div>
      <span class="faint">Ctrl-click a run to add it or take it away. Shift or Ctrl and drag a box over the photo to pick more.</span>`)
    + sec2("Move together", `<div class="row top">
      <div class="npad"><button class="btn u" data-nudge="0,-1" title="Up">${ic("arr-up")}</button><button class="btn l" data-nudge="-1,0" title="Left">${ic("arr-left")}</button>
        <button class="btn d" data-nudge="0,1" title="Down">${ic("arr-down")}</button><button class="btn r" data-nudge="1,0" title="Right">${ic("arr-right")}</button></div>
      <span class="faint">Or drag any of them on the photo, or use the arrow keys.</span></div>`)
    + sec2("These are", `<div class="seg full" id="hg-kind">
      <button class="${jumps === 0 ? "on" : ""}" data-kind="0">Runs</button><button class="${jumps === n ? "on" : ""}" data-kind="1">Jumps</button></div>
      <span class="faint">${jumps && jumps < n ? `A mix now (${jumps} of ${n} are jumps). Pick one to make them all the same.` : "Jumps are dashed on the photo."}</span>`)
    + sec2("Look", `<label class="fld">Bulb size in the picture<input type="range" data-multi="size" min="2" max="16" value="${sizes.size === 1 ? [...sizes][0] : 7}"></label>
      ${sizes.size > 1 ? `<span class="faint">They differ now. Moving the slider sets them all the same.</span>` : ""}`)
    + sec2("Remove", `<button class="btn small danger" data-multi="remove">Remove these ${n} runs</button><span class="faint">Undo brings them back.</span>`);
  props.querySelectorAll<HTMLElement>("[data-nudge]").forEach(b => b.onclick = () => {
    const [dx, dy] = (b.dataset.nudge || "0,0").split(",").map(Number);
    House.nudge(dx * 2, dy * 2);
  });
  props.querySelectorAll<HTMLElement>("[data-kind]").forEach(b => b.onclick = () => {
    const jump = b.dataset.kind === "1";
    House.editMulti(f => { if (jump) f.jump = true; else delete f.jump; });
  });
  props.querySelector<HTMLInputElement>('[data-multi="size"]')?.addEventListener("change", e => {
    const v = Math.max(2, Math.min(16, +(e.target as HTMLInputElement).value || 7));
    House.editMulti(f => { f.size = v; });
  });
  props.querySelector('[data-multi="clear"]')?.addEventListener("click", () => House.select(null));
  props.querySelector('[data-multi="remove"]')?.addEventListener("click", () => House.deleteSelected());
}

function render() {
  const id = House.selected(), item = id ? House.item(id) : undefined;
  const many = House.multi();
  if (many.length > 1) { view.classList.add("has-sel"); renderMulti(many); wire(undefined); return; }
  if (pick && pick.id !== id) { pick = null; House.numberCorners(null); }      // another thing was picked: the corner numbers go
  view.classList.toggle("has-sel", !!item);
  if (!item) renderSummary();
  else if (House.isFixture(item.id)) renderLight(item);
  else if (item.type === "text") renderLabel(item);
  else renderShape(item);
  wire(item);
}

function wire(item: Item | undefined) {
  props.querySelectorAll<HTMLElement>("[data-test]").forEach(b => b.onclick = () => {
    const kind = b.dataset.test as TestKind | "stop";
    if (kind === "stop") stopTest();
    else runTest(kind, kind === "seq" || kind === "chase" || kind === "colors" ? null : item || null, { color: b.dataset.color });
  });
  if (!item) return;
  props.querySelectorAll<HTMLInputElement>("[data-k]").forEach(input => {
    const k = input.dataset.k || "";
    const evName = input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "input";
    input.addEventListener(evName, () => {
      if (k === "hasFill") item.fill = input.checked ? (item.fill || "#161b2a") : null;
      else if (input.type === "checkbox") item[k] = input.checked;
      else if (k === "roof") { item.roof = input.value || null; if (item.roof && !item.roofHeight) item.roofHeight = 150; }
      else if (k === "depth" || k === "z" || k === "roofHeight") item[k] = +input.value || 0;
      else if (input.type === "range" || input.type === "number") item[k] = Math.max(1, +input.value || 1);
      else item[k] = input.value || (k === "deviceId" ? null : "");
      if (k === "deviceId") {
        const dev = House.deviceById(input.value);
        unconfirm(item);
        if (dev) {
          // a second run on a controller takes the next free lights; the first one gets the controller's name and size
          const others = House.runsOn(dev.id).filter(f => f !== item);
          if (others.length && item.type !== "tree") { item.offset = House.nextFree(dev.id); }
          else if (House.treeWire(item)) { item.name = dev.name; item.offset = 0; }   // its runs say how many bulbs
          else { item.name = dev.name; item.count = item.single ? 1 : House.defaultCount(dev, item.type || "string"); item.offset = 0; }   // (a single light is one light, whatever the controller holds)
        }
      }
      if (k === "reverse" && House.treeWire(item)) countRuns(item);
      if (k === "name") insp.head(item.type === "tree" ? "Light tree" : "Light string", item.name);
      if (k === "text") insp.head("Label", item.text);
      House.edited();
      if (["deviceId", "closed", "hasFill", "roof", "reverse"].includes(k)) render();
    });
  });
  // steppers: typed numbers, and + / − that light the light at that end of the run on the real string
  props.querySelectorAll<HTMLInputElement>("[data-step]").forEach(input => input.addEventListener("change", () => {
    setCount(item, input.dataset.step || "", +input.value);
    House.edited(); render();
  }));
  props.querySelectorAll<HTMLElement>("[data-bump]").forEach(b => b.onclick = () => {
    const key = b.dataset.bump || "", d = +(b.dataset.d || 0);
    House.pushUndo(House.serialize());
    const cur = key === "from" ? (+item.offset || 0) + 1 : key === "count" ? Math.max(1, +item.count || 1)
      : key === "perLight" ? House.perLight(item) : +item[key] || 0;
    setCount(item, key, cur + d);
    House.commit(true);
    if (item.deviceId && House.traced(item) && (key === "from" || key === "count"))
      runTest("marker", item, { li: key === "count" ? Math.max(1, +item.count || 1) - 1 : 0 });
  });
  props.querySelectorAll<HTMLInputElement>("[data-runlist]").forEach(input => input.addEventListener("change", () => {
    House.pushUndo(House.serialize());
    const list = parseRunList(input.value);
    if (!input.value.trim()) { delete item.runBulbs; delete item.runListText; }
    else if (list.length === +item.runs) { item.runBulbs = list; delete item.runListText; }
    else { delete item.runBulbs; item.runListText = input.value; }       // kept as typed until it has a number per run
    countRuns(item); unconfirm(item);
    House.commit(true);
  }));
  props.querySelectorAll<HTMLSelectElement>("[data-pick]").forEach(sel => sel.onchange = () => {
    if (!pick) return;
    pick[sel.dataset.pick as "from" | "to"] = +sel.value;
    const info = $("#hg-pick-info", props);
    if (pick.to <= pick.from) info.textContent = "Pick a later corner for To.";
    else render();
  });
  props.querySelectorAll<HTMLInputElement>("[data-sidelist]").forEach(input => input.addEventListener("change", () => {
    House.pushUndo(House.serialize());
    const list = parseRunList(input.value), sides = (item.points?.length || 0) - 1;
    if (!input.value.trim()) { delete item.segCounts; delete item.segCountsText; }
    else if (list.length === sides && list.reduce((a, b) => a + b, 0) === +item.count) { item.segCounts = list; delete item.segCountsText; }
    else { delete item.segCounts; item.segCountsText = input.value; }       // kept as typed until it fits
    unconfirm(item);
    House.commit(true);
    render();
  }));
  props.querySelectorAll<HTMLInputElement>("[data-ctl]").forEach(input => input.addEventListener("change", () => {
    const layout = House.layout(), c = (layout.controllers ||= {})[item.deviceId] ||= {}, v = Math.floor(+input.value || 0);
    if (v > 0) c.lights = v; else delete c.lights;   // blank = add up the runs
    House.edited(); render();
  }));
  props.querySelectorAll<HTMLElement>("[data-kind]").forEach(b => b.onclick = () => {      // Run or Jump
    const jump = b.dataset.kind === "1";
    if (!!item.jump === jump) return;
    House.pushUndo(House.serialize());
    if (jump) item.jump = true; else delete item.jump;
    House.commit(true);
  });
  props.querySelectorAll<HTMLElement>("[data-dir]").forEach(b => b.onclick = () => {
    const r = b.dataset.dir === "1";
    if (!!item.reverse === r) return;
    House.pushUndo(House.serialize());
    item.reverse = r;
    unconfirm(item);
    House.commit(true);
    runTest("wipe", item);
  });
  props.querySelectorAll<HTMLElement>("[data-hang]").forEach(b => b.onclick = () => {
    const want = b.dataset.hang === "runs";
    if (!!House.treeWire(item) === want) return;
    House.pushUndo(House.serialize());
    if (want) { Object.assign(item, { runs: 15, perRun: +item.perRun || 30, ground: item.ground ?? 4, reverse: true }); countRuns(item); }
    else item.runs = 0;
    unconfirm(item);
    House.commit(true);
  });
  props.querySelectorAll<HTMLElement>("[data-ccw]").forEach(b => b.onclick = () => {
    House.pushUndo(House.serialize());
    item.ccw = b.dataset.ccw === "1";
    House.commit(true);
  });
  props.querySelectorAll<HTMLElement>("[data-nudge]").forEach(b => b.onclick = () => {
    const [dx, dy] = (b.dataset.nudge || "0,0").split(",").map(Number);
    House.nudge(dx * 2, dy * 2);
  });
  props.querySelectorAll<HTMLElement>("[data-act]").forEach(b => b.onclick = () => {
    const act = b.dataset.act;
    if (act === "delete") return House.deleteSelected();
    if (act === "dup") return House.duplicate();
    if (act === "trace") return House.startTrace(item.id);
    if (act === "front" || act === "back") return House.order(act === "front");
    if (act === "next") return House.select(b.dataset.id || null, true);
    if (act === "run-start") { pick = { id: item.id, from: 0, to: Math.min(1, item.points.length - 1) }; House.numberCorners(item.id); render(); return; }
    if (act === "run-cancel") { pick = null; House.numberCorners(null); render(); return; }
    if (act === "run-make" && pick) {
      const res = House.splitRun(item.id, pick.from, pick.to);
      if (res.id) { pick = null; House.numberCorners(null); toast("Run made. Undo brings the string back as it was."); }
      else toast(res.why || "Couldn't make that run", true);
      return;
    }
    if (act === "unconfirm") { House.pushUndo(House.serialize()); item.confirmed = false; House.commit(true); return; }
    if (act === "confirm") {
      House.pushUndo(House.serialize());
      item.confirmed = true;
      if (currentTest()?.id === item.id) stopTest();
      const nx = House.mode === "setup" && House.step === 3 && House.layout().fixtures.find(f => House.traced(f) && !(f.confirmed && f.deviceId));
      House.commit(true);
      if (nx) House.select(nx.id, true);
    }
  });
}

House.onRefresh(withProps => { if (withProps) render(); });
document.addEventListener("lc-light", ev => {
  // the whole-controller switch follows the real light (another screen or a scene may change it)
  const id = House.selected(), it = id ? House.item(id) : undefined;
  if (it?.deviceId === (ev as CustomEvent<string>).detail && !props.contains(document.activeElement)) {
    const sw = props.querySelector<HTMLInputElement>(".q-power");
    if (sw) sw.checked = !!cards.get(it.deviceId)?.state.on;
  }
});

// the summary (nothing picked) has the test buttons and Stop: show Stop as soon as a test starts, and hide it when it ends
onTestChange(() => { if (!House.selected() && House.multi().length < 2) render(); });
