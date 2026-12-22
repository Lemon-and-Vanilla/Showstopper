/** Little looping pictures in the effect picker and the automation list: a 20-bulb string running each effect
 *  (rendered once by the server with a pretend 120 BPM song), and for automation, a chase being dimmed,
 *  recolored, washed out or sped up. */

type Api = (method: string, url: string, body?: unknown) => Promise<any>;
interface Preview { n: number; fps: number; frames: Uint8Array[] }

const hex2bytes = (h: string): Uint8Array => {
  const a = new Uint8Array(h.length / 2);
  for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16);
  return a;
};

/** Turn a color around the color wheel (turn 0..1) and scale its saturation. */
function hueTurn(r: number, g: number, b: number, turn: number, sat: number): [number, number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx === 0) return [0, 0, 0];
  let h = 0;
  const d = mx - mn, s = d / mx, v = mx;
  if (d) h = (mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6;
  h = (h + turn) % 1;
  const s2 = s * sat;
  const f = (k: number) => { const x = (k + h * 6) % 6; return v - v * s2 * Math.max(0, Math.min(1, Math.min(x, 4 - x))); };
  return [f(5), f(3), f(1)];
}

function drawBulbs(cv: HTMLCanvasElement, bytes: Uint8Array | null) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!bytes) return;
  const n = bytes.length / 3, step = w / n, rad = Math.max(1.2, Math.min(step * 0.36, h * 0.3));
  for (let i = 0; i < n; i++) {
    const r = bytes[i * 3], gg = bytes[i * 3 + 1], b = bytes[i * 3 + 2], x = step * (i + 0.5), y = h / 2;
    const lit = Math.max(r, gg, b);
    if (lit > 24) {   // soft glow behind lit bulbs
      g.fillStyle = `rgba(${r},${gg},${b},${0.22 * lit / 255})`;
      g.beginPath(); g.arc(x, y, rad * 2.3, 0, 7); g.fill();
    }
    g.fillStyle = lit > 6 ? `rgb(${r},${gg},${b})` : "#262a36";
    g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill();
  }
}

export function createPreviews(api: Api) {
  let data: Record<string, Preview> | null = null, raf = 0, root: ParentNode | null = null;

  /** Bytes for one frame at time t of an effect ("chase"…) or an automation kind ("auto:hue"…). */
  function frame(key: string, t: number): Uint8Array | null {
    if (!data) return null;
    if (!key.startsWith("auto:")) {
      const p = data[key];
      return p?.frames.length ? p.frames[Math.floor(t * p.fps) % p.frames.length] : null;
    }
    const base = data.chase || data.rainbow;
    if (!base?.frames.length) return null;
    const kind = key.slice(5), L = 4, k = (t % L) / L, wave = 0.5 - 0.5 * Math.cos(k * Math.PI * 2);
    const at = (s: number) => base.frames[Math.floor(s * base.fps) % base.frames.length];
    if (kind === "speed") return at(t + 0.85 * L / (2 * Math.PI) * Math.sin(k * Math.PI * 2));   // speeding up, slowing down
    const src = at(t), out = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      let [r, g, b] = [src[i], src[i + 1], src[i + 2]];
      if (kind === "hue") [r, g, b] = hueTurn(r, g, b, k, 1);
      else if (kind === "sat") [r, g, b] = hueTurn(r, g, b, 0, 1 - wave);
      else { const m = 0.08 + 0.92 * wave; r *= m; g *= m; b *= m; }   // brightness
      out[i] = r; out[i + 1] = g; out[i + 2] = b;
    }
    return out;
  }

  /** Animate every visible canvas[data-prev] inside `where` at 15 frames a second (force = draw them all now). It stops by
   *  itself once none is visible (call draw again when they show), and skips frames while paused() says so. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  function draw(where: ParentNode, force = false) {
    const same = root === where;
    root = where;
    if (running && same && !force) return;   // already animating: new pictures get drawn on the next frame
    clearTimeout(timer); cancelAnimationFrame(raf);
    tick(force);
  }
  function tick(force: boolean) {
    running = false;
    if (!root || !data) return;
    running = true;
    if (!force && (document.hidden || paused())) { timer = setTimeout(() => tick(false), 250); return; }
    const t = performance.now() / 1000;
    let shown = 0;
    for (const cv of root.querySelectorAll<HTMLCanvasElement>("canvas[data-prev]")) {
      if (!cv.offsetParent) continue;
      shown++;
      drawBulbs(cv, frame(cv.dataset.prev!, t));
    }
    if (shown) timer = setTimeout(() => { raf = requestAnimationFrame(() => tick(false)); }, 66);
    else running = false;
  }
  let paused = () => false;

  /** Fetch the effect pictures once; calls onReady when they're in. */
  async function load(onReady?: () => void) {
    try {
      const p: Record<string, { n: number; fps: number; frames: string[] }> = await api("GET", "/api/effects/previews");
      const out: Record<string, Preview> = {};
      for (const [k, v] of Object.entries(p)) out[k] = { n: v.n, fps: v.fps, frames: v.frames.map(hex2bytes) };
      if (out.paint) {   // Custom paint has no picture of its own: show a hand-painted pattern
        const paint = new Uint8Array(60);
        ["ff0000", "000000", "00ff10", "00ff10", "000000", "ffa000", "ffffff", "000000", "0020ff", "ff00b4",
          "000000", "ff0000", "ff0000", "000000", "9000ff", "00e5ff", "000000", "ffffff", "00ff10", "ff3c00"]
          .forEach((h, i) => paint.set(hex2bytes(h), i * 3));
        out.paint.frames = [paint];
      }
      data = out;
      onReady?.();
    } catch { /* no previews: the picker still works */ }
  }

  document.addEventListener("visibilitychange", () => { if (!document.hidden && root) draw(root, true); });
  return { load, draw, setPaused(fn: () => boolean) { paused = fn; } };
}
