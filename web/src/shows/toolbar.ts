/* Toolbar panels: groups, beats, auto show, export / import, backups, sync, pop-out. */
import { LayoutPreview } from "../layout";
import { ShowsUI } from "../showsui";
import { $, api, devices, esc, scenes, setScenes, toast } from "../app";
import { S } from "./state";
import { coveredLights, fixtureName, roomOf, tracks } from "./lanes";
import { changed, pushUndo, saveNow, serialize, takeRev } from "./core";
import { renderTimeline } from "./timeline";
import { renderSide } from "./sidepanel";
import { renderFrame } from "./preview";
import { clockKeeper, clockNow, DEVICE_SYNC_KEY, deviceSync, pause } from "./playback";
import { openShow } from "./manage";
import { renderTop } from "./topbar";
import { fmt } from "./format";
import { viewThumbs } from "../views";
import type { Analysis, Group } from "../types";

/** The server music settings (GET /api/audio). */
interface AudioState { enabled: boolean; offset: number; volume?: number; testing?: boolean }
// ------------------------------------------------------------ toolbar: groups, beats, auto show, export / import, backups, sync
/** Show a dialog with this content; bind wires up its buttons. */
export function panel(title: string, html: string, bind?: (d: HTMLDialogElement) => void, wide = false) {
  const d = $<HTMLDialogElement>("#dlg-sh");
  d.classList.toggle("wide", wide);
  $("#dlg-sh-body").innerHTML = `<h3>${title}</h3>${html}`;
  d.querySelectorAll<HTMLElement>("[data-close]").forEach(b => b.onclick = () => d.close());
  bind?.(d);
  if (!d.open) d.showModal();
  return d;
}
export function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
export function safeName(n: string | undefined) { return (n || "show").replace(/[^\w\- ]+/g, "").trim() || "show"; }
export async function flushSave(mustSave = false) {
  clearTimeout(S.saveTimer);
  await saveNow();
  // the server would work from its older copy (Auto show) or hand it out (Export): stop instead
  if (mustSave && S.saveDue) throw new Error("Your latest changes couldn't be saved yet, so this wasn't done. Try again in a moment.");
}

/** The set switch over the preview, and the rooms the open show plays in (its timeline lists their lights). */
export function renderShowViews() {
  const box = $("#sh-views"), layout = LayoutPreview.layout() as any;
  viewThumbs(box, layout, f => LayoutPreview.bulbPositions(f));
  const rooms = [...new Set(LayoutPreview.fixtures().filter(f => f.deviceId).map(f => roomOf(f.deviceId)))];
  if (rooms.length < 2 || !S.show) return;
  box.classList.remove("hidden");
  const plays = document.createElement("div");
  plays.className = "sh-plays";
  const fx = LayoutPreview.fixtures(), mine = coveredLights();
  const on = new Set(S.show.rooms?.length ? S.show.rooms : rooms.filter(r => fx.some(f => mine.has(f.id) && roomOf(f.deviceId) === r)));
  for (const r of rooms) {
    const label = document.createElement("label"), tick = document.createElement("input");
    tick.type = "checkbox"; tick.checked = on.has(r);
    tick.onchange = () => {
      if (tick.checked) on.add(r); else if (on.size > 1) on.delete(r); else { tick.checked = true; return toast("A show plays in at least one room", true); }
      S.show!.rooms = rooms.filter(x => on.has(x));
      delete S.show!.views;     // (the rooms decide its lights from now on)
      changed();
      window.onShowsLayout?.();  // its timeline lists the lights of the rooms ticked
      renderShowViews();
    };
    label.append(tick, `Show plays in ${r}`);
    plays.append(label);
  }
  box.append(plays);
}
for (const e of ["lc-preview-built", "lc-show-opened"]) document.addEventListener(e, renderShowViews);

// ---- the picture at the playhead, kept as a scene
export function sceneFromShow() {
  const show = S.show;
  if (!show) return toast("Open a show first", true);
  const placed = new Set(LayoutPreview.fixtures().map(f => f.deviceId));
  const lights = devices.filter(d => placed.has(d.id));
  if (!lights.length) return toast("Place lights on the Sets screen first", true);
  const t = clockNow();
  panel("Save as scene", `<p class="sub">Keeps the picture at ${fmt(t)} on your lights. Unticked lights are left as they are.</p>
    <label>Name <input id="ss-name" maxlength="60" value="${esc(show.name)} ${fmt(t)}"></label>
    ${lights.map(d => `<label class="sh-chk"><input type="checkbox" data-dev="${esc(d.id)}" checked> ${esc(d.name)}</label>`).join("")}
    <div class="dlg-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ss-save">Save scene</button></div>`, d => {
    $("#ss-save").onclick = async () => {
      const ids = [...d.querySelectorAll<HTMLInputElement>("[data-dev]:checked")].map(x => x.dataset.dev);
      if (!ids.length) return toast("Tick at least one light", true);
      try {
        const s = await api("POST", "/api/scenes/from-show", { show, t, ids, name: $<HTMLInputElement>("#ss-name").value });
        if (!s?.id) throw new Error("The scene was not saved. Try again.");
        setScenes([...scenes, s]);
        d.close();
        toast(`Saved "${s.name}". It's on the Lights screen.`);
      } catch (e) { toast(e.message, true); }
    };
  });
}

// ---- light groups
export async function groupsPanel() {
  const fx = LayoutPreview.fixtures();
  if (!fx.length) return toast("Place lights on the Sets screen first", true);
  // (all groups are saved together: one added on another device since this page opened must be in the list)
  try { S.groups = await api("GET", "/api/groups"); } catch (e) { return toast(e.message, true); }
  const draft: Group[] = structuredClone(S.groups);
  const render = (d: HTMLDialogElement) => {
    const body = $(".g-list", d);
    body.innerHTML = draft.length ? "" : `<p class="sub">No groups yet. A group is one track for several lights, and effects flow
      from one light into the next in the order you set (e.g. a chase that runs along your whole roofline).</p>`;
    draft.forEach((g, gi) => {
      const order = [...g.members.filter(m => fx.some(f => f.id === m)), ...fx.map(f => f.id).filter(id => !g.members.includes(id))];
      const box = document.createElement("div");
      box.className = "g-box";
      box.innerHTML = `<div class="lt-row" style="gap:6px"><input class="g-name" value="${esc(g.name)}" placeholder="Group name">
          <button class="btn small danger" data-gdel title="Delete this group">✕</button></div>
        <div class="g-members">${order.map(id => `<div class="g-m" data-id="${id}"><label class="lt-check">
          <input type="checkbox" ${g.members.includes(id) ? "checked" : ""}> ${esc(fixtureName(id))}</label><span class="spacer"></span>
          <button class="btn small" data-up title="Earlier in the flow">↑</button><button class="btn small" data-down title="Later in the flow">↓</button></div>`).join("")}</div>`;
      const sync = () => { g.members = [...box.querySelectorAll<HTMLElement>(".g-m")].filter(r => $<HTMLInputElement>("input", r).checked).map(r => r.dataset.id || ""); };
      $(".g-name", box).oninput = e => (g.name = (e.target as HTMLInputElement).value);
      $("[data-gdel]", box).onclick = () => { draft.splice(gi, 1); render(d); };
      box.querySelectorAll<HTMLElement>(".g-m input").forEach(i => i.onchange = sync);
      box.querySelectorAll<HTMLElement>("[data-up],[data-down]").forEach(b => b.onclick = () => {
        const row = b.closest<HTMLElement>(".g-m"), list = row?.parentNode;
        if (!row || !list) return;
        if (b.hasAttribute("data-up")) row.previousElementSibling && list.insertBefore(row, row.previousElementSibling);
        else row.nextElementSibling && list.insertBefore(row.nextElementSibling, row);
        sync();
      });
      body.appendChild(box);
    });
  };
  panel("Light groups", `<p class="sub">A group gets its own track, so one effect can run across several lights. Tick the lights in it; ↑ ↓ set the order a moving effect travels.</p><div class="g-list"></div>
    <div class="dlg-actions"><button class="btn" data-gadd>+ New group</button><span class="spacer"></span>
      <button class="btn" data-close>Cancel</button><button class="btn primary" data-gsave>Save groups</button></div>`, d => {
    render(d);
    $("[data-gadd]", d).onclick = () => {
      draft.push({ id: "", name: draft.length ? `Group ${draft.length + 1}` : "Roofline", members: fx.filter(f => f.type !== "tree").map(f => f.id) });
      render(d);
    };
    $("[data-gsave]", d).onclick = async () => {
      // a group needs lights; one whose name was cleared gets a number rather than being dropped
      const saved = draft.filter(g => g.members.length).map((g, i) => ({ ...g, name: g.name.trim() || `Group ${i + 1}` }));
      const keep = new Set(saved.filter(g => g.id).map(g => g.id));
      const orphans = S.show ? S.show.clips.filter(c => S.groups.some(g => g.id === c.track) && !keep.has(c.track)) : [];
      if (orphans.length && !confirm(`${orphans.length} clip(s) on deleted groups will be removed from this show. Continue?`)) return;
      try {
        S.groups = await api("PUT", "/api/groups", { groups: saved });
        if (orphans.length && S.show) { S.show.clips = S.show.clips.filter(c => !orphans.includes(c)); changed(true); }   // no undo: the group is gone
        d.close();
        renderTimeline(); renderSide(); renderFrame();
        toast("Groups saved — each one has its own track now");
      } catch (e) { toast(e.message, true); }
    };
  });
}

// ---- beats
/** The beats arrived or went: the top bar's facts (bars · BPM) and the panel's tempo follow. */
export function setBpmLabel() {
  renderTop();
  if (!S.sel.size) renderSide();
}
export async function loadAnalysis(waitForIt = false) {
  S.analysis = null; setBpmLabel();
  if (!S.show?.audio) return null;
  const forShow = S.show.id;
  for (let i = 0; i < (waitForIt ? 20 : 1); i++) {
    try {
      const r = await api("GET", `/api/shows/${forShow}/analysis`);
      if (S.show?.id !== forShow) return null;
      if (r.analysis) { S.analysis = r.analysis; setBpmLabel(); if (ShowsUI.get("gridMode") !== "seconds") renderTimeline(); return S.analysis; }
    } catch { /* try again */ }
    if (waitForIt) await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}
export async function beatsPanel() {
  if (!S.show?.audio) return toast("Add music to this show first (show menu → Add music)", true);
  const sh = S.show;
  panel("Beat markers", `<p class="sub"><span class="spin"></span>Listening to the song…</p>`);
  let found = S.analysis;
  try {
    if (!found) found = (await api("POST", `/api/shows/${sh.id}/analyze`)).analysis;
    if (S.show !== sh) return;            // (another show was opened meanwhile)
    S.analysis = found;
  } catch (e) {
    if (S.show !== sh) return;
    panel("Beat markers", `<p class="sub">${esc(e.message)}</p><div class="dlg-actions"><button class="btn" data-close>Close</button></div>`); return; }
  if (!found) return;
  const a: Analysis = found;
  setBpmLabel();
  const half = a.beats.flatMap((b, i) => (i + 1 < a.beats.length ? [b, (b + a.beats[i + 1]) / 2] : [b]));
  panel("Beat markers", `
    <p><b>${Math.round(a.bpm)} BPM</b> <span class="sub">· ${a.beats.length} beats · ${a.downbeats.length} bars · ${a.onsets.length} hits</span></p>
    <p class="sub">Markers are the yellow lines on the timeline. Clips snap to them, so placing effects on the beat is just click-and-drag.</p>
    <div class="b-grid">
      <button class="btn" data-mk="downbeats">Mark every bar<small>${a.downbeats.length} markers</small></button>
      <button class="btn" data-mk="beats">Mark every beat<small>${a.beats.length} markers</small></button>
      <button class="btn" data-mk="half">Mark half-beats<small>${half.length} markers</small></button>
      <button class="btn" data-mk="onsets">Mark drum hits &amp; notes<small>${a.onsets.length} markers</small></button>
    </div>
    <label class="lt-check" style="margin:10px 0"><input type="checkbox" id="b-keep"> Keep the markers I already have</label>
    <div class="dlg-actions"><button class="btn danger" data-clear>Clear all markers</button><button class="btn" data-again>Listen again</button>
      <span class="spacer"></span><button class="btn" data-close>Close</button></div>`, d => {
    d.querySelectorAll<HTMLElement>("[data-mk]").forEach(b => b.onclick = () => {
      const mk = b.dataset.mk as "half" | "downbeats" | "beats" | "onsets";
      const list = mk === "half" ? half : a[mk];
      pushUndo(serialize());
      const base = $<HTMLInputElement>("#b-keep", d).checked ? sh.markers || [] : [];
      sh.markers = [...new Set([...base, ...list].map(x => +(+x).toFixed(3)))].sort((x, y) => x - y);
      changed(true); d.close();
      toast(`${sh.markers.length} markers`);
    });
    $("[data-clear]", d).onclick = () => { pushUndo(serialize()); sh.markers = []; changed(true); d.close(); };
    $("[data-again]", d).onclick = async () => { S.analysis = null; await beatsPanel(); };
  });
}

// ---- automatic show from the music
export function autoPanel() {
  const sh = S.show;
  if (!sh?.audio) return toast("Add music to this show first (show menu → Add music)", true);
  const styles = { christmas: "Christmas (red, green, white)", candy: "Candy cane (red, white)", winter: "Winter (blue, white, purple)",
    warm: "Warm (orange, gold, red)", rainbow: "Rainbow", halloween: "Halloween", usa: "Red, white & blue" };
  panel("Auto show", `
    <p class="sub">Builds a show that follows this song: a new look every 8 bars, calmer looks in quiet parts,
      beat-synced chases and bass flashes in the loud parts. Edit anything afterwards — it's all normal clips.</p>
    <label>Colors <select id="a-style">${Object.entries(styles).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
    <label>On which track <select id="a-track">${tracks().filter(t => t.id === "all" || t.group).map(t =>
      `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></label>
    <label class="lt-check"><input type="checkbox" id="a-replace" checked> Replace the effects already in this show (${sh.clips.length})</label>
    <label class="lt-check" style="margin-top:6px"><input type="checkbox" id="a-markers" checked> Add a marker on every bar</label>
    <div class="dlg-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" data-go>Make the show</button></div>`, d => {
    $("[data-go]", d).onclick = async ev => {
      d.oncancel = e => e.preventDefault();      // (Esc or Cancel wouldn't stop the server: wait for it)
      $<HTMLButtonElement>("[data-close]", d).disabled = true;
      const btn = ev.target as HTMLButtonElement;
      btn.disabled = true; btn.innerHTML = `<span class="spin"></span>Working…`;
      try {
        await pause();
        await flushSave(true);
        if (S.show !== sh) return d.close();      // (the newer version was loaded instead: this was asked for the older one)
        const res = await api("POST", `/api/shows/${sh.id}/autoshow`, { style: $<HTMLInputElement>("#a-style", d).value,
          track: $<HTMLInputElement>("#a-track", d).value, replace: $<HTMLInputElement>("#a-replace", d).checked, markers: $<HTMLInputElement>("#a-markers", d).checked });
        if (S.show !== sh) return;
        pushUndo(serialize());
        sh.clips = res.clips; sh.markers = res.markers || []; takeRev(sh, res);
        S.sel = new Set(); S.selected = null;
        await loadAnalysis();
        changed(true); d.close();
        toast(`Made ${res.clips.length} clips — press Play (Ctrl+Z undoes it)`);
      } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = "Make the show"; }
      finally { d.oncancel = null; $<HTMLButtonElement>("[data-close]", d).disabled = false; }
    };
  });
}

// ---- export / import / backups
export async function exportShow() {
  if (!S.show) return;
  try {
    await flushSave(true);
    const data = await api("GET", `/api/shows/${S.show.id}/export`);
    download(`${safeName(S.show.name)}.lcshow.json`, JSON.stringify(data));
    toast(`Exported “${S.show.name}”${data.audio ? " with its music" : ""}`);
  } catch (e) { toast(e.message, true); }
}
/** Earlier versions of the open show (kept every ten minutes while it is edited): open one as a copy, or put it back. */
export async function versionsPanel() {
  const sh = S.show;
  if (!sh) return;
  let list: { name: string; saved: number; clips: number }[] = [];
  try { await flushSave(); list = await api("GET", `/api/shows/${sh.id}/versions`); } catch (e) { return toast(e.message, true); }
  const when = (t: number) => {
    const d = new Date(t * 1000), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
    const day = days === 0 ? "Today" : days === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    return `${day}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  };
  const now = sh.clips.length;
  panel("Earlier versions", `
    <p class="sub">“${esc(sh.name)}” as it was earlier. While you edit, a version is kept every ten minutes, and always just
      before anything other than this editor changes the show. Everything from the last 3 days is kept, then one a day for 60 days.</p>
    <div class="bk-list">${list.length ? list.map(v => `<div class="bk" data-name="${v.name}">
      <div><b>${esc(when(v.saved))}</b> <span class="sub">${v.clips} effects${v.clips === now ? "" : ` (${v.clips > now ? "+" : "−"}${Math.abs(v.clips - now)} vs now)`}</span></div>
      <span class="spacer"></span><button class="btn small" data-copy title="Opens this version as a new show beside the current one">Open as a copy</button>
      <button class="btn small" data-back title="Replaces the show with this version. The show as it is now is kept as a version first.">Put it back</button></div>`).join("")
      : `<p class="sub">No earlier versions yet. The first one is kept the next time this show changes.</p>`}</div>
    <div class="dlg-actions"><span class="spacer"></span><button class="btn" data-close>Close</button></div>`, d => {
    const restore = async (b: HTMLElement, copy: boolean) => {
      const row = b.closest<HTMLElement>(".bk"), name = row?.dataset.name, label = row?.querySelector("b")?.textContent || "";
      if (!name) return;
      if (!copy && !confirm(`Put “${sh.name}” back to how it was ${label}?\n\nThe show as it is now is kept as a version first, so you can undo this from the same list.`)) return;
      try {
        await pause();
        const s2 = await api("POST", `/api/shows/${sh.id}/versions/${name}/restore`, { copy });
        if (copy) S.shows.push({ id: s2.id, name: s2.name });
        d.close();
        await openShow(s2.id);
        renderTop();
        toast(copy ? `Opened “${s2.name}”` : `“${s2.name}” is back to ${label}`);
      } catch (e) { toast(e.message, true); }
    };
    d.querySelectorAll<HTMLElement>("[data-copy]").forEach(b => b.onclick = () => restore(b, true));
    d.querySelectorAll<HTMLElement>("[data-back]").forEach(b => b.onclick = () => restore(b, false));
  });
}
export async function backupsPanel() {
  let list: { name: string; time: string; size: number }[] = [];
  try { list = await api("GET", "/api/backups"); } catch (e) { return toast(e.message, true); }
  panel("Backups", `
    <p class="sub">A copy of everything (lights, layout, shows, automations) is kept automatically once a day, 30 days back.
      (For one show, its menu has <b>Earlier versions</b>: every ten minutes while you edit.)
      Restoring a show adds it as a copy, so nothing current is overwritten. Music files aren't part of the daily copy —
      use <b>Export</b> to keep a show together with its song.</p>
    <div class="bk-list">${list.length ? list.map(b => `<div class="bk" data-name="${b.name}">
      <div><b>${esc(b.time)}</b> <span class="sub">${Math.round(b.size / 1024)} KB</span></div>
      <span class="spacer"></span><button class="btn small" data-shows>Restore a show…</button>
      <button class="btn small" data-dl title="Download this backup">⇩</button></div><div class="bk-shows hidden"></div>`).join("")
      : `<p class="sub">No backups yet — the first one is made with today's first change.</p>`}</div>
    <div class="dlg-actions"><button class="btn" data-now>Back up now</button><span class="spacer"></span><button class="btn" data-close>Close</button></div>`, d => {
    $("[data-now]", d).onclick = async () => { try { await api("POST", "/api/backups"); toast("Backed up"); backupsPanel(); } catch (e) { toast(e.message, true); } };
    d.querySelectorAll<HTMLElement>("[data-dl]").forEach(b => b.onclick = async () => {
      const name = b.closest<HTMLElement>(".bk")?.dataset.name || "backup.json";
      download(name, JSON.stringify(await api("GET", `/api/backups/${name}/download`), null, 1));
    });
    d.querySelectorAll<HTMLElement>("[data-shows]").forEach(b => b.onclick = async () => {
      const row = b.closest<HTMLElement>(".bk"), box = row?.nextElementSibling as HTMLElement | null, name = row?.dataset.name;
      if (!box || !name) return;
      if (!box.classList.contains("hidden")) { box.classList.add("hidden"); return; }
      const ss: { id: string; name: string; clips: number }[] = await api("GET", `/api/backups/${name}/shows`);
      box.innerHTML = ss.length ? ss.map(x => `<div class="bk-show"><span>${esc(x.name)} <span class="sub">${x.clips} clips</span></span>
        <button class="btn small" data-restore="${x.id}">Restore as a copy</button></div>`).join("") : `<p class="sub">No shows in this backup.</p>`;
      box.classList.remove("hidden");
      box.querySelectorAll<HTMLElement>("[data-restore]").forEach(r => r.onclick = async () => {
        try {
          const s2 = await api("POST", `/api/backups/${name}/restore-show`, { show_id: r.dataset.restore });
          S.shows.push({ id: s2.id, name: s2.name });
          d.close();
          if (!S.visible) window.showView?.("shows");
          await openShow(s2.id);
          toast(`Restored “${s2.name}”`);
        } catch (e) { toast(e.message, true); }
      });
    });
  }, true);
}

// ---- sync calibration: "This device" (music played by the Shows editor on this phone / computer) and the server's
// music (FM transmitter / speakers). Both flash every light once a second with a click; you slide until they match.
export async function syncPanel() {
  let st: AudioState;
  try { st = await api("GET", "/api/audio"); } catch (e) { return toast(e.message, true); }
  let timer: ReturnType<typeof setTimeout> | undefined;
  // this device: the click plays here, through the same kind of player as a show's song, and the lights are kept
  // DEVICE ms ahead of it, exactly as while editing (playback.ts lightsTime)
  let dev = Math.round(deviceSync() * 1000), devTest: { audio: HTMLAudioElement; timer: number } | null = null;
  const draw = (d: HTMLElement) => {
    const ms = Math.round(st.offset * 1000);
    $("#sy-val", d).textContent = (ms > 0 ? "+" : "") + ms + " ms";
    $<HTMLInputElement>("#sy-range", d).value = String(ms);
    $("[data-test]", d).textContent = st.testing && !devTest ? "■ Stop test" : "▶ Start test";
    $("#sy-dval", d).textContent = (dev > 0 ? "+" : "") + dev + " ms";
    $<HTMLInputElement>("#sy-drange", d).value = String(dev);
    $("[data-dtest]", d).textContent = devTest ? "■ Stop test" : "▶ Start test";
  };
  const setOffset = (d: HTMLElement, ms: number) => {
    st.offset = Math.max(-1000, Math.min(2000, ms)) / 1000;
    draw(d);
    clearTimeout(timer);
    timer = setTimeout(async () => { try { st = await api("PUT", "/api/audio", { offset: st.offset }); draw(d); } catch (e) { toast(e.message, true); } }, 150);
  };
  const setDevice = (d: HTMLElement, ms: number) => {
    dev = Math.max(-300, Math.min(800, Math.round(ms)));
    localStorage.setItem(DEVICE_SYNC_KEY, String(dev));
    draw(d);
  };
  let closed = false;       // (Done was pressed, maybe while a test was still starting)
  const stopDevice = async () => {
    if (!devTest) return;
    clearInterval(devTest.timer); devTest.audio.pause(); devTest = null;
    st.testing = false;
    await api("POST", "/api/audio/sync-test", { action: "stop" }).catch(() => {});
  };
  const startDevice = async (d: HTMLElement) => {
    await pause();
    st = await api("POST", "/api/audio/sync-test", { action: "start", device: true });   // lights flash each second
    const audio = new Audio("/media/sync-test-60.wav");   // a minute: a click at the start of each second
    audio.loop = true;
    await audio.play();
    if (closed) { audio.pause(); return void await api("POST", "/api/audio/sync-test", { action: "stop" }); }
    let rtt = 0.03;
    const keeper = clockKeeper();
    const keep = async () => {   // keep the lights `dev` ms ahead of the click heard here, as while playing a show
      const t0 = performance.now();
      try {
        const p = await api("GET", "/api/player");
        rtt = rtt * 0.8 + (performance.now() - t0) / 1000 * 0.2;
        if (!devTest || !p.playing) return;
        keeper.check(audio.currentTime + dev / 1000, p.t + rtt / 2, rtt, to => { api("POST", "/api/player/seek", { t: to }).catch(() => {}); }, 60);
      } catch { /* try again next time */ }
    };
    devTest = { audio, timer: window.setInterval(keep, 100) };
    draw(d);
  };
  const d = panel("Music sync", `
    <div class="eyebrow">This device</div>
    <p class="sub">For music you hear from this phone or computer (a Bluetooth speaker adds delay). Start the test: the lights
      flash once a second and this device clicks. Move the slider until the two happen together.</p>
    <div class="sy-row"><button class="btn primary" data-dtest>▶ Start test</button><b id="sy-dval" class="sy-val"></b></div>
    <div class="sh-numrow"><span class="sub">Lights later</span><input type="range" id="sy-drange" min="-300" max="800" step="5" class="knob">
      <span class="sub">Lights earlier</span></div>
    <div class="lt-row" style="gap:6px;margin-top:8px;justify-content:center">
      <button class="btn small" data-dnudge="-50">−50</button><button class="btn small" data-dnudge="-10">−10</button>
      <button class="btn small" data-dnudge="10">+10</button><button class="btn small" data-dnudge="50">+50</button>
      <button class="btn small" data-dnudge="reset">Reset</button></div>
    <p class="sub" style="margin-top:10px">Flash comes <b>after</b> the click → slide right (lights earlier). Flash comes
      <b>before</b> → slide left. Saved on this device straight away; it also applies while a show plays in the editor.</p>
    <hr class="sy-hr">
    ${st.enabled ? `<div class="eyebrow">Server music</div>` : `<details><summary class="eyebrow">Server music (not set up, you can skip this)</summary>
    <p class="sub">The server isn't playing music through its own speaker or FM transmitter. To set it up, add <code>LC_AUDIO_DEVICE</code> in docker-compose.yml.</p>`}
    <p class="sub">For the song coming out of the server (FM transmitter / speakers). Start the test: every light flashes white
      once a second with a click. Stand where you can see the lights and hear the radio or speaker, and move the slider until
      the flash and the click happen together.</p>
    <div class="sy-row"><button class="btn" data-test>▶ Start test</button><b id="sy-val" class="sy-val"></b></div>
    <div class="sh-numrow"><span class="sub">Music later</span><input type="range" id="sy-range" min="-500" max="1500" step="5" class="knob">
      <span class="sub">Music earlier</span></div>
    <div class="lt-row" style="gap:6px;margin-top:8px;justify-content:center">
      <button class="btn small" data-nudge="-50">−50</button><button class="btn small" data-nudge="-10">−10</button>
      <button class="btn small" data-nudge="10">+10</button><button class="btn small" data-nudge="50">+50</button>
      <button class="btn small" data-nudge="reset">Reset</button></div>
    <p class="sub" style="margin-top:10px">Flash comes <b>before</b> the click → slide right (music earlier). Flash comes <b>after</b> → slide left.
      Saved automatically. FM radios usually need 100–300 ms.</p>
    ${st.enabled ? "" : "</details>"}
    <div class="dlg-actions"><button class="btn" data-close>Done</button></div>`, dd => {
    draw(dd);
    $("#sy-range", dd).oninput = e => setOffset(dd, +(e.target as HTMLInputElement).value);
    dd.querySelectorAll<HTMLElement>("[data-nudge]").forEach(b => b.onclick = () =>
      setOffset(dd, b.dataset.nudge === "reset" ? 150 : Math.round(st.offset * 1000) + +(b.dataset.nudge ?? 0)));
    $("#sy-drange", dd).oninput = e => setDevice(dd, +(e.target as HTMLInputElement).value);
    dd.querySelectorAll<HTMLElement>("[data-dnudge]").forEach(b => b.onclick = () =>
      setDevice(dd, b.dataset.dnudge === "reset" ? 0 : dev + +(b.dataset.dnudge ?? 0)));
    $("[data-test]", dd).onclick = async () => {
      try {
        await stopDevice();
        if (!st.testing) await pause();
        st = await api("POST", "/api/audio/sync-test", { action: st.testing ? "stop" : "start" });
        if (closed && st.testing) await api("POST", "/api/audio/sync-test", { action: "stop" });
        else draw(dd);
      } catch (e) { toast(e.message, true); }
    };
    $("[data-dtest]", dd).onclick = async () => {
      try {
        if (devTest) await stopDevice(); else await startDevice(dd);
        if (!closed) draw(dd);
      } catch (e) { await stopDevice(); if (closed) return; draw(dd); toast("Could not start the test: " + (e as Error).message, true); }
    };
  });
  d.addEventListener("close", async () => {
    closed = true;
    await stopDevice();
    if (st.testing) { st.testing = false; await api("POST", "/api/audio/sync-test", { action: "stop" }).catch(() => {}); }
  }, { once: true });
}

// ---- pop-out timeline: the transport bar and timeline move into their own window (the very same elements, so every
// click, drag and shortcut works there), and the preview here gets their room. Closing that window docks them back.
export function popParts() { return [$(".sh-transport"), $(".sh-timeline")]; }
export function popOut() {
  if (S.popWin && !S.popWin.closed) { S.popWin.focus(); return; }
  const w = window.open("", "lc-timeline", `width=${Math.min(screen.availWidth || 1500, 1500)},height=560`);
  if (!w) return toast("The browser blocked the new window. Allow pop-ups for this page and try again.", true);
  const d = w.document;
  d.open();
  d.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Timeline · ${esc(S.show?.name || "Showstopper")}</title>
    <link rel="stylesheet" href="${new URL("style.css", location.href)}"></head>
    <body class="sh-pop-body">${document.querySelector("body > svg")?.outerHTML || ""}<main id="sh-pop" class="sh-pop"></main></body></html>`);
  d.close();
  const root = d.getElementById("sh-pop");
  if (!root) return;
  popParts().forEach(el => root.appendChild(el));
  S.popWin = w; window.__popDoc = d; window.__popRoot = root;
  ShowsUI.setPopped(true);
  $("#sh-dock").classList.remove("hidden");
  $("#sh-popout").title = "Put the timeline back in this window";
  d.addEventListener("keydown", ev => {   // shortcuts typed over there work the same as here
    if ((ev.target as HTMLElement).closest?.<HTMLElement>("input, select, textarea, dialog")) return;     // (a dialog in that window handles its own keys)
    const copy = new KeyboardEvent("keydown", { key: ev.key, code: ev.code, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey,
      altKey: ev.altKey, metaKey: ev.metaKey, repeat: ev.repeat, bubbles: true, cancelable: true });
    if (!document.dispatchEvent(copy)) ev.preventDefault();
  });
  w.addEventListener("resize", () => window.onShowsLayout?.());
  w.addEventListener("pagehide", dock);
  setTimeout(() => window.onShowsLayout?.(), 50);
}
export function dock() {
  if (!window.__popDoc) return;
  const home = document.getElementById("view-shows");
  popParts().forEach(el => el && home?.appendChild(el));
  window.__popDoc = undefined; window.__popRoot = undefined;
  const w = S.popWin;
  S.popWin = null;
  ShowsUI.setPopped(false);
  $("#sh-dock").classList.add("hidden");
  $("#sh-popout").title = "Pop the timeline out into its own window, so the preview gets this whole screen";
  if (w && !w.closed) w.close();
  window.onShowsLayout?.();
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initToolbar() {
  $("#sh-import").onchange = async e => {
    const file = (e.target as HTMLInputElement).files?.[0];
    (e.target as HTMLInputElement).value = "";
    if (!file) return;
    try {
      let data;
      try { data = JSON.parse(await file.text()); } catch { throw new Error("That isn't a Showstopper show file"); }
      const s2 = await api("POST", "/api/shows/import", data);
      S.groups = await api("GET", "/api/groups");
      S.shows.push({ id: s2.id, name: s2.name });
      await openShow(s2.id);
      toast(`Imported “${s2.name}”`);
    } catch (err) { toast("Couldn't import that file: " + err.message, true); }
  };
  $("#sh-popout").onclick = () => (S.popWin ? dock() : popOut());
  $("#sh-dock").onclick = dock;
  window.addEventListener("pagehide", () => { if (S.popWin && !S.popWin.closed) S.popWin.close(); });
  
  // ---- toolbar wiring
  $("#sh-groups").onclick = groupsPanel;
  $("#sh-beats").onclick = beatsPanel;
  $("#sh-auto").onclick = autoPanel;
  $("#sh-export").onclick = exportShow;
  $("#sh-versions").onclick = versionsPanel;
  $("#sh-import-btn").onclick = () => $("#sh-import").click();
  window.ShowsSettings = { backups: backupsPanel, sync: syncPanel };
  $("#sh-sync").onclick = () => syncPanel();
  $("#sh-scene").onclick = sceneFromShow;
}

