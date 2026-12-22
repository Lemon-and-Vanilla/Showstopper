/* "Your colours": the owner's favourite colours, saved on the server (GET / PUT /api/colors) so every browser and
   phone shows the same ones. favRow() draws them next to a colour picker: click one to use it, + saves a colour,
   right-click (or long-press) one to rename, retune or remove it, drag them to reorder. openFavPicker() is the same
   row in a small pop-up, for the Shows editor's colour fields. Every row on the page redraws when the list changes. */
import { esc, toast } from "./app";

export interface FavColor { name: string; hex: string }

let favs: FavColor[] = [];
let loading: Promise<void> | null = null;
const rows = new Set<{ el: HTMLElement; draw: () => void }>();


function redraw() {
  for (const r of rows) if (r.el.isConnected) r.draw(); else rows.delete(r);
}

/** The favourites as they are now (asked for once). */
export const favList = () => { load(); return favs; };

function load() {
  loading ||= fetch("/api/colors").then(r => r.json()).then(d => { favs = d.colors || []; redraw(); })
    .catch(() => { loading = null; });
  return loading;
}

/** `change` is made to the list as the server has it now: another device may have changed it since this page asked. */
async function save(change: (list: FavColor[]) => FavColor[]) {
  const before = favs;
  favs = change(favs);   // shown straight away; put back if the server says no
  redraw();
  try {
    const now = await fetch("/api/colors");
    if (!now.ok) throw new Error(String(now.status));
    const next = change((await now.json()).colors || []);
    const res = await fetch("/api/colors", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ colors: next }) });
    if (!res.ok) throw new Error(String(res.status));
    favs = (await res.json()).colors || next;
  } catch {
    favs = before;
    toast("Couldn't save your colors. Try again in a moment.", true);
  }
  redraw();
}

/** Draws the favourites into `el` (and keeps it up to date). onPick gets "#rrggbb"; current() is the colour + saves. */
export function favRow(el: HTMLElement, onPick: (hex: string) => void, current: () => string) {
  el.classList.add("favs");
  const draw = () => {
    const cur = (current() || "").toLowerCase();
    el.innerHTML = `<span class="favs-l">Your colors</span>` + favs.map((f, i) =>
      `<button type="button" class="sw fav${f.hex === cur ? " on" : ""}" draggable="true" data-fav="${i}" style="background:${f.hex}"
        title="${esc(f.name)} (${f.hex}). Right-click to rename, change or remove; drag to move."></button>`).join("") +
      `<button type="button" class="sw fav-add" title="Save a color to your colors">+</button>`;
  };
  // a long press is the right-click on a phone (iPhones never send contextmenu)
  let press: ReturnType<typeof setTimeout> | undefined, pressed = false;
  el.onpointerdown = ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-fav]");
    pressed = false;
    if (b && ev.pointerType !== "mouse") press = setTimeout(() => { pressed = true; openEdit(b, +(b.dataset.fav || 0)); }, 550);
  };
  el.onpointerup = el.onpointerleave = el.onpointercancel = () => clearTimeout(press);
  el.onclick = ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!b || !el.contains(b)) return;
    ev.preventDefault();
    if (pressed) { pressed = false; return; }
    if (b.classList.contains("fav-add")) openAdd(b, current());
    else if (b.dataset.fav) onPick(favs[+b.dataset.fav].hex);
  };
  el.oncontextmenu = ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-fav]");
    if (!b) return;
    ev.preventDefault();
    clearTimeout(press);
    if (!pressed) openEdit(b, +(b.dataset.fav || 0));
  };
  let from = -1;
  el.ondragstart = ev => {
    from = +((ev.target as HTMLElement).closest<HTMLElement>("[data-fav]")?.dataset.fav ?? -1);
    ev.dataTransfer?.setData("text/plain", String(from));
  };
  el.ondragover = ev => { if (from >= 0) ev.preventDefault(); };
  el.ondrop = ev => {
    const to = (ev.target as HTMLElement).closest<HTMLElement>("[data-fav]")?.dataset.fav;
    if (from < 0 || to == null || +to === from) { from = -1; return; }
    ev.preventDefault();
    const moved = favs[from], onto = favs[+to].hex, after = +to > from ? 1 : 0;
    from = -1;
    save(list => {
      const next = list.filter(x => x.hex !== moved.hex), at = next.findIndex(x => x.hex === onto);
      next.splice(at < 0 ? next.length : at + after, 0, list.find(x => x.hex === moved.hex) ?? moved);
      return next;
    });
  };
  el.ondragend = () => { from = -1; };
  rows.add({ el, draw });
  draw();
  load();
}

// ---- the small pop-up (one at a time)
let pop: HTMLElement | null = null;
function closePop() {
  pop?.remove(); pop = null;
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("keydown", onKey, true);
}
function outside(ev: Event) { if (pop && !pop.contains(ev.target as Node)) closePop(); }
function onKey(ev: KeyboardEvent) { if (ev.key === "Escape" && pop) { ev.stopPropagation(); ev.preventDefault(); closePop(); } }

function openPop(anchor: HTMLElement, html: string): HTMLElement {
  // measured first: the anchor may be inside the pop-up being replaced (+ in the Shows picker)
  const r = anchor.getBoundingClientRect(), host = anchor.closest("dialog") || document.body;
  closePop();
  const p = document.createElement("div");
  p.className = "fav-pop";
  p.innerHTML = html;
  host.appendChild(p);   // inside an open dialog, or it would sit under it
  const w = p.offsetWidth, h = p.offsetHeight;
  p.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left)) + "px";
  p.style.top = (r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6) + "px";
  pop = p;
  setTimeout(() => { document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", onKey, true); });
  return p;
}

const validHex = (h: string) => /^#[0-9a-f]{6}$/i.test(h) ? h.toLowerCase() : "#ff1a05";

function form(title: string, hex: string, name: string, remove: boolean) {
  return `<b class="fav-t">${esc(title)}</b>
    <div class="fav-f"><input type="color" class="fav-c" value="${validHex(hex)}">
      <input type="text" class="fav-n" maxlength="40" placeholder="Name, like Retro red" value="${esc(name)}"></div>
    <div class="btns"><button type="button" class="btn small primary" data-fv="save">Save</button>
      ${remove ? `<button type="button" class="btn small danger" data-fv="remove">Remove</button>` : ""}
      <button type="button" class="btn small" data-fv="cancel">Cancel</button></div>`;
}
function wire(p: HTMLElement, onSave: (f: FavColor) => void, onRemove?: () => void) {
  const n = p.querySelector<HTMLInputElement>(".fav-n")!, c = p.querySelector<HTMLInputElement>(".fav-c")!;
  const ok = () => { onSave({ name: n.value.trim() || c.value, hex: c.value.toLowerCase() }); closePop(); };
  p.querySelector<HTMLElement>('[data-fv="save"]')!.onclick = ok;
  p.querySelector<HTMLElement>('[data-fv="cancel"]')!.onclick = closePop;
  const rm = p.querySelector<HTMLElement>('[data-fv="remove"]');
  if (rm && onRemove) rm.onclick = () => { onRemove(); closePop(); };
  n.onkeydown = ev => { if (ev.key === "Enter") { ev.preventDefault(); ok(); } };
  n.focus();
}

function openAdd(anchor: HTMLElement, hex: string) {
  const p = openPop(anchor, form("Save to your colors", hex, "", false));
  wire(p, f => {
    const at = favs.findIndex(x => x.hex === f.hex);
    if (at >= 0) {   // already there: just give it the new name
      toast(`That color is already in your colors${f.name !== f.hex ? `; renamed it ${f.name}` : ""}`);
      if (f.name !== f.hex) save(list => list.map(x => x.hex === f.hex ? { ...x, name: f.name } : x));
      return;
    }
    save(list => [...list.filter(x => x.hex !== f.hex), f]);
  });
}

function openEdit(anchor: HTMLElement, i: number) {
  const f = favs[i];
  if (!f) return;
  const p = openPop(anchor, form("Your color", f.hex, f.name, true));
  wire(p, g => {
    if (favs.some((x, j) => j !== i && x.hex === g.hex)) { toast("Another of your colors is exactly that color", true); return; }
    save(list => list.map(x => x.hex === f.hex ? g : x));
  }, () => {
    save(list => list.filter(x => x.hex !== f.hex));
    toast(`Removed ${f.name}`);
  });
}

/** The favourites in a pop-up under `anchor`; picking one calls onPick and closes it. */
export function openFavPicker(anchor: HTMLElement, onPick: (hex: string) => void, current: () => string) {
  const p = openPop(anchor, `<div class="fav-in"></div>`);
  favRow(p.querySelector<HTMLElement>(".fav-in")!, hex => { onPick(hex); closePop(); }, current);
}
