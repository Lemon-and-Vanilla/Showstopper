//! Where every bulb is: show.py's geometry (points_along, points_by_side, tree_wire, _fixture_bulbs, Geometry) and
//! which lights a show takes over (show_views, show_lights, lane_of). Same order of operations as Python throughout.
use crate::py::{self, err, num, or, pystr, truthy, R};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;
use std::sync::OnceLock;

pub const FRONT: &str = "front";
pub const VIEW_APART: f64 = 1700.0;

pub type Pt = (f64, f64);

/// One area an effect is drawn across: a light, a group, the Whole display, or a part of a tree (Python's info dicts).
#[derive(Debug)]
pub struct Area {
    pub id: String,
    pub n: usize,
    pub seed: i128,
    pub k: i128,
    pub u: Vec<f64>,
    pub local: Vec<Pt>,
    pub global: Vec<Pt>,
    pub ang: Vec<Option<f64>>,
    pub wh: (f64, f64),
    pub gap: f64,
    pub dark: Vec<usize>,
    pub spans: Vec<(String, usize, usize)>,
    pub fid: String,
    pub idx: Vec<usize>,
    /// each light's centre when an effect colours whole lights (k bulbs at a time): for "local", then "global"
    pub(crate) light_local: OnceLock<(Vec<f64>, Vec<Pt>)>,
    pub(crate) light_global: OnceLock<(Vec<f64>, Vec<Pt>)>,
}

impl Area {
    fn new(id: String, n: usize, seed: i128, k: i128) -> Area {
        Area {
            id,
            n,
            seed,
            k,
            u: unit(n),
            local: vec![],
            global: vec![],
            ang: vec![],
            wh: (0.0, 0.0),
            gap: 0.0,
            dark: vec![],
            spans: vec![],
            fid: String::new(),
            idx: vec![],
            light_local: OnceLock::new(),
            light_global: OnceLock::new(),
        }
    }

    /// A made-up area with only these (as show.py's effect previews give run_clip): no angles, no measured gap
    pub fn bare(id: &str, seed: i128, local: Vec<Pt>) -> Area {
        let mut a = Area::new(id.to_string(), local.len(), seed, 1);
        a.local = local;
        a
    }

    fn measured(mut self, pos: &[Pt]) -> Area {
        let (wh, gap) = measure(pos);
        self.wh = wh;
        self.gap = gap;
        self
    }
}

/// [0.5] for one bulb, else i / (n - 1)
fn unit(n: usize) -> Vec<f64> {
    if n == 1 {
        vec![0.5]
    } else {
        (0..n).map(|i| i as f64 / (n - 1) as f64).collect()
    }
}

// ------------------------------------------------------------------ small helpers
fn dict(v: &Value) -> R<&serde_json::Map<String, Value>> {
    v.as_object().map_or_else(|| err(format!("'{}' object has no attribute 'get'", py::type_name(v))), Ok)
}

fn list(v: &Value) -> R<&Vec<Value>> {
    v.as_array().map_or_else(|| err(format!("expected a list, not '{}'", py::type_name(v))), Ok)
}

static NONE: Value = Value::Null;

fn get<'a>(f: &'a Value, key: &str) -> &'a Value {
    f.get(key).unwrap_or(&NONE)
}

fn is_str(v: &Value, s: &str) -> bool {
    v.as_str() == Some(s)
}

/// A value as a set/dict key, the way Python compares them (1, 1.0 and True are one key). A list or dict can't be one.
pub fn key(v: &Value) -> R<String> {
    match v {
        Value::String(s) => Ok(s.clone()),
        Value::Null => Ok("\u{0}None".into()),
        Value::Bool(_) | Value::Number(_) => {
            let x = num(v)?;
            Ok(format!("\u{0}n{}", if x == 0.0 { 0 } else { x.to_bits() }))
        }
        _ => err(format!("unhashable type: '{}'", py::type_name(v))),
    }
}

/// f["id"]: shortcut: a light's or group's id must be text (the app only makes text ids; Python would accept a number).
fn id_of(f: &Value) -> R<String> {
    match f.get("id") {
        Some(Value::String(s)) => Ok(s.clone()),
        Some(_) => err("ids must be text"),
        None => err("KeyError: 'id'"),
    }
}

pub fn view_of(f: &Value) -> R<String> {
    let v = get(f, "view");
    if truthy(v) {
        key(v)
    } else {
        Ok(FRONT.into())
    }
}

/// drivers.per_light: bulbs inside each light (1..10); trees 1
pub fn per_light(f: &Value) -> R<i128> {
    if is_str(get(f, "type"), "tree") {
        return Ok(1);
    }
    let x = match py::float(or(f.get("perLight"), &Value::from(1))) {
        Ok(x) => x,
        Err(_) => return Ok(1), // (TypeError, ValueError)
    };
    if x.is_nan() {
        return Ok(1); // round(nan): ValueError, caught
    }
    if x.is_infinite() {
        return err("cannot convert float infinity to integer"); // OverflowError: not caught
    }
    let r = if x.abs() >= 1e30 { if x > 0.0 { 10 } else { 1 } } else { py::round(x)? };
    Ok(r.clamp(1, 10).max(1))
}

/// A point's x, y and depth (0 when it has none). Missing x or y is an error, as in Python.
fn point(p: &Value) -> R<(f64, f64, f64)> {
    let a = list(p)?;
    if a.len() < 2 {
        return err("IndexError: point has fewer than 2 values");
    }
    Ok((num(&a[0])?, num(&a[1])?, if a.len() > 2 { num(&a[2])? } else { 0.0 }))
}

// ------------------------------------------------------------------ bulbs along a light
type Along = (f64, f64, f64, f64);

pub fn points_along(pts: &[(f64, f64, f64)], n: usize, short_first: Option<(f64, f64, usize)>) -> R<Vec<Along>> {
    if pts.len() < 2 {
        if pts.is_empty() {
            return Ok(vec![(0.0, 0.0, 0.0, 0.0); n]);
        }
        // tuple(pts[0][:2]) + (0, 0): a point given with one number can't be unpacked
        if let Some((x, y, len)) = short_first {
            if len < 2 {
                return err("ValueError: not enough values to unpack");
            }
            return Ok(vec![(x, y, 0.0, 0.0); n]);
        }
        return Ok(vec![(pts[0].0, pts[0].1, 0.0, 0.0); n]);
    }
    let seg: Vec<f64> = (1..pts.len())
        .map(|i| py::hypot(&[pts[i].0 - pts[i - 1].0, pts[i].1 - pts[i - 1].1, pts[i].2 - pts[i - 1].2]))
        .collect();
    let total = py::sum(seg.iter().copied());
    let mut out = Vec::with_capacity(n);
    for k in 0..n {
        let mut d = if n == 1 { total / 2.0 } else { py::div(total * k as f64, (n - 1) as f64)? };
        let mut i = 0;
        while i < seg.len() - 1 && d > seg[i] {
            d -= seg[i];
            i += 1;
        }
        let t = if seg[i] != 0.0 { py::min(1.0, py::div(d, seg[i])?) } else { 0.0 };
        let (dx, dy) = (pts[i + 1].0 - pts[i].0, pts[i + 1].1 - pts[i].1);
        let length = if seg[i] != 0.0 { seg[i] } else { 1.0 };
        out.push((pts[i].0 + dx * t, pts[i].1 + dy * t, dx / length, dy / length));
    }
    Ok(out)
}

/// counts[i] lights on the side from corner i to corner i+1; None when the list doesn't fit
pub fn points_by_side(pts: &[(f64, f64, f64)], counts: &Value, n: usize) -> R<Option<Vec<Along>>> {
    let cs = match counts.as_array() {
        Some(c) if c.len() + 1 == pts.len() && !c.is_empty() => c,
        _ => return Ok(None),
    };
    let mut ints = Vec::with_capacity(cs.len());
    for c in cs {
        match c.as_i64() {
            Some(v) if py::is_int(c) && v >= 1 => ints.push(v as usize),
            _ => {
                if c.as_u64().is_some() && py::is_int(c) {
                    ints.push(usize::MAX); // a huge count: the sum can't match
                } else {
                    return Ok(None);
                }
            }
        }
    }
    if ints.iter().try_fold(0usize, |a, &b| a.checked_add(b)) != Some(n) {
        return Ok(None);
    }
    let mut out = Vec::with_capacity(n);
    for (i, &c) in ints.iter().enumerate() {
        let (a, b, last) = (pts[i], pts[i + 1], i == ints.len() - 1);
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let h = py::hypot(&[dx, dy, b.2 - a.2]);
        let length = if h != 0.0 { h } else { 1.0 };
        for j in 0..c {
            let t = if last {
                if c == 1 {
                    0.0
                } else {
                    j as f64 / (c - 1) as f64
                }
            } else {
                j as f64 / c as f64
            };
            out.push((a.0 + dx * t, a.1 + dy * t, dx / length, dy / length));
        }
    }
    Ok(Some(out))
}

/// int(x) where Python catches TypeError and ValueError (None then) but not OverflowError (an error).
fn int_caught(v: &Value) -> R<Option<i128>> {
    if let Some(x) = v.as_f64().filter(|_| !py::is_int(v)) {
        if x.is_nan() {
            return Ok(None);
        }
        if x.is_infinite() {
            return err("cannot convert float infinity to integer");
        }
        if x.abs() >= 1e30 {
            return Ok(Some(if x > 0.0 { i128::MAX / 2 } else { i128::MIN / 2 }));
        }
    }
    Ok(py::int(v).ok())
}

pub fn run_lengths(f: &Value) -> R<Vec<i128>> {
    let runs = py::int(or(f.get("runs"), &Value::from(0)))?;
    if let Some(own) = get(f, "runBulbs").as_array() {
        if own.len() as i128 == runs {
            let mut got = Vec::with_capacity(own.len());
            let mut ok = true;
            for x in own {
                match int_caught(x)? {
                    Some(v) => got.push(v.clamp(1, 500)),
                    None => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                return Ok(got);
            }
        }
    }
    let per = py::int(or(f.get("perRun"), &Value::from(1)))?.max(1);
    Ok(vec![per; py::size(runs)?])
}

/// A bulb of a tree wired in runs: (angle, 0 top .. 1 bottom, on the ground, how far out)
pub type Wire = (f64, f64, bool, f64);

pub fn tree_wire(f: &Value) -> R<Option<Vec<Wire>>> {
    let runs = py::int(or(f.get("runs"), &Value::from(0)))?;
    if !is_str(get(f, "type"), "tree") || runs < 2 {
        return Ok(None);
    }
    let ground = py::int(or(f.get("ground"), &Value::from(0)))?.max(0);
    let first = match pystr(get(f, "firstSide")).as_str() {
        "front" => 0.0,
        "right" => 0.25,
        "back" => 0.5,
        "left" => 0.75,
        _ => 0.5,
    };
    let ccw = truthy(get(f, "ccw"));
    let step = (if ccw { 1.0 } else { -1.0 }) / runs as f64;
    let reverse = truthy(get(f, "reverse"));
    let mut out: Vec<Wire> = vec![];
    for (r, per) in run_lengths(f)?.into_iter().enumerate() {
        let r = r as i128;
        let down = (r % 2 == 0) == reverse;
        for j in 0..per {
            let mut u = if per == 1 { 0.5 } else { j as f64 / (per - 1) as f64 };
            u = if down { u } else { 1.0 - u };
            out.push(((first + r as f64 * step) * 2.0 * PI, u, false, 0.04 + 0.96 * u));
        }
        if down && r < runs - 1 {
            for g in 0..ground {
                out.push(((first + (r as f64 + (g + 1) as f64 / (ground + 1) as f64) * step) * 2.0 * PI, 1.0, true, 1.0));
            }
        }
    }
    let a = out.last().map(|w| w.0).ok_or_else(|| py::PyErr("IndexError: list index out of range".into()))?;
    let to_pole = py::int(or(f.get("toPole"), &Value::from(0)))?.max(0);
    let pole = py::int(or(f.get("pole"), &Value::from(0)))?.max(0);
    if to_pole != 0 || pole != 0 {
        for g in 0..to_pole {
            out.push((a, 1.0, true, 1.0 - (g + 1) as f64 / (to_pole + 1) as f64 * 0.94));
        }
        let turns = py::max(1.0, pole as f64 / 6.0);
        for k in 0..pole {
            let kk = (k + 1) as f64;
            out.push((a + kk / pole as f64 * turns * 2.0 * PI * (if ccw { 1.0 } else { -1.0 }), 1.0 - kk / pole as f64, false, 0.06));
        }
    }
    Ok(Some(out))
}

/// Every bulb's position, in order, and for a tree each bulb's angle round the trunk.
pub fn fixture_bulbs(f: &Value) -> R<(Vec<Pt>, Option<Vec<f64>>)> {
    let n = py::size(py::int(or(f.get("count"), &Value::from(1)))?.max(1))?;
    let mut angs: Option<Vec<f64>> = None;
    let mut pos: Vec<Pt>;
    if is_str(get(f, "type"), "tree") {
        let pts = list(f.get("points").ok_or_else(|| py::PyErr("KeyError: 'points'".into()))?)?;
        if pts.len() < 2 {
            return err("ValueError: not enough values to unpack");
        }
        let mut two = [(0.0, 0.0); 2];
        for (i, p) in pts[..2].iter().enumerate() {
            let a = list(p)?;
            if a.len() != 2 {
                return err("ValueError: a tree's corner must be two numbers");
            }
            two[i] = (num(&a[0])?, num(&a[1])?);
        }
        let ((x1, y1), (x2, y2)) = (two[0], two[1]);
        let (l, r, t, b) = (py::min(x1, x2), py::max(x1, x2), py::min(y1, y2), py::max(y1, y2));
        let (cx, w, h, top) = ((l + r) / 2.0, r - l, (b - t) * 0.88, t + (b - t) * 0.06);
        if let Some(mut wire) = tree_wire(f)? {
            if !wire.is_empty() {
                let last = *wire.last().unwrap();
                wire.resize(wire.len().max(n), last);
                wire.truncate(n);
                let mut p = Vec::with_capacity(n);
                for &(a, u, _, rr) in &wire {
                    p.push((cx + py::psin(a)? * w / 2.0 * rr, top + h * u));
                }
                pos = p;
                let ang: Vec<f64> = wire.iter().map(|w| w.0).collect();
                // (returned as it is: tree_wire already follows "reverse", the end of this function doesn't apply)
                return Ok((pos, Some(ang)));
            }
        }
        let turns = py::trunc(h / 55.0 + 0.5)?.max(3) as f64;
        pos = Vec::with_capacity(n);
        let mut a = Vec::with_capacity(n);
        for i in 0..n {
            let u = if n == 1 { 0.5 } else { 1.0 - i as f64 / (n - 1) as f64 };
            let ang = u * turns * PI * 2.0;
            let hw = w / 2.0 * (0.04 + 0.96 * u);
            pos.push((cx + py::psin(ang)? * hw, top + h * u));
            a.push(ang);
        }
        angs = Some(a);
    } else {
        let k = per_light(f)?;
        let gap = num(or(f.get("size"), &Value::from(7)))? * 1.6;
        let no_pts = Value::Array(vec![]);
        let raw_pts = or(f.get("points"), &no_pts);
        let pl = list(raw_pts)?;
        let mut pts = Vec::with_capacity(pl.len());
        let mut short_first = None;
        if pl.len() == 1 {
            // tuple(pts[0][:2]): only x and y are read
            let a = list(&pl[0])?;
            let x = if !a.is_empty() { num(&a[0])? } else { 0.0 };
            let y = if a.len() > 1 { num(&a[1])? } else { 0.0 };
            short_first = Some((x, y, a.len()));
            pts.push((x, y, 0.0));
        } else {
            for p in pl {
                pts.push(point(p)?);
            }
        }
        let along = match points_by_side(&pts, get(f, "segCounts"), n)? {
            Some(v) if !v.is_empty() => v,
            _ => points_along(&pts, n, short_first)?,
        };
        pos = Vec::with_capacity(py::size(along.len() as i128 * k as i128)?);
        for (x, y, tx, ty) in along {
            for j in 0..k {
                let o = (j as f64 - (k - 1) as f64 / 2.0) * gap;
                pos.push((x + tx * o, y + ty * o));
            }
        }
    }
    Ok(finish(f, pos, angs))
}

fn finish(f: &Value, mut pos: Vec<Pt>, mut angs: Option<Vec<f64>>) -> (Vec<Pt>, Option<Vec<f64>>) {
    if truthy(get(f, "reverse")) {
        pos.reverse();
        if let Some(a) = angs.as_mut() {
            if !a.is_empty() {
                a.reverse();
            }
        }
    }
    (pos, angs)
}

pub(crate) fn bbox(pos: &[Pt]) -> R<(f64, f64, f64, f64)> {
    if pos.is_empty() {
        return err("ValueError: min() iterable argument is empty");
    }
    let xs: Vec<f64> = pos.iter().map(|p| p.0).collect();
    let ys: Vec<f64> = pos.iter().map(|p| p.1).collect();
    Ok((py::min_of(&xs), py::min_of(&ys), py::max_of(&xs), py::max_of(&ys)))
}

fn normalize(pos: &[Pt], bx: (f64, f64, f64, f64)) -> Vec<Pt> {
    let (l, t, r, b) = bx;
    let w = if r - l != 0.0 { r - l } else { 1.0 };
    let h = if b - t != 0.0 { b - t } else { 1.0 };
    pos.iter()
        .map(|&(x, y)| (if r > l { (x - l) / w } else { 0.5 }, if b > t { (y - t) / h } else { 0.5 }))
        .collect()
}

fn measure(pos: &[Pt]) -> ((f64, f64), f64) {
    let (l, t, r, b) = if pos.is_empty() { (0.0, 0.0, 0.0, 0.0) } else { bbox(pos).unwrap() };
    let mut gaps: Vec<f64> = (0..pos.len().saturating_sub(1)).map(|i| py::dist(pos[i], pos[i + 1])).filter(|d| *d > 1e-6).collect();
    gaps.sort_by(|a, b| a.total_cmp(b));
    ((r - l, b - t), if gaps.is_empty() { 0.0 } else { gaps[gaps.len() / 2] })
}

// ------------------------------------------------------------------ the layout, ready to draw
pub struct Geometry {
    pub fixtures: Vec<Value>,
    pub fids: Vec<String>,
    pub info: HashMap<String, Area>,
    /// light ids in the order Python's dicts hold them (first time seen)
    pub order: Vec<String>,
    pub raw: HashMap<String, Vec<Pt>>,
    pub whole: Option<Area>,
    pub parts: Vec<Area>,
    pub groups: Vec<Area>,
}

fn layout_list<'a>(layout: &'a Value, key_: &str) -> R<&'a [Value]> {
    if !truthy(layout) {
        return Ok(&[]);
    }
    match dict(layout)?.get(key_) {
        None => Ok(&[]),
        Some(v) => Ok(list(v)?.as_slice()),
    }
}

fn views_list(layout: &Value) -> R<&[Value]> {
    if !truthy(layout) {
        return Ok(&[]);
    }
    let v = dict(layout)?.get("views").unwrap_or(&NONE);
    if !truthy(v) {
        return Ok(&[]);
    }
    Ok(list(v)?.as_slice())
}

/// [FRONT] + each layout view's id, as keys
fn view_order(layout: &Value) -> R<Vec<String>> {
    let mut o = vec![FRONT.to_string()];
    for v in views_list(layout)? {
        o.push(key(dict(v).map(|d| d.get("id").unwrap_or(&NONE))?)?);
    }
    Ok(o)
}

impl Geometry {
    pub fn new(layout: &Value, groups: &[Value], views: Option<&HashSet<String>>, lights: Option<&HashSet<String>>) -> R<Geometry> {
        let mut fixtures = vec![];
        for f in layout_list(layout, "fixtures")? {
            dict(f)?;
            if !truthy(get(f, "points")) {
                continue;
            }
            if let Some(vs) = views {
                if !vs.contains(&view_of(f)?) {
                    continue;
                }
            }
            if let Some(ls) = lights {
                if !ls.contains(&id_of(f)?) {
                    continue;
                }
            }
            fixtures.push(f.clone());
        }
        let fids: Vec<String> = fixtures.iter().map(id_of).collect::<R<_>>()?;
        let mut order: Vec<String> = vec![];
        let mut bulbs: HashMap<String, (Vec<Pt>, Option<Vec<f64>>)> = HashMap::new();
        for (f, fid) in fixtures.iter().zip(&fids) {
            let b = fixture_bulbs(f)?;
            if bulbs.insert(fid.clone(), b).is_none() {
                order.push(fid.clone());
            }
        }
        let mut raw: HashMap<String, Vec<Pt>> = bulbs.iter().map(|(k, v)| (k.clone(), v.0.clone())).collect();
        let order_of = view_order(layout)?;
        for (f, fid) in fixtures.iter().zip(&fids) {
            let v = view_of(f)?;
            let i = order_of.iter().position(|x| *x == v).unwrap_or(0);
            if i > 0 {
                let p = raw.get_mut(fid).unwrap();
                for q in p.iter_mut() {
                    q.0 += i as f64 * VIEW_APART;
                }
            }
        }
        let angs: HashMap<String, Vec<Option<f64>>> = bulbs
            .iter()
            .map(|(k, b)| {
                (k.clone(), match &b.1 {
                    Some(a) if !a.is_empty() => a.iter().map(|x| Some(*x)).collect(),
                    _ => vec![None; b.0.len()],
                })
            })
            .collect();
        let mut allpos: Vec<Pt> = order.iter().flat_map(|id| raw[id].iter().copied()).collect();
        if allpos.is_empty() {
            allpos.push((0.0, 0.0));
        }
        let gbox = bbox(&allpos)?;
        let mut info: HashMap<String, Area> = HashMap::new();
        for (idx, (f, fid)) in fixtures.iter().zip(&fids).enumerate() {
            let pos = &raw[fid];
            let n = pos.len();
            let mut a = Area::new(fid.clone(), n, idx as i128 * 100003, per_light(f)?).measured(pos);
            a.local = normalize(pos, bbox(pos)?);
            a.global = normalize(pos, gbox);
            a.ang = angs[fid].clone();
            a.dark = if truthy(get(f, "groundLit")) {
                vec![]
            } else {
                tree_wire(f)?.unwrap_or_default().iter().take(n).enumerate().filter(|(_, w)| w.2).map(|(i, _)| i).collect()
            };
            info.insert(fid.clone(), a);
        }
        // the Whole display: groups' members first (in group order), then the lights in no group
        let mut worder: Vec<String> = vec![];
        let mut seen: HashSet<String> = HashSet::new();
        for g in groups {
            for m in members(g)? {
                if info.contains_key(&m) && !seen.contains(&m) {
                    seen.insert(m.clone());
                    worder.push(m);
                }
            }
        }
        worder.extend(fids.iter().filter(|f| !seen.contains(*f)).cloned());
        let whole = if worder.is_empty() {
            None
        } else {
            Some(joined("all".into(), &worder, 9100003, &info, &raw, &angs, gbox, true))
        };
        // parts of a tree hung in runs with a centre pole
        let mut parts: Vec<Area> = vec![];
        for (f, fid) in fixtures.iter().zip(&fids) {
            let wire = tree_wire(f)?;
            let pole = py::size(py::int(or(f.get("pole"), &Value::from(0)))?)?;
            let n = info[fid].n;
            let mut wire = match wire {
                Some(w) if !w.is_empty() && pole > 0 && n > pole => w,
                _ => continue,
            };
            let last = *wire.last().unwrap();
            wire.resize(wire.len().max(n), last);
            wire.truncate(n);
            let cone: Vec<usize> = (0..n - pole).filter(|&i| !wire[i].2).collect();
            for (key_, ids) in [("cone", cone), ("pole", (n - pole..n).collect::<Vec<usize>>())] {
                let pos: Vec<Pt> = ids.iter().map(|&i| raw[fid][i]).collect();
                let m = pos.len();
                let mut a = Area::new(format!("{fid}:{key_}"), m, 8100003 + parts.len() as i128 * 100003, 1).measured(&pos);
                a.local = normalize(&pos, bbox(&pos)?);
                a.global = normalize(&pos, gbox);
                a.ang = ids.iter().map(|&i| angs[fid][i]).collect();
                a.fid = fid.clone();
                a.idx = ids;
                parts.push(a);
            }
        }
        let mut garea: Vec<Area> = vec![];
        for (gi, g) in groups.iter().enumerate() {
            let ms: Vec<String> = members(g)?.into_iter().filter(|m| info.contains_key(m)).collect();
            if ms.is_empty() {
                continue;
            }
            let gid = id_of(g)?;
            garea.push(joined(gid, &ms, 7000003 + gi as i128 * 100003, &info, &raw, &angs, gbox, false));
        }
        Ok(Geometry { fixtures, fids, info, order, raw, whole, parts, groups: garea })
    }
}

/// A group's members that can be light ids (text). Python iterates whatever is there: a text's letters, a dict's keys;
/// a list or dict inside the list is an error (unhashable), a number can never match a light's (text) id.
fn members(g: &Value) -> R<Vec<String>> {
    let d = dict(g)?;
    let m = d.get("members").unwrap_or(&NONE);
    if !truthy(m) {
        return Ok(vec![]);
    }
    let mut out = vec![];
    match m {
        Value::String(s) => out.extend(s.chars().map(|c| c.to_string())),
        Value::Object(o) => out.extend(o.keys().cloned()),
        Value::Array(a) => {
            for x in a {
                match x {
                    Value::String(s) => out.push(s.clone()),
                    Value::Array(_) | Value::Object(_) => return err("unhashable type"),
                    _ => {}
                }
            }
        }
        _ => return err("members is not iterable"),
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn joined(
    id: String,
    ms: &[String],
    seed: i128,
    info: &HashMap<String, Area>,
    raw: &HashMap<String, Vec<Pt>>,
    angs: &HashMap<String, Vec<Option<f64>>>,
    gbox: (f64, f64, f64, f64),
    whole: bool,
) -> Area {
    let pos: Vec<Pt> = ms.iter().flat_map(|m| raw[m].iter().copied()).collect();
    let n = pos.len();
    let ks: HashSet<i128> = ms.iter().map(|m| info[m].k).collect();
    let k = if ks.len() == 1 { *ks.iter().next().unwrap() } else { 1 };
    let mut a = Area::new(id, n, seed, k).measured(&pos);
    let mut off = 0;
    for m in ms {
        a.spans.push((m.clone(), off, info[m].n));
        off += info[m].n;
    }
    // (the Whole display's "local" positions are measured across the whole display's box too)
    a.local = if whole { normalize(&pos, gbox) } else { normalize(&pos, bbox(&pos).unwrap()) };
    a.global = normalize(&pos, gbox);
    a.ang = ms.iter().flat_map(|m| angs[m].iter().copied()).collect();
    a
}

// ------------------------------------------------------------------ which lights a show takes over
/// The text before the first ":" of str(clip track or "")
fn track_heads(show: &Value) -> R<HashSet<String>> {
    let mut t = HashSet::new();
    let clips = or(show.get("clips"), &NONE);
    if truthy(clips) {
        for c in list(clips)? {
            let blank = Value::String(String::new());
            let tr = or(dict(c)?.get("track"), &blank);
            t.insert(pystr(tr).split(':').next().unwrap_or("").to_string());
        }
    }
    Ok(t)
}

fn add_group_members(tracks: &mut HashSet<String>, groups: &[Value]) -> R<()> {
    for g in groups {
        match dict(g)?.get("id").unwrap_or(&NONE) {
            Value::Array(_) | Value::Object(_) => return err("unhashable type"),
            Value::String(s) if tracks.contains(s) => {
                for m in members(g)? {
                    tracks.insert(m);
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn show_views(show: &Value, layout: &Value, groups: &[Value]) -> R<HashSet<String>> {
    let named = get(show, "views");
    let mut views: HashSet<String> = match named.as_array() {
        Some(a) if !a.is_empty() => a.iter().map(pystr).collect(),
        _ => [FRONT.to_string()].into(),
    };
    let mut tracks = track_heads(show)?;
    add_group_members(&mut tracks, groups)?;
    for f in layout_list(layout, "fixtures")? {
        if tracks.contains(&id_of(f)?) {
            views.insert(view_of(f)?);
        }
    }
    Ok(views)
}

/// rooms: light (device) id -> its room
pub fn show_lights(show: &Value, layout: &Value, groups: &[Value], rooms: Option<&HashMap<String, Value>>) -> R<HashSet<String>> {
    let fixtures = layout_list(layout, "fixtures")?;
    let ticked = get(show, "rooms");
    let mut ids: HashSet<String> = HashSet::new();
    match (ticked.as_array(), rooms) {
        (Some(t), Some(rooms)) if !t.is_empty() => {
            let want: HashSet<String> = t.iter().map(pystr).collect();
            for f in fixtures {
                let blank = Value::String(String::new());
                let dev = or(dict(f)?.get("deviceId"), &blank);
                let room = match dev {
                    Value::String(s) => rooms.get(s),
                    Value::Array(_) | Value::Object(_) => return err("unhashable type"),
                    _ => None,
                };
                let hit = match room {
                    Some(Value::String(r)) => want.contains(r),
                    Some(Value::Array(_)) | Some(Value::Object(_)) => return err("unhashable type"),
                    _ => false,
                };
                if hit {
                    ids.insert(id_of(f)?);
                }
            }
        }
        _ => {
            let views = show_views(show, layout, groups)?;
            for f in fixtures {
                if views.contains(&view_of(f)?) {
                    ids.insert(id_of(f)?);
                }
            }
        }
    }
    let mut tracks = track_heads(show)?;
    add_group_members(&mut tracks, groups)?;
    for f in fixtures {
        let id = id_of(f)?;
        if tracks.contains(&id) {
            ids.insert(id);
        }
    }
    Ok(ids)
}

/// Which show player a show goes to: the front's if it covers the front, else its first other set.
pub fn lane_of(show: &Value, layout: &Value, groups: &[Value], rooms: Option<&HashMap<String, Value>>) -> R<String> {
    let ids = show_lights(show, layout, groups, rooms)?;
    let mut views: Vec<String> = vec![];
    for f in layout_list(layout, "fixtures")? {
        if ids.contains(&id_of(f)?) {
            let v = view_of(f)?;
            if !views.contains(&v) {
                views.push(v);
            }
        }
    }
    if views.is_empty() || views.iter().any(|v| v == FRONT) {
        return Ok(FRONT.into());
    }
    views.sort();
    Ok(views.swap_remove(0))
}

/// show.area_of: where a track's bulbs are, for the editor's centre dot: their positions in effect order and the box
/// they're measured across. Other sets sit VIEW_APART to the right ("offsets").
pub fn area_of(geom: &Geometry, track: &str, layout: &Value) -> R<Value> {
    let mut pts: Vec<Pt> = vec![];
    let from_spans = |a: &Area, pts: &mut Vec<Pt>| {
        for (fid, _, _) in &a.spans {
            pts.extend(geom.raw.get(fid).map(|v| v.as_slice()).unwrap_or(&[]));
        }
    };
    let group = geom.groups.iter().find(|g| g.id == track);
    let part = geom.parts.iter().find(|q| q.id == track);
    if track == "all" && geom.whole.is_some() {
        from_spans(geom.whole.as_ref().unwrap(), &mut pts);
    } else if let Some(g) = group {
        from_spans(g, &mut pts);
    } else if let Some(q) = part {
        let raw = &geom.raw[&q.fid];
        pts.extend(q.idx.iter().map(|&i| raw[i]));
    } else if let Some(r) = geom.raw.get(track) {
        pts.extend(r.iter().copied());
    }
    let mut offsets = serde_json::Map::new();
    offsets.insert(FRONT.into(), Value::from(0.0));
    let views = layout.get("views").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    for (i, v) in views.iter().enumerate() {
        let k = match v.get("id") {
            Some(Value::String(s)) => s.clone(),
            _ => "null".into(),   // (json.dumps writes a None key as "null")
        };
        offsets.insert(k, Value::from((i + 1) as f64 * VIEW_APART));
    }
    let r1 = |x: f64| Value::from(py::round_n(x, 1));
    let points: Vec<Value> = pts.iter().map(|p| Value::Array(vec![r1(p.0), r1(p.1)])).collect();
    let bx = if pts.is_empty() {
        Value::Null
    } else {
        let (l, t, r, b) = bbox(&pts)?;
        Value::Array(vec![Value::from(l), Value::from(t), Value::from(r), Value::from(b)])
    };
    Ok(serde_json::json!({"points": points, "box": bx, "offsets": offsets}))
}
