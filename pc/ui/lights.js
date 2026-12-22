// Shared by the PC's own pages: talking to the program, and the lights' colors as they change.
const $ = (s) => document.querySelector(s);
const SWATCHES = [["Red", "#ff0000"], ["Orange", "#ff5a00"], ["Amber", "#ff8c32"], ["Green", "#00ff28"], ["Cyan", "#00ffd0"], ["Blue", "#0050ff"], ["Purple", "#8000ff"], ["Pink", "#ff0080"], ["White", "#ffffff"]];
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
