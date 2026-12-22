/* The right-hand panel ("inspector") every screen uses for "the thing you picked": a header that stays put (a small
   grey line above a title, e.g. SHOW / Amazing Grace) and sections under it that scroll. On a phone the app's own
   panel slides up from the bottom as a sheet instead. See NOTES.md for how a screen uses it. */
import { esc } from "./text";

export interface Inspector {
  readonly el: HTMLElement;          // the <aside class="insp">
  readonly body: HTMLElement;        // where the content goes (scrolls under the header)
  /** Sets the header: the small grey line and the title. */
  head(eyebrow: string, title?: string): void;
  /** Empties the body. */
  clear(): void;
  /** Adds a section (padding, a line under it) to the body, with an optional small grey heading; returns it to fill. */
  section(eyebrow?: string): HTMLElement;
  /** Phone only: slide the sheet up / down. (On a wide screen the panel is always there; these do nothing visible.) */
  open(): void;
  close(): void;
}

/** Turns an <aside> into an inspector. Markup already there is kept: an existing .insp-h header and .insp-b body are used
 *  as they are, and any other children are moved into the body. */
export function makeInspector(el: HTMLElement): Inspector {
  el.classList.add("insp");
  let h = el.querySelector<HTMLElement>(":scope > .insp-h");
  let b = el.querySelector<HTMLElement>(":scope > .insp-b");
  if (!b) {
    b = document.createElement("div");
    b.className = "insp-b";
    for (const child of [...el.children]) if (child !== h) b.appendChild(child);
    el.appendChild(b);
  }
  if (!h) {
    h = document.createElement("div");
    h.className = "insp-h";
    h.innerHTML = `<div><div class="eyebrow insp-eyebrow"></div><h2 class="insp-title"></h2></div>`;
    el.insertBefore(h, b);
  }
  if (!h.querySelector(".insp-x")) {
    const x = document.createElement("button");
    x.className = "btn small icon insp-x";
    x.title = "Close";
    x.innerHTML = `<svg class="ic"><use href="#i-x"/></svg>`;
    h.appendChild(x);
  }
  const eyebrow = h.querySelector<HTMLElement>(".insp-eyebrow")!, title = h.querySelector<HTMLElement>(".insp-title")!;
  const body = b;
  const insp: Inspector = {
    el, body,
    head(e, t = "") { eyebrow.textContent = e; title.textContent = t; title.title = t; },
    clear() { body.innerHTML = ""; },
    section(e) {
      const s = document.createElement("section");
      s.className = "sec";
      if (e) s.innerHTML = `<div class="eyebrow">${esc(e)}</div>`;
      body.appendChild(s);
      return s;
    },
    open() { el.classList.add("open"); },
    close() { el.classList.remove("open"); },
  };
  h.querySelector<HTMLElement>(".insp-x")!.onclick = () => insp.close();
  return insp;
}

/** The app's own right-hand column, beside the screen. Hidden until a screen shows it; the app hides it again whenever
 *  the screen changes (screens that want it call show() when they become visible: listen for the "lc-view" event).
 *  House and Shows have their own panel inside their screen instead (#lt-props, #sh-side). */
export const appInspector = Object.assign(makeInspector(document.getElementById("insp")!), {
  show() {
    const el = document.getElementById("insp")!;
    el.hidden = false;
    document.getElementById("app")!.classList.add("has-insp");
  },
  hide() {
    const el = document.getElementById("insp")!;
    el.hidden = true;
    el.classList.remove("open");
    document.getElementById("app")!.classList.remove("has-insp");
  },
});
