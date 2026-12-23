// Added by the PC program to every page in its window: the House / Gaming switch at the top of the sidebar, and on
// the PC's own pages the gaming menu under it.
(() => {
  if (window.__showstopperPc) return;
  window.__showstopperPc = true;
  const PC = "http://127.0.0.1:8377";
  const local = location.hostname === "127.0.0.1";

  // pages that are gone: what they did is on these now
  const MOVED = { "/setup": "/lights", "/pc": "/lights", "/devices": "/design", "/find": "/settings" };
  if (local && MOVED[location.pathname]) return location.replace(MOVED[location.pathname] + location.hash);

  // ask before a show takes over from immersive mode or music lights
  if (local) {
    const plain = window.fetch.bind(window);
    window.fetch = async (path, options) => {
      // Find lights on the shared screens searches the network for the house's lights; here it opens the page that blinks ours
      if (path === "/api/find-lights") {
        location.href = "/settings";
        return new Promise(() => {});
      }
      if (path === "/api/player/play" && options?.body && JSON.parse(options.body).output) {
        const s = await (await plain("/api/pc/settings")).json();
        const what = { screen: "immersive mode", music: "music lights" }[s.mode];
        if (what && !confirm(`This will turn off ${what}.`)) {
          return new Response(JSON.stringify({ error: "Not started." }), { status: 409 });
        }
      }
      const answer = await plain(path, options);
      if (path === "/api/live") asked = true;
      return answer;
    };

    // The shared screens look at resting lights only every 0.4 s (Live in Shows: 0.12 s), as the house's lights keep still
    // then. The PC's move, so the wait after each look is cut short while the page is in view.
    // shortcut: goes by those two waits, until the screens take the pace from /api/live (asked for in PC-REQUESTS.md)
    let asked = false;
    if (location.pathname === "/") {
      // only Shows is shared: whatever opens another of the shared screens ends up on the PC's own page for it
      const OURS = { "": "/lights", "#home": "/lights", "#lights": "/lights", "#schedule": "/lights", "#house": "/settings#desk" };
      if (location.hash in OURS) return location.replace(OURS[location.hash]);
      const views = { home: "/lights", lights: "/lights", automations: "/lights", layout: "/settings#desk" };
      let shows = false; // (Home is shown for a moment while the page starts)
      document.addEventListener("lc-view", (e) => { if (e.detail === "shows") shows = true; else if (shows || e.detail !== "home") location.replace(views[e.detail]); });
      document.addEventListener("click", (e) => { if (e.target.closest?.("#btn-settings")) { e.stopImmediatePropagation(); location.href = "/settings"; } }, true);
      const later = window.setTimeout.bind(window);
      window.setTimeout = (go, ms, ...more) => {
        if (asked && (ms === 400 || ms === 120)) {
          asked = false;
          if (!document.hidden) ms = 20;
        }
        return later(go, ms, ...more);
      };
    }

    // the light that strings cast down a house looks wrong on a desk: off once, and Glow in Shows can still put it back
    if (!localStorage.getItem("pc-glow-off")) {
      localStorage.setItem("lc-downglow", "0");
      localStorage.setItem("pc-glow-off", "1");
    }
  }

  // ---- the right-click menu, in place of the browser's own
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const ask = async (path, body) => {
    const r = await fetch("/api/" + path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || r.statusText);
    return data;
  };
  let menu = null, came = null, turn = 0;
  function close(back) {
    if (!menu) return;
    menu.remove();
    menu = null;
    if (back) came?.focus?.();
  }
  /** `items`: {title}, {line: true}, {text, go, on, off}, {colors: [[name, color]], go}, or {label, row: [[text, go, on]]}; empty ones are left out */
  function openMenu(x, y, items) {
    close();
    came = document.activeElement;
    const does = (go) => async () => {
      close(true);
      try { await go(); } catch (e) { alert(e.message); }
      dispatchEvent(new Event("pc-changed"));
    };
    const entry = (props, on) => { const b = make("button", { type: "button", tabIndex: -1, ...props }); b.setAttribute("role", on === undefined ? "menuitem" : "menuitemradio"); if (on !== undefined) b.setAttribute("aria-checked", !!on); return b; };
    menu = make("div", { className: "pc-menu" }, ...items.filter(Boolean).map((i) => {
      if (i.line) return make("hr");
      if (i.title) return make("div", { className: "t", textContent: i.title });
      if (i.colors) return make("div", { className: "c" }, ...i.colors.map(([name, c]) => { const b = entry({ title: name, ariaLabel: name, onclick: does(() => i.go(c)) }); b.style.background = c; return b; }));
      if (i.row) return make("div", { className: "r" }, make("span", { textContent: i.label }), ...i.row.map(([text, go, on]) => entry({ textContent: text, ariaLabel: `${i.label} ${text}`, onclick: does(go) }, !!on)));
      return entry({ textContent: i.text, disabled: !!i.off, onclick: does(i.go) }, i.on);
    }));
    menu.setAttribute("role", "menu");
    menu.oncontextmenu = (e) => e.preventDefault();
    menu.onkeydown = (e) => {
      const all = [...menu.querySelectorAll("button:not(:disabled)")], at = all.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at < 0 ? -1 : at - 1, ArrowLeft: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[e.key];
      e.stopPropagation();
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(true); }
      if (to !== undefined) { e.preventDefault(); all.at(to % all.length)?.focus(); }
    };
    menu.tabIndex = -1;
    document.body.append(menu);
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, innerWidth - width - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(y, innerHeight - height - 4)) + "px";
    menu.focus();
  }
  addEventListener("pointerdown", (e) => { if (menu && !menu.contains(e.target)) close(); }, true);
  addEventListener("scroll", (e) => { if (menu && !menu.contains(e.target)) close(); }, true);
  addEventListener("blur", () => close());
  addEventListener("resize", () => close());

  const COLORS = [["Red", "#ff0000"], ["Orange", "#ff5a00"], ["Amber", "#ff8c32"], ["Yellow", "#ffd000"], ["Green", "#00ff28"], ["Cyan", "#00ffd0"], ["Blue", "#0030ff"], ["Purple", "#8000ff"], ["Pink", "#ff0080"], ["White", "#ffffff"]];
  const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const goTo = (href) => () => { location.href = href; };
  const refresh = { text: "Refresh this page", go: () => location.reload() };
  /** What can be done with one light, or with all of them when `id` is empty */
  function lightItems(id, { lights, test }, states) {
    const l = lights.find((x) => x.id === id), ids = l ? [id] : lights.map((x) => x.id);
    if (!ids.length) return [];
    const set = (cmd) => () => ask("control", { ids, ...cmd }), on = ids.some((i) => states[i]?.on), blinks = l && test?.id === id;
    return [{ title: l ? l.name : "All lights" }, { text: on ? "Turn off" : "Turn on", go: set({ on: !on }) }, { colors: COLORS, go: (c) => set({ color: rgb(c) })() },
      { label: "Brightness", row: [25, 50, 75, 100].map((v) => [`${v}%`, set({ brightness: v }), ids.every((i) => states[i]?.brightness === v)]) },
      l?.fx && { text: "Stop its effect", go: () => ask("pc/devices", { id, fx: null }) },
      l && { text: blinks ? "Stop blinking" : "Blink it", go: () => ask("pc/devices", { id, test: blinks ? false : "blink" }) },
      l && !(location.pathname === "/design" && decodeURIComponent(location.hash.slice(1)) === id) && { text: "Design it", go: goTo("/design#" + encodeURIComponent(id)) }];
  }
  /** The page's own `items` first, then the light's, or what fits anywhere */
  async function showMenu(e, id, items = []) {
    e.preventDefault();
    const { clientX: x, clientY: y } = e, mine = ++turn;
    const got = await Promise.all([ask("pc/devices"), ask("states"), ask("pc/settings")]).catch(() => null);
    if (mine !== turn) return; // another right-click came after it
    if (!got) return openMenu(x, y, [...items, items.length && { line: true }, refresh]);
    const [d, states, s] = got, light = lightItems(id, d, states);
    const mode = (key, text) => ({ text, on: s.mode === key, go: () => { if (key === "off" || !s.playing || confirm("This will stop the show.")) return ask("pc/settings", { mode: key }); } });
    openMenu(x, y, [...items, items.length && { line: true }, ...light, ...(id || items.length ? [] : [{ line: true }, { title: "Mode" }, mode("off", "Your colors"), mode("screen", "Immersive"), mode("music", "Music"), { line: true }, refresh])]);
  }
  window.pcMenu = showMenu;
  addEventListener("contextmenu", (e) => {
    // a page's own right-click comes first; typing and picked text keep cut, copy and paste
    if (e.defaultPrevented || e.target.closest?.("textarea, [contenteditable], input:not([type=range], [type=color], [type=checkbox], [type=radio], [type=file])") || String(getSelection())) return;
    if (!local) {
      e.preventDefault();
      return openMenu(e.clientX, e.clientY, [{ text: "Back", go: () => history.back() }, refresh, { line: true }, { text: "Go to Gaming", go: goTo(PC + "/lights") }]);
    }
    const saved = e.target.closest?.("[data-saved]"), own = saved ? [{ title: saved.dataset.saved }, ...[...saved.querySelectorAll("button")].map((b, i) => ({ text: i ? b.title || b.textContent : "Use it", go: () => b.click() }))] : [];
    showMenu(e, saved ? undefined : e.target.closest?.("[data-light]")?.dataset.light, own);
  });

  const icon = (d) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  const ICONS = {
    house: "M4 11 12 4l8 7v9H4zM10 20v-5h4v5",
    gaming: "M6 8h12a4 4 0 0 1 4 4v1a4 4 0 0 1-7 2.6h-6A4 4 0 0 1 2 13v-1a4 4 0 0 1 4-4zM7 10.5v3M5.5 12h3M16 11h.01M18 13h.01",
    design: "M4 20c3 0 5-1 5-4l9-10a2 2 0 0 0-3-3L6 13c-3 0-3 4-2 7z",
    settings: "M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4",
    lights: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3 11v1h6v-1a6 6 0 0 0-3-11z",
    shows: "M4 6h16v12H4zM10 9l5 3-5 3z",
  };
  const button = (className, name, text, href) => {
    const b = document.createElement("button");
    b.className = className;
    b.title = text;
    b.innerHTML = `${icon(ICONS[name])}<span>${text}</span>`;
    b.onclick = () => (location.href = href);
    return b;
  };
  const CSS = `
    .pc-switch { display: flex; gap: 2px; padding: 3px; margin-bottom: 12px; border: 1px solid var(--line); border-radius: var(--r2); flex: none }
    .pc-switch button { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; height: 34px; min-width: 0;
      border: 0; border-radius: var(--r); background: none; color: var(--ink2); font: inherit; cursor: pointer }
    .pc-switch button:hover { background: var(--hover); color: var(--ink) }
    .pc-switch button[aria-current] { background: var(--accent); color: var(--on-accent); font-weight: 600 }
    .rail .pc-switch { flex-direction: column; margin-inline: -4px; padding: 2px }
    .rail .pc-switch button { flex-direction: column; gap: 0; height: 40px; flex: none; font-size: 9px }
    .pc-menu { position: fixed; z-index: 1000; min-width: 210px; max-height: calc(100vh - 8px); overflow: auto; padding: 5px; border: 1px solid var(--border-strong); border-radius: var(--r2);
      background: var(--surface-2); color: var(--ink); font-size: 13px; box-shadow: 0 8px 28px #000a; outline: 0; user-select: none }
    .pc-menu hr { margin: 5px 0; border: 0; border-top: 1px solid var(--line) }
    .pc-menu .t { padding: 6px 10px 4px; color: var(--ink2); font-size: 12px; font-weight: 600 }
    .pc-menu button { border: 0; border-radius: var(--r); background: none; color: inherit; font: inherit; cursor: pointer }
    .pc-menu > button { display: block; width: 100%; padding: 7px 10px; text-align: left }
    .pc-menu > button[aria-checked=true]::after { content: "✓"; float: right }
    .pc-menu button:hover, .pc-menu button:focus { background: var(--surface-3); outline: 0 }
    .pc-menu button:focus-visible { box-shadow: inset 0 0 0 2px var(--sel) }
    .pc-menu button:disabled { color: var(--ink3); background: none; cursor: default }
    .pc-menu .c { display: flex; gap: 5px; padding: 6px 10px }
    .pc-menu .c button { width: 20px; height: 20px; padding: 0; border-radius: 50%; box-shadow: inset 0 0 0 1px #fff4 }
    .pc-menu .c button:hover, .pc-menu .c button:focus { box-shadow: 0 0 0 2px var(--surface-2), 0 0 0 4px var(--ink) }
    .pc-menu .r { display: flex; align-items: center; gap: 2px; padding: 3px 4px 3px 10px }
    .pc-menu .r span { flex: 1; margin-right: 10px }
    .pc-menu .r button { padding: 4px 6px } .pc-menu .r button[aria-checked=true] { background: var(--accent); color: var(--on-accent) }`;

  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.append(style);
    const side = document.querySelector("#side");
    if (!side) return;
    const toggle = document.createElement("div");
    toggle.className = "pc-switch";
    const house = button("", "house", "House", local ? "/pc/house" : "/");
    const gaming = button("", "gaming", "Gaming", (local ? "" : PC) + "/lights");
    (local ? gaming : house).setAttribute("aria-current", "true");
    toggle.append(house, gaming);
    side.querySelector(".brand").after(toggle);
    if (!local) return;

    // the gaming menu, the same on every page; the shared screens' own is hidden
    style.textContent += '#side > .nav[data-view], #btn-pc, #btn-settings, #side-status { display: none }';
    // what only the house's server can do: it does nothing here
    style.textContent += '#sh-auto, #sh-versions, #sh-import-btn, #sh-export, #sh-scene, #sh-sync, [data-show="import"], [data-show="export"], .fld:has(> .btns > [data-bars]) { display: none !important }';
    const item = ([name, text, href]) => { const b = button("nav", name, text, href); if ((location.pathname === "/" ? "/#shows" : location.pathname) === href) { b.classList.add("on"); b.setAttribute("aria-current", "page"); } return b; };
    toggle.after(...[["lights", "Lights", "/lights"], ["design", "Design", "/design"], ["shows", "Shows", "/#shows"]].map(item));
    const settings = item(["settings", "Settings", "/settings"]);
    if (side.querySelector(".grow")) side.append(settings); else side.append(make("div", { className: "grow" }), settings);
  });
})();
