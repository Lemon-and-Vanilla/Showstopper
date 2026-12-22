/* The show's music and its waveform. */
import { $, api, toast } from "../app";
import { S } from "./state";
import { measureWaveform } from "./waveform";
import { applyVolume, loopOn, pause } from "./playback";
import { renderTimeline } from "./timeline";
import { fmt } from "./format";
import { loadAnalysis, setBpmLabel } from "./toolbar";
import { changed, pushUndo, saveNow, serialize, takeRev } from "./core";
import { renderSide } from "./sidepanel";
import type { Show } from "../types";
// ------------------------------------------------------------ music
let audioGen = 0;
export async function loadAudio() {
  const mine = ++audioGen;      // (a second call for the same show, while the song is still loading, makes this one's later steps stale)
  if (S.audio) { S.audio.pause(); S.audio = null; }
  if (S.audioUrl) { URL.revokeObjectURL(S.audioUrl); S.audioUrl = null; }
  S.wave = null;
  $("#sh-audio-remove").classList.toggle("hidden", !S.show?.audio);
  $("#sh-music-txt").textContent = S.show?.audio ? "Change music…" : "Add music…";
  if (!S.show?.audio) return;
  const forShow = S.show.id;
  try {
    const buf = await (await fetch(S.show.audio)).arrayBuffer();
    if (S.show?.id !== forShow || mine !== audioGen) return;
    S.audioUrl = URL.createObjectURL(new Blob([buf]));   // blob URL so seeking works everywhere
    S.audio = new Audio(S.audioUrl);
    S.audio.loop = loopOn();      // (follows the Repeat box: a song that ends in a show that repeats starts over)
    applyVolume();
    S.audio.addEventListener("ended", () => { if (S.playing && !S.audio?.loop) pause(); });
    const wave = await measureWaveform(buf.slice(0));
    if (mine !== audioGen) return;
    S.wave = wave;
    if (S.show?.id === forShow) renderTimeline();
  } catch (e) {
    toast("Could not load the music: " + e.message, true);
  }
}

/** Before the server changes the show's song: this page's own edits are saved first, so they count as known in takeRev. */
async function settle(show: Show): Promise<Show> {
  await pause();
  if (S.saveDue && S.show === show) { clearTimeout(S.saveTimer); await saveNow(show); }
  return S.show?.id === show.id ? S.show : show;      // (a newer version of it may have been loaded instead)
}

/** Hooks this part up to the page (event listeners etc.); called once at startup, in order. */
export function initMusic() {
  
  $("#sh-audio").onchange = async e => {
    const file = (e.target as HTMLInputElement).files?.[0];
    (e.target as HTMLInputElement).value = "";
    let show = S.show;
    if (!file || !show) return;
    if (file.size > 60 * 1024 * 1024) return toast("That file is too big (over 60 MB).", true);
    try {
      toast("Adding music…");
      const buf = await file.arrayBuffer();
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const dur = (await ctx.decodeAudioData(buf.slice(0)).catch(() => { throw new Error("it doesn't play as music. Try an MP3 or WAV file"); })
        .finally(() => ctx.close())).duration;
      const ext = (file.name.split(".").pop() || "").toLowerCase() as "mp3" | "m4a" | "wav" | "ogg" | "flac";
      const type = file.type || { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac" }[ext] || "audio/mpeg";
      const b64 = await new Promise<string>(res => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1]);
        r.readAsDataURL(file);
      });
      show = await settle(show);
      const updated = await api("POST", `/api/shows/${show.id}/audio`, { data: `data:${type};base64,${b64}`, name: file.name, duration: dur });
      show.audio = updated.audio; show.audioName = updated.audioName; show.duration = updated.duration; takeRev(show, updated);
      if (S.show !== show) return toast(`Added "${file.name}" to "${show.name}"`);      // (another show was opened meanwhile)
      await loadAudio();
      renderTimeline();
      renderSide();
      toast(`Added "${file.name}" (${fmt(dur)}) — finding the beats…`);
      loadAnalysis(true).then(a => a && toast(`${Math.round(a.bpm)} BPM, ${a.beats.length} beats found. Press Find beats to mark them on the timeline`));
    } catch (err) {
      toast("Could not add that music file: " + err.message, true);
    }
  };
  
  $("#sh-music").onclick = () => $("#sh-audio").click();
  $("#sh-audio-remove").onclick = removeMusic;
}

export async function removeMusic() {
  let show = S.show;
  if (!show?.audio || !confirm("Remove the music from this show? Your effects stay.")) return;
  show = await settle(show);
  const cleared = await api("DELETE", `/api/shows/${show.id}/audio`);
  show.audio = show.audioName = null; takeRev(show, cleared);
  if (S.show !== show) return;
  S.analysis = null; setBpmLabel();
  await loadAudio();
  renderTimeline();
  renderSide();
}

/** A show without music: its length in seconds (from the right-hand panel). */
export function setLength(sec: number) {
  if (!S.show) return;
  pushUndo(serialize());
  S.show.duration = Math.max(5, Math.min(3600, sec || 60));
  renderTimeline();
  changed(true);
}

