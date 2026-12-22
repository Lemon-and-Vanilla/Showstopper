//! Immersive mode: the lights follow the main screen. A thread keeps a small copy of what's on it (DXGI desktop
//! duplication); each light takes its colors from that.
use crate::lights::{self, PcLight, Shape};
use crate::player::{lock, Colors, Source};
use serde_json::Value;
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

/// A keyboard shows the whole picture across its keys; a ring (fan) takes the screen's edge at the same angle; a
/// strip takes the picture left to right; the backlight takes the part of the screen it sits behind.
pub fn sample(pic: &Picture, l: &PcLight) -> Vec<[u8; 3]> {
    let at = |x: f64, y: f64| pic[((y * H as f64) as usize).min(H - 1) * W + ((x * W as f64) as usize).min(W - 1)];
    let n = lights::bulbs(l);
    if l.shape() == Shape::Loop {
        // a patch rather than a spot: one bright icon at the edge shouldn't color the wall
        let patch = |(x, y): (f64, f64)| {
            let (cx, cy) = (0.08 + x * 0.84, 0.1 + y * 0.8);
            let spots = (0..25).map(|k| at((cx + (k % 5 - 2) as f64 * 0.035).max(0.0), (cy + (k / 5 - 2) as f64 * 0.045).max(0.0)));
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
}

fn capture(picture: &Mutex<Picture>, on: &AtomicBool) -> Result<(), Box<dyn std::error::Error>> {
    // plain 8-bit colors, also when the screen is in HDR
    let mut dup = DxgiDuplicationApi::new_options(Monitor::primary()?, &[DxgiDuplicationFormat::Bgra8])?;
    let mut tight = vec![];
    crate::log::note("screen", "It is being read.");
    while on.load(Ordering::Relaxed) {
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
    pub fn start() -> Follow {
        let picture = Arc::new(Mutex::new(vec![[0; 3]; W * H]));
        let on = Arc::new(AtomicBool::new(true));
        let (p, o) = (picture.clone(), on.clone());
        std::thread::spawn(move || {
            let mut failing = Instant::now();
            while o.load(Ordering::Relaxed) {
                let begun = Instant::now();
                if let Err(e) = capture(&p, &o) {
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
        Follow { picture, on }
    }

    pub fn picture(&self) -> Picture {
        lock(&self.picture).clone()
    }
}

impl Drop for Follow {
    fn drop(&mut self) {
        self.on.store(false, Ordering::Relaxed);
    }
}

impl Source for Follow {
    fn colors(&mut self, lights: &[PcLight], idle: &Value) -> Colors {
        let pic = self.picture();
        lights.iter().map(|l| {
            let v = &idle[&l.id];
            // as bright as the light is set; the screen's own brightness while nothing is
            let power = if v["on"] != false && v["brightness"].is_null() { 1.0 } else { crate::effects::power(v) };
            (l.id.clone(), sample(&pic, l).into_iter().map(|c| c.map(|x| (f32::from(x) * power) as u8)).collect())
        }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_light_that_is_off_stays_off_and_a_dimmed_one_dimmed() {
        let mut f = Follow { picture: Arc::new(Mutex::new(vec![[200; 3]; W * H])), on: Arc::new(AtomicBool::new(true)) };
        let l = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: None, leds: 1, header: false };
        let mut lit = |v: Value| f.colors(&[l.clone()], &serde_json::json!({"k": v}))["k"][0][0];
        assert_eq!(lit(serde_json::json!({"on": false})), 0);
        assert_eq!(lit(serde_json::json!({"brightness": 50})), 100);
        assert_eq!(lit(serde_json::json!({})), 200);
    }

    #[test]
    fn left_of_the_screen_lands_on_the_left_of_the_keyboard() {
        let (w, h) = (96, 54);
        let buf: Vec<u8> = (0..w * h).flat_map(|i| if i % w < w / 2 { [0, 0, 255, 255] } else { [255, 0, 0, 255] }).collect();
        let pic = shrink(&buf, w, h, w * 4, true);
        let kb = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: Some((2, 4)), leds: 8, header: false };
        assert_eq!(sample(&pic, &kb), [[255, 0, 0], [255, 0, 0], [0, 0, 255], [0, 0, 255]].repeat(2));
        let back = PcLight { grid: None, leds: 10, device: lights::OFF_BOARD, ..kb.clone() };
        let s = sample(&pic, &back);
        assert_eq!((s[0], s[6]), ([255, 0, 0], [0, 0, 255])); // starts on the left, reaches the right after the top
        let ring = PcLight { grid: None, leds: 4, header: true, ..kb };
        let s = sample(&pic, &ring);
        assert_eq!((s[1], s[3]), ([0, 0, 255], [255, 0, 0])); // 3 o'clock is right, 9 o'clock is left
    }
}
