/* Shows screen layout: fits the window (panels scroll, the page doesn't), draggable dividers, and the "Arrange this
   screen" panel (in the show menu). Everything is saved in this browser (localStorage "lc-shows-ui"). The editor reads
   settings through ShowsUI.get(). Rows: the top bar, the preview + effects library, the transport, the timeline;
   the right-hand panel (inspector) runs the full height beside them. */
import { $ } from "./app";

export const ShowsUI = (() => {
  const KEY = "lc-shows-ui";
  const DEFAULTS = {
    preview: true, lib: true, side: "right", order: "preview-top",
    previewH: 0.36, sideW: 304, libW: 348,   // previewH: share of the available height (0..1)
    trackH: 36, headW: 176, wave: true, labels: true, trackSub: true, grid: true, gridMode: "beats",
    snapStep: "auto" as string | number, snapTo: "fine", clipLen: 2, timeUnit: "bars", fxCols: 4, shortcuts: true, compact: false,
  };
  type UI = typeof DEFAULTS & { snapV?: number };   // snapV: which one-time changes to saved settings have run
  const SAVED_V = 4;
  type Key = keyof UI;
  const PRESETS: Record<string, Partial<UI>> = {
    "Balanced": {},
    "Big timeline": { previewH: 0.24, trackH: 32, sideW: 280 },
    "Big preview": { previewH: 0.58, trackH: 30, sideW: 280 },
    "Timeline only": { preview: false, lib: false, trackH: 46 },
    "Compact": { compact: true, trackH: 28, headW: 130, sideW: 260, libW: 300, fxCols: 2, shortcuts: false, previewH: 0.3 },
  };
  let ui: UI = { ...DEFAULTS };
  const save0 = () => { try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* private mode */ } };
  let popped = false;   // timeline in its own window: the preview fills this one
  try { Object.assign(ui, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { /* bad JSON: defaults */ }
  if ((ui.snapV || 0) < 2) ui.snapStep = "auto";               // snapping follows the grid lines you can see
  if ((ui.snapV || 0) < 3) { ui.snapTo = "fine"; ui.snapV = 3; save0(); }   // ...every one of them, the finer ones you get by zooming in too (once; "Snap to" still offers Beat etc.)
  if ((ui.snapV || 0) < SAVED_V) { if (ui.fxCols === 3) ui.fxCols = 4; ui.snapV = SAVED_V; save0(); }   // the old default of 3 effect columns is now 4 (once)

  const main = document.getElementById("view-shows")!;
  const q = (s: string) => $(s, main);
  const save = () => localStorage.setItem(KEY, JSON.stringify(ui));
  const TIMELINE_KEYS = new Set(["trackH", "wave", "grid", "headW", "gridMode"]);   // need the timeline redrawn
  const mobile = () => window.innerWidth < 820;

  // ------------------------------------------------------------ apply
  function apply() {
    main.style.setProperty("--sh-row", ui.trackH + "px");
    main.style.setProperty("--sh-head-w", ui.headW + "px");
    main.style.setProperty("--sh-fx-cols", String(ui.fxCols));
    main.style.setProperty("--sh-lib-w", Math.round(ui.libW) + "px");
    main.style.setProperty("--sh-gap", ui.compact ? "6px" : "10px");
    main.classList.toggle("sh-nolabels", !ui.labels);
    main.classList.toggle("sh-nosub", !ui.trackSub);
    main.classList.toggle("sh-dense", ui.trackH < 36);
    main.classList.toggle("sh-noshortcuts", !ui.shortcuts);
    main.classList.toggle("sh-compact", ui.compact);
    const pop = window.__popRoot;   // popped-out timeline window: same sizes and display options
    if (pop) {
      for (const v of ["--sh-row", "--sh-head-w", "--sh-gap"]) pop.style.setProperty(v, main.style.getPropertyValue(v));
      pop.className = ["sh-pop", ...["sh-nolabels", "sh-nosub", "sh-dense", "sh-compact"].filter(c => main.classList.contains(c))].join(" ");
    }
    main.classList.toggle("sh-popped", popped);
    // the preview and the effects library share a row: it goes when both are hidden (the preview always shows when popped)
    const upper = popped || ui.preview || ui.lib;
    q(".sh-upper").classList.toggle("hidden", !upper);
    q(".sh-preview").classList.toggle("hidden", !ui.preview && !popped);
    q(".sh-lib").classList.toggle("hidden", !ui.lib);
    q(".sh-upper").classList.toggle("no-preview", !ui.preview && !popped);
    (main.querySelector(".sh-hints") || window.__popRoot?.querySelector(".sh-hints"))?.classList.toggle("hidden", !ui.shortcuts);   // it travels with a popped-out timeline
    const isMobile = mobile();
    q(".sh-side").classList.toggle("hidden", ui.side === "hidden" && !isMobile);
    q("#sh-hsplit").classList.toggle("hidden", !upper || popped);
    q("#sh-vsplit").classList.toggle("hidden", ui.side === "hidden");

    main.classList.toggle("sh-mobile", isMobile);
    if (isMobile) {   // phones: stack everything and let the page scroll; the right-hand panel is a sheet from the bottom
      main.style.gridTemplateAreas = `"top" ${upper ? '"preview"' : ""} "transport" "timeline"`;
      main.style.gridTemplateRows = "";
      main.style.gridTemplateColumns = "minmax(0, 1fr)";
      return;
    }
    const avail = Math.max(300, main.clientHeight - 140);
    const prevPx = Math.round(Math.max(90, Math.min(avail - 120, ui.previewH * avail)));
    const left = popped ? ["preview"] : ui.order === "timeline-top"
      ? ["transport", "timeline", ...(upper ? ["hsplit", "preview"] : [])]
      : [...(upper ? ["preview", "hsplit"] : []), "transport", "timeline"];
    const size: Record<string, string> = { preview: popped ? "minmax(0, 1fr)" : prevPx + "px", hsplit: "6px", transport: "auto", timeline: "minmax(0, 1fr)" };
    const cols = ui.side === "hidden" ? ["main"] : ui.side === "left" ? ["side", "vsplit", "main"] : ["main", "vsplit", "side"];
    const colSize: Record<string, string> = { main: "minmax(0, 1fr)", vsplit: "6px", side: Math.round(ui.sideW) + "px" };
    // the side panel is the screen's inspector: it runs the full height, beside the top bar too
    main.style.gridTemplateAreas = [`"${cols.map(c => (c === "main" ? "top" : c)).join(" ")}"`,
      ...left.map(r => `"${cols.map(c => (c === "main" ? r : c)).join(" ")}"`)].join(" ");
    main.style.gridTemplateRows = ["auto", ...left.map(r => size[r])].join(" ");
    main.style.gridTemplateColumns = cols.map(c => colSize[c]).join(" ");
  }

  function set(changes: Partial<UI>, redraw?: boolean) {
    const needsTimeline = Object.keys(changes).some(k => TIMELINE_KEYS.has(k));
    Object.assign(ui, changes);
    save();
    apply();
    if (redraw !== false && needsTimeline) window.onShowsLayout?.();
    if (!q("#sh-ui").classList.contains("hidden")) renderMenu();
  }

  // ------------------------------------------------------------ dividers
  function dragBar(el: HTMLElement, onMove: (dx: number, dy: number, start: UI) => void, onReset: () => void) {
    el.addEventListener("pointerdown", ev => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      el.setPointerCapture(ev.pointerId);
      el.classList.add("dragging");
      document.body.classList.add("sh-resizing");
      const start = { x: ev.clientX, y: ev.clientY, ui: { ...ui } };
      const move = (e: PointerEvent) => onMove(e.clientX - start.x, e.clientY - start.y, start.ui);
      const up = () => {
        el.classList.remove("dragging");
        document.body.classList.remove("sh-resizing");
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        save();
        window.onShowsLayout?.();
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    });
    el.addEventListener("dblclick", onReset);
  }
  dragBar(q("#sh-hsplit"), (dx, dy, s) => {
    const avail = Math.max(300, main.clientHeight - 140);
    const sign = ui.order === "timeline-top" ? -1 : 1;
    ui.previewH = Math.max(0.08, Math.min(0.9, s.previewH + sign * dy / avail));
    apply();
  }, () => set({ previewH: DEFAULTS.previewH }));
  dragBar(q("#sh-vsplit"), (dx, dy, s) => {
    const sign = ui.side === "left" ? 1 : -1;
    ui.sideW = Math.max(200, Math.min(window.innerWidth * 0.6, s.sideW + sign * dx));
    apply();
  }, () => set({ sideW: DEFAULTS.sideW }));
  dragBar(q("#sh-headsplit"), (dx, dy, s) => {
    ui.headW = Math.max(70, Math.min(420, s.headW + dx));
    apply();
  }, () => set({ headW: DEFAULTS.headW }));

  // ------------------------------------------------------------ ⚙ Layout menu
  const seg = (key: Key, opts: [unknown, string][]) => `<span class="seg">${opts.map(([v, l]) =>
    `<button data-k="${key}" data-v='${JSON.stringify(v)}' class="${ui[key] === v ? "on" : ""}">${l}</button>`).join("")}</span>`;
  const slider = (key: Key, label: string, min: number, max: number, step: number, fmt: (v: number) => string | number = v => v) =>
    `<label class="u-row"><span>${label}</span><input type="range" data-r="${key}" min="${min}" max="${max}" step="${step}" value="${ui[key]}"><output>${fmt(ui[key] as number)}</output></label>`;
  const check = (key: Key, label: string) => `<label class="lt-check"><input type="checkbox" data-c="${key}" ${ui[key] ? "checked" : ""}> ${label}</label>`;
  const FMT: Record<string, (v: number) => string> = { previewH: v => Math.round(v * 100) + "%", sideW: v => Math.round(v) + "px", libW: v => Math.round(v) + "px",
    trackH: v => v + "px", headW: v => v + "px",
    clipLen: v => v + " s" };

  function renderMenu() {
    const box = q("#sh-ui");
    box.innerHTML = `
      <h4>Presets</h4>
      <div class="u-presets">${Object.keys(PRESETS).map(p => `<button class="btn small" data-preset="${p}">${p}</button>`).join("")}</div>
      <h4>Panels</h4>
      <div class="u-row"><span>Preview</span>${seg("preview", [[true, "Show"], [false, "Hide"]])}</div>
      <div class="u-row"><span>Preview position</span>${seg("order", [["preview-top", "Above timeline"], ["timeline-top", "Below timeline"]])}</div>
      <div class="u-row"><span>Effects library</span>${seg("lib", [[true, "Show"], [false, "Hide"]])}</div>
      <div class="u-row"><span>Settings panel</span>${seg("side", [["left", "Left"], ["right", "Right"], ["hidden", "Hide"]])}</div>
      ${slider("previewH", "Preview height", 0.08, 0.9, 0.01, FMT.previewH)}
      ${slider("libW", "Library width", 220, 640, 4, FMT.libW)}
      ${slider("sideW", "Settings panel width", 200, 600, 4, FMT.sideW)}
      <h4>Timeline</h4>
      ${slider("trackH", "Track height", 22, 100, 1, FMT.trackH)}
      ${slider("headW", "Track name width", 70, 420, 5, FMT.headW)}
      <div class="u-row"><span>Grid follows</span>${seg("gridMode", [["beats", "The music's beats"], ["seconds", "Seconds"]])}</div>
      <div class="u-row"><span>Snap in seconds${ui.gridMode === "beats" ? ' <small class="sub">(shows without music)</small>' : ""}</span>${seg("snapStep", [["auto", "Follow the grid"], [0.05, "0.05s"], [0.1, "0.1s"], [0.25, "¼s"], [0.5, "½s"], [1, "1s"]])}</div>
      ${slider("clipLen", "New clip length", 0.25, 20, 0.25, FMT.clipLen)}
      <div class="u-checks">${check("wave", "Music waveform")}${check("grid", "Grid lines")}${check("labels", "Clip names")}${check("trackSub", "Track details")}</div>
      <h4>Effects library</h4>
      <div class="u-row"><span>Effect buttons</span>${seg("fxCols", [[1, "1 column"], [2, "2"], [3, "3"], [4, "4"]])}</div>
      <div class="u-checks">${check("shortcuts", "Keys along the bottom")}${check("compact", "Compact spacing")}</div>
      <p class="sub" style="margin:10px 0 6px">Drag the dividers between panels to resize them; double-click a divider to reset it.
        Keys: <span class="kbd">P</span> preview, <span class="kbd">\\</span> settings panel.</p>
      <div class="u-row"><button class="btn small danger" data-reset>Reset everything</button><span class="spacer"></span>
        <button class="btn small" data-close>Done</button></div>`;
    box.querySelectorAll<HTMLElement>("[data-k]").forEach(b => b.onclick = () => set({ [b.dataset.k || ""]: JSON.parse(b.dataset.v || "null") }));
    box.querySelectorAll<HTMLInputElement>("[data-r]").forEach(r => r.oninput = () => {
      const k = r.dataset.r || "", v = +r.value;
      r.nextElementSibling!.textContent = String((FMT[k] || ((x: number) => x))(v));
      Object.assign(ui, { [k]: v });
      save(); apply();
      if (TIMELINE_KEYS.has(k)) window.onShowsLayout?.();
    });
    box.querySelectorAll<HTMLInputElement>("[data-c]").forEach(c => c.onchange = () => set({ [c.dataset.c || ""]: c.checked }));
    box.querySelectorAll<HTMLElement>("[data-preset]").forEach(b => b.onclick = () => {
      ui = { ...DEFAULTS, ...PRESETS[b.dataset.preset || ""], snapV: SAVED_V };
      set({}, false); window.onShowsLayout?.();
    });
    $("[data-reset]", box).onclick = () => { ui = { ...DEFAULTS, snapV: SAVED_V }; set({}, false); window.onShowsLayout?.(); };
    $("[data-close]", box).onclick = () => box.classList.add("hidden");
  }

  q("#sh-ui-btn").onclick = ev => {
    ev.stopPropagation();
    const box = q("#sh-ui");
    box.classList.toggle("hidden");
    if (!box.classList.contains("hidden")) renderMenu();
  };
  document.addEventListener("pointerdown", ev => {
    const box = q("#sh-ui");
    if (!box.classList.contains("hidden") && !(ev.target as HTMLElement).closest<HTMLElement>("#sh-ui, #sh-ui-btn")) box.classList.add("hidden");
  });

  document.addEventListener("lc-view", ev => {   // left behind on another screen it would swallow that screen's Escape
    if ((ev as CustomEvent<string>).detail !== "shows") q("#sh-ui").classList.add("hidden");
  });
  document.addEventListener("keydown", ev => {   // Escape closes the panel, also from one of its own sliders
    const box = q("#sh-ui");
    if (ev.key === "Escape" && !box.classList.contains("hidden")) { box.classList.add("hidden"); ev.stopPropagation(); }
  }, true);

  // ------------------------------------------------------------ keys, window size
  let shownSide = ui.side === "hidden" ? "right" : ui.side;
  document.addEventListener("keydown", ev => {
    if (main.classList.contains("hidden") || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if ((ev.target as HTMLElement).closest?.<HTMLElement>("input, select, textarea, dialog")) return;
    if (ev.key === "p" || ev.key === "P") set({ preview: !ui.preview });
    else if (ev.key === "\\") {     // hide the side panel, and bring it back on the side it was on
      if (ui.side !== "hidden") shownSide = ui.side;
      set({ side: ui.side === "hidden" ? shownSide : "hidden" });
    }
  });
  let rz = 0;
  window.addEventListener("resize", () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(apply); });
  new ResizeObserver(() => { cancelAnimationFrame(rz); rz = requestAnimationFrame(apply); }).observe(main);

  apply();
  return {
    /** One layout setting (track height, grid mode, snap step…). */
    get: (k: string): any => ui[k as Key],
    set, apply,
    /** The timeline went into / came back from its own window. */
    setPopped(v: boolean) { popped = v; apply(); },
  };
})();
