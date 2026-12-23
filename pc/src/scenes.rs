//! The ready-made effects: each has colors and movement of its own, and is drawn by where a bulb is, so one can run on a
//! single light or as one picture across the whole desk.
use crate::effects::{chance, mix, places, Tone};
use crate::lights::{self, PcLight, Shape};
use crate::player::rgb;
use serde_json::Value;
use showstopper_engine::Geometry;
use std::collections::{HashMap, HashSet};
use std::f32::consts::TAU;

/// Their names, and the colors each has until others are picked
pub const READY: [(&str, &[&str]); 18] = [
    ("aurora", &["#00ff6a", "#00d0ff", "#7a00ff"]),
    ("lava", &["#ff2a00", "#ff00a0", "#ff9000"]),
    ("fire", &["#ff1400", "#ff6000", "#ffc030"]),
    ("ocean", &["#0018c0", "#0080ff", "#90fff0"]),
    ("sunset", &["#3a00b0", "#ff0070", "#ff6a00", "#ffc040"]),
    ("galaxy", &["#3a00ff", "#d000ff", "#00a0ff"]),
    ("plasma", &["#ff0080", "#8000ff", "#00c0ff", "#00ff90"]),
    ("silk", &["#ff0060", "#0060ff"]),
    ("kaleido", &["#ff0040", "#ffb000", "#00e0a0", "#6000ff"]),
    ("rain", &["#00a0ff", "#60e0ff"]),
    ("storm", &["#1020a0", "#c8d8ff"]),
    ("bubbles", &["#00ffd0", "#0080ff", "#c060ff"]),
    ("fireflies", &["#c8ff30", "#ffb020"]),
    ("confetti", &["#ff0050", "#ffd000", "#00e060", "#0090ff", "#c000ff"]),
    ("heartbeat", &["#ff0030"]),
    ("radar", &["#00ff50"]),
    ("neon", &["#ff00a0", "#00e0ff", "#ffd000", "#7a30ff"]),
    ("glitch", &["#4000c0", "#00ffe0", "#ff0080"]),
];

/// Where a bulb is in the picture: the longer side is 1 long
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spot {
    pub x: f32,
    pub y: f32,
    /// 0 at the top to 1 at the bottom, however low the picture is
    pub down: f32,
    /// from the middle: how far, and at what angle (0 to 1)
    pub far: f32,
    pub angle: f32,
}

fn spot(x: f32, down: f32, high: f32, flat: bool) -> Spot {
    let (dx, dy) = (x - 0.5, (down - 0.5) * high);
    Spot { x, y: down * high, down, far: dx.hypot(dy) * 2.0, angle: if flat { x } else { (dy.atan2(dx) / TAU).rem_euclid(1.0) } }
}

/// One light as a picture by itself
pub fn alone(l: &PcLight) -> Vec<Spot> {
    let high = match l.shape() {
        Shape::Grid(h, w) => h as f32 / w as f32,
        Shape::Loop => 9.0 / 16.0,
        Shape::Ring => 1.0,
        Shape::Strip => 0.0,
    };
    places(l).into_iter().map(|p| spot(p.x, p.y, high, high == 0.0)).collect()
}

/// Every light where it is on the desk, as one picture: {light: its bulbs' places}
pub fn together(layout: &Value) -> Option<HashMap<String, Vec<Spot>>> {
    let ids: HashSet<String> = layout["fixtures"].as_array()?.iter().filter_map(|f| f["id"].as_str().map(String::from)).collect();
    let geom = Geometry::new(layout, &[], None, Some(&ids)).ok()?;
    let all: Vec<_> = geom.raw.values().flatten().collect();
    let ends = |v: &mut dyn Iterator<Item = f64>| v.fold((f64::MAX, f64::MIN), |(a, b), x| (a.min(x), b.max(x)));
    let ((left, right), (top, bottom)) = (ends(&mut all.iter().map(|p| p.0)), ends(&mut all.iter().map(|p| p.1)));
    let (wide, high) = ((right - left).max(1.0), (bottom - top).max(1.0));
    let long = wide.max(high);
    Some(geom.fixtures.iter().filter_map(|f| {
        let bulbs = geom.raw.get(f["id"].as_str()?)?;
        let spots = bulbs.iter().map(|(x, y)| {
            let mut s = spot((((x - left) - wide / 2.0) / long + 0.5) as f32, ((y - top) / high) as f32, (high / long) as f32, false);
            s.far = s.far.min(1.5);
            s
        }).collect();
        Some((f.get("deviceId").unwrap_or(&f["id"]).as_str()?.to_string(), spots))
    }).collect())
}

/// Smooth noise, 0 to 1: near places and moments are alike
pub fn noise(x: f32, y: f32, z: f32) -> f32 {
    let (fx, fy, fz) = (x.floor(), y.floor(), z.floor());
    let soft = |v: f32| v * v * (3.0 - 2.0 * v);
    let (kx, ky, kz) = (soft(x - fx), soft(y - fy), soft(z - fz));
    let at = |a: i32, b: i32, c: i32| chance((fx as i32 + a) as u32 ^ ((fz as i32 + c) as u32).wrapping_mul(7919), (fy as i32 + b) as u32);
    let line = |b, c| at(0, b, c) + (at(1, b, c) - at(0, b, c)) * kx;
    let flat = |c| line(0, c) + (line(1, c) - line(0, c)) * ky;
    flat(0) + (flat(1) - flat(0)) * kz
}

/// 0 below `a`, 1 above `b`, and softly between
fn step(a: f32, b: f32, v: f32) -> f32 {
    let k = ((v - a) / (b - a)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

/// From the first color to the last, `k` from 0 to 1
pub fn ramp(colors: &[[u8; 3]], k: f32) -> [f32; 3] {
    let at = k.clamp(0.0, 1.0) * (colors.len() - 1) as f32;
    let i = at as usize;
    mix(colors[i].map(f32::from), colors[(i + 1).min(colors.len() - 1)].map(f32::from), at.fract())
}

/// The effect's own colors, or the ones picked for it
fn colors_of(fx: &Value) -> Option<Vec<[u8; 3]>> {
    let usual = READY.iter().find(|r| fx["effect"] == r.0)?.1;
    let picked: Vec<_> = fx["colors"].as_array().into_iter().flatten().filter_map(|c| rgb(c.as_str()?)).collect();
    Some(if picked.is_empty() { usual.iter().filter_map(|c| rgb(c)).collect() } else { picked })
}

/// A ready-made effect `t` seconds in, at full brightness. None: there is no such effect.
pub fn draw(fx: &Value, t: f64, spots: &[Spot]) -> Option<Vec<[u8; 3]>> {
    let colors = colors_of(fx)?;
    let kind = fx["effect"].as_str()?;
    let t = ((t * fx["speed"].as_f64().unwrap_or(1.0).clamp(0.1, 5.0)) % 3600.0) as f32;
    let zoom = 1.0 / fx["size"].as_f64().unwrap_or(1.0).clamp(0.3, 3.0) as f32;
    let wheel = Tone::Palette(colors.clone());
    let last = colors[colors.len() - 1].map(f32::from);
    let first = colors[0].map(f32::from);
    Some(spots.iter().enumerate().map(|(i, s)| {
        let (i, x, y) = (i as u32, (s.x - 0.5) * zoom + 0.5, s.y * zoom);
        let lit = |c: [f32; 3], k: f32| c.map(|v| v * k);
        // which of so many upright lanes it is in, and the lane's own chances
        let lane = |n: f32| (x * n).floor() as i32 as u32;
        let c = match kind {
            "aurora" => {
                let bend = noise(x * 2.0 + t * 0.12, 3.0, t * 0.15);
                let curtain = noise(x * 5.0 - t * 0.25 + bend * 2.0, y * 2.0, t * 0.2);
                lit(ramp(&colors, noise(x * 2.0 - t * 0.1, y * 2.0 + 9.0, t * 0.08) * 1.6 - 0.3), 0.06 + 0.94 * step(0.3, 0.75, curtain))
            }
            "lava" => {
                let (mut heat, mut tint) = (0.0, 0.0);
                for b in 0..5u32 {
                    let (p, q) = (chance(b, 1), chance(b, 2));
                    let (bx, by) = (0.5 + 0.55 * ((0.17 + p * 0.16) * t + p * TAU).sin(), 0.5 + 0.5 * ((0.13 + q * 0.2) * t + q * TAU).cos());
                    let high = if s.down > 0.0 { s.y / s.down } else { 0.0 };
                    let k = 0.02 / ((x - bx).powi(2) + ((s.down - by) * high * zoom).powi(2) + 0.004);
                    heat += k;
                    tint += k * b as f32 / 5.0;
                }
                lit(wheel.at(tint / heat + t * 0.02), 0.08 + 0.92 * step(0.5, 1.6, heat))
            }
            "fire" => {
                let heat = noise(x * 6.0, s.down * 2.5 + t * 2.2, t * 0.9) * 0.6 + noise(x * 13.0, s.down * 5.0 + t * 4.0, 7.0) * 0.4;
                let k = (heat * 1.3 - 0.25 + (s.down - 0.5) * 0.9).clamp(0.0, 1.0);
                lit(ramp(&colors, k * 1.1), 0.05 + 0.95 * k.powf(0.8))
            }
            "ocean" => {
                let swell = 0.5 + 0.25 * ((x * 5.0 + y * 3.0 - t * 0.9).sin() + (x * 8.3 - y * 4.0 + t * 0.6).sin());
                let foam = step(0.78, 0.95, swell) * noise(x * 14.0, y * 14.0, t * 0.8);
                mix(lit(ramp(&colors[..colors.len().max(2) - 1], swell), 0.25 + 0.75 * swell), last, foam)
            }
            "sunset" => ramp(&colors, 0.5 + 0.55 * (x * 2.2 + s.down * 1.6 - t * 0.12 + noise(x * 2.0, y * 2.0, t * 0.1)).sin()),
            "galaxy" => {
                let arms = 0.5 + 0.5 * ((s.angle * 2.0 - s.far * zoom * 0.9 + t * 0.12) * TAU).cos();
                let star = (t * (0.3 + chance(i, 4) * 0.5) + chance(i, 5) * TAU).sin().max(0.0).powi(12) * (chance(i, 6) < 0.35) as u8 as f32;
                mix(lit(wheel.at(s.far * 0.6 - t * 0.03), 0.06 + 0.94 * arms.powi(2)), [255.0; 3], star * 0.85)
            }
            "plasma" => {
                let v = (x * 5.0 + t * 0.6).sin() + (y * 7.0 - t * 0.5).sin() + ((x + y) * 4.0 + t * 0.35).sin() + ((s.far * zoom * 6.0) - t * 0.8).sin();
                wheel.at(v * 0.16 + t * 0.03)
            }
            "silk" => {
                let (a, b) = (0.5 + 0.5 * (x * 7.0 + y * 5.0 - t * 1.1).sin(), 0.5 + 0.5 * (x * 4.6 - y * 6.0 + t * 0.8).sin());
                [0, 1, 2].map(|c| (first[c] * a.powi(2) + last[c] * b.powi(2)).min(255.0))
            }
            "kaleido" => {
                let (a, b) = ((x - 0.5).abs(), (y - 0.5 * zoom * if s.down > 0.0 { s.y / s.down } else { 0.0 }).abs());
                let v = (a * 9.0 - t * 0.9).sin() + (b * 12.0 + t * 0.7).sin() * 0.7 + ((a + b) * 7.0 - t * 0.5).cos();
                lit(wheel.at(v * 0.22 + a), 0.25 + 0.75 * (0.5 + 0.5 * (v * 2.2).sin()))
            }
            "rain" => {
                let n = lane(20.0);
                let at = t * (0.45 + 0.5 * chance(n, 1)) + chance(n, 2) * 7.0;
                let behind = at.fract() * 1.5 - s.down;
                let falls = chance(n, at as u32) < 0.6;
                let k = if falls && behind >= 0.0 { (1.0 - behind * 2.4).max(0.0).powi(2) } else { 0.0 };
                lit(wheel.at(chance(n, 3)), 0.05 + 0.95 * k)
            }
            "storm" => {
                let cloud = lit(first, 0.12 + 0.6 * step(0.3, 0.8, noise(x * 3.0 + t * 0.2, y * 3.0, t * 0.25)));
                let (n, since) = ((t / 1.7) as u32, (t / 1.7).fract() * 1.7);
                // a strike, and a weaker one right after: never more than two flashes in 1.7 seconds
                let bolt = if chance(n, 8) < 0.45 { (-since * 7.0).exp().max(if since > 0.45 { 0.6 * (-(since - 0.45) * 6.0).exp() } else { 0.0 }) } else { 0.0 };
                mix(cloud, last, (bolt * (1.3 - (x - chance(n, 9)).abs() * 1.5)).clamp(0.0, 1.0))
            }
            "bubbles" => {
                let (mut best, mut tint) = (0.0f32, 0.0);
                for b in 0..9u32 {
                    let at = t * (0.12 + 0.12 * chance(b, 1)) + chance(b, 2) * 5.0;
                    let round = at as u32;
                    let (bx, by, r) = (chance(b, round + 20), 1.25 - at.fract() * 1.5, (0.05 + 0.08 * chance(b, 3)) / zoom);
                    let high = if s.down > 0.0 { s.y / s.down } else { 0.0 };
                    // on a row of lights one swells and pops as it goes by
                    let d = (s.x - bx).hypot((s.down - by) * high.max(0.25));
                    let k = (1.0 - d / r).max(0.0).powf(0.6);
                    if k > best {
                        (best, tint) = (k, chance(b, round + 40));
                    }
                }
                lit(wheel.at(tint), 0.05 + 0.95 * best)
            }
            "fireflies" => {
                let at = t * 0.28 + chance(i, 1) * 11.0;
                let here = chance(i, at as u32 + 50) < 0.3;
                lit(wheel.at(chance(i, at as u32)), 0.02 + if here { 0.98 * (at.fract() * TAU / 2.0).sin().powi(3) } else { 0.0 })
            }
            "confetti" => {
                let at = t * (0.7 + 0.5 * chance(i, 1)) + chance(i, 2) * 9.0;
                lit(wheel.at((chance(i, at as u32) * colors.len() as f32).floor() / colors.len() as f32), if chance(i, at as u32 + 90) < 0.75 { (1.0 - at.fract()).powf(1.6) } else { 0.0 })
            }
            "heartbeat" => {
                // it starts in the middle and is felt a little later further out
                let at = (t * 0.95 - s.far * zoom * 0.16).rem_euclid(1.0);
                let thump = |from: f32| if at >= from { (-(at - from) * 9.0).exp() } else { 0.0 };
                lit(wheel.at(s.far * 0.5), 0.05 + 0.95 * thump(0.0).max(0.7 * thump(0.24)))
            }
            "radar" => {
                let behind = (t * 0.3 - s.angle).rem_euclid(1.0);
                let echo = (chance(i, 4) < 0.12) as u8 as f32 * (1.0 - behind).powi(2);
                lit(wheel.at(behind), 0.04 + 0.96 * (1.0 - behind * 1.7 * zoom).max(0.0).powi(2).max(echo * 0.7))
            }
            "neon" => {
                let n = lane(colors.len().max(3) as f32) % colors.len() as u32;
                // a tube is steady, and now and then it buzzes for a moment
                let (part, since) = ((t / 2.5 + chance(n, 1)) as u32, (t / 2.5 + chance(n, 1)).fract());
                let buzz = chance(n, part + 3) < 0.4 && since < 0.3;
                lit(colors[n as usize].map(f32::from), if buzz { 0.3 + 0.45 * noise(t * 9.0, n as f32, 0.0) } else { 0.92 + 0.08 * (t * 2.0 + n as f32).sin() })
            }
            _ => { // glitch
                let (when, row) = ((t * 4.0) as u32, (s.down * 3.0) as u32);
                let broken = chance(when / 3 + row * 17, 5) < 0.45 && chance(lane(9.0) + row * 31, when) < 0.4;
                if broken { wheel.at((1.0 + (chance(lane(9.0), when + 7) * (colors.len() - 1).max(1) as f32).floor()) / colors.len() as f32) } else { lit(first, 0.35 + 0.35 * noise(x * 3.0, t * 0.7, 0.0)) }
            }
        };
        c.map(|v| v.round().clamp(0.0, 255.0) as u8)
    }).collect())
}

/// How a number from 0 to 1 (how hot, how busy) is shown on a light with these places: in its color, or by how far it fills up
pub fn gauge(v: f32, fx: &Value, l: &PcLight) -> Vec<[u8; 3]> {
    let picked: Vec<_> = fx["colors"].as_array().into_iter().flatten().filter_map(|c| rgb(c.as_str()?)).collect();
    let v = v.clamp(0.0, 1.0);
    let shade = |k: f32| if picked.is_empty() { crate::effects::load_color(k) } else { ramp(&picked, k).map(|v| v as u8) };
    if fx["fill"] != true {
        return vec![shade(v); lights::bulbs(l)];
    }
    let round = matches!(l.shape(), Shape::Ring | Shape::Loop);
    let n = lights::bulbs(l) as f32;
    places(l).into_iter().map(|p| {
        let at = if round { p.out } else { p.x };
        // one light is always on, so an idle PC doesn't look like a light that is off
        let soft = if l.grid.is_some() { 22.0 } else { n / if round { 2.0 } else { 1.0 } };
        let k = ((v.max(0.5 / soft) - at) * soft + 0.5).clamp(0.0, 1.0);
        shade(at).map(|c| (c as f32 * (0.04 + 0.96 * k)) as u8)
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn shapes() -> [PcLight; 4] {
        let kb = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: Some((6, 22)), leds: 112, header: false };
        [PcLight { grid: None, leds: 8, header: true, ..kb.clone() }, PcLight { grid: None, leds: 20, device: lights::OFF_BOARD, ..kb.clone() }, PcLight { grid: None, leds: 1, header: true, ..kb.clone() }, kb]
    }

    #[test]
    fn every_ready_made_effect_moves_and_lights_every_light() {
        for l in shapes() {
            let spots = alone(&l);
            for (name, _) in READY {
                for colors in [json!(null), json!(["#ff0000"])] { // one color must do too
                    let fx = json!({"effect": name, "colors": colors});
                    let film: Vec<_> = (0..300).map(|f| draw(&fx, f as f64 / 15.0, &spots).unwrap()).collect();
                    assert!(film.iter().all(|p| p.len() == lights::bulbs(&l)));
                    let top = film.iter().flatten().flatten().max().unwrap();
                    assert!(*top > 90, "{name} stays dark on {:?}: {top}", l.shape());
                    assert!(film.windows(2).any(|w| w[0] != w[1]) || colors[0] == "#ff0000", "{name} stands still on {:?}", l.shape());
                }
            }
        }
        assert!(draw(&json!({"effect": "nope"}), 0.0, &[]).is_none());
    }

    #[test]
    fn across_the_desk_a_light_shows_its_own_part_of_the_picture() {
        let f = |id: &str, x: f64| json!({"id": id, "deviceId": id, "type": "string", "count": 4, "points": [[x, 0], [x + 100.0, 100]]});
        let all = together(&json!({"fixtures": [f("a", 0.0), f("b", 900.0)]})).unwrap();
        assert!(all["a"].iter().all(|s| s.x < 0.2) && all["b"].iter().all(|s| s.x > 0.8 && s.x <= 1.0), "{all:?}");
    }

    #[test]
    fn a_gauge_shows_heat_in_its_color_or_by_filling_up() {
        let [fan, ..] = shapes();
        let two = json!({"colors": ["#0000ff", "#ff0000"]});
        assert_eq!(gauge(0.0, &two, &fan), [[0, 0, 255]; 8]);
        assert_eq!(gauge(1.0, &two, &fan), [[255, 0, 0]; 8]);
        let lit = |v: f32| gauge(v, &json!({"fill": true}), &fan).iter().filter(|c| c.iter().any(|v| *v > 100)).count();
        assert!(lit(0.0) >= 1 && lit(0.0) < lit(0.6) && lit(1.0) == 8, "{} {} {}", lit(0.0), lit(0.6), lit(1.0));
    }
}
