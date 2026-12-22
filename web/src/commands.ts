/* Ctrl+K "Find an action": one box that lists everything you can do, filtered as you type; arrows move, Enter does it,
   Esc closes. Each screen adds its own actions with addCommands() (fixed ones) or addCommandSource() (ones built from
   data, like "Apply scene Movie night"). This file needs nothing from the rest of the page, so any module can import it
   without an import loop. */
import { esc } from "./text";

/** One thing the command bar can do. */
export interface Command {
  id: string;                 // unique; adding the same id again replaces it
  group: string;              // heading it is listed under: "Go to", "Lights", "Shows", "House", "Schedule", "App", …
  label: string;              // what it does, in plain words: "Turn all lights off"
  hint?: string;              // shown on the right, usually its shortcut: "Ctrl Z"
  keywords?: string;          // more words it should be found by (not shown)
  when?: () => boolean;       // leave it out of the list while it can't be done
  run: () => unknown;         // may return a promise; errors are shown as a toast
}

const registry = new Map<string, Command>();
const sources: (() => Command[])[] = [];
/** Groups are listed in this order; any other group goes after these, before "App". */
const ORDER = ["Go to", "Home", "Lights", "Shows", "Sets", "Schedule"];

/** Adds (or replaces, by id) actions that are always there. */
export function addCommands(list: Command[]): void {
  for (const c of list) registry.set(c.id, c);
}
/** Adds a function that lists actions built from data each time the bar opens (scenes, shows, playlists…). */
export function addCommandSource(fn: () => Command[]): void {
  sources.push(fn);
}

/** Every action that can be done right now, grouped and in order. */
export function allCommands(): Command[] {
  const list = [...registry.values(), ...sources.flatMap(fn => { try { return fn(); } catch { return []; } })]
    .filter(c => { try { return !c.when || c.when(); } catch { return false; } });
  const rank = (g: string) => g === "App" ? 1000 : ORDER.includes(g) ? ORDER.indexOf(g) : 500;
  return list.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.group) - rank(b.c.group) || a.i - b.i).map(x => x.c);
}

/** The actions whose label, group or keywords contain every word typed. */
export function matchCommands(query: string, list = allCommands()): Command[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return list.filter(c => {
    const text = `${c.label} ${c.group} ${c.keywords || ""}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}

// ------------------------------------------------------------ the bar itself
const dlg = document.getElementById("dlg-cmd") as HTMLDialogElement;
const input = document.getElementById("cmd-q") as HTMLInputElement;
const listEl = document.getElementById("cmd-l") as HTMLElement;
let shown: Command[] = [], at = 0;
let onError: (msg: string) => void = msg => console.warn(msg);
/** How a failed action is reported (the page's toast; set by shell.ts). */
export function setCommandErrorHandler(fn: (msg: string) => void) { onError = fn; }

function draw() {
  shown = matchCommands(input.value);
  at = Math.max(0, Math.min(at, shown.length - 1));
  let group = "", html = "";
  shown.forEach((c, i) => {
    if (c.group !== group) { group = c.group; html += `<div class="cmd-g eyebrow">${esc(group)}</div>`; }
    html += `<div class="cmd-i${i === at ? " on" : ""}" data-i="${i}" role="option" aria-selected="${i === at}">${esc(c.label)}${
      c.hint ? `<small>${esc(c.hint)}</small>` : ""}</div>`;
  });
  listEl.innerHTML = html || `<div class="cmd-empty">Nothing matches. Try "lights", "show" or "settings".</div>`;
  listEl.querySelector(".cmd-i.on")?.scrollIntoView({ block: "nearest" });
}

export function openCommandBar(): void {
  if (dlg.open) return;
  input.value = ""; at = 0;
  draw();
  dlg.showModal();
  input.focus();
}
export function closeCommandBar(): void { if (dlg.open) dlg.close(); }
export const commandBarOpen = () => dlg.open;

async function runAt(i: number) {
  const c = shown[i];
  if (!c) return;
  closeCommandBar();
  try { await c.run(); } catch (e) { onError((e as Error).message || String(e)); }
}

input.addEventListener("input", () => { at = 0; draw(); });
input.addEventListener("keydown", ev => {
  if (ev.key === "ArrowDown") { ev.preventDefault(); at = Math.min(shown.length - 1, at + 1); draw(); }
  else if (ev.key === "ArrowUp") { ev.preventDefault(); at = Math.max(0, at - 1); draw(); }
  else if (ev.key === "Home" && ev.ctrlKey) { ev.preventDefault(); at = 0; draw(); }
  else if (ev.key === "Enter") { ev.preventDefault(); runAt(at); }
});
listEl.addEventListener("click", ev => {
  const item = (ev.target as HTMLElement).closest<HTMLElement>(".cmd-i");
  if (item) runAt(+(item.dataset.i ?? -1));
});
// a click on the dim area around the box lands on the <dialog> itself
dlg.addEventListener("click", ev => { if (ev.target === dlg) closeCommandBar(); });
