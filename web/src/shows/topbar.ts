/* The top bar: the show's name opens the show menu (switch show, new, rename, delete, music, beats, auto show, groups,
   import / export, arranging the screen); beside it the show's facts (bars · BPM · length), how many effects it has,
   and whether everything is saved. */
import { $, esc } from "../app";
import { S } from "./state";
import { duration, saveState, sideInsp } from "./core";
import { select } from "./editing";
import { isAuto } from "./lanes";
import { fmt } from "./format";
import { barsOf } from "./timeline";

const menu = () => $("#sh-menu");
export function menuOpen() { return !menu().classList.contains("hidden"); }
export function openMenu(on = !menuOpen()) {
  menu().classList.toggle("hidden", !on);
  $("#sh-name").setAttribute("aria-expanded", String(on));
  if (on) renderMenuShows();
}

function renderMenuShows() {
  $("#sh-menu-shows").innerHTML = S.shows.length ? S.shows.map(sh => `<button role="menuitem" data-open-show="${esc(sh.id)}" class="${sh.id === S.show?.id ? "on" : ""}">
      <span>${esc(sh.name)}</span><small>${sh.id === S.show?.id ? fmt(duration()) : sh.duration ? fmt(sh.duration) : ""}</small></button>`).join("")
    : `<p class="faint sh-menu-none">No shows yet</p>`;
}

/** The name, the facts and the effects count (after any change to the show or its music). */
export function renderTop() {
  const sh = S.show;
  $("#sh-name-txt").textContent = sh?.name || (S.shows.length ? "Pick a show" : "No shows yet");
  const a = S.analysis, bars = a?.beats?.length ? barsOf().length : 0;
  $("#sh-facts").textContent = !sh ? "" : [bars ? `${bars} bars` : "", a?.bpm ? `${Math.round(a.bpm)} BPM` : "", fmt(duration())].filter(Boolean).join(" · ");
  const n = sh ? sh.clips.filter(c => !isAuto(c)).length : 0;
  $("#sh-count").textContent = sh ? `${n} effect${n === 1 ? "" : "s"}` : "";
  for (const id of ["#sh-rename", "#sh-delete", "#sh-music", "#sh-beats", "#sh-auto", "#sh-export", "#sh-versions"]) $<HTMLButtonElement>(id).disabled = !sh;
  if (menuOpen()) renderMenuShows();
}

/** Hooks this part up to the page; called once at startup, in order. */
export function initTopbar(open: (id: string) => unknown) {
  $("#sh-name").onclick = ev => { ev.stopPropagation(); openMenu(); };
  // any item closes the menu (in the capture phase: some items stop their click from going further)
  menu().addEventListener("click", ev => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!item) return;
    openMenu(false);
    const id = item.dataset.openShow;
    if (id && id !== S.show?.id) open(id);
  }, true);
  document.addEventListener("pointerdown", ev => {
    if (menuOpen() && !(ev.target as HTMLElement).closest?.("#sh-menu, #sh-name")) openMenu(false);
  });
  document.addEventListener("keydown", ev => { if (ev.key === "Escape" && menuOpen()) { openMenu(false); ev.stopPropagation(); } }, true);
  $("#sh-house").onclick = () => window.showView?.("house");
  $("#sh-settings-btn").onclick = () => { select(null); sideInsp.open(); };   // phone: the show's settings sheet
  saveState("idle");
}
