/* House screen, under the photo: each controller's real lights laid flat, light 1 on the left, coloured by the run
   that owns them. Lights no run uses and lights two runs both use are marked and explained in plain sentences.
   Click a stretch to select its run. Shows the selected run's controller, or every controller when nothing is picked. */
import { $, esc } from "./app";
import { House } from "./layout";
import { currentView, inView } from "./views";
import type { Item } from "./layout";

const strip = $("#hg-strip");
const MAX_ROWS = 3;

function row(devId: string): string {
  const dev = House.deviceById(devId)!, total = House.controllerTotal(devId), runs = House.runsOn(devId);
  const unit = dev.kind === "wled" ? "LED" : "light", sel = House.selected();
  const own: Item[][] = [];
  for (let i = 0; i < total; i++) own.push(runs.filter(f => i >= (+f.offset || 0) && i < House.sectionEnd(f)));
  const key = (o: Item[]) => o.map(f => f.id).join();
  const stripes = total <= 200;   // one mark per light while they're wide enough to see
  let cells = "";
  for (let i = 0; i < total;) {
    let j = i;
    while (j + 1 < total && key(own[j + 1]) === key(own[i])) j++;
    const n = j - i + 1, o = own[i], f = o[0];
    const cls = o.length > 1 ? "clash" : o.length ? (f.confirmed ? "conf" : "") : "gap";
    const span = n > 1 ? `${unit}s ${i + 1} to ${j + 1}` : `${unit} ${i + 1}`;
    const title = o.length > 1 ? `${o.map(x => x.name).join(" and ")} both use ${span}` : o.length ? `${f.name}: ${span}` : `Not on any run: ${span}`;
    const label = o.length > 1 ? "Used twice" : o.length ? esc(f.name) : "Unused";
    cells += `<button class="sg ${cls} ${stripes ? "" : "solid"} ${o.some(x => x.id === sel) ? "sel" : ""}" style="flex-grow:${n};--c:${f ? House.runColor(f) : "transparent"};--w:${(100 / n).toFixed(3)}%"
      ${f ? `data-id="${f.id}"` : "disabled"} title="${esc(title)}"><i></i>${n > 3 ? `<span>${label}<small>${i + 1}–${j + 1}</small></span>` : ""}</button>`;
    i = j + 1;
  }
  const problems = House.rangeProblems(devId);
  return `<div class="strip-row" data-dev="${devId}"><div class="cap"><b>${esc(dev.name)}</b>${total} real ${unit}${total === 1 ? "" : "s"}, in wiring order</div>
    <div class="cells">${cells}</div>
    ${problems.length ? `<p class="strip-why">${problems.map(p => esc(p.text)).join(" ")}</p>` : ""}</div>`;
}

function render() {
  const sel = House.selected(), it = sel ? House.item(sel) : undefined;
  // the controllers with lights in the set being looked at. The same rows show whether or not a run is picked (a
  // picked run's controller takes the last row if it isn't shown), so the photo above keeps its size.
  const L = House.layout(), view = currentView(L);
  const all = House.controllers().filter(d => House.runsOn(d).some(f => inView(f as { view?: string }, view)));
  const shown = all.slice(0, MAX_ROWS);
  const dev = it?.deviceId;
  if (dev && all.includes(dev) && !shown.includes(dev)) shown[shown.length - 1] = dev;
  strip.innerHTML = shown.map(row).join("") + (shown.length < all.length ? `<p class="faint">${all.length - shown.length} more controllers: pick one of their lights to see it.</p>` : "");
  strip.hidden = !shown.length;
}

strip.addEventListener("click", ev => {
  const b = (ev.target as HTMLElement).closest<HTMLElement>(".sg[data-id]");
  if (b) House.select(b.dataset.id || null, House.mode === "setup" && House.step === 3 || matchMedia("(max-width: 760px)").matches);
});
House.onRefresh(render);
