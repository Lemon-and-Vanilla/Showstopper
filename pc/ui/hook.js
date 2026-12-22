// Added to the screens by the PC program: asks before a show takes over from screen-following or music.
(() => {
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
})();
