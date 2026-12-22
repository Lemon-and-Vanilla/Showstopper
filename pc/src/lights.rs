//! Which of OpenRGB's devices are PC lights, how each is drawn in the layout, and how a drawn light's bulbs land on
//! the device's LEDs. Every device is one light with its bulbs placed somewhere (docs/PLAN.md section 3).
use crate::orgb::{Device, Zone, TYPE_GPU};
use serde_json::{json, Map, Value};
use std::f64::consts::PI;

#[derive(Debug, Clone, PartialEq)]
pub struct PcLight {
    pub id: String,
    pub name: String,
    /// OpenRGB's index of the device (two can share a name)
    pub device: u32,
    pub zone: usize,
    /// rows and columns for a keyboard's keys
    pub grid: Option<(usize, usize)>,
    /// LEDs the device has on this zone (for a header: how many we set it to)
    pub leds: usize,
    pub header: bool,
}

pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

/// Headers with something known to be on them; every other header stays off until a count is set for it
fn default_header_leds(zone: &str) -> usize {
    if zone == "JRAINBOW1" { 16 } else { 0 } // the CPU fan; its real count is set on the PC settings page
}

fn header_id(z: &Zone) -> String {
    format!("pc-{}", slug(&z.name))
}

pub fn header_name(z: &Zone) -> String {
    if z.name == "JRAINBOW1" { "CPU fan".into() } else { z.name.clone() }
}

/// Every header whose length we choose, on or off: (light id, name, LEDs now, most it can drive)
pub fn headers(devices: &[Device], counts: &Map<String, Value>) -> Vec<(String, String, usize, usize)> {
    let mut out: Vec<(String, String, usize, usize)> = vec![];
    for d in devices.iter().filter(|d| d.kind != TYPE_GPU && d.direct_mode().is_some()) {
        for z in d.zones.iter().filter(|z| z.max > z.min) {
            let mut id = header_id(z);
            while out.iter().any(|h| h.0 == id) {
                id.push_str("-2");
            }
            let leds = counts.get(&id).and_then(Value::as_u64).map_or_else(|| default_header_leds(&z.name), |n| n as usize);
            out.push((id, header_name(z), leds.min(z.max), z.max));
        }
    }
    out
}

/// `counts`: light id -> number of LEDs chosen for a header
pub fn lights(devices: &[Device], counts: &Map<String, Value>) -> Vec<PcLight> {
    let mut out: Vec<PcLight> = vec![];
    for d in devices {
        if d.kind == TYPE_GPU || d.direct_mode().is_none() {
            continue; // the graphics card has no lights here; a device without a non-saving mode is never written to
        }
        for (zi, z) in d.zones.iter().enumerate() {
            let header = z.max > z.min;
            let grid = z.matrix.as_ref().map(|m| (m.0, m.1));
            let mut id = if header { header_id(z) } else if grid.is_some() { "pc-keyboard".into() } else { format!("pc-{}", slug(&d.name)) };
            while out.iter().any(|l| l.id == id) {
                id.push_str("-2");
            }
            let leds = if header {
                let chosen = counts.get(&id).and_then(Value::as_u64).map(|n| n as usize);
                chosen.unwrap_or_else(|| default_header_leds(&z.name)).min(z.max)
            } else if z.count > 1 {
                z.count
            } else {
                0 // single-LED zones (the board's 12 V header) have nothing on them here
            };
            if leds == 0 {
                continue;
            }
            let name = if header { header_name(z) } else { d.name.clone() };
            out.push(PcLight { id, name, device: d.index, zone: zi, grid, leds, header });
        }
    }
    out
}

/// Bulbs a light has in the layout: a keyboard has one per grid cell
pub fn bulbs(l: &PcLight) -> usize {
    match l.grid {
        Some((h, w)) => h * w,
        None => l.leds,
    }
}

/// The layout fixture a new light starts with, `slot` places along. The engine puts each bulb exactly on a key.
pub fn fixture(l: &PcLight, slot: usize) -> Value {
    let top = 200.0 + slot as f64 * 180.0;
    let (points, counts): (Vec<[f64; 2]>, Vec<usize>) = match l.grid {
        // a row is one side (columns 0..w-1) and the hop to the next row is a side holding the row's last key
        Some((h, w)) if w > 1 && h > 1 => {
            let step = 24.0;
            let pts = (0..h).flat_map(|r| [0, w - 1].map(|c| [300.0 + c as f64 * step, top + r as f64 * step])).collect();
            let mut counts: Vec<usize> = (0..h - 1).flat_map(|_| [w - 1, 1]).collect();
            counts.push(w);
            (pts, counts)
        }
        _ if l.leds > 2 => {
            let n = l.leds;
            let pts = (0..n)
                .map(|i| {
                    let a = i as f64 / n as f64 * 2.0 * PI - PI / 2.0;
                    [(1100.0 + 60.0 * a.cos()).round(), (top + 60.0 + 60.0 * a.sin()).round()]
                })
                .collect();
            let mut counts = vec![1; n - 2];
            counts.push(2);
            (pts, counts)
        }
        _ => (vec![[300.0, top], [700.0, top]], vec![l.leds]),
    };
    json!({"id": l.id, "name": l.name, "deviceId": l.id, "type": "string", "count": bulbs(l), "perLight": 1, "size": 7,
           "points": points, "segCounts": counts})
}

/// Put a light's bulb colours onto its zone's LEDs inside the whole device's colours
pub fn place(d: &Device, l: &PcLight, colors: &[[u8; 3]], out: &mut [[u8; 3]]) {
    if colors.is_empty() || l.zone >= d.zones.len() {
        return;
    }
    let start: usize = d.zones[..l.zone].iter().map(|z| z.count).sum();
    let z = &d.zones[l.zone];
    let at = |i: usize, of: usize| colors[(i * colors.len() / of.max(1)).min(colors.len() - 1)];
    let mut set = |led: usize, c: [u8; 3]| {
        if let Some(p) = out.get_mut(start + led) {
            *p = c;
        }
    };
    match &z.matrix {
        Some((h, w, cells)) => {
            for (cell, led) in cells.iter().enumerate() {
                if (*led as usize) < z.count {
                    set(*led as usize, at(cell, h * w));
                }
            }
        }
        None => (0..z.count).for_each(|i| set(i, at(i, z.count))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use showstopper_engine::geom::fixture_bulbs;

    fn keyboard() -> PcLight {
        PcLight { id: "pc-keyboard".into(), name: "k".into(), device: 0, zone: 0, grid: Some((6, 22)), leds: 112, header: false }
    }

    #[test]
    fn the_engine_puts_one_bulb_on_every_key_and_fan_position() {
        let (pos, _) = fixture_bulbs(&fixture(&keyboard(), 0)).unwrap();
        assert_eq!(pos.len(), 132);
        for (i, p) in pos.iter().enumerate() {
            let (r, c) = (i / 22, i % 22);
            assert!((p.0 - (300.0 + 24.0 * c as f64)).abs() < 1e-6 && (p.1 - (200.0 + 24.0 * r as f64)).abs() < 1e-6, "cell {r},{c} at {p:?}");
        }
        let fan = PcLight { grid: None, leds: 16, ..keyboard() };
        let f = fixture(&fan, 0);
        let (pos, _) = fixture_bulbs(&f).unwrap();
        assert_eq!(pos.len(), 16);
        for (p, q) in pos.iter().zip(f["points"].as_array().unwrap()) {
            assert!((p.0 - q[0].as_f64().unwrap()).abs() < 1e-6 && (p.1 - q[1].as_f64().unwrap()).abs() < 1e-6);
        }
    }

    #[test]
    fn colors_land_on_their_keys_after_the_zones_before() {
        let z = |count, matrix| Zone { count, matrix, ..Default::default() };
        let d = Device { zones: vec![z(1, None), z(3, Some((2, 2, vec![0, u32::MAX, 2, 1])))], ..Default::default() };
        let l = PcLight { zone: 1, grid: Some((2, 2)), ..keyboard() };
        let mut out = vec![[9; 3]; 4];
        place(&d, &l, &[[1; 3], [2; 3], [3; 3], [4; 3]], &mut out);
        assert_eq!(out, vec![[9; 3], [1; 3], [4; 3], [3; 3]]);
    }
}
