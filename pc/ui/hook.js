// Added by the PC program to every page in its window: the House / Gaming switch at the top of the sidebar, and on
// the PC's own pages the gaming menu under it.
(() => {
  if (window.__showstopperPc) return;
  window.__showstopperPc = true;
  const PC = "http://127.0.0.1:8377";
  const local = location.hostname === "127.0.0.1";

  // ask before a show takes over from immersive mode or music lights
  if (local) {
    const plain = window.fetch.bind(window);
    window.fetch = async (path, options) => {
      if (path === "/api/player/play" && options?.body && JSON.parse(options.body).output) {
        const s = await (await plain("/api/pc/settings")).json();
        const what = { screen: "immersive mode", music: "music lights" }[s.mode];
        if (what && !confirm(`This will turn off ${what}.`)) {
          return new Response(JSON.stringify({ error: "Not started." }), { status: 409 });
        }
      }
      return plain(path, options);
    };
  }

  const icon = (d) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  const ICONS = {
    house: "M4 11 12 4l8 7v9H4zM10 20v-5h4v5",
    gaming: "M6 8h12a4 4 0 0 1 4 4v1a4 4 0 0 1-7 2.6h-6A4 4 0 0 1 2 13v-1a4 4 0 0 1 4-4zM7 10.5v3M5.5 12h3M16 11h.01M18 13h.01",
    setup: "M3 5h18v11H3zM9 20h6M12 16v4",
    devices: "M2 8h20v9H2zM5 11h.01M8 11h.01M11 11h.01M14 11h.01M17 11h2M7 14h9",
    find: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20M10.5 8v5M8 10.5h5",
    modes: "M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4",
    lights: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3 11v1h6v-1a6 6 0 0 0-3-11z",
    shows: "M4 6h16v12H4zM10 9l5 3-5 3z",
    sets: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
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
    .rail .pc-switch button { flex-direction: column; gap: 0; height: 40px; flex: none; font-size: 9px }`;

  addEventListener("DOMContentLoaded", () => {
    const side = document.querySelector("#side");
    if (!side) return;
    const style = document.createElement("style");
    style.textContent = CSS;
    const toggle = document.createElement("div");
    toggle.className = "pc-switch";
    const house = button("", "house", "House", local ? "/pc/house" : "/");
    const gaming = button("", "gaming", "Gaming", (local ? "" : PC) + "/setup");
    (local ? gaming : house).setAttribute("aria-current", "true");
    toggle.append(house, gaming);
    side.querySelector(".brand").after(toggle);
    document.head.append(style);
    if (!local) return;

    // the gaming menu: the schedule and the home page belong to the house, so they are not in it
    style.textContent += '#side .nav[data-view="home"], #side .nav[data-view="schedule"], #side .nav .k { display: none }';
    const item = ([name, text, href]) => button(location.pathname === href ? "nav on" : "nav", name, text, href);
    const ours = [["setup", "My setup", "/setup"], ["modes", "Modes", "/pc"], ["devices", "Devices", "/devices"], ["find", "Find lights", "/find"]].map(item);
    const first = side.querySelector(".nav[data-view]");
    if (first) first.before(...ours);
    else toggle.after(...ours, ...[["lights", "Lights", "/#lights"], ["shows", "Shows", "/#shows"], ["sets", "Sets", "/#house"]].map(item));
  });
})();
