/* Sets (called views in the code): separate pictures of the lights (the front of the house, the back porch...), each with its own photo and
   drawing. The front is the layout's own photo; the others are listed in layout.views, and anything drawn in one
   says so in its "view". The small pictures under a screen's house picture switch between them. */

export const FRONT = "front";
export interface ViewDef { id: string; name: string; background: string | null }
interface Drawn { view?: string; id: string; points?: number[][] }
interface HasViews { background?: string | null; bgOn?: boolean; views?: ViewDef[]; fixtures: Drawn[] }

let picked = localStorage.getItem("lc-view-id") || FRONT;

export const viewsOf = (layout: { background?: string | null; views?: ViewDef[] }): ViewDef[] =>
  [{ id: FRONT, name: "Front", background: layout.background || null }, ...(layout.views || [])];
/** The set being looked at (the front, if the one remembered has gone). */
export const currentView = (layout: { views?: ViewDef[] }) =>
  (layout.views || []).some(v => v.id === picked) ? picked : FRONT;
export const inView = (item: { view?: string }, id: string) => (item.view || FRONT) === id;

export function pickView(id: string) {
  if (id === picked) return;
  picked = id;
  localStorage.setItem("lc-view-id", id);
  document.dispatchEvent(new Event("lc-view-picked"));
}

const photos = new Map<string, HTMLImageElement>();
function photo(src: string, done: () => void) {
  let img = photos.get(src);
  if (!img) {
    img = new Image();
    img.src = src;
    photos.set(src, img);
  }
  if (img.complete) return img.naturalWidth ? img : null;
  img.addEventListener("load", done, { once: true });
  return null;
}

/** A small picture of one view: its photo and where its lights are. */
function draw(c: HTMLCanvasElement, layout: HasViews, view: ViewDef, bulbs: (f: any) => number[][]) {
  const g = c.getContext("2d");
  if (!g) return;
  const pts = layout.fixtures.filter(f => inView(f, view.id)).flatMap(f => bulbs(f));
  let l = 0, t = 0, r = 1600, b = 900;
  for (const [x, y] of pts) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
  const s = Math.min(c.width / (r - l), c.height / (b - t));
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = "#07090b"; g.fillRect(0, 0, c.width, c.height);
  g.setTransform(s, 0, 0, s, (c.width - (r - l) * s) / 2 - l * s, (c.height - (b - t) * s) / 2 - t * s);
  const img = view.background && layout.bgOn !== false ? photo(view.background, () => draw(c, layout, view, bulbs)) : null;
  if (img) {
    const k = Math.min(1600 / img.naturalWidth, 900 / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
    g.globalAlpha = 0.5; g.drawImage(img, (1600 - w) / 2, (900 - h) / 2, w, h); g.globalAlpha = 1;
  }
  g.fillStyle = "#ffb46b";
  for (const [x, y] of pts) { g.beginPath(); g.arc(x, y, 2 / s, 0, Math.PI * 2); g.fill(); }
}

/** The row of small pictures. With one set and nothing to add it stays empty. `add` shows a "+ Add a set" button. */
export function viewThumbs(box: HTMLElement, layout: HasViews, bulbs: (f: any) => number[][], add?: () => void) {
  const views = viewsOf(layout), cur = currentView(layout);
  box.replaceChildren();
  box.classList.toggle("hidden", views.length < 2 && !add);
  if (views.length < 2 && !add) return;
  for (const v of views) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "vthumb" + (v.id === cur ? " on" : "");
    b.dataset.view = v.id;
    b.setAttribute("aria-pressed", String(v.id === cur));
    const c = document.createElement("canvas");
    c.width = 240; c.height = 110;
    const name = document.createElement("span");
    name.textContent = v.name;
    b.append(c, name);
    b.onclick = () => pickView(v.id);
    box.append(b);
    draw(c, layout, v, bulbs);
  }
  if (add) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "vthumb add";
    b.textContent = "+ Add a set";
    b.onclick = add;
    box.append(b);
  }
}
