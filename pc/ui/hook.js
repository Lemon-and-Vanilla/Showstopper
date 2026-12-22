// Added by the PC program to every page in its window: the Gaming tab. On the house screens it is one more tab; in
// the PC's own screens the sidebar becomes the gaming one, with the way back to the house.
(() => {
  if (window.__showstopperPc) return;
  window.__showstopperPc = true;
  const PC = "http://127.0.0.1:8377";
  const local = location.origin === PC;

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

  const ICONS = {
    gaming: '<path d="M6 8h12a4 4 0 0 1 4 4v1a4 4 0 0 1-7 2.6h-6A4 4 0 0 1 2 13v-1a4 4 0 0 1 4-4zM7 10.5v3M5.5 12h3M16 11h.01M18 13h.01"/>',
    house: '<path d="M4 11 12 4l8 7v9H4zM10 20v-5h4v5"/>',
    modes: '<path d="M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4"/>',
  };
  const tab = (icon, text, href) => {
    const b = document.createElement("button");
    b.className = "nav";
    b.title = text;
    b.innerHTML = `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</svg><span>${text}</span>`;
    b.onclick = () => (location.href = href);
    return b;
  };

  addEventListener("DOMContentLoaded", () => {
    const first = document.querySelector("#side .nav[data-view]");
    if (!first) return;
    if (!local) {
      first.before(tab("gaming", "Gaming", PC + "/#lights"));
      return;
    }
    // in the gaming tab: the house is one click away, the schedule belongs to the house, and the modes are up front
    const modes = tab("modes", "Modes", "/pc");
    first.before(tab("house", "House", "/pc/house"), modes);
    const hide = document.createElement("style");
    hide.textContent = '#side .nav[data-view="home"], #side .nav[data-view="schedule"] { display: none }';
    document.head.append(hide);
    const brand = document.querySelector("#side .brand span");
    if (brand) brand.textContent = "Gaming";
  });
})();
