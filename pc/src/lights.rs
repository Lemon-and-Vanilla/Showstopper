//! Which of OpenRGB's devices are PC lights, how each is drawn in the layout, and how a drawn light's bulbs land on
//! the device's LEDs. Every device is one light with its bulbs placed somewhere (docs/PLAN.md section 3).
use crate::orgb::{Device, Zone, TYPE_BOARD, TYPE_GPU, TYPE_KEYBOARD};
use serde_json::{json, Map, Value};
use std::f64::consts::PI;

/// `PcLight.device` of a light that isn't OpenRGB's
pub const OFF_BOARD: u32 = u32::MAX;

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

/// How a light's bulbs lie
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Shape {
    /// rows, columns
    Grid(usize, usize),
    Ring,
    /// around the back of a monitor, clockwise from the bottom left
    Loop,
    Strip,
}

impl PcLight {
    pub fn shape(&self) -> Shape {
        match self.grid {
            Some((h, w)) if h > 1 && w > 1 => Shape::Grid(h, w),
            _ if self.header && self.leds > 2 => Shape::Ring,
            _ if self.device == OFF_BOARD && self.leds > 2 && self.id != crate::mouse::LIGHT => Shape::Loop,
            _ => Shape::Strip,
        }
    }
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

/// A plug whose length we choose, on or off
pub struct Header {
    pub id: String,
    pub name: String,
    pub leds: usize,
    /// the most it can drive
    pub max: usize,
    /// OpenRGB's number of the device
    pub device: u32,
    pub zone: usize,
}

pub fn headers(devices: &[Device], counts: &Map<String, Value>) -> Vec<Header> {
    let mut out: Vec<Header> = vec![];
    for d in devices.iter().filter(|d| d.kind != TYPE_GPU && d.direct_mode().is_some()) {
        for (zone, z) in d.zones.iter().enumerate().filter(|(_, z)| z.max > z.min) {
            let mut id = z.plug.clone().unwrap_or_else(|| header_id(z));
            while out.iter().any(|h| h.id == id) {
                id.push_str("-2");
            }
            let leds = counts.get(&id).and_then(Value::as_u64).map_or_else(|| default_header_leds(&z.name), |n| n as usize);
            out.push(Header { id, name: header_name(z), leds: leds.min(z.max), max: z.max, device: d.index, zone });
        }
    }
    out
}

/// Which keyboard is "pc-keyboard" is remembered by its name (`known`): a second one listed before it doesn't take over
/// its settings. The name of the one it is now, if it is a real keyboard (a mouse mat can have a grid of lights too).
pub fn keep_keyboard(devices: &mut [Device], known: Option<&str>) -> Option<String> {
    let boards: Vec<usize> = (0..devices.len()).filter(|i| devices[*i].kind != TYPE_GPU && devices[*i].direct_mode().is_some() && devices[*i].zones.iter().any(|z| z.matrix.is_some())).collect();
    let first = *boards.first()?;
    let named = boards.iter().find(|i| Some(devices[**i].name.as_str()) == known);
    if let Some(at) = named.or_else(|| boards.iter().find(|i| devices[**i].kind == TYPE_KEYBOARD)) {
        devices.swap(first, *at); // they are told apart by their number, not by their place here
    }
    Some(&devices[first]).filter(|d| d.kind == TYPE_KEYBOARD).map(|d| d.name.clone())
}

/// The same for plugs, which can have one name on two devices. `owners`: plug id -> the name of its device. While that one
/// is away a device never seen before stands in, so that a board OpenRGB calls something else now keeps its settings.
/// Whether an owner was added.
pub fn keep_plugs(devices: &mut [Device], owners: &mut Map<String, Value>) -> bool {
    let (mut taken, mut added): (Vec<String>, bool) = (vec![], false);
    for known in [true, false] {
        for d in devices.iter_mut().filter(|d| d.kind != TYPE_GPU && d.direct_mode().is_some()) {
            for z in d.zones.iter_mut().filter(|z| z.max > z.min && z.plug.is_none()) {
                // "pc-channel-1", "pc-channel-1-2" and so on, up to the first that nobody has
                let mut ids = vec![header_id(z)];
                while owners.contains_key(&ids[ids.len() - 1]) || taken.contains(&ids[ids.len() - 1]) {
                    ids.push(format!("{}-2", ids[ids.len() - 1]));
                }
                let id = ids.into_iter().find(|id| !taken.contains(id) && (!known || owners.get(id).is_some_and(|o| *o == d.name.as_str())));
                let Some(id) = id else { continue };
                if !owners.contains_key(&id) {
                    owners.insert(id.clone(), json!(d.name));
                    added = true;
                }
                taken.push(id.clone());
                z.plug = Some(id);
            }
        }
    }
    added
}

/// `counts`: light id -> number of LEDs chosen for a header
pub fn lights(devices: &[Device], counts: &Map<String, Value>) -> Vec<PcLight> {
    let mut out: Vec<PcLight> = vec![];
    let plugs = headers(devices, counts);
    for d in devices {
        if d.kind == TYPE_GPU || d.direct_mode().is_none() {
            continue; // the graphics card has no lights here; a device without a non-saving mode is never written to
        }
        for (zi, z) in d.zones.iter().enumerate() {
            let plug = plugs.iter().find(|h| h.device == d.index && h.zone == zi);
            let grid = z.matrix.as_ref().map(|m| (m.0, m.1));
            let mut id = if let Some(h) = plug { h.id.clone() } else if grid.is_some() { "pc-keyboard".into() } else { format!("pc-{}", slug(&d.name)) };
            while out.iter().any(|l| l.id == id) {
                id.push_str("-2");
            }
            let leds = if let Some(h) = plug {
                h.leds
            } else if z.count == 1 && d.kind == TYPE_BOARD {
                0 // the board's 12 V header has nothing on it here
            } else {
                z.count
            };
            if leds == 0 {
                continue;
            }
            let more = zi > 0 && d.kind == TYPE_KEYBOARD; // told apart from its keys
            let name = plug.map_or_else(|| if more { format!("{} {}", d.name, z.name) } else { d.name.clone() }, |h| h.name.clone());
            out.push(PcLight { id, name, device: d.index, zone: zi, grid, leds, header: plug.is_some() });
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

/// Where bulb `i` of `n` is behind a monitor `wide` times as wide as it is tall: across and down, 0 to 1 each
pub fn around(i: usize, n: usize, wide: f64) -> (f64, f64) {
    let d = (i as f64 + 0.5) / n as f64 * 2.0 * (wide + 1.0);
    if d < 1.0 {
        (0.0, 1.0 - d)
    } else if d < 1.0 + wide {
        ((d - 1.0) / wide, 0.0)
    } else if d < 2.0 + wide {
        (1.0, d - 1.0 - wide)
    } else {
        (1.0 - (d - 2.0 - wide) / wide, 1.0)
    }
}

/// Where a light's bulbs are on the light itself: across and down, 0 to 1 each
pub fn spots(l: &PcLight) -> Vec<(f64, f64)> {
    let n = bulbs(l);
    let part = |i: usize, of: usize| (i as f64 + 0.5) / of as f64;
    (0..n).map(|i| match l.shape() {
        Shape::Grid(h, w) => (part(i % w, w), part(i / w, h)),
        Shape::Ring => {
            let (sin, cos) = (i as f64 / n as f64 * 2.0 * PI).sin_cos();
            (0.5 + sin / 2.0, 0.5 - cos / 2.0)
        }
        Shape::Loop => around(i, n, 16.0 / 9.0),
        Shape::Strip => (part(i, n), 0.5),
    }).collect()
}

/// A round light's colors in the order its LEDs are wired: `turn` LEDs further along, and the other way round if `flip`
pub fn wired(colors: &[[u8; 3]], turn: usize, flip: bool) -> Vec<[u8; 3]> {
    let n = colors.len();
    (0..n).map(|i| colors[if flip { (n - i + turn) % n } else { (i + turn) % n }]).collect()
}

/// The path of a light's bulbs from the few points it is dragged by on the photo: a keyboard's four corners (top left,
/// top right, bottom left, bottom right), a ring's box (two corners), or a strip's own corners in wire order
pub fn trace(l: &PcLight, handles: &[[f64; 2]]) -> Option<(Vec<[f64; 2]>, Option<Vec<usize>>)> {
    let mix = |a: [f64; 2], b: [f64; 2], k: f64| [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    let tenth = |p: [f64; 2]| p.map(|v| (v * 10.0).round() / 10.0);
    if handles.iter().flatten().any(|v| !v.is_finite() || v.abs() > 10_000.0) {
        return None;
    }
    let (points, counts): (Vec<[f64; 2]>, Option<Vec<usize>>) = match (l.shape(), handles) {
        // a row is one side (columns 0..w-1) and the hop to the next row is a side holding the row's last key
        (Shape::Grid(h, w), &[tl, tr, bl, br]) => {
            let row = |r: usize| r as f64 / (h - 1) as f64;
            let pts = (0..h).flat_map(|r| [mix(tl, bl, row(r)), mix(tr, br, row(r))]).collect();
            let mut counts: Vec<usize> = (0..h - 1).flat_map(|_| [w - 1, 1]).collect();
            counts.push(w);
            (pts, Some(counts))
        }
        (Shape::Ring, &[a, b]) => {
            let (c, rx, ry) = (mix(a, b, 0.5), (b[0] - a[0]).abs() / 2.0, (b[1] - a[1]).abs() / 2.0);
            let turn = |i: usize| (i as f64 / l.leds as f64 * 2.0 * PI - PI / 2.0).sin_cos();
            let pts = (0..l.leds).map(turn).map(|(sin, cos)| [c[0] + rx * cos, c[1] + ry * sin]).collect();
            let mut counts = vec![1; l.leds - 2];
            counts.push(2);
            (pts, Some(counts))
        }
        (Shape::Loop, &[tl, tr, bl, br]) => {
            let wide = ((tr[0] - tl[0]).hypot(tr[1] - tl[1]) / (bl[0] - tl[0]).hypot(bl[1] - tl[1]).max(1.0)).clamp(0.2, 5.0);
            let spot = |i: usize| around(i, l.leds, wide);
            let pts = (0..l.leds).map(spot).map(|(x, y)| mix(mix(tl, tr, x), mix(bl, br, x), y)).collect();
            let mut counts = vec![1; l.leds - 2];
            counts.push(2);
            (pts, Some(counts))
        }
        (Shape::Strip, p) if (2..=20).contains(&p.len()) => (p.to_vec(), None),
        _ => return None,
    };
    Some((points.into_iter().map(tenth).collect(), counts))
}

fn pairs(v: &Value) -> Vec<[f64; 2]> {
    v.as_array().into_iter().flatten().filter_map(|p| Some([p[0].as_f64()?, p[1].as_f64()?])).collect()
}

/// The points a light in the layout is dragged by; worked out from its bulbs when it was moved on the Sets screen
pub fn handles(l: &PcLight, fixture: &Value) -> Vec<[f64; 2]> {
    let (points, kept) = (pairs(&fixture["points"]), pairs(&fixture["handles"]));
    if trace(l, &kept).is_some_and(|t| t.0 == points) {
        return kept;
    }
    match l.shape() {
        Shape::Grid(..) if points.len() >= 4 => vec![points[0], points[1], points[points.len() - 2], points[points.len() - 1]],
        Shape::Ring if !points.is_empty() => {
            let edge = |i: usize, f: fn(f64, f64) -> f64| points.iter().map(|p| p[i]).reduce(f).unwrap_or(0.0);
            vec![[edge(0, f64::min), edge(1, f64::min)], [edge(0, f64::max), edge(1, f64::max)]]
        }
        Shape::Loop if !points.is_empty() => {
            let edge = |i: usize, f: fn(f64, f64) -> f64| points.iter().map(|p| p[i]).reduce(f).unwrap_or(0.0);
            let (l, t, r, b) = (edge(0, f64::min), edge(1, f64::min), edge(0, f64::max), edge(1, f64::max));
            vec![[l, t], [r, t], [l, b], [r, b]]
        }
        Shape::Strip if points.len() >= 2 => points,
        _ => home(l, 0), // too few points to tell: back where a new one goes
    }
}

/// The handles a new light starts with
fn home(l: &PcLight, slot: usize) -> Vec<[f64; 2]> {
    let top = 200.0 + (slot % 4) as f64 * 180.0; // within the 900-high picture
    match l.shape() {
        Shape::Grid(h, w) => {
            let (right, low) = (300.0 + (w - 1) as f64 * 24.0, top + (h - 1) as f64 * 24.0);
            vec![[300.0, top], [right, top], [300.0, low], [right, low]]
        }
        Shape::Ring => vec![[1040.0, top], [1160.0, top + 120.0]],
        Shape::Loop => vec![[300.0, top], [700.0, top], [300.0, top + 170.0], [700.0, top + 170.0]],
        Shape::Strip => vec![[300.0, top], [700.0, top]],
    }
}

/// Put a light where its handles say, in its layout fixture. False when they don't fit the light.
pub fn put(l: &PcLight, fixture: &mut Value, handles: &[[f64; 2]]) -> bool {
    let Some((points, counts)) = trace(l, handles) else { return false };
    fixture["count"] = json!(bulbs(l));
    fixture["points"] = json!(points);
    fixture["handles"] = json!(handles);
    match counts {
        Some(c) => fixture["segCounts"] = json!(c),
        None => {
            if let Some(m) = fixture.as_object_mut() {
                m.shift_remove("segCounts");
            }
        }
    }
    true
}

/// The layout fixture a new light starts with, `slot` places along. The engine puts each bulb exactly on a key.
pub fn fixture(l: &PcLight, slot: usize) -> Value {
    let mut f = json!({"id": l.id, "name": l.name, "deviceId": l.id, "type": "string", "perLight": 1, "size": 7});
    put(l, &mut f, &home(l, slot));
    f
}

/// A keyboard's keys by name, one for each place in its grid
pub fn key_names(d: &Device, l: &PcLight) -> Option<Vec<Option<String>>> {
    let start: usize = d.zones[..l.zone.min(d.zones.len())].iter().map(|z| z.count).sum();
    let cells = &d.zones.get(l.zone)?.matrix.as_ref()?.2;
    Some(cells.iter().map(|c| d.leds.get(start.checked_add(*c as usize)?).map(|k| k.trim_start_matches("Key: ").to_string())).collect())
}

/// Places on a keyboard with no key take the color of the key nearest to them, so a design that moves has no holes. Its
/// own row comes first, but the number pad's tall keys can be alone in a row, which then copies the one next to it.
pub fn settle<T: Clone>(d: Option<&Device>, l: &PcLight, px: &mut [T]) {
    let (Some((_, wide)), Some(names)) = (l.grid, d.and_then(|d| key_names(d, l))) else { return };
    let keys: Vec<usize> = (0..names.len().min(px.len())).filter(|i| names[*i].is_some()).collect();
    for i in (0..names.len().min(px.len())).filter(|i| names[*i].is_none()) {
        let far = |k: usize| ((i % wide).abs_diff(k % wide) * 2 + (i / wide).abs_diff(k / wide) * 3, i / wide != k / wide);
        if let Some(k) = keys.iter().min_by_key(|k| far(**k)) {
            px[i] = px[*k].clone(); // (keys keep their own, so the order doesn't matter)
        }
    }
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
        let fan = PcLight { grid: None, leds: 16, header: true, ..keyboard() };
        let f = fixture(&fan, 0);
        let (pos, _) = fixture_bulbs(&f).unwrap();
        assert_eq!(pos.len(), 16);
        for (p, q) in pos.iter().zip(f["points"].as_array().unwrap()) {
            assert!((p.0 - q[0].as_f64().unwrap()).abs() < 1e-6 && (p.1 - q[1].as_f64().unwrap()).abs() < 1e-6);
        }
    }

    #[test]
    fn a_device_with_one_light_counts_but_not_the_boards_own_header() {
        let one = |kind| Device { kind, name: "Thing".into(), modes: vec![("Direct".into(), 0)], zones: vec![Zone { name: "z".into(), count: 1, min: 1, max: 1, ..Default::default() }], ..Default::default() };
        let found = |d| lights(&[d], &Map::new()).into_iter().map(|l| (l.id, l.leds)).collect::<Vec<_>>();
        assert_eq!(found(one(6)), [("pc-thing".to_string(), 1)]); // a mouse that takes live colors
        assert!(found(one(TYPE_BOARD)).is_empty() && found(one(TYPE_GPU)).is_empty());
        assert!(found(Device { modes: vec![("Custom".into(), 1 << 9)], ..one(6) }).is_empty()); // one that saves every color
    }

    #[test]
    fn a_ring_can_be_turned_and_flipped_to_match_how_it_is_wired() {
        let c = [[1; 3], [2; 3], [3; 3], [4; 3]];
        assert_eq!(wired(&c, 0, false), c);
        assert_eq!(wired(&c, 1, false), [[2; 3], [3; 3], [4; 3], [1; 3]]);
        assert_eq!(wired(&c, 0, true), [[1; 3], [4; 3], [3; 3], [2; 3]]);
        assert_eq!(wired(&[], 3, true), Vec::<[u8; 3]>::new());
    }

    #[test]
    fn a_light_put_on_the_photo_keeps_its_place_and_its_handles() {
        let corners = [[900.0, 480.0], [1190.0, 470.0], [920.0, 530.0], [1220.0, 515.0]];
        let mut f = fixture(&keyboard(), 0);
        assert!(put(&keyboard(), &mut f, &corners));
        assert_eq!(handles(&keyboard(), &f), corners);
        let (pos, _) = fixture_bulbs(&f).unwrap();
        for (bulb, corner) in [(0, 0), (21, 1), (110, 2), (131, 3)] {
            assert!((pos[bulb].0 - corners[corner][0]).abs() < 0.1 && (pos[bulb].1 - corners[corner][1]).abs() < 0.1);
        }
        // moved on the Sets screen: the old handles no longer fit, the new corners are read from its points
        f["points"].as_array_mut().unwrap().iter_mut().for_each(|p| p[0] = json!(p[0].as_f64().unwrap() + 50.0));
        assert_eq!(handles(&keyboard(), &f)[0], [950.0, 480.0]);
        assert!(!put(&keyboard(), &mut f, &corners[..3]));
        let ring = PcLight { grid: None, leds: 5, header: true, ..keyboard() };
        let mut f = fixture(&ring, 0);
        assert!(put(&ring, &mut f, &[[10.0, 10.0], [30.0, 50.0]]));
        assert_eq!(handles(&ring, &f), [[10.0, 10.0], [30.0, 50.0]]);
        assert_eq!(handles(&ring, &json!({"points": []})).len(), 2);
        assert_eq!(handles(&keyboard(), &json!({"points": [[1, 1]]})).len(), 4);
        let back = PcLight { device: OFF_BOARD, header: false, leds: 10, ..ring.clone() };
        let screen = [[500.0, 200.0], [900.0, 200.0], [500.0, 400.0], [900.0, 400.0]];
        let mut f = fixture(&back, 0);
        assert!(put(&back, &mut f, &screen));
        assert_eq!(handles(&back, &f), screen);
        let (pos, _) = fixture_bulbs(&f).unwrap();
        // up the left side, along the top, down the right side, back along the bottom
        assert!(pos.len() == 10 && pos[0].0 < 501.0 && pos[2].1 < 201.0 && pos[3].0 > pos[2].0 && pos[5].0 > 899.0 && pos[8].1 > 399.0);
        let strip = PcLight { header: false, ..ring };
        let mut f = fixture(&strip, 0);
        assert!(put(&strip, &mut f, &[[0.0, 100.0], [0.0, 0.0], [200.0, 0.0], [200.0, 100.0]]));
        assert_eq!(fixture_bulbs(&f).unwrap().0.len(), 5);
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
