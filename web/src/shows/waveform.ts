/** The music's waveform for the timeline: measured once when a song loads, at two levels of detail, so it
 *  stays smooth from the whole song down to the deepest zoom. Each level keeps, per slice of time, the lowest
 *  and highest sample (the waveform's outline) and the loudness (RMS, the darker core). */

export interface WaveLevel { rate: number; min: Float32Array; max: Float32Array; rms: Float32Array }
export interface Waveform { duration: number; levels: WaveLevel[] }   // levels: coarse first

const RATES = [200, 4000];   // slices per second: 200 for the whole-song view, 4000 for zoomed in

/** Decode a song file and measure it (both channels mixed). */
export async function measureWaveform(buf: ArrayBuffer): Promise<Waveform> {
  const Ctx = window.AudioContext || window.webkitAudioContext!;
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(buf);
    const chans = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
    const n = audio.length, k = 1 / chans.length;
    const mono = chans.length === 1 ? chans[0] : new Float32Array(n);
    if (chans.length > 1) for (let i = 0; i < n; i++) { let v = 0; for (const c of chans) v += c[i]; mono[i] = v * k; }

    let peak = 0;
    for (let i = 0; i < n; i++) { const a = Math.abs(mono[i]); if (a > peak) peak = a; }
    const norm = peak > 0 ? 1 / peak : 1;

    const levels = RATES.map(rate => {
      const per = audio.sampleRate / rate, count = Math.ceil(n / per);
      const min = new Float32Array(count), max = new Float32Array(count), rms = new Float32Array(count);
      for (let s = 0; s < count; s++) {
        const a = Math.floor(s * per), b = Math.min(n, Math.floor((s + 1) * per));
        let lo = 0, hi = 0, sq = 0;
        for (let i = a; i < b; i++) { const v = mono[i]; if (v < lo) lo = v; if (v > hi) hi = v; sq += v * v; }
        min[s] = lo * norm; max[s] = hi * norm; rms[s] = b > a ? Math.sqrt(sq / (b - a)) * norm : 0;
      }
      return { rate, min, max, rms };
    });
    return { duration: audio.duration, levels };
  } finally { ctx.close(); }
}

/** Draw the part of the waveform from time t0 at pps pixels per second into a canvas (sized for the screen). */
export function drawWaveform(c: HTMLCanvasElement, wave: Waveform | null, t0: number, pps: number) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = c.clientWidth || parseFloat(c.style.width) || 0, cssH = c.clientHeight || parseFloat(c.style.height) || 0;
  const W = Math.round(cssW * dpr), H = Math.round(cssH * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext("2d")!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!wave) {
    g.fillStyle = "#9aa4b2"; g.font = `${12 * dpr}px Montserrat, Segoe UI, sans-serif`;
    g.fillText("Loading music…", 10 * dpr, 30 * dpr);
    return;
  }
  const pxPerSec = pps * dpr;
  // the coarsest level that still has at least one slice per pixel
  const lvl = wave.levels.find(l => l.rate >= pxPerSec) || wave.levels[wave.levels.length - 1];
  const per = lvl.rate / pxPerSec;            // slices per device pixel
  const mid = H / 2, amp = H / 2 - 2 * dpr;
  const outline = new Path2D(), core = new Path2D();
  if (per >= 1) {   // several slices per pixel: a column per pixel from its lowest to its highest point
    for (let x = 0; x < W; x++) {
      const a = Math.floor((t0 * lvl.rate) + x * per), b = Math.max(a + 1, Math.floor((t0 * lvl.rate) + (x + 1) * per));
      if (a >= lvl.min.length) break;
      if (b <= 0) continue;
      let lo = 0, hi = 0, r = 0;
      for (let i = Math.max(0, a); i < b && i < lvl.min.length; i++) {
        if (lvl.min[i] < lo) lo = lvl.min[i];
        if (lvl.max[i] > hi) hi = lvl.max[i];
        if (lvl.rms[i] > r) r = lvl.rms[i];
      }
      const top = mid - hi * amp, bot = mid - lo * amp;
      outline.rect(x, top, 1, Math.max(dpr * 0.75, bot - top));
      const rh = Math.min(r * amp, (bot - top) / 2);
      if (rh > 0.5) core.rect(x, mid - rh, 1, rh * 2);
    }
  } else {          // zoomed in past the finest level: join the slices with straight lines (no blocks)
    const x0 = (s: number) => (s / lvl.rate - t0) * pxPerSec;
    const first = Math.max(0, Math.floor(t0 * lvl.rate) - 1), last = Math.min(lvl.min.length - 1, Math.ceil((t0 + W / pxPerSec) * lvl.rate) + 1);
    const top: [number, number][] = [], bot: [number, number][] = [];
    for (let s = first; s <= last; s++) { const x = x0(s + 0.5); top.push([x, mid - lvl.max[s] * amp]); bot.push([x, mid - lvl.min[s] * amp]); }
    if (top.length) {
      outline.moveTo(top[0][0], top[0][1]);
      for (const [x, y] of top) outline.lineTo(x, y);
      for (let i = bot.length - 1; i >= 0; i--) outline.lineTo(bot[i][0], bot[i][1]);
      outline.closePath();
      core.moveTo(top[0][0], mid - lvl.rms[first] * amp);
      for (let s = first; s <= last; s++) core.lineTo(x0(s + 0.5), mid - lvl.rms[s] * amp);
      for (let s = last; s >= first; s--) core.lineTo(x0(s + 0.5), mid + lvl.rms[s] * amp);
      core.closePath();
    }
  }
  g.fillStyle = "#2b5d77";
  g.fill(outline);
  g.fillStyle = "#597f88";
  g.globalAlpha = 0.55;
  g.fill(core);
  g.globalAlpha = 1;
  g.fillStyle = "#2a3038";
  g.fillRect(0, Math.round(mid), W, Math.max(1, Math.round(dpr / 2)));   // the center line
}
