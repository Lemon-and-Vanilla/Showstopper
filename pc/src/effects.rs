//! What the lights do by themselves when no show plays: a design that moves, an effect from the show editor on one light
//! or across the whole desk, how hard the PC works, light from the keys pressed, and dimming when nobody is there.
use crate::lights::{self, PcLight, Shape};
use crate::player::{rgb, Colors, Play};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::OnceLock;
use std::time::Instant;
use sysinfo::System;

/// The ways a design can move, by the name the screens use
pub const MOVES: [&str; 8] = ["flow", "breathe", "shimmer", "twinkle", "ripple", "wave", "comet", "hue"];
/// What keys do to a keyboard's light
pub const TYPING: [&str; 8] = ["ripple", "spark", "splash", "beam", "cross", "trail", "heat", "pulse"];
const TURN: f32 = 6.0; // seconds a design takes to go round once at speed 1

/// A full, bright color; `k` goes round the color wheel once from 0 to 1
pub fn hue(k: f32) -> [f32; 3] {
    [0.0, 1.0 / 3.0, 2.0 / 3.0].map(|o| (((k - o).rem_euclid(1.0) - 0.5).abs() * 6.0 - 1.0).clamp(0.0, 1.0) * 255.0)
}

fn mix(a: [f32; 3], b: [f32; 3], k: f32) -> [f32; 3] {
    [0, 1, 2].map(|c| a[c] + (b[c] - a[c]) * k)
}

/// Where a light's colors come from
#[derive(Clone, Debug, PartialEq)]
pub enum Tone {
    /// the colors picked for the light itself
    Own,
    Rainbow,
    Palette(Vec<[u8; 3]>),
}

impl Tone {
    /// `v`: a light's settings. Its older form was only `"rainbow": true`.
    pub fn of(v: &Value) -> Tone {
        let picked: Vec<_> = v["palette"].as_array().into_iter().flatten().filter_map(|c| rgb(c.as_str()?)).collect();
        match v["colors"].as_str() {
            Some("palette") if !picked.is_empty() => Tone::Palette(picked),
            Some("rainbow") => Tone::Rainbow,
            None if v["rainbow"] == true => Tone::Rainbow,
            _ => Tone::Own,
        }
    }

    /// The color `k` of the way round; the wheel's when there is no palette
    pub fn at(&self, k: f32) -> [f32; 3] {
        let Tone::Palette(p) = self else { return hue(k) };
        let at = k.rem_euclid(1.0) * p.len() as f32;
        let i = at as usize % p.len();
        mix(p[i].map(f32::from), p[(i + 1) % p.len()].map(f32::from), at.fract())
    }
}

/// Where a bulb is on its light
#[derive(Clone, Copy, Debug)]
pub struct Place {
    /// across and down, 0 to 1
    pub x: f32,
    pub y: f32,
    /// how far from where things start: the bottom of a light that goes round (climbing both sides), else the middle
    pub out: f32,
    /// how far along the light, 0 to 1
    pub along: f32,
}

pub fn places(l: &PcLight) -> Vec<Place> {
    let n = lights::bulbs(l) as f32;
    let shape = l.shape();
    lights::spots(l).into_iter().enumerate().map(|(i, (x, y))| {
        let (x, y) = (x as f32, y as f32);
        let out = match shape {
            Shape::Loop => {
                // the bottom's middle is not halfway along: it is where x is 0.5 and y is 1
                let wide = 16.0 / 9.0;
                let way = if y >= 1.0 { (x - 0.5).abs() * wide } else if y <= 0.0 { wide / 2.0 + 1.0 + (0.5 - (x - 0.5).abs()) * wide } else { wide / 2.0 + 1.0 - y };
                way / (wide + 1.0)
            }
            Shape::Ring => 1.0 - y,
            _ => (x - 0.5).abs() * 2.0,
        };
        let round = matches!(shape, Shape::Ring | Shape::Loop);
        Place { x, y, out, along: if round { (i as f32 + 0.5) / n } else { x } }
    }).collect()
}

/// A number from 0 to 1 that looks random but is always the same for the same two
pub fn chance(a: u32, b: u32) -> f32 {
    let mut h = a.wrapping_mul(0x9E37_79B1) ^ b.wrapping_mul(0x85EB_CA77);
    h ^= h >> 15;
    h = h.wrapping_mul(0xC2B2_AE3D);
    h ^= h >> 13;
    (h & 0xFFFF) as f32 / 65535.0
}

/// A color turned `by` round the color wheel, as light and as strong as it was
fn turned(c: [f32; 3], by: f32) -> [f32; 3] {
    let (top, low) = (c[0].max(c[1]).max(c[2]), c[0].min(c[1]).min(c[2]));
    let d = top - low;
    if d < 1.0 {
        return c; // a gray has no place on the wheel
    }
    let h = if top == c[0] { (c[1] - c[2]) / d } else if top == c[1] { (c[2] - c[0]) / d + 2.0 } else { (c[0] - c[1]) / d + 4.0 };
    hue(h / 6.0 + by).map(|v| low + v / 255.0 * d)
}

/// A design `own` as it moves, `t` seconds in (already sped up; negative runs backwards)
pub fn moved(l: &PcLight, kind: &str, t: f32, own: &[[u8; 3]]) -> Vec<[u8; 3]> {
    let turn = std::f32::consts::TAU;
    let part = t / TURN;
    // the design between two of its lights; a keyboard's rows each go round by themselves
    let width = l.grid.map_or(own.len(), |g| g.1);
    places(l).into_iter().zip(own).enumerate().map(|(i, (p, own_color))| {
        let c = own_color.map(f32::from);
        let dim = |k: f32| c.map(|v| v * k);
        let shown = match kind {
            "flow" => {
                let start = i / width * width;
                let at = ((i - start) as f32 - part * width as f32).rem_euclid(width as f32);
                let k = at as usize % width;
                mix(own[start + k].map(f32::from), own[start + (k + 1) % width].map(f32::from), at.fract())
            }
            "breathe" => dim(0.55 - 0.45 * (part * 1.5 * turn).cos()),
            "shimmer" => dim(0.6 + 0.4 * ((0.6 + chance(i as u32, 1)) * t * 2.5 + chance(i as u32, 2) * turn).sin()),
            "twinkle" => {
                // each light has its own turns, and only some of them flash
                let at = t.abs() * 0.7 + chance(i as u32, 3) * 9.0;
                let lit = chance(i as u32, at as u32 + 10) < 0.35;
                dim(0.12 + if lit { 0.88 * (at.fract() * turn / 2.0).sin().powi(2) } else { 0.0 })
            }
            "ripple" => dim(0.12 + 0.88 * (0.5 + 0.5 * ((p.out * 1.5 - part * 3.0) * turn).cos()).powi(3)),
            "wave" => dim(0.12 + 0.88 * (0.5 + 0.5 * ((p.along - part * 1.5) * turn).cos()).powi(2)),
            "comet" => {
                let behind = if t < 0.0 { p.along - part * 1.5 } else { part * 1.5 - p.along }.rem_euclid(1.0);
                dim(0.04 + 0.96 * (1.0 - behind * 2.2).max(0.0).powi(2))
            }
            "hue" => turned(c, part * 0.5),
            _ => c,
        };
        shown.map(|v| v.round().clamp(0.0, 255.0) as u8)
    }).collect()
}

/// Cool blue when the PC rests, through green and yellow, to red when it's flat out
pub fn load_color(load: f32) -> [u8; 3] {
    hue(0.62 * (1.0 - load.clamp(0.0, 1.0))).map(|v| v as u8)
}

// ---- the keys pressed

/// A key pressed: where it is (column, row), how long ago in seconds, and how many came before it
#[derive(Clone, Copy, Debug)]
pub struct Hit {
    pub at: (f32, f32),
    pub age: f32,
    pub n: u32,
}

/// How long a pressed key keeps lighting, seconds at speed 1
fn life(kind: &str) -> f32 {
    match kind {
        "ripple" => 1.4,
        "spark" => 0.8,
        "trail" => 4.0,
        "heat" => 20.0,
        "pulse" => 0.5,
        _ => 0.9,
    }
}

/// Lay the light of the keys pressed over `px`, whose bulbs are at `spots` (column, row)
pub fn typed(kind: &str, spots: &[(f32, f32)], hits: &[Hit], color: Option<[u8; 3]>, tone: &Tone, power: f32, px: &mut [[u8; 3]]) {
    let long = life(kind);
    for ((x, y), c) in spots.iter().zip(px) {
        let (mut best, mut shade) = (0.0f32, [0.0; 3]);
        for h in hits {
            let (dx, dy, a) = ((x - h.at.0).abs(), (y - h.at.1).abs(), h.age);
            let (d, left) = (dx.hypot(dy), (1.0 - a / long).max(0.0));
            let front = |far: f32, speed: f32| if far <= a * speed { left * (1.0 - far / 24.0).max(0.0) } else { 0.0 };
            let k = match kind {
                "ripple" => (1.0 - (d - a * 14.0).abs() / 1.6).max(0.0) * left,
                "spark" | "trail" | "heat" => if d < 0.6 { left } else { 0.0 },
                "splash" => if d <= a * 22.0 + 0.6 { (1.0 - d / 5.0).max(0.0) * left } else { 0.0 },
                "beam" => if dy < 0.6 { front(dx, 34.0) } else { 0.0 },
                "cross" => if dy < 0.6 { front(dx, 34.0) } else if dx < 0.6 { front(dy, 12.0) } else { 0.0 },
                "pulse" => left * 0.8,
                _ => 0.0,
            };
            if kind == "heat" {
                best += k * 0.22; // pressed often, it gets hotter
            } else if k > best {
                best = k;
                shade = color.map_or_else(|| tone.at(h.n as f32 * 0.07 + d * 0.03), |c| c.map(f32::from)).map(|v| v * power);
            }
        }
        if best <= 0.0 {
            continue;
        }
        let best = best.min(1.0);
        if kind == "heat" {
            shade = hue(0.62 * (1.0 - best)).map(|v| v * power);
        }
        *c = mix(c.map(f32::from), shade, if kind == "heat" { (best * 3.0).min(1.0) } else { best }).map(|v| v as u8);
    }
}

/// Windows' number for each key, and what the keyboard calls it
fn key_name(vk: u8) -> Option<String> {
    let name = match vk {
        b'A'..=b'Z' | b'0'..=b'9' => return Some((vk as char).to_string()),
        0x60..=0x69 => return Some(format!("Number Pad {}", vk - 0x60)),
        0x70..=0x7B => return Some(format!("F{}", vk - 0x6F)),
        0x08 => "Backspace", 0x09 => "Tab", 0x0D => "Enter", 0x13 => "Pause/Break", 0x14 => "Caps Lock", 0x1B => "Escape", 0x20 => "Space",
        0x21 => "Page Up", 0x22 => "Page Down", 0x23 => "End", 0x24 => "Home", 0x25 => "Left Arrow", 0x26 => "Up Arrow", 0x27 => "Right Arrow",
        0x28 => "Down Arrow", 0x2C => "Print Screen", 0x2D => "Insert", 0x2E => "Delete", 0x5B => "Left Windows", 0x5C => "Right Windows",
        0x6A => "Number Pad *", 0x6B => "Number Pad +", 0x6D => "Number Pad -", 0x6E => "Number Pad .", 0x6F => "Number Pad /",
        0x90 => "Num Lock", 0x91 => "Scroll Lock", 0xA0 => "Left Shift", 0xA1 => "Right Shift", 0xA2 => "Left Control", 0xA3 => "Right Control",
        0xA4 => "Left Alt", 0xA5 => "Right Alt", 0xBA => ";", 0xBB => "=", 0xBC => ",", 0xBD => "-", 0xBE => ".", 0xBF => "/", 0xC0 => "`",
        0xDB => "[", 0xDC => "\\ (ANSI)", 0xDD => "]", 0xDE => "'",
        _ => return None,
    };
    Some(name.into())
}

#[cfg(windows)]
mod sys {
    #[repr(C)]
    struct LastInput {
        size: u32,
        time: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
        fn GetLastInputInfo(info: *mut LastInput) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    #[link(name = "shell32")]
    extern "system" {
        fn SHQueryUserNotificationState(state: *mut i32) -> i32;
    }
    /// (down now, pressed since the last look)
    pub fn key(vk: u8) -> (bool, bool) {
        let s = unsafe { GetAsyncKeyState(vk as i32) };
        (s < 0, s & 1 != 0)
    }
    /// Seconds since the mouse or keyboard was used
    pub fn unused() -> u32 {
        let mut i = LastInput { size: 8, time: 0 };
        if unsafe { GetLastInputInfo(&mut i) } == 0 {
            return 0;
        }
        unsafe { GetTickCount() }.wrapping_sub(i.time) / 1000
    }
    /// Whether a game, film or presentation fills the screen: somebody may be there with a controller, or only watching
    pub fn full_screen() -> bool {
        let mut s = 0;
        unsafe { SHQueryUserNotificationState(&mut s) == 0 && (2..=4).contains(&s) }
    }
}
#[cfg(not(windows))]
mod sys {
    pub fn key(_: u8) -> (bool, bool) { (false, false) }
    pub fn unused() -> u32 { 0 }
    pub fn full_screen() -> bool { false }
}

/// The keys pressed lately. Only looked at while a typing effect is on, never written down or sent anywhere, and
/// forgotten once their light has faded.
#[derive(Default)]
struct Keys {
    hits: VecDeque<((f32, f32), Instant, u32)>,
    down: Vec<bool>,
    n: u32,
}

impl Keys {
    fn look(&mut self, names: &[Option<String>], wide: usize) {
        let first = self.down.len() != 256;
        self.down.resize(256, false);
        for vk in 8..=0xDEu8 {
            let (now, since) = sys::key(vk);
            let hit = (now || since) && !self.down[vk as usize] && !first; // what was typed before it was on doesn't count
            self.down[vk as usize] = now;
            if !hit {
                continue;
            }
            let Some(i) = key_name(vk).and_then(|k| names.iter().position(|n| n.as_deref() == Some(k.as_str()))) else { continue };
            self.n = self.n.wrapping_add(1);
            self.hits.push_back((((i % wide) as f32, (i / wide) as f32), Instant::now(), self.n));
            if self.hits.len() > 200 {
                self.hits.pop_front();
            }
        }
    }
}

// ---- all of it together

/// What moving lights remember from one picture to the next
#[derive(Default)]
pub struct Live {
    start: Option<Instant>,
    last: Option<Instant>,
    /// seconds since the last picture
    dt: f32,
    keys: Keys,
    cpu: Option<(System, Instant)>,
    load: f32,
    /// how far the lights have come back from being dimmed: 1 is all the way
    present: Option<f32>,
    /// the effects playing: what each was made from, and the show it became (None when it can't be drawn)
    plays: HashMap<String, (Value, Option<Play>)>,
}

/// An effect from the show editor as a show that repeats: on one light of a layout, or on "all" of it
pub fn effect_show(fx: &Value, layout: &Value, track: &str) -> Result<Play, String> {
    let id = fx["effect"].as_str().unwrap_or("");
    static KNOWN: OnceLock<Value> = OnceLock::new();
    let known = KNOWN.get_or_init(|| serde_json::from_str(showstopper_engine::effects_json()).unwrap_or_default());
    if !known.as_array().is_some_and(|k| k.iter().any(|e| e["id"] == id)) {
        return Err("There is no such effect.".into()); // the engine would draw it as darkness
    }
    // these two take their whole length to happen, so they are short and come round again
    let speed = fx["speed"].as_f64().unwrap_or(1.0).clamp(0.1, 5.0);
    let dur = if ["wipe", "fade"].contains(&id) { 5.0 / speed } else { 3600.0 };
    let params = if fx["params"].is_object() { fx["params"].clone() } else { json!({}) };
    let show = json!({"id": "resting", "duration": dur, "clips": [{"id": "c", "track": track, "start": 0, "dur": dur, "effect": id, "params": params}]});
    let mut play = Play::new(show, layout, &[], None, None)?;
    play.looping = true;
    play.frame(0.5)?;
    Ok(play)
}

/// A layout with only this light in it, laid flat
fn alone(l: &PcLight) -> Value {
    let mut f = lights::fixture(l, 0);
    if l.shape() == Shape::Loop {
        lights::put(l, &mut f, &[[0.0, 0.0], [1600.0, 0.0], [0.0, 900.0], [1600.0, 900.0]]);
    }
    json!({"shapes": [], "fixtures": [f]})
}

/// Whether the engine can draw this effect on this light
pub fn try_effect(fx: &Value, l: &PcLight) -> Result<(), String> {
    effect_show(fx, &alone(l), &l.id).map(|_| ())
}

/// How bright a light is set, 0 to 1 (0 when it's off)
pub fn power(v: &Value) -> f32 {
    if v["on"] == false { 0.0 } else { v["brightness"].as_f64().unwrap_or(60.0).clamp(0.0, 100.0) as f32 / 100.0 }
}

impl Live {
    /// Seconds since these lights started moving
    fn clock(&mut self) -> f64 {
        let now = Instant::now();
        let start = *self.start.get_or_insert(now);
        self.dt = self.last.replace(now).map_or(0.0, |t| now.duration_since(t).as_secs_f32()).min(0.5);
        (now - start).as_secs_f64()
    }

    fn play(&mut self, key: &str, made_from: Value, make: impl FnOnce() -> Result<Play, String>) -> Option<Colors> {
        if self.plays.get(key).is_none_or(|p| p.0 != made_from) {
            self.plays.insert(key.into(), (made_from, make().ok()));
        }
        let play = self.plays.get_mut(key)?.1.as_mut()?;
        let t = play.position(Instant::now())?;
        play.colors(t).ok()
    }

    /// What every light shows when nothing plays. `still`: its colors at rest. `desk`: one effect across all of them.
    pub fn resting(&mut self, all: &[PcLight], idle: &Value, desk: Option<(&Value, &Value)>, still: impl Fn(&PcLight) -> Vec<[u8; 3]>) -> Colors {
        let t = self.clock();
        let mut out = Colors::new();
        let across = desk.and_then(|(fx, layout)| self.play("", json!([fx, layout["fixtures"]]), || effect_show(fx, layout, "all")));
        let dimmed = |px: Vec<[u8; 3]>, k: f32| px.into_iter().map(|c| c.map(|v| (v as f32 * k).round() as u8)).collect::<Vec<_>>();
        for l in all {
            let v = &idle[&l.id];
            let fx = &v["fx"];
            let (speed, k) = (fx["speed"].as_f64().unwrap_or(1.0), power(v));
            let px = match (across.as_ref().and_then(|a| a.get(&l.id)), fx["kind"].as_str()) {
                (Some(px), _) => dimmed(px.clone(), k),
                (_, Some("show")) => {
                    let made = self.play(&l.id, json!([fx, l.leds]), || effect_show(fx, &alone(l), &l.id));
                    made.and_then(|mut m| m.remove(&l.id)).map_or_else(|| still(l), |px| dimmed(px, k))
                }
                (_, Some("busy")) => dimmed(vec![load_color(self.cpu()); lights::bulbs(l)], k),
                (_, Some(kind)) => moved(l, kind, ((t * speed) % 3600.0) as f32 * if fx["back"] == true { -1.0 } else { 1.0 }, &still(l)),
                _ => still(l),
            };
            out.insert(l.id.clone(), px);
        }
        out
    }

    /// How busy the processor is, 0 to 1, moving gently
    fn cpu(&mut self) -> f32 {
        let (sys, at) = self.cpu.get_or_insert_with(|| {
            let mut s = System::new();
            s.refresh_cpu_usage(); // it compares two looks, so the first only counts later
            (s, Instant::now())
        });
        if at.elapsed().as_secs_f32() > 1.0 {
            sys.refresh_cpu_usage();
            *at = Instant::now();
        }
        self.load += (sys.global_cpu_usage() / 100.0 - self.load) * (self.dt * 1.5).min(1.0);
        self.load
    }

    /// Light up the keys being pressed. `names`: the key at each place of the keyboard's grid.
    pub fn typing(&mut self, l: &PcLight, v: &Value, names: impl FnOnce() -> Vec<Option<String>>, px: &mut [[u8; 3]]) {
        let (Some((_, wide)), Some(kind), k) = (l.grid, v["typing"]["kind"].as_str(), power(v)) else { return };
        if k == 0.0 {
            return;
        }
        let set = &v["typing"];
        self.keys.look(&names(), wide);
        let speed = set["speed"].as_f64().unwrap_or(1.0).clamp(0.2, 4.0) as f32;
        let long = life(kind);
        let now = Instant::now();
        let age = |at: Instant| now.duration_since(at).as_secs_f32() * speed;
        self.keys.hits.retain(|h| age(h.1) < long);
        let hits: Vec<Hit> = self.keys.hits.iter().map(|h| Hit { at: h.0, age: age(h.1), n: h.2 }).collect();
        let spots: Vec<_> = (0..px.len()).map(|i| ((i % wide) as f32, (i / wide) as f32)).collect();
        let color = Some(set["color"].as_str().and_then(rgb).unwrap_or([255; 3])).filter(|_| Tone::of(set) == Tone::Own);
        typed(kind, &spots, &hits, color, &Tone::of(set), k, px);
    }

    /// No typing effect is on: forget the keys
    pub fn forget_keys(&mut self) {
        self.keys = Keys::default();
    }

    /// How bright the lights are now that nobody has touched the PC for a while: they fade out slowly, and are back at
    /// once. `minutes`: 0 when they never dim.
    pub fn presence(&mut self, minutes: f64) -> f32 {
        let gone = minutes > 0.0 && sys::unused() as f64 >= minutes * 60.0 && !sys::full_screen();
        let dt = self.dt;
        let k = self.present.get_or_insert(1.0);
        *k = (*k + if gone { -dt / 4.0 } else { dt / 0.4 }).clamp(0.0, 1.0);
        *k
    }
}

/// Little looping pictures of everything here for the screens, made by the code that drives the lights. The same form as
/// the show effects' own: {name: {"n", "fps", "frames": [hex, ...]}}.
pub fn previews() -> &'static Value {
    static ONCE: OnceLock<Value> = OnceLock::new();
    ONCE.get_or_init(|| {
        const N: usize = 20;
        const FPS: usize = 15;
        let l = PcLight { id: "p".into(), name: String::new(), device: 0, zone: 0, grid: None, leds: N, header: false };
        let design: Vec<[u8; 3]> = (0..N).map(|i| Tone::Palette(vec![[0, 120, 255], [150, 0, 255], [255, 0, 120], [255, 120, 0]]).at(i as f32 / N as f32).map(|v| v as u8)).collect();
        let film = |draw: &mut dyn FnMut(f32) -> Vec<[u8; 3]>, secs: usize| {
            let frames: Vec<String> = (0..secs * FPS).map(|f| draw(f as f32 / FPS as f32).iter().map(|c| format!("{:02x}{:02x}{:02x}", c[0], c[1], c[2])).collect()).collect();
            json!({"n": N, "fps": FPS, "frames": frames})
        };
        let mut out = Map::new();
        out.insert("still".into(), film(&mut |_| design.clone(), 1));
        for kind in MOVES {
            out.insert(format!("move:{kind}"), film(&mut |t| moved(&l, kind, t, &design), 12));
        }
        out.insert("busy".into(), film(&mut |t| vec![load_color(0.5 - 0.5 * (t / 6.0 * std::f32::consts::TAU).cos()); N], 6));
        let spots: Vec<_> = (0..N).map(|i| (i as f32, 0.0)).collect();
        for kind in TYPING {
            // the same few keys over and over, in the order somebody might press them
            let order = [4, 13, 8, 16, 2, 10, 13, 6];
            let film = film(&mut |t| {
                let hits: Vec<Hit> = (0..48).filter_map(|k| {
                    let age = t + 8.0 - k as f32 * 0.5; // the ones before the loop starts are still fading in it
                    (age >= 0.0).then(|| Hit { at: (order[k % 8] as f32, 0.0), age: if kind == "ripple" { age * 0.7 } else { age }, n: k as u32 % 8 })
                }).collect();
                let mut px = vec![[8, 14, 30]; N];
                typed(kind, &spots, &hits, None, &Tone::Rainbow, 1.0, &mut px);
                px
            }, 4);
            out.insert(format!("typing:{kind}"), film);
        }
        crate::music::previews(&l, &design, &mut |name, draw| { out.insert(format!("look:{name}"), film(draw, 4)); });
        Value::Object(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_shapes() -> [PcLight; 4] {
        let kb = PcLight { id: "pc-keyboard".into(), name: "k".into(), device: 0, zone: 0, grid: Some((6, 22)), leds: 112, header: false };
        let fan = PcLight { id: "fan".into(), grid: None, leds: 8, header: true, ..kb.clone() };
        let back = PcLight { id: "back".into(), grid: None, leds: 20, device: lights::OFF_BOARD, ..kb.clone() };
        let one = PcLight { id: "one".into(), grid: None, leds: 1, header: true, ..kb.clone() };
        [kb, fan, back, one]
    }

    #[test]
    fn every_design_moves_on_every_light_and_stays_its_size() {
        for l in all_shapes() {
            let own: Vec<_> = (0..lights::bulbs(&l)).map(|i| hue(i as f32 / 22.0).map(|v| v as u8)).collect();
            for kind in MOVES {
                for t in [-7.3, 0.0, 1.4, 5000.0] {
                    assert_eq!(moved(&l, kind, t, &own).len(), own.len());
                }
                assert!(own.len() == 1 || moved(&l, kind, 0.4, &own) != moved(&l, kind, 1.1, &own), "{kind} stands still on {}", l.id);
                let dark = vec![[0; 3]; own.len()];
                assert_eq!(moved(&l, kind, 1.0, &dark), dark, "{kind} lights a light that is off");
            }
        }
        // a quarter of a turn moves a design a quarter of the way
        let fan = &all_shapes()[1];
        let own: Vec<_> = (0..8).map(|i| [i * 10, 0, 0]).collect();
        assert_eq!(moved(fan, "flow", TURN / 4.0, &own).iter().map(|c| c[0]).collect::<Vec<_>>(), [60, 70, 0, 10, 20, 30, 40, 50]);
    }

    #[test]
    fn a_key_lights_itself_first_and_then_what_is_around_it() {
        let spots: Vec<_> = (0..132).map(|i| ((i % 22) as f32, (i / 22) as f32)).collect();
        let lit = |kind, age| {
            let mut px = vec![[0; 3]; 132];
            typed(kind, &spots, &[Hit { at: (10.0, 3.0), age, n: 1 }], Some([255; 3]), &Tone::Own, 1.0, &mut px);
            (0..132).filter(|i| px[*i] != [0; 3]).collect::<Vec<_>>()
        };
        for kind in TYPING {
            assert!(lit(kind, 0.02).contains(&76), "{kind} skips the key itself");
            assert!(lit(kind, life(kind) + 0.01).is_empty(), "{kind} never fades");
        }
        assert_eq!(lit("spark", 0.1), [76]);
        assert!(!lit("ripple", 0.5).contains(&76) && lit("ripple", 0.5).contains(&83));
        assert!(lit("beam", 0.3).iter().all(|i| i / 22 == 3));
        assert!(lit("cross", 0.4).contains(&10));
    }

    #[test]
    fn every_key_on_a_full_keyboard_can_be_found() {
        let names: Vec<_> = (0..=255u8).filter_map(key_name).collect();
        assert_eq!(names.len(), 104 - 2); // Fn tells Windows nothing, and the number pad's Enter counts as the other one
        for k in ["Q", "7", "F12", "Number Pad 0", "\\ (ANSI)", "Left Shift", "Up Arrow", "`"] {
            assert!(names.iter().any(|n| n == k), "{k}");
        }
    }

    #[test]
    fn show_effects_play_on_one_light_and_across_the_desk() {
        let all = all_shapes();
        let effects: Value = serde_json::from_str(showstopper_engine::effects_json()).unwrap();
        for e in effects.as_array().unwrap() {
            for l in &all {
                let fx = json!({"kind": "show", "effect": e["id"], "params": {}});
                assert!(try_effect(&fx, l).is_ok(), "{} on {}", e["id"], l.id);
            }
        }
        assert!(try_effect(&json!({"effect": "nothing like it"}), &all[0]).is_err());
        let layout = json!({"shapes": [], "fixtures": all.iter().enumerate().map(|(i, l)| lights::fixture(l, i)).collect::<Vec<_>>()});
        let idle = json!({"fan": {"fx": {"kind": "show", "effect": "solid", "params": {"color": "#00ff00"}}, "brightness": 50}, "back": {"on": false}});
        let still = |l: &PcLight| vec![[9; 3]; lights::bulbs(l)];
        let mut live = Live::default();
        let out = live.resting(&all, &idle, None, still);
        assert_eq!((out["fan"].clone(), out["one"].clone()), (vec![[0, 128, 0]; 8], vec![[9; 3]]));
        let desk = json!({"effect": "solid", "params": {"color": "#ff0000"}});
        let out = live.resting(&all, &idle, Some((&desk, &layout)), still);
        assert_eq!((out["fan"][0], out["back"][0], out["pc-keyboard"].len()), ([128, 0, 0], [0; 3], 132));
    }

    #[test]
    fn a_palette_goes_round_and_an_old_rainbow_still_counts() {
        let p = Tone::of(&json!({"colors": "palette", "palette": ["#ff0000", "#0000ff"]}));
        assert_eq!((p.at(0.0), p.at(0.5), p.at(1.0)), ([255.0, 0.0, 0.0], [0.0, 0.0, 255.0], [255.0, 0.0, 0.0]));
        assert_eq!(Tone::of(&json!({"rainbow": true})), Tone::Rainbow);
        assert_eq!(Tone::of(&json!({"rainbow": true, "colors": "own"})), Tone::Own);
        assert_eq!(Tone::of(&json!({"colors": "palette", "palette": []})), Tone::Own);
    }

    #[test]
    fn the_screens_get_a_moving_picture_of_everything() {
        let p = previews().as_object().unwrap();
        for (name, film) in p {
            let frames = film["frames"].as_array().unwrap();
            assert!(frames.iter().all(|f| f.as_str().unwrap().len() == 120), "{name}");
            assert!(name == "still" || frames.iter().any(|f| *f != frames[0]), "{name} stands still");
        }
        assert_eq!(p.len(), 2 + MOVES.len() + TYPING.len() + crate::music::LOOKS.len());
    }
}
