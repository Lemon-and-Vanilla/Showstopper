// Shared by the PC's own pages: talking to the program, the lights' colors as they change, how each device is drawn,
// and the little moving pictures of the effects.
const $ = (s) => document.querySelector(s);
const SWATCHES = [["Red", "#ff0000"], ["Orange", "#ff5a00"], ["Amber", "#ff8c32"], ["Yellow", "#ffd000"], ["Green", "#00ff28"], ["Cyan", "#00ffd0"], ["Sky", "#00a0ff"], ["Blue", "#0030ff"], ["Purple", "#8000ff"], ["Pink", "#ff0080"], ["White", "#ffffff"]];
const el = (tag, attrs = {}, ...kids) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids); return e; };
const html = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
async function api(path, body) {
  const r = await fetch("/api/" + path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
/** Redrawing swaps the pieces for new ones: the keyboard's place is kept by what the piece is for (data-key) */
function keepFocus(box, redraw) {
  const key = box.contains(document.activeElement) && document.activeElement.getAttribute("data-key");
  redraw();
  if (key) box.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}
/** Calls `show` with every light's colors, as often as they change (about 30 times a second) while the page is in view */
async function watchLights(show) {
  let last = "";
  for (;;) {
    let wait = 10;
    try {
      const text = await (await fetch("/api/live")).text();
      if (text !== last) { last = text; show(JSON.parse(text).frame); }
    } catch { wait = 500; /* the program is restarting */ }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, wait)));
  }
}

// ---- controls, made of the shared style's pieces
const put = (e, key, more = {}) => { e.setAttribute("data-key", key); for (const k in more) e.setAttribute(k, more[k]); return e; };
const button = (key, textContent, onclick, more = {}, className = "btn small") => put(html("button", { type: "button", className, textContent, onclick }), key, more);
const icon = (d) => el("svg", { class: "ic", viewBox: "0 0 24 24", "aria-hidden": "true" }, el("path", { d }));
/** A row of choices, one of them on: [value, text, icon?] */
function seg(key, label, choices, value, pick, full = true) {
  return html("div", { className: full ? "seg full" : "seg", role: "group", ariaLabel: label }, ...choices.map(([v, text, d]) => {
    const b = put(html("button", { type: "button", onclick: () => pick(v) }), `${key} ${v}`, { "aria-pressed": v === value });
    if (d) b.append(icon(d));
    b.append(text);
    return b;
  }));
}
/** A slider with what it is and its value over it. `moving` is told while it moves, `done` when it's let go. */
function slider(key, name, [min, max, step], value, words, done, moving) {
  const s = put(html("input", { type: "range", id: "s-" + key, min, max, step, value }), key), said = html("b", { textContent: words(+value) });
  s.oninput = () => { said.textContent = words(+s.value); moving?.(+s.value); };
  s.onchange = () => done(+s.value);
  return html("label", { className: "fld" }, html("span", { className: "kv" }, html("span", { textContent: name }), said), s);
}
/** Something in the side panel is being filled in or dragged: not the moment to draw it anew. One that only still has the
 *  keyboard's place after its change doesn't count, or the page would stop following changes made elsewhere. */
let filling = null;
for (const type of ["click", "input"]) addEventListener(type, (e) => { if (e.target.matches?.("#panel input:not([type=range]), #panel select")) filling = e.target; });
for (const type of ["change", "focusout"]) addEventListener(type, () => { filling = null; });
const inUse = () => !!filling?.isConnected || !!document.querySelector("#panel input:active");
/** An on/off switch with what it does beside it */
const toggle = (key, text, on, change) => html("label", { className: "kv" }, html("span", { textContent: text }), html("span", { className: "switch" }, put(html("input", { type: "checkbox", checked: on, onchange: (e) => change(e.target.checked) }), key), html("span")));
const section = (title, ...kids) => html("section", { className: "sec" }, ...(title ? [html("div", { className: "eyebrow", textContent: title })] : []), ...kids);
/** A round button for any color */
function anyColor(key, value, pick, className = "sw any", title = "Any color") {
  const i = put(html("input", { type: "color", value, title, ariaLabel: title }), key);
  i.onchange = () => pick(i.value);
  return html("span", { className }, i);
}
function swatches(key, value, pick, more = []) {
  return html("div", { className: "swatches" }, ...[...SWATCHES, ...more].map(([name, c]) => {
    const b = button(`${key} ${name}`, "", () => pick(c), { title: name, "aria-label": name, "aria-pressed": c === value }, c === "#000000" ? "sw eraser" : "sw");
    if (c !== "#000000") b.style.background = c;
    return b;
  }), anyColor(key + " any", value, pick));
}

// ---- colors
const rgbOf = (c) => { const n = parseInt(c.replace("#", ""), 16) || 0; return [n >> 16, n >> 8 & 255, n & 255]; };
const hexOf = (c) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
const blend = (a, b, k) => { const x = rgbOf(a), y = rgbOf(b); return hexOf(x.map((v, i) => v + (y[i] - v) * k)); };
/** A full, bright color; `k` goes round the color wheel once from 0 to 1 */
const wheel = (k) => hexOf([0, 1 / 3, 2 / 3].map((o) => 255 * Math.min(1, Math.max(0, Math.abs((((k - o) % 1) + 1) % 1 - .5) * 6 - 1))));
const PALETTES = [["Rainbow", ["#ff0000", "#ffb000", "#38ff00", "#00ffd0", "#0040ff", "#c000ff"]], ["Sunset", ["#ff2a00", "#ff7a00", "#ff0070", "#5a00c8"]], ["Ocean", ["#001aff", "#0080ff", "#00ffd5"]],
  ["Fire", ["#ff0000", "#ff5000", "#ffb400"]], ["Aurora", ["#00ff6a", "#00d0ff", "#7a00ff"]], ["Candy", ["#ff0080", "#ff70c0", "#40c8ff"]], ["Forest", ["#00ff2a", "#7dff00", "#008a2e"]], ["Lava lamp", ["#7a00ff", "#ff00c8", "#ff5a00"]],
  ["Ice", ["#ffffff", "#80d8ff", "#0060ff"]], ["Gold", ["#ff8c00", "#ffd060", "#ff5a00"]], ["Vapor", ["#ff00d4", "#7a3cff", "#00e5ff"]], ["Christmas", ["#ff0000", "#00ff20", "#ffffff"]]];
const barOf = (colors, sharp) => colors.length < 2 ? colors[0] : `linear-gradient(90deg, ${sharp ? colors.map((c, i) => `${c} ${i / colors.length * 100}% ${(i + 1) / colors.length * 100}%`).join() : colors.join()})`;
/** A row of colors that can each be changed, with one more or one fewer */
function stops(key, colors, change) {
  const put1 = (i, c) => change(colors.map((v, k) => k === i ? c : v));
  const row = html("div", { className: "stops" }, ...colors.map((c, i) => { const s = anyColor(`${key} ${i}`, c, (v) => put1(i, v), "stop", `Color ${i + 1}`); s.style.background = c; return s; }));
  if (colors.length < 12) row.append(button(key + " more", "+", () => change([...colors, colors.length % 2 ? "#ffffff" : wheel(Math.random())]), { "aria-label": "Add a color", title: "Add a color" }));
  if (colors.length > 1) row.append(button(key + " fewer", "−", () => change(colors.slice(0, -1)), { "aria-label": "Take the last color off", title: "Take the last color off" }));
  return row;
}
/** Palettes to pick from: the ready-made ones and the owner's own. `drop` takes one of the owner's off. */
function paletteGrid(key, value, mine, pick, drop) {
  const same = JSON.stringify(value);
  const one = (name, colors, k) => {
    const bar = html("span", { className: "bar" }), b = put(html("button", { type: "button", className: "pal", title: name, onclick: () => pick([...colors]) }, bar, html("span", { textContent: name })), `${key} ${k}`, { "aria-pressed": JSON.stringify(colors) === same });
    bar.style.background = barOf(colors);
    return b;
  };
  return html("div", { className: "pals" }, ...PALETTES.map(([name, colors]) => one(name, colors, name)), ...mine.map((p) => {
    const b = one(p.name, p.colors, p.id);
    return drop ? put(html("span", { className: "saved" }, b, button("drop " + p.id, "×", () => drop(p), { "aria-label": `Remove ${p.name}`, title: "Remove" }, "x")), "own " + p.id, { "data-saved": p.name }) : b;
  }));
}

// ---- where each key is on a full-size keyboard: x, y, width, height, in key widths
const KEYS = {};
{
  const row = (y, x, ...keys) => { for (const k of keys) { if (typeof k === "number") { x += k; continue; } const [name, w = 1, h = 1] = [].concat(k); KEYS[name] = [x, y, w, h]; x += w; } };
  row(0, 0, "Escape", 1, "F1", "F2", "F3", "F4", .5, "F5", "F6", "F7", "F8", .5, "F9", "F10", "F11", "F12", .25, "Print Screen", "Scroll Lock", "Pause/Break");
  row(1.5, 0, "`", ..."1234567890-=", ["Backspace", 2], .25, "Insert", "Home", "Page Up", .25, "Num Lock", "Number Pad /", "Number Pad *", "Number Pad -");
  row(2.5, 0, ["Tab", 1.5], ..."QWERTYUIOP[]", ["\\ (ANSI)", 1.5], .25, "Delete", "End", "Page Down", .25, "Number Pad 7", "Number Pad 8", "Number Pad 9", ["Number Pad +", 1, 2]);
  row(3.5, 0, ["Caps Lock", 1.75], ..."ASDFGHJKL;'", ["Enter", 2.25], 3.5, "Number Pad 4", "Number Pad 5", "Number Pad 6");
  row(4.5, 0, ["Left Shift", 2.25], ..."ZXCVBNM,./", ["Right Shift", 2.75], 1.25, "Up Arrow", 1.25, "Number Pad 1", "Number Pad 2", "Number Pad 3", ["Number Pad Enter", 1, 2]);
  row(5.5, 0, ["Left Control", 1.25], ["Left Windows", 1.25], ["Left Alt", 1.25], ["Space", 6.25], ["Right Alt", 1.25], ["Right Windows", 1.25], ["Right Fn", 1.25], ["Right Control", 1.25], .25, "Left Arrow", "Down Arrow", "Right Arrow", .25, ["Number Pad 0", 2], "Number Pad .");
}
/** The GMMK 3 100% (it has a light under its logo): the same but for these, and its F keys sit a little closer */
const GMMK3 = { ...Object.fromEntries(Object.entries(KEYS).map(([k, [x, y, ...size]]) => [k, [x, y && y - .25, ...size]])) };
[GMMK3["Right Fn"], GMMK3.Menu] = [GMMK3["Right Windows"], GMMK3["Right Fn"]];
/** The lights down a keyboard's sides, from the top */
const EDGE = /^(Left|Right) edge (\d+)$/;
/** What a device's lights are called when they're counted */
const bulbWord = (l) => l.shape === "grid" && !l.keys?.some((k) => EDGE.test(k)) ? "keys" : l.px?.length === 1 ? "light" : "lights";
const SHORT = { Escape: "Esc", "Print Screen": "PrtSc", "Scroll Lock": "ScrLk", "Pause/Break": "Pause", Backspace: "Back", Insert: "Ins", "Page Up": "PgUp", "Page Down": "PgDn", Delete: "Del", "Num Lock": "Num", "Caps Lock": "Caps", "Left Shift": "Shift", "Right Shift": "Shift", "Left Control": "Ctrl", "Right Control": "Ctrl", "Left Windows": "Win", "Right Windows": "Win", "Left Alt": "Alt", "Right Alt": "Alt", "Right Fn": "Fn", "Up Arrow": "↑", "Down Arrow": "↓", "Left Arrow": "←", "Right Arrow": "→", "\\ (ANSI)": "\\", Space: "" };

/** A point on the edge of a monitor `W` by `H`, `d` of the way round, clockwise from the bottom left */
function edge(d, W, H) {
  const at = ((d % 1) + 1) % 1 * 2 * (W + H);
  if (at < H) return [0, H - at];
  if (at < H + W) return [at - H, 0];
  if (at < 2 * H + W) return [W, at - H - W];
  return [W - (at - 2 * H - W), H];
}
const boxPath = (x, y, w, h, r) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`;
const circlePath = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const BODY = { fill: "#15191d", stroke: "#2a3038" }, DEEP = { fill: "#0b0d10", stroke: "#3a4148" };
const CAP = "#14171b";
const drawings = new Map();
/** How a device looks from the front: the picture's box, what is behind its lights, and each light
 *  ({i, name, text, size, x, y, d} with `line`: its width, when it's a stretch of a strip) */
function drawingOf(l) {
  const n = l.px.length, key = `${l.id} ${l.shape} ${n}`;
  if (drawings.has(key)) return drawings.get(key);
  const back = [], bits = [];
  let box;
  if (l.shape === "grid") {
    const LOGO = "Indicator LED", gmmk = l.keys?.includes(LOGO), at = gmmk ? GMMK3 : KEYS;
    const [rows, cols] = l.grid, U = 40, known = l.keys?.some((k) => KEYS[k]), [w, h] = known ? [22.5, gmmk ? 6.25 : 6.5] : [cols, rows];
    const edged = l.keys?.some((k) => EDGE.test(k)), side = 14; // lights down both sides of the case
    const [mx, my] = gmmk ? [18, 26] : [12, 12], out = edged ? side + 12 : 8; // how far the case goes past its keys, and the picture past the case
    box = [-mx - out, -my - 8, w * U + 2 * (mx + out), h * U + 2 * my + 16];
    back.push({ d: boxPath(-mx, -my, w * U + 2 * mx, h * U + 2 * my, 12), ...BODY });
    const badge = { x: 20.15 * U, y: -my + 6, w: 38, h: 58 }, knob = { x: 22 * U - 4, y: 9, r: 20 };
    if (gmmk) back.push({ d: boxPath(badge.x, badge.y, badge.w, badge.h, 4), ...DEEP }, { d: circlePath(knob.x, knob.y, knob.r), ...DEEP }, { d: circlePath(knob.x, knob.y, knob.r - 5), ...BODY });
    l.px.forEach((_, i) => {
      const name = l.keys ? l.keys[i] : `Light ${i + 1}`;
      if (!name) return;
      const [, left, nth] = EDGE.exec(name) || [];
      if (nth) {
        const tall = (h * U + 2 * my - 16) / 10, x = left === "Left" ? -mx - side - 4 : w * U + mx + 4, y = -my + 8 + (nth - 1) * tall;
        return bits.push({ i, name, text: "", size: 10, x: x + side / 2, y: y + tall / 2, d: boxPath(x, y + 1.5, side, tall - 3, 4) });
      }
      if (gmmk && name === LOGO) { // a small bar low on the badge
        const w = badge.w - 14, x = badge.x + 7, y = badge.y + badge.h - 18;
        return bits.push({ i, name: "Light under the logo", text: "", size: 10, x: x + w / 2, y: y + 5, d: boxPath(x, y, w, 10, 5) });
      }
      const [x, y, kw, kh] = at[name] || [i % cols, Math.floor(i / cols) + (i >= cols && known ? .5 : 0), 1, 1];
      const text = SHORT[name] ?? name.replace("Number Pad ", "").replace("Light ", "");
      const key = { i, name, text, size: text.length > 3 ? 10 : 14, x: (x + kw / 2) * U, y: (y + kh / 2) * U, d: boxPath(x * U + 2, y * U + 2, kw * U - 4, kh * U - 4, 5) };
      // dark caps with a rim that glows, most of it at the front
      if (gmmk) Object.assign(key, { cap: boxPath(x * U + 5, y * U + 3, kw * U - 10, kh * U - 14, 4), textY: y * U + 3 + (kh * U - 14) / 2, size: text.length > 3 ? 9 : text.length > 2 ? 11 : 13 });
      bits.push(key);
    });
  } else if (l.shape === "loop") {
    const W = 800, H = 450, gap = .006;
    box = [-60, -50, W + 120, H + 100];
    l.px.forEach((_, i) => {
      // a stretch of the strip, bent where it goes round a corner
      const a = i / n + gap, b = (i + 1) / n - gap, bends = [H, H + W, 2 * H + W].map((v) => v / (2 * (W + H))).filter((v) => v > a && v < b);
      const [x, y] = edge((a + b) / 2, W, H);
      bits.push({ i, name: `Light ${i + 1}`, text: i + 1, size: 15, x, y, line: 40, d: "M" + [a, ...bends, b].map((d) => edge(d, W, H).map((v) => +v.toFixed(1)).join(" ")).join("L") });
    });
    back.push({ d: boxPath(26, 26, W - 52, H - 52, 8), ...DEEP, front: true });
  } else if (l.shape === "ring") {
    const R = 170, r = Math.min(26, Math.PI * R / n * .8);
    box = [-225, -225, 450, 450];
    back.push({ d: boxPath(-215, -215, 430, 430, 26), ...BODY }, { d: circlePath(0, 0, 136), ...DEEP });
    for (let k = 0; k < 9; k++) {
      const [s, c] = [Math.sin(k * Math.PI / 4.5), Math.cos(k * Math.PI / 4.5)], p = (x, y) => `${(x * c - y * s).toFixed(1)} ${(x * s + y * c).toFixed(1)}`;
      back.push({ d: `M${p(0, -34)}C${p(46, -62)} ${p(62, -100)} ${p(40, -128)}C${p(20, -126)} ${p(-4, -80)} ${p(0, -34)}z`, fill: "#20262b", stroke: "none" });
    }
    back.push({ d: circlePath(0, 0, 38), ...BODY });
    l.px.forEach((_, i) => {
      const t = i / n * 2 * Math.PI, x = R * Math.sin(t), y = -R * Math.cos(t);
      bits.push({ i, name: `Light ${i + 1}`, text: i + 1, size: Math.min(14, r), x, y, d: circlePath(x, y, r) });
    });
  } else if (l.id === "pc-mouse" && n === 6) { // seen from above: the wheel with the front of both sides, then five stretches down both sides to the back
    const m = { w: 200, h: 340 }, side = 22, top = 110, tall = 40;
    box = [-20, -10, m.w + 40, m.h + 20];
    back.push({ d: boxPath(0, 0, m.w, m.h, 90), ...BODY }, { d: `M${m.w / 2} 0v${top + 30}M0 ${top + 30}q${m.w / 2} 30 ${m.w} 0`, fill: "none", stroke: DEEP.stroke });
    bits.push({ i: 0, name: "Wheel and the front of both sides", text: 1, size: 12, x: m.w / 2, y: 70, d: boxPath(m.w / 2 - 13, 40, 26, 60, 12) + boxPath(4, top - tall + 2, side, tall - 4, 6) + boxPath(m.w - 4 - side, top - tall + 2, side, tall - 4, 6) }); // it also lights the front of both sides
    for (let i = 1; i < n; i++) {
      const y = top + (i - 1) * tall;
      bits.push({ i, name: `Light ${i + 1}, on both sides`, text: i + 1, size: 12, x: 4 + side / 2, y: y + tall / 2, d: boxPath(4, y + 2, side, tall - 4, 6) + boxPath(m.w - 4 - side, y + 2, side, tall - 4, 6) });
    }
  } else {
    box = [-10, 0, n * 40 + 20, Math.max(80, n * 8)];
    const y = box[3] / 2;
    l.px.forEach((_, i) => bits.push({ i, name: `Light ${i + 1}`, text: i + 1, size: 12, x: i * 40 + 20, y, d: boxPath(i * 40 + 2, y - 18, 36, 36, 6) }));
  }
  const made = { box, back, bits };
  drawings.set(key, made);
  return made;
}
const colorsIn = (text) => { const out = []; for (let i = 0; i + 6 <= (text || "").length; i += 6) out.push("#" + text.slice(i, i + 6)); return out; };

/** A canvas's pen, with the canvas as sharp as the screen; null while it isn't shown */
function penOf(cv) {
  const k = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return null;
  if (cv.width !== Math.round(w * k) || cv.height !== Math.round(h * k)) { cv.width = Math.round(w * k); cv.height = Math.round(h * k); }
  const pen = cv.getContext("2d");
  pen.setTransform(k, 0, 0, k, 0, 0);
  pen.clearRect(0, 0, w, h);
  return [pen, w, h];
}
const paths = new Map();
const pathOf = (d) => { let p = paths.get(d); if (!p) paths.set(d, p = new Path2D(d)); return p; };
/** The light around a device's bulbs, falling off softly: drawn tiny and blurred there, which costs next to nothing */
let haze = null;
function drawHaze(pen, l, colorOf, box, bits, k) {
  haze ||= document.createElement("canvas").getContext("2d");
  const small = k / 8, room = 20 / k; // it reaches 20 pixels past the picture
  box = [box[0] - room, box[1] - room, box[2] + 2 * room, box[3] + 2 * room];
  [haze.canvas.width, haze.canvas.height] = [Math.ceil(box[2] * small), Math.ceil(box[3] * small)]; // (this empties it too)
  haze.filter = `blur(${Math.max(1, 15 * small)}px)`;
  haze.setTransform(small, 0, 0, small, -box[0] * small, -box[1] * small);
  for (const b of bits) {
    haze.fillStyle = haze.strokeStyle = colorOf(b) || "#000000";
    haze.lineWidth = b.line ? b.line * 1.3 : 18;
    haze.stroke(pathOf(b.d));
    if (!b.line) haze.fill(pathOf(b.d));
  }
  pen.save();
  pen.globalCompositeOperation = "screen";
  pen.globalAlpha = l.shape === "grid" ? .5 : .8;
  pen.drawImage(haze.canvas, box[0], box[1], haze.canvas.width / small, haze.canvas.height / small);
  pen.restore();
}
/** Draws a device with its picture's box fitted to `[x, y, w, h]`. `colorOf(bit)`: "#rrggbb". `soft`: for a large picture. */
function drawDevice(pen, l, colorOf, [x, y, w, h], bare, soft) {
  const { box, back, bits } = drawingOf(l), k = Math.min(w / box[2], h / box[3]);
  pen.save();
  pen.translate(x + (w - box[2] * k) / 2, y + (h - box[3] * k) / 2);
  pen.scale(k, k);
  pen.translate(-box[0], -box[1]);
  const things = (front) => { if (!bare) for (const b of back) if (!!b.front === front) { const p = pathOf(b.d); pen.fillStyle = b.fill; pen.fill(p); if (b.stroke !== "none") { pen.strokeStyle = b.stroke; pen.lineWidth = 3; pen.stroke(p); } } };
  things(false);
  if (soft) drawHaze(pen, l, colorOf, box, bits, k);
  for (const b of bits) {
    const c = colorOf(b), dark = !c || c === "#000000", p = pathOf(b.d);
    pen.fillStyle = pen.strokeStyle = dark ? "#20262b" : c;
    if (!soft && l.shape !== "grid" && !dark) { // light spills around it
      pen.globalAlpha = .28;
      pen.lineWidth = b.line ? b.line * 2 : 26;
      pen.stroke(p);
      pen.globalAlpha = 1;
    }
    if (b.line) { pen.lineWidth = b.line; pen.stroke(p); } else pen.fill(p);
    if (b.cap && k > .3) { pen.fillStyle = CAP; pen.fill(pathOf(b.cap)); } // (too small to tell apart in a small picture)
  }
  things(true);
  pen.restore();
}
/** The whole desk in small. `colorOf(light, bit)`; `screen(pen, x, y, w, h)` draws what's on the monitor. */
function drawDesk(cv, lights, colorOf, screen) {
  const got = penOf(cv);
  if (!got) return;
  const [pen, w, h] = got, k = Math.min(w / 1560, h / 900);
  pen.translate((w - 1560 * k) / 2 + 12 * k, (h - 900 * k) / 2);
  pen.scale(k, k);
  const thing = (d, { fill, stroke }) => { pen.fillStyle = fill; pen.strokeStyle = stroke; pen.lineWidth = 4; pen.fill(pathOf(d)); pen.stroke(pathOf(d)); };
  thing(boxPath(90, 110, 310, 730, 18), { fill: "#1a2027", stroke: "#3a4148" });
  thing(boxPath(112, 132, 266, 686, 10), DEEP);
  thing(boxPath(905, 560, 70, 80, 4), BODY);
  thing(boxPath(820, 628, 240, 18, 8), BODY);
  const rings = [[125, 180, 240, 240], [135, 490, 220, 220]];
  let monitor = false;
  for (const l of lights) {
    const of = (b) => colorOf(l, b);
    if (l.shape === "loop" && !monitor) { monitor = true; drawDevice(pen, l, of, [470, 50, 940, 562]); }
    else if (l.shape === "grid") drawDevice(pen, l, of, [545, 650, 790, 236]);
    else if (l.shape === "ring" && rings.length) drawDevice(pen, l, of, rings.shift(), true);
  }
  if (!monitor) thing(boxPath(528, 98, 824, 474, 12), BODY);
  if (screen) screen(pen, 562, 121, 756, 420);
}

// ---- the effects' moving pictures: the ones the show editor has, and the PC's own, drawn the same way
let films = null;
const filmsReady = Promise.all([api("effects/previews"), api("pc/previews")]).then(([shows, ours]) => {
  films = {};
  for (const [k, v] of [...Object.entries(shows).map(([k, v]) => ["show:" + k, v]), ...Object.entries(ours)]) films[k] = { fps: v.fps, frames: v.frames.map(colorsIn) };
}, () => { /* no pictures: the names still work */ });
const filmAt = (name, t, from = films) => { const f = from?.[name]; return f?.frames.length ? f.frames[Math.floor(t * f.fps) % f.frames.length] : null; };
function drawBulbs(cv, colors) {
  const got = penOf(cv);
  if (!got || !colors) return;
  const [pen, w, h] = got, step = w / colors.length, r = Math.max(1.2, Math.min(step * .36, h * .3));
  colors.forEach((c, i) => {
    const lit = Math.max(...rgbOf(c)), x = step * (i + .5), dot = (size) => { pen.beginPath(); pen.arc(x, h / 2, size, 0, 7); pen.fill(); };
    if (lit > 24) { pen.globalAlpha = .22 * lit / 255; pen.fillStyle = c; dot(r * 2.3); pen.globalAlpha = 1; }
    pen.fillStyle = lit > 6 ? c : "#262a36";
    dot(r);
  });
}
const painters = new WeakMap();
/** Every canvas on the page that moves: `draw(canvas, seconds)`, 15 times a second while it can be seen */
const moving = (cv, draw) => { cv.setAttribute("data-moves", ""); painters.set(cv, draw); return cv; };
/** `own`: gives pictures to use instead of the usual ones, where it has them */
const film = (name, own) => moving(html("canvas", { ariaHidden: "true" }), (cv, t) => drawBulbs(cv, filmAt(name, t, own?.()) || filmAt(name, t)));
/** They move even when Windows is set to less motion: the owner asked for it, and how it moves is what they show */
function drawMoving() {
  const t = performance.now() / 1000;
  document.querySelectorAll("canvas[data-moves]").forEach((cv) => {
    const at = cv.getBoundingClientRect();
    if (at.bottom > 0 && at.top < innerHeight) painters.get(cv)?.(cv, t);
  });
}
(function tick() {
  if (!document.hidden) drawMoving();
  setTimeout(() => requestAnimationFrame(tick), 60);
})();
/** An effect to pick: its moving picture with its name under it, like the show editor's */
const fxCard = (key, name, filmName, on, pick, title, own) => put(html("button", { type: "button", className: "fx-card", title: title || name, onclick: pick }, film(filmName, own), html("span", { textContent: name })), key, { "aria-pressed": on });

const LOOKS = [["pulse", "Pulse", "Swells with the bass"], ["spread", "Spread", "Grows outward when it's loud"], ["wave", "Wave", "Each hit rolls along"],
  ["bars", "Pitch bars", "Low notes to high notes"], ["mirror", "Mirror bars", "Low notes in the middle, high notes at the ends"], ["peaks", "Falling peaks", "Pitch bars with a dot that stays up and sinks"],
  ["beats", "Beat colors", "A new color on every beat"], ["blocks", "Blocks", "Each beat lights the next quarter"], ["bounce", "Bounce", "A ball jumps to the other side on each beat"],
  ["ripple", "Ripple", "Rings spread out on each beat"], ["burst", "Burst", "Each beat goes off somewhere else"], ["sparkle", "Sparkle", "Hits throw sparks"],
  ["rain", "Rain", "Each beat lets drops fall"], ["flames", "Flames", "Fire that flares up with the sound"], ["clouds", "Clouds", "Drifting colors that brighten with the sound"],
  ["chase", "Chase", "A spot runs round, faster when loud"], ["swirl", "Swirl", "Colors spin faster when it's loud"], ["meter", "Level meter", "Fills up, green to red"]];
/** The ready-made effects: name, what it looks like, and its own colors (READY in scenes.rs) */
const READY = { aurora: ["Aurora", "Curtains of northern light", ["#00ff6a", "#00d0ff", "#7a00ff"]], lava: ["Lava lamp", "Blobs that drift and melt together", ["#ff2a00", "#ff00a0", "#ff9000"]], fire: ["Fire", "Flames climbing from the bottom", ["#ff1400", "#ff6000", "#ffc030"]],
  ocean: ["Ocean", "Slow swell with a little foam", ["#0018c0", "#0080ff", "#90fff0"]], sunset: ["Sunset", "Warm colors that drift very slowly", ["#3a00b0", "#ff0070", "#ff6a00", "#ffc040"]], galaxy: ["Galaxy", "Turning arms and twinkling stars", ["#3a00ff", "#d000ff", "#00a0ff"]],
  plasma: ["Plasma", "Colors that flow into each other", ["#ff0080", "#8000ff", "#00c0ff", "#00ff90"]], silk: ["Silk", "Two colors crossing in waves", ["#ff0060", "#0060ff"]], kaleido: ["Kaleidoscope", "The same on both sides, always changing", ["#ff0040", "#ffb000", "#00e0a0", "#6000ff"]],
  rain: ["Rain", "Drops running down", ["#00a0ff", "#60e0ff"]], storm: ["Storm", "Dark clouds, and lightning now and then", ["#1020a0", "#c8d8ff"]], bubbles: ["Bubbles", "Bubbles rising and popping", ["#00ffd0", "#0080ff", "#c060ff"]],
  fireflies: ["Fireflies", "Small lights that come and go", ["#c8ff30", "#ffb020"]], confetti: ["Confetti", "Bright dots in every color", ["#ff0050", "#ffd000", "#00e060", "#0090ff", "#c000ff"]], heartbeat: ["Heartbeat", "Two thumps from the middle", ["#ff0030"]],
  radar: ["Radar", "A beam that sweeps round", ["#00ff50"]], neon: ["Neon signs", "Glowing tubes that buzz now and then", ["#ff00a0", "#00e0ff", "#ffd000", "#7a30ff"]], glitch: ["Glitch", "Blocks that jump out of place", ["#4000c0", "#00ffe0", "#ff0080"]] };
/** What of the PC a light can show */
const GAUGES = { heat: ["Graphics card heat", "From cool to hot as it warms up"], gpu: ["Graphics card work", "How hard the graphics card works"], busy: ["Processor work", "How hard the processor works"] };
/** The name of the moving picture of an effect with colors of its own; null when it moves the light's design */
const filmOf = (fx) => fx?.kind === "scene" ? "ready:" + fx.effect : GAUGES[fx?.kind] ? fx.kind : fx?.effect ? "show:" + fx.effect : null;
const OWN_COLORS = ["beats", "swirl", "meter", "flames", "clouds"]; // looks that have colors of their own

/** Asks for a name in the program's own look; null when it's called off */
function askName(title, value = "") {
  return new Promise((done) => {
    const input = html("input", { type: "text", value, maxLength: 60, required: true, ariaLabel: "Name" });
    const box = html("dialog", { ariaLabel: title }, html("form", { method: "dialog" }, html("h3", { textContent: title }), html("label", {}, "Name", input),
      html("div", { className: "dlg-actions" }, html("button", { type: "button", className: "btn", textContent: "Cancel", onclick: () => box.close() }), html("button", { className: "btn primary", value: "ok", textContent: "Save" }))));
    box.onclose = () => { const name = input.value.trim(); box.remove(); done(box.returnValue === "ok" && name ? name : null); };
    document.body.append(box);
    box.showModal();
    input.select();
  });
}
