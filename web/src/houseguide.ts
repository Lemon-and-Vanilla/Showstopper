/* House screen, left column: the four set-up steps (an accordion; any step can be opened, or all skipped), or once the
   house is set up, "Your house": every light string with a blink button. Also the banner over the photo (tracing,
   a drawing tool, a test on the real lights) and the drawing tools docked under the column.
   The owner sets the house up once a year; after that the screen opens on "Your house". */
import { $, devices, esc, toast } from "./app";
import { House } from "./layout";
import type { Item } from "./layout";
import { currentTest, onTestChange, runTest, seqNow, stopTest, TEST_WORDS } from "./housetest";
import type { TestKind } from "./housetest";
import { addCommandSource, addCommands } from "./commands";
import { showView } from "./shell";
import { currentView, inView } from "./views";

const guide = $("#hg-guide"), banner = $("#hg-banner"), pal = $("#hg-pal"), view = $("#view-layout");
const ic = (name: string) => `<svg class="ic"><use href="#i-${name}"/></svg>`;
const STEPS = ["Add a photo", "Trace the lights", "Match the real lights", "Check it"];
const TOOL_NAMES: Record<string, string> = { house: "House outline", line: "Line or roof", rect: "Rectangle", text: "Label", tree: "Light tree", string: "Light string", single: "Single light" };
const TOOL_HINTS: Record<string, string> = {
  house: "Drag a box the size of the house front.", line: "Click the corners of a roof line. Double-click to finish.",
  rect: "Drag a box: a window, door or garage.", text: "Click where the label should go.", tree: "Drag a box where the tree stands.",
  single: "Click where the light goes: a floodlight, spotlight or one bulb.",
};

// ------------------------------------------------------------ where the owner is: set-up steps or "Your house"
const STORE = "lc-house-guide";
function saveMode() { try { localStorage.setItem(STORE, JSON.stringify({ mode: House.mode, step: House.step })); } catch { /* private mode */ } }
document.addEventListener("lc-house-loaded", () => {
  let saved: { mode?: string; step?: number } | null = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) || "null"); } catch { /* none */ }
  const L = House.layout();
  if (saved?.mode === "setup" || saved?.mode === "tidy") { House.mode = saved.mode; House.step = Math.max(1, Math.min(4, saved.step || 1)); }
  else {   // first visit: a house with lights on it is set up already; an empty one starts at the steps
    House.mode = L.fixtures.some(House.traced) ? "tidy" : "setup";
    House.step = L.background ? 2 : 1;
  }
  setPalette(localStorage.getItem("lc-house-tools") === "1");
});

function stepInfo() {
  const L = House.layout(), runs = L.fixtures;
  const tr = runs.filter(House.traced).length, ok = runs.filter(f => House.traced(f) && f.confirmed && f.deviceId).length;
  const pr = House.controllers().flatMap(House.rangeProblems);
  const done = [!!L.background || L.shapes.length > 0, runs.length > 0 && tr === runs.length, runs.length > 0 && ok === runs.length, House.mode === "tidy"];
  const loose = runs.filter(f => House.traced(f) && !f.deviceId).length;
  return { L, runs, tr, ok, pr, loose, done };
}
type Info = ReturnType<typeof stepInfo>;

const range = (f: Item) => `${(+f.offset || 0) + 1}–${(+f.offset || 0) + Math.max(1, +f.count || 1)}`;
function runRow(f: Item, right: string, cls = "") {
  const tr = House.traced(f);
  return `<button class="run ${cls} ${House.selected() === f.id || House.multi().includes(f.id) ? "sel" : ""}" data-hg="${tr ? "sel" : "trace"}" data-id="${f.id}">
    <span class="dot ${tr ? "" : "off"}" style="--c:${House.runColor(f)}"></span>
    <span class="nm">${esc(f.name || "Light")}${f.deviceId ? `<small>${range(f)}</small>` : `<small>not linked</small>`}</span>${right}</button>`;
}

// the list after set-up: this set's lights, grouped by the real light they are on, each group with its runs and then its jumps
const COLLAPSED = "lc-house-collapsed";
const collapsed = (): string[] => { try { return JSON.parse(localStorage.getItem(COLLAPSED) || "[]"); } catch { return []; } };
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const blinkBtn = (f: Item) => f.deviceId && House.traced(f)
  ? `<span class="btn small ghost icon" data-hg="blink" data-id="${f.id}" title="Blink ${esc(f.name)} on the real lights">${ic("blink")}</span>` : "";

function groupedList(items: Item[]): string {
  if (!items.length) return `<p class="faint">No lights in this set yet.</p>`;
  const order: string[] = [];
  const by = new Map<string, Item[]>();
  for (const f of items) { const k = f.deviceId || ""; if (!by.has(k)) { by.set(k, []); order.push(k); } by.get(k)!.push(f); }
  const shut = collapsed();
  return order.map(k => {
    const list = by.get(k)!, dev = House.deviceById(k), runs = list.filter(f => !f.jump), jumps = list.filter(f => f.jump);
    const open = !shut.includes(k), name = k ? dev?.name || "A light that is gone" : "Not linked to a real light";
    const lights = runs.reduce((n, f) => n + Math.max(1, +f.count || 1), 0);
    const sub = [plural(runs.length, "run"), jumps.length ? plural(jumps.length, "jump") : "", k ? `${plural(lights, "light")}` : ""].filter(Boolean).join(" · ");
    return `<section class="rgroup ${open ? "open" : ""}" data-dev="${esc(k)}">
      <button class="rg-h" data-hg="toggleGroup" data-dev="${esc(k)}" aria-expanded="${open}"><svg class="ic chev"><use href="#i-chev"/></svg>
        <span class="rg-n">${esc(name)}</span><small>${sub}</small></button>
      ${open ? `<div class="rg-b">
        <div class="rg-t">Runs</div>${runs.map(f => runRow(f, blinkBtn(f))).join("") || `<p class="faint">No runs yet.</p>`}
        ${k ? `<button class="btn small ghost" data-hg="addTo" data-dev="${esc(k)}">${ic("plus")}Add a run</button>` : ""}
        ${k || jumps.length ? `<div class="rg-t">Jumps</div>${jumps.map(f => runRow(f, blinkBtn(f), "jump")).join("")}` : ""}
        ${k ? `<button class="btn small ghost" data-hg="addTo" data-dev="${esc(k)}" data-jump="1" title="Jumps are the lights that connect one run to the next">${ic("plus")}Add a jump</button>` : ""}
      </div>` : ""}</section>`;
  }).join("");
}

const SHORTCUTS = `<details class="tuck"><summary>Keyboard shortcuts</summary><div class="faint keys">
  <kbd>S</kbd> light string &nbsp;<kbd>E</kbd> light tree &nbsp;<kbd>P</kbd> single light &nbsp;<kbd>V</kbd> select<br>
  <kbd>H</kbd> house &nbsp;<kbd>L</kbd> line &nbsp;<kbd>R</kbd> rectangle &nbsp;<kbd>T</kbd> label<br>
  <kbd>Enter</kbd> finish a trace &nbsp;<kbd>Esc</kbd> cancel<br>
  <kbd>Ctrl+Z</kbd> undo &nbsp;<kbd>Ctrl+Y</kbd> redo &nbsp;<kbd>Del</kbd> remove<br>
  <kbd>Arrows</kbd> nudge (<kbd>Shift</kbd> more) &nbsp;<kbd>Alt</kbd> no snapping<br>
  <kbd>F</kbd> fit all &nbsp;<kbd>+</kbd><kbd>−</kbd> zoom &nbsp;<kbd>0</kbd> whole photo<br>
  Scroll to zoom · drag the photo, right-drag or <kbd>Space</kbd>+drag to move around</div></details>`;

function renderGuide() {
  const I = stepInfo();
  if (House.mode === "tidy") {
    const here = I.runs.filter(f => inView(f as { view?: string }, currentView(I.L)));
    const bulbs = here.reduce((n, f) => n + House.pixelCount(f), 0);
    guide.innerHTML = `<div class="g-h"><div class="eyebrow">Set up for this year</div><h2>Your house</h2>
      <p>${here.length} ${here.length === 1 ? "string" : "strings"}, ${bulbs} bulbs in this set. ${I.pr.length
        ? `<span class="tag warn">${I.pr.length} ${I.pr.length > 1 ? "things" : "thing"} to look at</span>` : I.loose ? `<span class="tag warn">${I.loose} not linked to a real light</span>` : I.runs.length ? "Everything checks out." : ""}</p></div>
      <div class="st-b tidy">
        <p>Click a string here or on the photo to nudge it, change its bulbs, or blink it.</p>
        <div class="runs groups" id="hg-runs">${groupedList(here)}</div>
        <div class="btns"><button class="btn" data-hg="addRun">${ic("plus")}Add a string</button><button class="btn" data-hg="addTree">${ic("tree")}Add a tree</button><button class="btn" data-hg="addSingle">${ic("flood")}Add a single light</button></div>
        ${I.runs.some(f => f.deviceId) ? `<button class="btn" data-hg="test" data-kind="seq">${ic("blink")}Blink each one in turn</button>` : ""}
      </div>
      <div class="g-f"><button class="link" data-hg="again">Go through the setup steps again</button>
        <button class="link" data-hg="goStep" data-n="1">Change the photo</button>
        <button class="link" data-hg="palette">Drawing tools: outline, lines, boxes, labels</button>${SHORTCUTS}</div>`;
    return;
  }
  const sums = [House.layout().background ? "Your photo" : "No photo yet", I.runs.length ? `${I.tr} of ${I.runs.length} traced` : "No lights on it yet",
    I.runs.length ? `${I.ok} of ${I.runs.length} seen blinking` : "Comes after tracing", I.pr.length ? `${I.pr.length} ${I.pr.length > 1 ? "things" : "thing"} to fix` : "Run a test across the house"];
  const body = [stepPhoto, stepTrace, stepMatch, stepCheck];
  const pct = (I.done[0] ? 10 : 0) + I.tr / Math.max(1, I.runs.length) * 40 + I.ok / Math.max(1, I.runs.length) * 40;
  guide.innerHTML = `<div class="g-h"><div class="eyebrow">Once a year · about 10 minutes</div><h2>Put your lights on the house</h2>
    <div class="bar"><i style="width:${Math.round(pct)}%"></i></div></div>` +
    STEPS.map((n, k) => { const cur = House.step === k + 1;
      return `<button class="gst ${cur ? "cur" : ""} ${I.done[k] ? "done" : ""}" data-hg="goStep" data-n="${k + 1}" aria-expanded="${cur}">
        <span class="n">${I.done[k] && !cur ? ic("check") : k + 1}</span><span><b>${n}</b>${cur ? "" : `<small>${sums[k]}</small>`}</span></button>
        ${cur ? `<div class="st-b" data-step="${k + 1}">${body[k](I)}</div>` : ""}`; }).join("") +
    `<div class="g-f"><button class="link" data-hg="skip">Skip the steps, I just want to change something</button>${SHORTCUTS}</div>`;
  const dim = guide.querySelector<HTMLInputElement>("#lt-bg-dim");
  if (dim) dim.oninput = () => House.setFade(+dim.value);
}

function stepPhoto(): string {
  const bg = House.layout().background;
  return `${devices.length ? "" : `<div class="warn">No lights found yet. Find them on the <a href="#lights">Lights screen</a> first, so each run on the house can be matched to a real light. You can also add the photo now.</div>`}
    <p>The photo is your picture of the house. You will click along the lights on it, so there is nothing to draw.</p>
    ${bg ? `<div class="thumb"><img src="${esc(bg)}" alt="Your house photo"></div>
      <div class="row sb"><span class="tk">${ic("check")}Your photo</span><button class="link danger" data-hg="removePhoto">Remove</button></div>` : ""}
    <div class="btns"><button class="btn" data-hg="pick">${ic("photo")}${bg ? "Use a different photo" : "Choose a photo"}</button></div>
    ${bg ? `<label class="fld">Dim the photo so the lights stand out
      <input type="range" id="lt-bg-dim" min="0" max="100" value="${100 - (House.layout().bgOpacity ?? 60)}"></label>` : ""}
    <p class="faint">Best photo: from the street, straight on, whole roofline in the frame. Dusk makes the lights easy to see.</p>
    <details class="tuck"><summary>No good photo? Draw the house instead</summary><div class="in">
      <p class="faint">Sketch an outline, roof lines, windows and labels with the drawing tools. You can also draw on top of a photo.</p>
      <button class="btn" data-hg="palette">${ic("pencil")}${pal.hidden ? "Open" : "Hide"} drawing tools</button></div></details>
    <div class="row end"><button class="btn primary" data-hg="next">Next: trace the lights</button></div>`;
}

function stepTrace(I: Info): string {
  const d = House.draft(), cur = d?.type === "string" ? d.id : undefined, nx = I.runs.find(f => !House.traced(f));
  return `<p><b>Click along each run of lights on the photo</b>, one end to the other, one click per corner. Double-click the far end.</p>
    <div class="runs">${I.runs.map(f => runRow(f, cur === f.id ? `<span class="tag warn">tracing…</span>`
      : House.traced(f) ? (House.selected() === f.id ? `<span class="btn small" data-hg="trace" data-id="${f.id}">Trace again</span>` : `<span class="tk">${ic("check")}</span>`)
      : `<span class="btn small ${nx === f && !cur ? "primary" : ""}" data-hg="trace" data-id="${f.id}">Trace</span>`, cur === f.id ? "now" : "")).join("")}</div>
    <p class="faint">${nx ? `${I.runs.length - I.tr} not traced yet. Press Trace, then click along it on the photo.`
      : I.runs.length ? "All traced. Click any run to adjust it: drag the white dots, or double-click the line for a new corner." : "No lights yet. Add a string and click along it on the photo."}</p>
    <div class="btns"><button class="btn small" data-hg="addRun">${ic("plus")}Another string</button><button class="btn small" data-hg="addTree">${ic("tree")}A light tree</button><button class="btn small" data-hg="addSingle">${ic("flood")}A single light</button></div>
    <div class="row sb"><button class="btn ghost" data-hg="back">Back</button><button class="btn ${nx ? "" : "primary"}" data-hg="next">Next: match the lights</button></div>`;
}

function stepMatch(I: Info): string {
  const L = I.runs.filter(House.traced), nx = L.find(f => !(f.confirmed && f.deviceId));
  return `<p><b>Tell the app which real lights each run is.</b> Pick a run, press Blink, and look at the house. If the wrong lights blink, change where it starts or how many lights it has.</p>
    <div class="runs">${L.map(f => runRow(f, f.confirmed && f.deviceId ? `<span class="tk">${ic("check")}seen</span>`
      : `<span class="btn small ${nx === f ? "primary" : ""}" data-hg="blink" data-id="${f.id}">${ic("blink")}Blink</span>`)).join("")}</div>
    ${I.runs.length > L.length ? `<p class="faint">${I.runs.length - L.length} not traced yet. <button class="link" data-hg="goStep" data-n="2">Go back and trace</button></p>` : ""}
    ${I.pr.length ? `<div class="warn">${I.pr.map(p => esc(p.text)).join("<br>")}</div>` : ""}
    <p class="faint">The strip under the photo is the real string laid flat, light 1 on the left. Each run owns a stretch of it.</p>
    <div class="row sb"><button class="btn ghost" data-hg="back">Back</button><button class="btn ${nx ? "" : "primary"}" data-hg="next">Next: check it</button></div>`;
}

function stepCheck(I: Info): string {
  const c = (ok: boolean, t: string, s: string, n: number) =>
    `<button class="gchk ${ok ? "" : "bad"}" data-hg="goStep" data-n="${n}"><span class="m">${ok ? ic("check") : "!"}</span><span>${t}<small>${s}</small></span></button>`;
  return `<p>Last look. Run the light along the whole house: it should travel from the first bulb to the last without jumping.</p>
    <div class="btns"><button class="btn primary" data-hg="test" data-kind="chase">Run along the house</button>
      <button class="btn" data-hg="test" data-kind="seq">Blink each in turn</button>
      ${currentTest() ? `<button class="btn danger" data-hg="stopTest">Stop</button>` : ""}</div>
    <div class="checks">${c(I.done[0], "Photo", House.layout().background ? "Your photo" : "No photo. A drawn outline is fine too.", 1)}
    ${c(I.done[1], `${I.tr} of ${I.runs.length} runs traced`, I.done[1] ? "Every run is on the picture." : "Runs not on the picture will not show in previews.", 2)}
    ${c(I.done[2], `${I.ok} of ${I.runs.length} seen blinking`, I.done[2] ? "Every run is matched to real lights." : "Blink the rest to be sure they are the right lights.", 3)}
    ${c(!I.pr.length, I.pr.length ? "Lights that do not add up" : "Every light is used once", I.pr.length ? I.pr.map(p => esc(p.text)).join(" ") : "No gaps, no overlaps on any controller.", 3)}</div>
    <div class="row sb"><button class="btn ghost" data-hg="back">Back</button><button class="btn good" data-hg="done">${ic("check")}Looks right, finish</button></div>`;
}

// ------------------------------------------------------------ the banner over the photo
function renderBanner() {
  const d = House.draft(), t = currentTest(), tool = House.tool();
  let b = "";
  if (tool === "string" || tool === "line") {
    // tracing (also in 3D, where strings are placed by clicking on the house)
    const it = d?.id ? House.item(d.id) : undefined, nm = it ? esc(it.name) : tool === "line" ? "a line" : "a new string", n = d?.points || 0;
    b += `<span class="pill">${tool === "line" ? "Drawing" : "Tracing"} <b>${nm}</b> · ${n ? `${n} ${n > 1 ? "points" : "point"}. Click the next corner; double-click the far end.`
      : tool === "line" ? "click where it starts." : "click one end of the lights to start."}</span>
      ${n ? `<button class="dbtn" data-hg="popPoint">Undo point</button>` : ""}${n > 1 ? `<button class="dbtn pri" data-hg="finish">Finish</button>` : ""}
      <button class="dbtn" data-hg="cancel">Cancel</button>`;
  } else if (tool !== "select" && !House.is3D()) {
    b += `<span class="pill"><b>${TOOL_NAMES[tool] || tool}</b> · ${TOOL_HINTS[tool] || ""}</span><button class="dbtn" data-hg="tool" data-t="select">Done</button>`;
  }
  if (t) {
    const now = t.kind === "seq" ? seqNow() : null;
    const what = t.id ? `<b>${esc(t.name)}</b>` : t.kind === "chase" ? "<b>the whole house</b>" : now ? `· now <b>${esc(now.name)}</b>` : "";
    b += `<span class="pill test"><i class="livedot"></i>${TEST_WORDS[t.kind]} ${what} on the real lights</span><button class="dbtn" data-hg="stopTest">Stop</button>`;
  }
  banner.innerHTML = b;
}

// ------------------------------------------------------------ drawing tools (docked under the column, off by default)
function setPalette(open: boolean) {
  pal.hidden = !open;
  $("#hg-tools-btn").classList.toggle("on", open);
  try { localStorage.setItem("lc-house-tools", open ? "1" : "0"); } catch { /* private mode */ }
}

// ------------------------------------------------------------ actions
function stepEnter() {
  if (House.draft() || House.tool() !== "select") House.setTool("select");
  saveMode();
  if (House.step === 3) {
    const nx = House.layout().fixtures.find(f => House.traced(f) && !(f.confirmed && f.deviceId));
    if (nx && !matchMedia("(max-width: 760px)").matches) { House.select(nx.id, true); return; }
  }
  if (House.step !== 2 && House.selected()) House.select(null);
  House.fit();
  House.refresh();
}

const A: Record<string, (el: HTMLElement) => void> = {
  goStep: el => { House.mode = "setup"; House.step = +(el.dataset.n || 1); stepEnter(); },
  next: () => { House.step = Math.min(4, House.step + 1); stepEnter(); },
  back: () => { House.step = Math.max(1, House.step - 1); stepEnter(); },
  skip: () => { House.mode = "tidy"; saveMode(); if (House.draft()) House.cancelDraft(); House.refresh(); },
  again: () => { House.mode = "setup"; House.step = 1; stepEnter(); },
  done: () => { House.mode = "tidy"; saveMode(); House.select(null); House.fit(); toast("Saved. The Sets screen is now just for small changes."); },
  pick: () => House.pickPhoto(),
  removePhoto: () => { House.removePhoto(); },
  palette: () => { setPalette(pal.hidden); if (!pal.hidden && House.is3D()) House.set3D(false); House.refresh(false); },
  tool: el => House.setTool(el.dataset.t || "select"),
  trace: el => House.startTrace(el.dataset.id || null),
  addRun: () => House.startTrace(null),
  toggleGroup: el => {
    const k = el.dataset.dev || "", shut = collapsed(), i = shut.indexOf(k);
    if (i >= 0) shut.splice(i, 1); else shut.push(k);
    try { localStorage.setItem(COLLAPSED, JSON.stringify(shut)); } catch { /* private mode */ }
    renderGuide();
  },
  addTo: el => { pendingAdd = { deviceId: el.dataset.dev || "", jump: el.dataset.jump === "1" }; House.startTrace(null); },
  addTree: () => { House.setTool("tree"); toast(House.is3D() ? "Click the ground where the tree stands." : "Drag a box on the photo where the tree stands."); },
  addSingle: () => { House.setTool("single"); toast("Click on the photo where the light goes."); },
  sel: el => House.select(el.dataset.id || null, House.mode === "setup" && House.step === 3 || matchMedia("(max-width: 760px)").matches),
  blink: el => {
    const f = House.item(el.dataset.id);
    if (!f) return;
    if (!House.traced(f)) { House.startTrace(f.id); return; }
    if (House.selected() !== f.id) House.select(f.id, House.mode === "setup" && House.step === 3 || matchMedia("(max-width: 760px)").matches);
    runTest("blink", f);
  },
  test: el => { runTest(el.dataset.kind as TestKind, null); },
  stopTest: () => { stopTest(); },
  popPoint: () => House.popPoint(),
  finish: () => House.finishDraft(),
  cancel: () => House.cancelDraft(),
};
view.addEventListener("click", ev => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-hg]");
  if (!el || (el as HTMLButtonElement).disabled || !view.contains(el)) return;
  ev.preventDefault();
  if (el.dataset.hg === "sel" && (ev.ctrlKey || ev.metaKey || ev.shiftKey) && el.dataset.id) { House.toggleMulti(el.dataset.id); return; }   // Ctrl-click: several runs
  A[el.dataset.hg || ""]?.(el);
});
$("#hg-tools-btn").onclick = () => A.palette($("#hg-tools-btn"));

// "Add a light": a string, a tree or a single light (a floodlight)
const addBtn = $("#hg-add-btn"), addMenu = $("#hg-add-menu");
function addMenuOpen(open: boolean) { addMenu.hidden = !open; addBtn.setAttribute("aria-expanded", String(open)); }
addBtn.onclick = () => addMenuOpen(addMenu.hidden);
addMenu.addEventListener("click", ev => {
  const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-add]");
  if (!b) return;
  addMenuOpen(false);
  ({ string: A.addRun, tree: A.addTree, single: A.addSingle } as Record<string, (el: HTMLElement) => void>)[b.dataset.add || ""]?.(b);
});
document.addEventListener("pointerdown", ev => { if (!addMenu.hidden && !(ev.target as HTMLElement).closest(".hg-addwrap")) addMenuOpen(false); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !addMenu.hidden) { addMenuOpen(false); addBtn.focus(); } });

// a run or a jump added from a group: the string traced next is put on that light, after the lights already used
let pendingAdd: { deviceId: string; jump: boolean } | null = null;

// after a string is traced: in step 2, go on to the next one not on the photo yet
House.afterTrace = (f, isNew) => {
  if (pendingAdd && isNew) {
    const { deviceId, jump } = pendingAdd;
    pendingAdd = null;
    const dev = House.deviceById(deviceId), mine = House.layout().fixtures.filter(g => g.deviceId === deviceId && g.id !== f.id && !!g.jump === jump);
    f.deviceId = deviceId; f.offset = House.nextFree(deviceId); f.confirmed = false;
    if (jump) f.jump = true;
    f.name = `${dev?.name || "Light"} ${jump ? "jump" : "run"} ${mine.length + 1}`;
    House.commit(true);
    toast(`${f.name} is on the photo. Set its first light and how many below.`);
    return;
  }
  if (House.mode === "setup" && House.step === 2 && !isNew) {
    const nx = House.layout().fixtures.find(g => !House.traced(g));
    if (nx) { toast(`${f.name} is on. Next: ${nx.name}`); House.startTrace(nx.id); return; }
  }
  toast(House.mode === "setup" && House.step === 2 && House.layout().fixtures.every(House.traced)
    ? "All traced. Next, match them to the real lights." : `${f.name} is on the photo`);
};

House.onRefresh(() => { if (pendingAdd && !House.draft()) pendingAdd = null; renderGuide(); renderBanner(); });
onTestChange(() => { renderBanner(); if (House.mode === "setup" && House.step === 4) renderGuide(); });

// ------------------------------------------------------------ Ctrl+K
const toHouse = () => { if ($("#view-layout").classList.contains("hidden")) showView("layout"); };
const hasLinked = () => House.layout().fixtures.some(f => f.deviceId && House.traced(f));
addCommands([
  { id: "house-colors", group: "Sets", label: "Show each run in its color on the real lights", keywords: "test real lights house colour", when: hasLinked, run: () => { toHouse(); runTest("colors", null); } },
  { id: "house-seq", group: "Sets", label: "Blink each light string in turn", keywords: "test real lights house", when: hasLinked, run: () => { toHouse(); runTest("seq", null); } },
  { id: "house-chase", group: "Sets", label: "Run a light along the whole house", keywords: "test real lights check direction", when: hasLinked, run: () => { toHouse(); runTest("chase", null); } },
  { id: "house-stop-test", group: "Sets", label: "Stop the light test", keywords: "house blink", when: () => !!currentTest(), run: () => stopTest() },
  { id: "house-setup", group: "Sets", label: "Go through the house setup steps again", keywords: "guide steps trace match help tutorial getting started", run: () => { toHouse(); A.again(view); } },
  { id: "house-tools", group: "Sets", label: "Open the drawing tools", keywords: "palette outline line rectangle label pencil", run: () => { toHouse(); setPalette(true); House.refresh(false); } },
]);
addCommandSource(() => House.layout().fixtures.filter(f => f.deviceId && House.traced(f)).map(f => ({
  id: "house-blink-" + f.id, group: "Sets", label: `Blink ${f.name} on the house`, keywords: "test find light string",
  run: () => { toHouse(); House.select(f.id, true); runTest("blink", f); },
})));
