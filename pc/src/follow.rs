//! Immersive mode: the lights follow a screen. A thread keeps a small copy of what's on it (DXGI desktop
//! duplication); each light takes its colors from that.
use crate::lights::{self, PcLight, Shape};
use crate::player::{lock, still_colors, Colors, Source};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows_capture::dxgi_duplication_api::{DxgiDuplicationApi, DxgiDuplicationFormat};
use windows_capture::monitor::Monitor;

pub const W: usize = 48;
pub const H: usize = 27;

pub type Picture = Vec<[u8; 3]>;

/// Average a BGRA/RGBA screen into W x H cells, looking at a few pixels of each
pub fn shrink(buf: &[u8], width: usize, height: usize, pitch: usize, bgra: bool) -> Picture {
    let mut out = vec![[0; 3]; W * H];
    for (cell, px) in out.iter_mut().enumerate() {
        let (cx, cy) = (cell % W, cell / W);
        let (mut sum, mut n) = ([0u32; 3], 0);
        for sy in 0..4 {
            for sx in 0..4 {
                let x = (cx * 4 + sx) * width / (W * 4);
                let y = (cy * 4 + sy) * height / (H * 4);
                if let Some(p) = buf.get(y * pitch + x * 4..y * pitch + x * 4 + 3) {
                    let c = if bgra { [p[2], p[1], p[0]] } else { [p[0], p[1], p[2]] };
                    (0..3).for_each(|i| sum[i] += c[i] as u32);
                    n += 1;
                }
            }
        }
        *px = sum.map(|s| (s / n.max(1)) as u8);
    }
    out
}

/// A part of the picture: left, top, width and height, 0 to 1
pub type Part = [f32; 4];
const WHOLE: Part = [0.0, 0.0, 1.0, 1.0];

/// What of the screen the lights follow
#[derive(Clone, Debug, PartialEq)]
pub struct Watch {
    /// Windows' name for the screen; None: the main one
    monitor: Option<String>,
    part: Part,
    /// leave out the black bars of a film
    bars: bool,
}

impl Watch {
    /// `v`: the settings' "screen"
    pub fn of(v: &Value) -> Watch {
        Watch { monitor: v["monitor"].as_str().filter(|m| !m.is_empty()).map(String::from), part: part_of(&v["part"]).unwrap_or(WHOLE), bars: v["bars"] != false }
    }
}

/// A part of the screen that is large enough to follow
pub fn part_of(v: &Value) -> Option<Part> {
    let n: Vec<f32> = v.as_array()?.iter().filter_map(|n| Some(n.as_f64()? as f32)).collect();
    let [x, y, w, h] = n.try_into().ok()?;
    (x >= 0.0 && y >= 0.0 && w >= 0.05 && h >= 0.05 && x + w <= 1.001 && y + h <= 1.001).then_some([x, y, w, h])
}

/// The screens there are: Windows' name for each, what to call it, and how wide it is for its height
pub fn screens() -> Vec<(String, String, f32)> {
    let main = Monitor::primary().and_then(|m| m.device_name()).unwrap_or_default();
    Monitor::enumerate().unwrap_or_default().iter().enumerate().filter_map(|(i, m)| {
        let id = m.device_name().ok()?;
        let (w, h) = (m.width().ok()?, m.height().ok()?);
        let name = if id == main { "Main screen".into() } else { format!("Screen {}", i + 1) };
        Some((id, format!("{name}, {w} × {h}"), w as f32 / h.max(1) as f32))
    }).collect()
}

/// What is left of `part` without black bars: two of the same size, over and under the picture or beside it
fn without_bars(pic: &Picture, part: Part) -> Part {
    let dark = |x: usize, y: usize| pic[y * W + x].iter().all(|v| *v < 10);
    let ends = [(part[0], W), (part[1], H), (part[0] + part[2], W), (part[1] + part[3], H)].map(|(v, n)| ((v * n as f32).round() as usize).min(n));
    let [left, top, right, bottom] = ends;
    let row = |y: usize| (left..right).all(|x| dark(x, y));
    let column = |x: usize| (top..bottom).all(|y| dark(x, y));
    let bar = |from: usize, to: usize, black: &dyn Fn(usize) -> bool| {
        let (a, b) = ((from..to).take_while(|i| black(*i)).count(), (from..to).rev().take_while(|i| black(*i)).count());
        // a dark scene is dark on one side, or all over: that is no bar
        if a.abs_diff(b) <= 1 && a.max(b) * 3 <= to - from { a.max(b) } else { 0 }
    };
    let (over, beside) = (bar(top, bottom, &row), bar(left, right, &column));
    let (dx, dy) = (beside as f32 / W as f32, over as f32 / H as f32);
    [part[0] + dx, part[1] + dy, part[2] - 2.0 * dx, part[3] - 2.0 * dy]
}

/// A keyboard shows the whole picture across its keys; a ring (fan) takes the screen's edge at the same angle; a
/// strip takes the picture left to right; the backlight takes the part of the screen it sits behind.
///
/// `part`: the part of the picture it follows. `reach`: how much of that the backlight looks at for each of its lights,
/// 1 as usual.
pub fn sample(pic: &Picture, l: &PcLight, part: Part, reach: f64) -> Vec<[u8; 3]> {
    let [left, top, wide, high] = part.map(f64::from);
    let cell = |v: f64, n: usize| ((v * n as f64) as usize).min(n - 1);
    let at = |x: f64, y: f64| pic[cell(top + y.clamp(0.0, 1.0) * high, H) * W + cell(left + x.clamp(0.0, 1.0) * wide, W)];
    let n = lights::bulbs(l);
    if l.shape() == Shape::Loop {
        // a patch rather than a spot: one bright icon at the edge shouldn't color the wall
        let patch = |(x, y): (f64, f64)| {
            let (dx, dy) = (0.08 * reach, 0.1 * reach);
            let (cx, cy) = (dx + x * (1.0 - 2.0 * dx), dy + y * (1.0 - 2.0 * dy));
            let spots = (0..25).map(|k| at((cx + (k % 5 - 2) as f64 * 0.035 * reach).max(0.0), (cy + (k / 5 - 2) as f64 * 0.045 * reach).max(0.0)));
            spots.fold([0u32; 3], |s, c| [s[0] + c[0] as u32, s[1] + c[1] as u32, s[2] + c[2] as u32]).map(|v| (v / 25) as u8)
        };
        return (0..n).map(|i| patch(lights::around(i, n, W as f64 / H as f64))).collect();
    }
    (0..n)
        .map(|i| match l.grid {
            Some((h, w)) => at(((i % w) as f64 + 0.5) / w as f64, ((i / w) as f64 + 0.5) / h as f64),
            None if l.header => {
                let a = i as f64 / n as f64 * std::f64::consts::TAU;
                let (x, y) = (a.sin(), -a.cos());
                let k = 0.45 / x.abs().max(y.abs());
                at(0.5 + x * k, 0.5 + y * k)
            }
            None => at((i as f64 + 0.5) / n as f64, 0.5),
        })
        .collect()
}

pub struct Follow {
    picture: Arc<Mutex<Picture>>,
    on: Arc<AtomicBool>,
    watch: Arc<Mutex<Watch>>,
    /// what is followed without the black bars, and since when they look different
    clear: (Part, Option<Instant>),
    /// what each light showed last, for the ones that change gently
    shown: HashMap<String, Vec<[f32; 3]>>,
    at: Option<Instant>,
}

/// More or less color, as bright as it was: 0 is gray, 1 as it is
fn vivid(c: [f32; 3], k: f32) -> [f32; 3] {
    let gray = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    c.map(|v| (gray + (v - gray) * k).clamp(0.0, 255.0))
}

fn capture(picture: &Mutex<Picture>, on: &AtomicBool, watch: &Mutex<Watch>) -> Result<(), Box<dyn std::error::Error>> {
    let wanted = lock(watch).monitor.clone();
    // one that was unplugged: the main one stands in
    let named = wanted.as_ref().and_then(|w| Monitor::enumerate().ok()?.into_iter().find(|m| m.device_name().is_ok_and(|n| n == *w)));
    let monitor = named.map_or_else(Monitor::primary, Ok)?;
    // plain 8-bit colors, also when the screen is in HDR
    let mut dup = DxgiDuplicationApi::new_options(monitor, &[DxgiDuplicationFormat::Bgra8])?;
    let mut tight = vec![];
    crate::log::note("screen", "It is being read.");
    while on.load(Ordering::Relaxed) && lock(watch).monitor == wanted {
        let started = Instant::now();
        match dup.acquire_next_frame(100) {
            Ok(mut frame) => {
                let buffer = frame.buffer()?;
                let (w, h) = (buffer.width() as usize, buffer.height() as usize);
                let bgra = format!("{:?}", buffer.format()).starts_with("Bgra");
                let data = buffer.as_nopadding_buffer(&mut tight);
                *lock(picture) = shrink(data, w, h, w * 4, bgra);
            }
            Err(windows_capture::dxgi_duplication_api::Error::Timeout) => {} // nothing on screen changed
            Err(e) => return Err(e.into()),
        }
        std::thread::sleep(Duration::from_millis(33).saturating_sub(started.elapsed()));
    }
    Ok(())
}

impl Follow {
    pub fn start(watch: Watch) -> Follow {
        let part = watch.part;
        let watch = Arc::new(Mutex::new(watch));
        let picture = Arc::new(Mutex::new(vec![[0; 3]; W * H]));
        let on = Arc::new(AtomicBool::new(true));
        let (p, o, w) = (picture.clone(), on.clone(), watch.clone());
        std::thread::spawn(move || {
            let mut failing = Instant::now();
            while o.load(Ordering::Relaxed) {
                let begun = Instant::now();
                if let Err(e) = capture(&p, &o, &w) {
                    if begun.elapsed() > Duration::from_secs(1) {
                        failing = Instant::now(); // it worked until now
                    }
                    if failing.elapsed() > Duration::from_secs(4) {
                        *lock(&p) = vec![[0; 3]; W * H]; // the screen is locked or away: dark, not its last picture
                    }
                    crate::log::note("screen", &format!("It can't be read just now: {e}"));
                    std::thread::sleep(Duration::from_secs(1)); // screen locked, resolution changed...
                }
            }
        });
        Follow { picture, on, watch, clear: (part, None), shown: HashMap::new(), at: None }
    }

    /// The part to follow now. Bars come and go with a film, so a change counts once it has stayed for a second.
    fn part(&mut self, pic: &Picture) -> Part {
        let watch = lock(&self.watch).clone();
        let now = if watch.bars { without_bars(pic, watch.part) } else { watch.part };
        let inside = |a: Part, b: Part| a[0] >= b[0] - 0.001 && a[1] >= b[1] - 0.001 && a[0] + a[2] <= b[0] + b[2] + 0.001 && a[1] + a[3] <= b[1] + b[3] + 0.001;
        if now == self.clear.0 {
            self.clear.1 = None;
        } else if !watch.bars || !inside(self.clear.0, watch.part) || self.clear.1.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(1) {
            self.clear = (now, None);
        }
        self.clear.0
    }
}

impl Drop for Follow {
    fn drop(&mut self) {
        self.on.store(false, Ordering::Relaxed);
    }
}

impl Source for Follow {
    fn colors(&mut self, lights: &[PcLight], idle: &Value) -> Colors {
        let pic = lock(&self.picture).clone();
        let part = self.part(&pic);
        let dt = self.at.replace(Instant::now()).map_or(1.0, |t| t.elapsed().as_secs_f32());
        self.shown.retain(|id, _| lights.iter().any(|l| l.id == *id));
        lights.iter().filter(|l| idle[&l.id]["with_screen"] != false).map(|l| {
            let v = &idle[&l.id];
            // as bright as the light is set; the screen's own brightness while nothing is
            let power = if v["on"] != false && v["brightness"].is_null() { 1.0 } else { crate::effects::power(v) };
            let part_of = |key: &str, usual: f64, low: f64, high: f64| v[key].as_f64().unwrap_or(usual).clamp(low, high) as f32;
            let (strong, calm, floor) = (part_of("vivid", 1.0, 0.0, 3.0), part_of("calm", 0.0, 0.0, 1.0), part_of("ember", 0.0, 0.0, 0.6));
            let mut now: Vec<[f32; 3]> = sample(&pic, l, part, part_of("reach", 1.0, 0.3, 3.0) as f64).into_iter().map(|c| c.map(f32::from)).map(|c| if strong == 1.0 { c } else { vivid(c, strong) }).collect();
            if floor > 0.0 {
                // when the picture is dark, some of the light's own color stays, as bright as the light is set
                let own = still_colors(&serde_json::json!({&l.id: {"color": v["color"], "px": v["px"], "painted": v["painted"], "brightness": 100}}), l);
                now.iter_mut().zip(own).for_each(|(c, o)| *c = [0, 1, 2].map(|i| c[i].max(o[i] as f32 * floor)));
            }
            let last = self.shown.entry(l.id.clone()).or_default();
            if calm > 0.0 && last.len() == now.len() {
                let k = 1.0 - (-dt / (calm * 1.2)).exp();
                now.iter_mut().zip(last.iter()).for_each(|(c, was)| *c = [0, 1, 2].map(|i| was[i] + (c[i] - was[i]) * k));
            }
            last.clone_from(&now);
            (l.id.clone(), now.into_iter().map(|c| c.map(|x| (x * power) as u8)).collect())
        }).collect()
    }

    fn watch(&mut self, screen: &Value) {
        *lock(&self.watch) = Watch::of(screen);
    }

    fn picture(&self) -> Option<Value> {
        let hex: String = lock(&self.picture).iter().map(|c| format!("{:02x}{:02x}{:02x}", c[0], c[1], c[2])).collect();
        Some(serde_json::json!({"wide": W, "px": hex, "follows": self.clear.0}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_light_that_is_off_stays_off_and_a_dimmed_one_dimmed() {
        let mut f = still(vec![[200; 3]; W * H], serde_json::json!({}));
        let l = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: None, leds: 1, header: false };
        let mut lit = |v: Value| f.colors(&[l.clone()], &serde_json::json!({"k": v}))["k"][0][0];
        assert_eq!(lit(serde_json::json!({"on": false})), 0);
        assert_eq!(lit(serde_json::json!({"brightness": 50})), 100);
        assert_eq!(lit(serde_json::json!({})), 200);
        assert_eq!(f.colors(&[l], &serde_json::json!({"k": {"with_screen": false}})).len(), 0); // it keeps what it had
    }

    fn still(pic: Picture, screen: Value) -> Follow {
        let watch = Watch::of(&screen);
        Follow { picture: Arc::new(Mutex::new(pic)), on: Arc::new(AtomicBool::new(true)), clear: (watch.part, None), watch: Arc::new(Mutex::new(watch)), shown: HashMap::new(), at: None }
    }

    #[test]
    fn it_can_follow_a_part_of_the_screen_gently_and_with_stronger_colors() {
        let pic: Picture = (0..W * H).map(|i| if i % W < W / 2 { [200, 100, 100] } else { [0; 3] }).collect();
        let l = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: None, leds: 2, header: false };
        let show = |f: &mut Follow, v: Value| f.colors(&[l.clone()], &serde_json::json!({"k": v}))["k"].clone();
        let usual = serde_json::json!({});
        assert_eq!(show(&mut still(pic.clone(), serde_json::json!({})), usual.clone()), [[200, 100, 100], [0; 3]]);
        let mut left = still(pic.clone(), serde_json::json!({"part": [0, 0, 0.5, 1]}));
        assert_eq!(show(&mut left, usual.clone()), [[200, 100, 100]; 2]);
        let strong = show(&mut left, serde_json::json!({"vivid": 1.5}))[0];
        assert!(strong[0] > 215 && strong[1] < 90, "{strong:?}");
        let mut all = still(pic, serde_json::json!({}));
        assert_eq!(show(&mut all, serde_json::json!({"ember": 0.5, "color": "#0000ff"}))[1], [0, 0, 127]);
        // it was dark, and lights up over a while
        *lock(&all.picture) = vec![[200; 3]; W * H];
        all.at = Instant::now().checked_sub(Duration::from_millis(100));
        let c = show(&mut all, serde_json::json!({"calm": 0.5}))[1][0];
        assert!((10..80).contains(&c), "{c}");
        assert_eq!((part_of(&serde_json::json!([0.5, 0, 0.6, 1])), part_of(&serde_json::json!([0, 0, 0.01, 1])), part_of(&serde_json::json!("x"))), (None, None, None));
    }

    #[test]
    fn a_films_black_bars_are_left_out_but_a_dark_scene_is_not() {
        let film = |lit: &dyn Fn(usize, usize) -> bool| (0..W * H).map(|i| if lit(i % W, i / W) { [90; 3] } else { [0; 3] }).collect::<Picture>();
        let wide = without_bars(&film(&|_, y| (4..H - 4).contains(&y)), WHOLE);
        assert!((wide[1] - 4.0 / H as f32).abs() < 0.001 && wide[0] == 0.0 && wide[2] == 1.0, "{wide:?}");
        assert_eq!(without_bars(&film(&|_, y| y > 8), WHOLE), WHOLE); // dark only at the top
        assert_eq!(without_bars(&film(&|_, _| false), WHOLE), WHOLE);
        assert_eq!(without_bars(&film(&|_, y| y == H / 2), WHOLE), WHOLE);
        let mut f = still(film(&|_, y| (4..H - 4).contains(&y)), serde_json::json!({}));
        let pic = lock(&f.picture).clone();
        assert_eq!(f.part(&pic), WHOLE); // not at once
        f.clear.1 = Instant::now().checked_sub(Duration::from_secs(2));
        assert!(f.part(&pic)[1] > 0.1);
    }

    #[test]
    fn left_of_the_screen_lands_on_the_left_of_the_keyboard() {
        let (w, h) = (96, 54);
        let buf: Vec<u8> = (0..w * h).flat_map(|i| if i % w < w / 2 { [0, 0, 255, 255] } else { [255, 0, 0, 255] }).collect();
        let pic = shrink(&buf, w, h, w * 4, true);
        let kb = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: Some((2, 4)), leds: 8, header: false };
        assert_eq!(sample(&pic, &kb, WHOLE, 1.0), [[255, 0, 0], [255, 0, 0], [0, 0, 255], [0, 0, 255]].repeat(2));
        let back = PcLight { grid: None, leds: 10, device: lights::OFF_BOARD, ..kb.clone() };
        let s = sample(&pic, &back, WHOLE, 1.0);
        assert_eq!((s[0], s[6]), ([255, 0, 0], [0, 0, 255])); // starts on the left, reaches the right after the top
        let ring = PcLight { grid: None, leds: 4, header: true, ..kb };
        let s = sample(&pic, &ring, WHOLE, 1.0);
        assert_eq!((s[1], s[3]), ([0, 0, 255], [255, 0, 0])); // 3 o'clock is right, 9 o'clock is left
    }
}
