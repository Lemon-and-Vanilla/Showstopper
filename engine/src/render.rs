//! A show drawn at a moment: show.py's render() and everything it uses (clip stacking, crossfades, see-through colours,
//! blend modes, automation and the Speed clock, the steady-white check, the blend before a repeat).
use crate::fx::{self, mix, Ctx, Music};
use crate::geom::{key, Area, Geometry, Pt};
use crate::py::{self, div, err, float, int, num, num_at, or, pystr, truthy, Color, PyErr, R};
use serde_json::{Map, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

const XFADE_GAP: f64 = 0.05;
const STEADY_WHITE: f64 = 0.10;
pub const LOOP_FADE_MAX: f64 = 5.0;
static NONE: Value = Value::Null;

// ------------------------------------------------------------------ a clip as it plays (Python: the clip dict, or a changed copy)
#[derive(Clone)]
struct View<'a> {
    /// index in the show's clip list: Python's `is` / id() of the original clip
    g: usize,
    c: &'a Value,
    start: Option<f64>,
    dur: Option<f64>,
    fade_in: Option<f64>,
    fade_out: Option<f64>,
    /// which object this is (Python's id() of the dict that plays): the original's index, or a new number per copy
    vid: usize,
}

impl<'a> View<'a> {
    fn of(g: usize, c: &'a Value) -> View<'a> {
        View { g, c, start: None, dur: None, fade_in: None, fade_out: None, vid: g }
    }
    fn start(&self) -> R<f64> {
        self.start.map_or_else(|| num_at(self.c, "start"), Ok)
    }
    fn dur(&self) -> R<f64> {
        self.dur.map_or_else(|| num_at(self.c, "dur"), Ok)
    }
    fn get(&self, k: &str) -> Option<&'a Value> {
        self.c.get(k)
    }
    /// clip.get(k) or 0, for fadeIn / fadeOut, used in a comparison
    fn fade(&self, k: &str) -> R<f64> {
        let o = if k == "fadeIn" { self.fade_in } else { self.fade_out };
        match o {
            Some(x) => Ok(x),
            None => {
                let v = self.c.get(k).unwrap_or(&NONE);
                if truthy(v) {
                    num(v)
                } else {
                    Ok(0.0)
                }
            }
        }
    }
    fn layer(&self) -> R<i128> {
        layer(self.c)
    }
}

fn layer(c: &Value) -> R<i128> {
    int(or(c.get("layer"), &Value::from(0)))
}

struct Ids {
    next: usize,
}

impl Ids {
    fn new(n: usize) -> Ids {
        Ids { next: n }
    }
    fn take(&mut self) -> usize {
        self.next += 1;
        self.next - 1
    }
}

fn sort_views(v: &mut Vec<View>) -> R<()> {
    let mut keyed: Vec<((i128, f64), View)> = Vec::with_capacity(v.len());
    for x in v.drain(..) {
        keyed.push(((x.layer()?, x.start()?), x));
    }
    keyed.sort_by(|a, b| a.0 .0.cmp(&b.0 .0).then(py::order(a.0 .1, b.0 .1)));
    v.extend(keyed.into_iter().map(|x| x.1));
    Ok(())
}

/// Every clip playing at t, bottom layer first
fn active<'a>(idxs: &[usize], clips: &'a [Value], t: f64) -> R<Vec<View<'a>>> {
    let mut on = vec![];
    for &g in idxs {
        let c = &clips[g];
        let s = num_at(c, "start")?;
        if s <= t && t < s + num_at(c, "dur")? {
            on.push(View::of(g, c));
        }
    }
    sort_views(&mut on)?;
    Ok(on)
}

/// _lead: a clip that crossfades, as it plays: (the clip, the effects it takes over from, half the crossfade)
fn lead<'a>(g: usize, idxs: &[usize], clips: &'a [Value], ids: &mut Ids) -> R<(View<'a>, Vec<usize>, f64)> {
    let cl = &clips[g];
    if !truthy(cl.get("xfade").unwrap_or(&NONE)) || !truthy(cl.get("effect").unwrap_or(&NONE)) {
        return Ok((View::of(g, cl), vec![], 0.0));
    }
    let lay = layer(cl)?;
    let mut before = vec![];
    for &a in idxs {
        if a == g {
            continue;
        }
        let ca = &clips[a];
        if !truthy(ca.get("effect").unwrap_or(&NONE)) {
            continue;
        }
        if !(num_at(ca, "start")? < num_at(cl, "start")?) {
            continue;
        }
        if !((num_at(ca, "start")? + num_at(ca, "dur")? - num_at(cl, "start")?).abs() <= XFADE_GAP) {
            continue;
        }
        if layer(ca)? == lay {
            before.push(a);
        }
    }
    if before.is_empty() {
        return Ok((View::of(g, cl), vec![], 0.0));
    }
    let mut half = float(cl.get("xfade").unwrap())?;
    half = py::min(half, num_at(cl, "dur")?);
    for &a in &before {
        half = py::min(half, num_at(&clips[a], "dur")?);
    }
    half /= 2.0;
    let s = num_at(cl, "start")?;
    let d = num_at(cl, "dur")?;
    let head = View { g, c: cl, start: Some(s - half), dur: Some(d + half), fade_in: Some(0.0), fade_out: None, vid: ids.take() };
    Ok((head, before, half))
}

fn hands_over(a: usize, idxs: &[usize], clips: &[Value]) -> R<bool> {
    let ca = &clips[a];
    let end = num_at(ca, "start")? + num_at(ca, "dur")?;
    let lay = layer(ca)?;
    for &b in idxs {
        if b == a {
            continue;
        }
        let cb = &clips[b];
        if !truthy(cb.get("xfade").unwrap_or(&NONE)) {
            continue;
        }
        if !(num_at(cb, "start")? > num_at(ca, "start")?) {
            continue;
        }
        if !((num_at(cb, "start")? - end).abs() <= XFADE_GAP) {
            continue;
        }
        if layer(cb)? == lay {
            return Ok(true);
        }
    }
    Ok(false)
}

#[derive(Clone, Copy, Debug)]
struct Xf {
    k: f64,
    new: bool,
}

type XfMap = HashMap<usize, Xf>;

/// track_clips: every clip playing at t, plus crossfades
fn track_clips<'a>(idxs: &[usize], clips: &'a [Value], t: f64) -> R<(Vec<View<'a>>, Option<XfMap>)> {
    let mut ids = Ids::new(clips.len());
    let on = active(idxs, clips, t)?;
    let mut here: Vec<(usize, View)> = on.iter().map(|v| (v.g, v.clone())).collect();
    let set = |here: &mut Vec<(usize, View<'a>)>, g: usize, v: View<'a>| match here.iter_mut().find(|x| x.0 == g) {
        Some(x) => x.1 = v,
        None => here.push((g, v)),
    };
    let mut live: Vec<(usize, View, Vec<usize>, f64)> = vec![];
    for &g in idxs {
        let cl = &clips[g];
        let x = cl.get("xfade").unwrap_or(&NONE);
        if !truthy(x) {
            continue;
        }
        let s = num_at(cl, "start")?;
        if !(s - float(x)? / 2.0 <= t && t < s + num_at(cl, "dur")?) {
            continue;
        }
        let (head, before, half) = lead(g, idxs, clips, &mut ids)?;
        if !before.is_empty() && t >= head.start()? {
            set(&mut here, g, head.clone());
            live.push((g, head, before, half));
        }
    }
    for a in &on {
        let fo = a.fade("fadeOut")?;
        if fo > 0.0 && t > a.start()? + a.dur()? - fo && hands_over(a.g, idxs, clips)? {
            let mut v = here.iter().find(|x| x.0 == a.g).unwrap().1.clone();
            v.fade_out = Some(0.0);
            v.vid = ids.take();
            set(&mut here, a.g, v);
        }
    }
    let mut xf: Option<XfMap> = None;
    for (g, head, before, half) in &live {
        if *half == 0.0 || t >= num_at(&clips[*g], "start")? + half {
            continue;
        }
        let mut k = div(t - head.start()?, 2.0 * half)?;
        k = k * k * (3.0 - 2.0 * k);
        let m = xf.get_or_insert_with(HashMap::new);
        let cur = here.iter().find(|x| x.0 == *g).unwrap().1.vid;
        m.insert(cur, Xf { k, new: true });
        for &a in before {
            if !here.iter().any(|x| x.0 == a) {
                let mut v = lead(a, idxs, clips, &mut ids)?.0;
                v.fade_out = Some(0.0);
                v.vid = ids.take();
                here.push((a, v));
            }
            let vid = here.iter().find(|x| x.0 == a).unwrap().1.vid;
            m.insert(vid, Xf { k, new: false });
        }
    }
    let mut out: Vec<View> = here.into_iter().map(|x| x.1).collect();
    sort_views(&mut out)?;
    Ok((out, xf))
}

// ------------------------------------------------------------------ one clip drawn
#[derive(Clone, Debug)]
pub enum Env {
    All(f64),
    Each(Vec<f64>),
}

fn curve(name: &Value, k: f64) -> R<f64> {
    let n = match name {
        Value::Array(_) | Value::Object(_) => return err("unhashable type"),
        Value::String(s) => s.as_str(),
        _ => "flat",
    };
    Ok(match n {
        "up" => k,
        "down" => 1.0 - k,
        "swell" => py::psin(std::f64::consts::PI * k)?,
        "dip" => 1.0 - py::psin(std::f64::consts::PI * k)?,
        _ => 1.0,
    })
}

/// How strongly a clip shows at local_t: level x intensity curve x fade in / out
fn envelope(v: &View, local_t: f64) -> R<f64> {
    let d = v.dur()?;
    let dur = if d != 0.0 { d } else { 1.0 };
    let mut env = py::max(0.0, py::min(1.0, float(v.get("level").unwrap_or(&Value::from(100)))? / 100.0));
    let cname = or(v.get("curve"), &NONE);
    let cname = if truthy(cname) { cname.clone() } else { Value::from("flat") };
    env *= curve(&cname, py::max(0.0, py::min(1.0, div(local_t, dur)?)))?;
    let (fi, fo) = (v.fade("fadeIn")?, v.fade("fadeOut")?);
    if fi > 0.0 {
        env = py::min(env, env * local_t / fi);
    }
    if fo > 0.0 {
        env = py::min(env, env * (dur - local_t) / fo);
    }
    Ok(py::max(0.0, py::min(1.0, env)))
}

#[derive(Clone, Copy, PartialEq)]
enum Space {
    Local,
    Global,
}

fn light_centres(area: &Area, space: Space) -> &(Vec<f64>, Vec<Pt>) {
    let cell = if space == Space::Local { &area.light_local } else { &area.light_global };
    cell.get_or_init(|| {
        let k = area.k as usize;
        let xy = if space == Space::Local { &area.local } else { &area.global };
        let n = area.n / k;
        let u = if n == 1 { vec![0.5] } else { (0..n).map(|i| i as f64 / (n - 1) as f64).collect() };
        let c = (0..n)
            .map(|i| {
                let s = &xy[i * k..i * k + k];
                (py::sum(s.iter().map(|p| p.0)) / k as f64, py::sum(s.iter().map(|p| p.1)) / k as f64)
            })
            .collect();
        (u, c)
    })
}

#[allow(clippy::too_many_arguments)]
fn run_fx(id: &str, params: &Map<String, Value>, v: &View, t: f64, area: &Area, space: Space, music: Option<&Music>, fx_t: Option<f64>) -> R<Vec<Color>> {
    let local = t - v.start()?;
    let xy = if space == Space::Local { &area.local } else { &area.global };
    let mut c = Ctx {
        t: fx_t.unwrap_or(local),
        dur: v.dur()?,
        n: area.n,
        u: &area.u,
        xy,
        seed: area.seed,
        p: params,
        fid: &area.id,
        at: t,
        music,
        ang: Cow::Borrowed(&area.ang),
        wh: area.wh,
        gap: if space == Space::Local { Some(area.gap) } else { None },
    };
    let f = fx::fx_of(id);
    let k = area.k;
    let light = params.get("group").and_then(|g| g.as_str()) == Some("light");
    if light && k > 1 && (area.n as i128) % k == 0 && id != "paint" {
        let (u, xy) = light_centres(area, space);
        c.n = area.n / k as usize;
        c.u = u;
        c.xy = xy;
        c.ang = Cow::Owned(area.ang.iter().step_by(k as usize).copied().collect());
        c.gap = c.gap.map(|g| if g != 0.0 { g * k as f64 } else { g });
        let cols = f(&c)?;
        return Ok(cols.into_iter().flat_map(|col| std::iter::repeat(col).take(k as usize)).collect());
    }
    f(&c)
}

fn see_through_any(v: &Value) -> bool {
    py::see_through(v) || v.as_array().is_some_and(|a| a.iter().any(py::see_through))
}

fn run_clip_inner(v: &View, t: f64, area: &Area, space: Space, music: Option<&Music>, fx_t: Option<f64>) -> R<(Vec<Color>, Env)> {
    let e = match v.get("effect") {
        Some(Value::Array(_)) | Some(Value::Object(_)) => return err("unhashable type"),
        Some(Value::String(s)) => fx::effect(s),
        _ => None,
    }
    .unwrap_or_else(|| fx::effect("solid").unwrap());
    let mut params = e.defaults.clone();
    let own_v = or(v.get("params"), &NONE);
    let empty = Map::new();
    let own = if truthy(own_v) {
        // shortcut: Python's dict.update would also take a list of key/value pairs; nothing makes those
        own_v.as_object().map_or_else(|| err("params must be a dict"), Ok)?
    } else {
        &empty
    };
    for (k, x) in own {
        params.insert(k.clone(), x.clone());
    }
    if own.contains_key("floor") && !own.contains_key("min") && params.contains_key("min") {
        let m = float(&own["floor"])? * 100.0;
        // (a value JSON can't hold, inf or nan, kept as text: float() reads it back the same)
        params.insert("min".into(), if m.is_finite() { Value::from(m) } else { Value::from(py::float_repr(m)) });
    }
    let env = envelope(v, t - v.start()?)?;
    if params.remove("bgmode").as_ref().and_then(|b| b.as_str()) == Some("clear") && params.contains_key("background") {
        params.insert("background".into(), Value::from("clear"));
    }
    if !params.values().any(see_through_any) {
        return Ok((run_fx(&e.id, &params, v, t, area, space, music, fx_t)?, Env::All(env)));
    }
    // Any colour can be partly see-through: run the effect over black, then over white; the difference is how
    // see-through each bulb is
    let swap = |base: f64| -> R<Map<String, Value>> {
        let one = |x: &Value| -> R<Value> { if py::see_through(x) { py::over(x, base) } else { Ok(x.clone()) } };
        let mut m = Map::new();
        for (k, x) in &params {
            m.insert(k.clone(), match x {
                Value::Array(a) => Value::Array(a.iter().map(one).collect::<R<_>>()?),
                _ => one(x)?,
            });
        }
        Ok(m)
    };
    let on_black = run_fx(&e.id, &swap(0.0)?, v, t, area, space, music, fx_t)?;
    let on_white = run_fx(&e.id, &swap(255.0)?, v, t, area, space, music, fx_t)?;
    let mut cols = Vec::with_capacity(on_black.len());
    let mut alpha = Vec::with_capacity(on_black.len());
    for (b, w) in on_black.iter().zip(&on_white) {
        let a = py::max(0.0, py::min(1.0, 1.0 - ((w[0] - b[0]) + (w[1] - b[1]) + (w[2] - b[2])) / 765.0));
        alpha.push(a * env);
        cols.push(if a > 1e-3 { [b[0] / a, b[1] / a, b[2] / a] } else { [0.0; 3] });
    }
    Ok((cols, Env::Each(alpha)))
}

fn broken_once(v: &View, e: &PyErr) {
    static SEEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let id = v.get("id").map(|x| x.to_string()).unwrap_or_default();
    if SEEN.get_or_init(Default::default).lock().map(|mut s| s.insert(id)).unwrap_or(false) {
        eprintln!("A clip ({}) can't be drawn: {}; it draws nothing", v.get("effect").map(|x| x.to_string()).unwrap_or_default(), e.0);
    }
}

/// One clip drawn. A clip that can't be drawn draws nothing (black, fully see-through): never the effect's own
/// settings, which are often white (a white must never reach the floodlight).
fn run_clip(v: &View, t: f64, area: &Area, space: Space, music: Option<&Music>, fx_t: Option<f64>) -> R<(Vec<Color>, Env)> {
    match run_clip_inner(v, t, area, space, music, fx_t) {
        Ok(x) => Ok(x),
        Err(e) => {
            if area.n < 1 {
                return Err(e);
            }
            broken_once(v, &e);
            Ok((vec![[0.0; 3]; area.n], Env::Each(vec![0.0; area.n])))
        }
    }
}

// ------------------------------------------------------------------ layers
#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Normal,
    Add,
    Lighten,
    Darken,
    Multiply,
    Subtract,
    Mask,
}

fn mode_of(v: Option<&Value>) -> Mode {
    match v.and_then(|x| x.as_str()) {
        Some("add") => Mode::Add,
        Some("lighten") => Mode::Lighten,
        Some("darken") => Mode::Darken,
        Some("multiply") => Mode::Multiply,
        Some("subtract") => Mode::Subtract,
        Some("mask") => Mode::Mask,
        _ => Mode::Normal,
    }
}

fn blend(base: Vec<Color>, top: &[Color], mode: Mode, a: &Env) -> Vec<Color> {
    if let Env::All(a) = a {
        let a = *a;
        if a <= 0.0 {
            return base;
        }
        if mode == Mode::Normal {
            if a >= 1.0 {
                return top[..base.len().min(top.len())].to_vec();
            }
            return base.iter().zip(top).map(|(b, t)| [b[0] + (t[0] - b[0]) * a, b[1] + (t[1] - b[1]) * a, b[2] + (t[2] - b[2]) * a]).collect();
        }
    }
    let mut out = Vec::with_capacity(base.len().min(top.len()));
    for (idx, (b, t)) in base.iter().zip(top).enumerate() {
        let ai = match a {
            Env::All(x) => *x,
            Env::Each(v) => v[idx],
        };
        if ai <= 0.0 {
            out.push(*b);
            continue;
        }
        let r = match mode {
            Mode::Add => [b[0] + t[0], b[1] + t[1], b[2] + t[2]],
            Mode::Lighten => [py::max(b[0], t[0]), py::max(b[1], t[1]), py::max(b[2], t[2])],
            Mode::Darken => [py::min(b[0], t[0]), py::min(b[1], t[1]), py::min(b[2], t[2])],
            Mode::Multiply => [b[0] * t[0] / 255.0, b[1] * t[1] / 255.0, b[2] * t[2] / 255.0],
            Mode::Subtract => [py::max(0.0, b[0] - t[0]), py::max(0.0, b[1] - t[1]), py::max(0.0, b[2] - t[2])],
            Mode::Mask => {
                let k = py::max_of(t) / 255.0;
                [b[0] * k, b[1] * k, b[2] * k]
            }
            Mode::Normal => *t,
        };
        out.push(if ai >= 1.0 { r } else { mix(*b, r, ai) });
    }
    out
}

struct Layer {
    cols: Vec<Color>,
    mode: Mode,
    env: Env,
    xf: Option<Xf>,
}

fn crossfaded(px: Vec<Color>, stack: &[Layer]) -> Vec<Color> {
    let mut ks: Vec<f64> = vec![];
    for l in stack {
        if let Some(x) = l.xf {
            if !ks.contains(&x.k) {
                ks.push(x.k);
            }
        }
    }
    if ks.len() > 1 {
        let mut px = px;
        for l in stack {
            let env = match l.xf {
                Some(x) => {
                    let f = if x.new { x.k } else { 1.0 - x.k };
                    match &l.env {
                        Env::Each(v) => Env::Each(v.iter().map(|e| e * f).collect()),
                        Env::All(e) => Env::All(e * f),
                    }
                }
                None => l.env.clone(),
            };
            px = blend(px, &l.cols, l.mode, &env);
        }
        return px;
    }
    let k = ks[0];
    let (mut old, mut new) = (px.clone(), px);
    for l in stack {
        if l.xf.is_none_or(|x| !x.new) {
            old = blend(old, &l.cols, l.mode, &l.env);
        }
        if l.xf.is_none_or(|x| x.new) {
            new = blend(new, &l.cols, l.mode, &l.env);
        }
    }
    old.iter().zip(&new).map(|(o, n)| mix(*o, *n, k)).collect()
}

// ------------------------------------------------------------------ automation
const KINDS: [&str; 4] = ["master", "hue", "sat", "speed"];

fn auto_route(c: &Value) -> R<Option<(String, String)>> {
    let tgt = match c.get("track").and_then(|t| t.as_str()).and_then(|t| t.strip_prefix("auto:")) {
        Some(t) if !t.is_empty() => t,
        _ => return Ok(None),
    };
    if KINDS.contains(&tgt) {
        return Ok(Some(("all".into(), tgt.into())));
    }
    let kind = or(c.get("kind"), &NONE);
    let kind = match kind {
        Value::Array(_) | Value::Object(_) => return err("unhashable type"),
        Value::String(s) if KINDS.contains(&s.as_str()) => s.clone(),
        _ => "master".into(),
    };
    Ok(Some((tgt.into(), kind)))
}

/// A clip's automation points with a "t" and a "v", in time order
fn sorted_points(c: &Value) -> R<Vec<&Value>> {
    let pts = or(c.get("points"), &NONE);
    let mut out: Vec<&Value> = vec![];
    if truthy(pts) {
        let check = |p: &Value| -> R<bool> {
            match p {
                Value::Object(o) => Ok(o.contains_key("t") && o.contains_key("v")),
                Value::Array(a) => {
                    let has = |s: &str| a.iter().any(|x| x.as_str() == Some(s));
                    if has("t") && has("v") {
                        err("list indices must be integers")
                    } else {
                        Ok(false)
                    }
                }
                Value::String(s) => {
                    if s.contains('t') && s.contains('v') {
                        err("string indices must be integers")
                    } else {
                        Ok(false)
                    }
                }
                _ => err("argument of type is not iterable"),
            }
        };
        match pts {
            Value::Array(a) => {
                for p in a {
                    if check(p)? {
                        out.push(p);
                    }
                }
            }
            Value::String(_) => {} // single letters never have both
            Value::Object(o) => {
                for k in o.keys() {
                    if k.contains('t') && k.contains('v') {
                        return err("string indices must be integers");
                    }
                }
            }
            _ => return err("object is not iterable"),
        }
    }
    if out.len() >= 2 {
        let all_num = out.iter().all(|p| matches!(p["t"], Value::Number(_) | Value::Bool(_)));
        let all_str = out.iter().all(|p| p["t"].is_string());
        if all_num {
            out.sort_by(|a, b| py::order(num(&a["t"]).unwrap(), num(&b["t"]).unwrap()));
        } else if all_str {
            out.sort_by(|a, b| a["t"].as_str().cmp(&b["t"].as_str()));
        } else {
            return err("'<' not supported between these types");
        }
    }
    Ok(out)
}

fn auto_shape(x: f64, k: &Value) -> R<f64> {
    if !truthy(k) {
        return Ok(x);
    }
    py::ppow(x, py::ppow(2.0, 3.0 * py::max(-1.0, py::min(1.0, float(k)?)))?)
}

fn auto_value(points: &[&Value], x: f64) -> R<Option<f64>> {
    if points.is_empty() {
        return Ok(None);
    }
    if x <= num(&points[0]["t"])? {
        return Ok(Some(float(&points[0]["v"])?));
    }
    for w in points.windows(2) {
        let (a, b) = (w[0], w[1]);
        if x <= num(&b["t"])? {
            let span = num(&b["t"])? - num(&a["t"])?;
            let f = if span > 0.0 { (x - num(&a["t"])?) / span } else { 1.0 };
            let av = float(&a["v"])?;
            let bv = float(&b["v"])?;
            return Ok(Some(av + (bv - float(&a["v"])?) * auto_shape(f, or(a.get("k"), &NONE))?));
        }
    }
    Ok(Some(float(&points[points.len() - 1]["v"])?))
}

fn auto_at(idxs: &[usize], clips: &[Value], t: f64, neutral: f64) -> R<f64> {
    let on = active(idxs, clips, t)?;
    let clip = match on.last() {
        None => return Ok(neutral),
        Some(c) => c,
    };
    let d = clip.dur()?;
    let v = auto_value(&sorted_points(clip.c)?, div(t - clip.start()?, if d != 0.0 { d } else { 1.0 })?)?;
    Ok(v.map_or(neutral, |v| py::max(0.0, py::min(1.0, v))))
}

fn speed_factor(v: f64) -> f64 {
    let v = py::max(0.0, py::min(1.0, v));
    if v <= 0.5 {
        2.0 * v
    } else {
        1.0 + 8.0 * (v - 0.5)
    }
}

/// The effect clock under Speed automation: W(t) = the integral of the speed multiplier, in 0.01 s steps
pub struct Warp {
    table: Vec<f64>,
    n: i128,
}

const STEP: f64 = 0.01;

impl Warp {
    fn at(&self, t: f64) -> R<f64> {
        if t <= 0.0 {
            return Ok(t);
        }
        let x = t / STEP;
        let i = py::trunc(x)?;
        if i >= self.n {
            if self.n < 0 || self.table.is_empty() {
                return err("IndexError: list index out of range");
            }
            return Ok(self.table[self.n as usize] + (t - self.n as f64 * STEP));
        }
        let i = i as usize;
        Ok(self.table[i] + (self.table[i + 1] - self.table[i]) * (x - i as f64))
    }
}

fn build_warp(lanes: &[&Vec<usize>], clips: &[Value], duration: f64) -> R<Warp> {
    let mut end: Option<f64> = None;
    for l in lanes {
        for &g in l.iter() {
            let e = num_at(&clips[g], "start")? + num_at(&clips[g], "dur")?;
            end = Some(match end {
                None => e,
                Some(m) => py::max(m, e),
            });
        }
    }
    let n = py::trunc(py::max(duration, end.unwrap_or(f64::NEG_INFINITY)) / STEP)? + 2;
    if n + 2 < 0 {
        return err("ValueError: negative count");
    }
    let mut table = vec![0.0f64; py::size(n + 1)?];
    let mut tops: Vec<Vec<(f64, f64, f64, Vec<&Value>)>> = vec![];
    for l in lanes {
        let mut v: Vec<View> = l.iter().map(|&g| View::of(g, &clips[g])).collect();
        sort_views(&mut v)?;
        let mut lane = vec![];
        for x in v.iter().rev() {
            let s0 = x.start()?;
            let d = x.dur()?;
            lane.push((s0, s0 + d, if d != 0.0 { d } else { 1.0 }, sorted_points(x.c)?));
        }
        tops.push(lane);
    }
    let mut busy = vec![false; py::size(n + 2)?];
    for lane in &tops {
        for &(s0, e0, _, _) in lane {
            let lo = (py::trunc(s0 / STEP)? - 1).max(1);
            let hi = n.min(py::trunc(e0 / STEP)? + 2);
            let mut i = lo;
            while i <= hi {
                busy[i as usize] = true;
                i += 1;
            }
        }
    }
    let mut acc = 0.0;
    let mut i: i128 = 1;
    while i <= n {
        let iu = i as usize;
        if !busy[iu] {
            acc += STEP;
            table[iu] = acc;
            i += 1;
            continue;
        }
        let mut f = 1.0;
        let t = (i as f64 - 0.5) * STEP;
        for lane in &tops {
            for (s0, e0, d0, pts) in lane {
                if *s0 <= t && t < *e0 {
                    let x = auto_value(pts, (t - s0) / d0)?;
                    f *= speed_factor(match x {
                        None => 0.5,
                        Some(x) => py::max(0.0, py::min(1.0, x)),
                    });
                    break;
                }
            }
        }
        acc += STEP * f;
        table[iu] = acc;
        i += 1;
    }
    Ok(Warp { table, n })
}

/// speed_warp, kept between frames (as Python's cache is): the whole show's Speed lane times one track's
fn speed_warp(lanes: &[&Vec<usize>], clips: &[Value], duration: f64) -> R<Option<Arc<Warp>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<Warp>>>> = OnceLock::new();
    if lanes.is_empty() {
        return Ok(None);
    }
    // Python's key, value for value: (round(duration, 2), per lane per clip (start, dur, int(layer or 0),
    // ((t, v, k or 0) per sorted point))); a later show whose key is equal gets the table built first, as in Python
    let zero = Value::from(0);
    let mut k = key(&Value::from(py::round2(duration)))?;
    for l in lanes {
        for &g in l.iter() {
            let c = &clips[g];
            for f in ["start", "dur"] {
                k.push('\u{1}');
                k.push_str(&key(c.get(f).ok_or_else(|| PyErr(format!("KeyError: '{f}'")))?)?);
            }
            k.push('\u{1}');
            k.push_str(&int(or(c.get("layer"), &zero))?.to_string());
            for p in sorted_points(c)? {
                for v in [&p["t"], &p["v"], or(p.get("k"), &zero)] {
                    k.push('\u{3}');
                    k.push_str(&key(v)?);
                }
            }
            k.push('\u{4}');
        }
        k.push('\u{2}');
    }
    let cache = CACHE.get_or_init(Default::default);
    if let Some(w) = cache.lock().unwrap().get(&k) {
        return Ok(Some(w.clone()));
    }
    let w = Arc::new(build_warp(lanes, clips, duration)?);
    let mut c = cache.lock().unwrap();
    if c.len() > 48 {
        c.clear();
    }
    c.insert(k, w.clone());
    Ok(Some(w))
}

fn recolor(px: Vec<Color>, hue: f64, sat: f64) -> R<Vec<Color>> {
    let mut out = Vec::with_capacity(px.len());
    for [r, g, b] in px {
        let (h, s, v) = py::rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)?;
        let (r2, g2, b2) = py::hsv_to_rgb(py::fmod(h + hue, 1.0)?, s * sat, v)?;
        out.push([r2 * 255.0, g2 * 255.0, b2 * 255.0]);
    }
    Ok(out)
}

fn to_byte(x: f64) -> R<u8> {
    if x.is_nan() {
        return err("cannot convert float NaN to integer");
    }
    if x.is_infinite() {
        return err("cannot convert float infinity to integer");
    }
    Ok(x.trunc().clamp(0.0, 255.0) as u8)
}

fn to_bytes(px: &[Color], k: f64) -> R<Vec<[u8; 3]>> {
    px.iter().map(|c| Ok([to_byte(c[0] * k)?, to_byte(c[1] * k)?, to_byte(c[2] * k)?])).collect()
}

// ------------------------------------------------------------------ the frame
/// {light id: [(r, g, b), ...]} in the order the lights come, and which lights show a steady solid white right now
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Frame {
    pub ids: Vec<String>,
    pub px: HashMap<String, Vec<[u8; 3]>>,
    pub white: HashSet<String>,
}

impl Frame {
    fn put(&mut self, id: &str, v: Vec<[u8; 3]>) {
        if self.px.insert(id.to_string(), v).is_none() {
            self.ids.push(id.to_string());
        }
    }
}

/// Each light's colours before they are made whole numbers, and the brightness they're multiplied by (for checking)
pub type Raw = Vec<(String, Vec<Color>, f64)>;

/// A show's clips, sorted into tracks (done once per frame, as Python does)
struct Tracks {
    clips: Vec<Value>,
    by_track: HashMap<String, Vec<usize>>,
    autos: HashMap<(String, String), Vec<usize>>,
}

fn tracks(show: &Value) -> R<Tracks> {
    let raw = or(show.get("clips"), &NONE);
    let clips: Vec<Value> = if truthy(raw) {
        raw.as_array().map_or_else(|| err("clips must be a list"), Ok)?.clone()
    } else {
        vec![]
    };
    let mut by_track: HashMap<String, Vec<usize>> = HashMap::new();
    let mut autos: HashMap<(String, String), Vec<usize>> = HashMap::new();
    for (g, c) in clips.iter().enumerate() {
        if !c.is_object() {
            return err("a clip must be a dict");
        }
        match auto_route(c)? {
            Some(route) => autos.entry(route).or_default().push(g),
            None => by_track.entry(key(c.get("track").unwrap_or(&NONE))?).or_default().push(g),
        }
    }
    Ok(Tracks { clips, by_track, autos })
}

static EMPTY: Vec<usize> = Vec::new();

impl Tracks {
    fn on(&self, tr: &str) -> &Vec<usize> {
        self.by_track.get(tr).unwrap_or(&EMPTY)
    }
}

fn steady_white(show: &Value, geom: &Geometry, tk: &Tracks, fid: &str, px: &[[u8; 3]], t: f64) -> R<bool> {
    if px.is_empty() || px.iter().any(|p| *p != px[0]) {
        return Ok(false);
    }
    let [r, g, b] = px[0].map(|x| x as f64);
    let high = py::max_of(&[r, g, b]);
    if high == 0.0 || (high - py::min_of(&[r, g, b])) / high > STEADY_WHITE {
        return Ok(false);
    }
    let mut top: Option<View> = None;
    let mut mixing = false;
    let mut trs: Vec<&str> = vec!["all"];
    for gr in &geom.groups {
        if gr.spans.iter().any(|s| s.0 == fid) {
            trs.push(&gr.id);
        }
    }
    trs.push(fid);
    for tr in trs {
        let (on, xf) = track_clips(tk.on(tr), &tk.clips, t)?;
        for cl in on {
            if truthy(cl.get("effect").unwrap_or(&NONE)) {
                mixing = xf.as_ref().is_some_and(|m| m.contains_key(&cl.vid));
                top = Some(cl);
            }
        }
    }
    let top = match top {
        Some(x) => x,
        None => return Ok(false),
    };
    if mixing || top.get("effect").and_then(|e| e.as_str()) != Some("solid") {
        return Ok(false);
    }
    let cv = or(top.get("curve"), &NONE);
    if truthy(cv) && cv.as_str() != Some("flat") {
        return Ok(false);
    }
    let (local, dur) = (t - top.start()?, top.dur()?);
    if local < top.fade("fadeIn")? || local > dur - top.fade("fadeOut")? {
        return Ok(false);
    }
    let params = or(top.get("params"), &NONE);
    let colour_v = if truthy(params) {
        let d = params.as_object().map_or_else(|| err("params must be a dict"), Ok)?;
        or(d.get("color"), &NONE)
    } else {
        &NONE
    };
    let colour_s = if truthy(colour_v) { pystr(colour_v) } else { "#ff0000".into() };
    let colour: Vec<char> = colour_s.trim_start_matches('#').chars().collect();
    let full = if colour.len() >= 6 {
        let part = |i: usize| py::int16(&colour[i..i + 2].iter().collect::<String>());
        let (a, b, c) = (part(0)?, part(2)?, part(4)?);
        a.max(b).max(c) as f64
    } else {
        0.0
    };
    let bri = or(show.get("brightness"), &NONE);
    let bri = if truthy(bri) { num(bri)? } else { 100.0 };
    let want = full * float(top.get("level").unwrap_or(&Value::from(100)))? / 100.0 * bri / 100.0;
    Ok((high - want).abs() <= 3.0)
}

/// render(): {light id: [(r, g, b), ...]} at time t (seconds). raw: also each light's colours before rounding.
pub fn render(show: &Value, geom: &Geometry, t: f64, music: Option<&Music>, mut raw: Option<&mut Raw>) -> R<Frame> {
    let tk = tracks(show)?;
    let clips = &tk.clips;
    let bri = or(show.get("brightness"), &NONE);
    let master = if truthy(bri) { num(bri)? } else { 100.0 } / 100.0;
    let mut layers: HashMap<&str, Vec<Layer>> = geom.fids.iter().map(|f| (f.as_str(), vec![])).collect();
    let dv = or(show.get("duration"), &NONE);
    let dur_s = if truthy(dv) { float(dv)? } else { 60.0 };
    let mut warps: HashMap<String, Option<(Arc<Warp>, f64)>> = HashMap::new();
    let mut fxt = |v: &View| -> R<Option<f64>> {
        let tr = key(v.get("track").unwrap_or(&NONE))?;
        if !warps.contains_key(&tr) {
            let trv = v.get("track").unwrap_or(&NONE);
            let scope = if tr == "all" {
                "all".to_string()
            } else {
                format!("{}{}", if geom.groups.iter().any(|g| trv.as_str() == Some(&g.id)) { "group:" } else { "light:" }, pystr(trv))
            };
            let mut lanes: Vec<&Vec<usize>> = vec![];
            if let Some(l) = tk.autos.get(&("all".into(), "speed".into())) {
                lanes.push(l);
            }
            if scope != "all" {
                if let Some(l) = tk.autos.get(&(scope, "speed".into())) {
                    lanes.push(l);
                }
            }
            let w = speed_warp(&lanes, clips, dur_s)?;
            let entry = match w {
                Some(w) => {
                    let wt = w.at(t)?;
                    Some((w, wt))
                }
                None => None,
            };
            warps.insert(tr.clone(), entry);
        }
        match &warps[&tr] {
            Some((w, wt)) => Ok(Some(wt - w.at(v.start()?)?)),
            None => Ok(None),
        }
    };
    let xf_of = |xf: &Option<XfMap>, v: &View| xf.as_ref().and_then(|m| m.get(&v.vid).copied());
    let slice_env = |env: &Env, off: usize, n: usize| match env {
        Env::Each(a) => Env::Each(a[off..off + n].to_vec()),
        Env::All(x) => Env::All(*x),
    };

    let (on, xf) = track_clips(tk.on("all"), clips, t)?;
    for clip in &on {
        let mode = mode_of(clip.get("blend"));
        let paint = clip.get("effect").and_then(|e| e.as_str()) == Some("paint");
        if paint || geom.whole.is_none() {
            for fid in &geom.fids {
                let f_t = fxt(clip)?;
                let (cols, env) = run_clip(clip, t, &geom.info[fid], Space::Global, music, f_t)?;
                layers.get_mut(fid.as_str()).unwrap().push(Layer { cols, mode, env, xf: xf_of(&xf, clip) });
            }
            continue;
        }
        let whole = geom.whole.as_ref().unwrap();
        let f_t = fxt(clip)?;
        let (cols, env) = run_clip(clip, t, whole, Space::Local, music, f_t)?;
        for (fid, off, n) in &whole.spans {
            layers.get_mut(fid.as_str()).unwrap().push(Layer {
                cols: cols[*off..off + n].to_vec(),
                mode,
                env: slice_env(&env, *off, *n),
                xf: xf_of(&xf, clip),
            });
        }
    }
    for g in &geom.groups {
        let (on, xf) = track_clips(tk.on(&g.id), clips, t)?;
        for clip in &on {
            let mode = mode_of(clip.get("blend"));
            if clip.get("effect").and_then(|e| e.as_str()) == Some("paint") {
                for (fid, _, _) in &g.spans {
                    let f_t = fxt(clip)?;
                    let (cols, env) = run_clip(clip, t, &geom.info[fid], Space::Local, music, f_t)?;
                    layers.get_mut(fid.as_str()).unwrap().push(Layer { cols, mode, env, xf: xf_of(&xf, clip) });
                }
                continue;
            }
            let f_t = fxt(clip)?;
            let (cols, env) = run_clip(clip, t, g, Space::Local, music, f_t)?;
            for (fid, off, n) in &g.spans {
                layers.get_mut(fid.as_str()).unwrap().push(Layer {
                    cols: cols[*off..off + n].to_vec(),
                    mode,
                    env: slice_env(&env, *off, *n),
                    xf: xf_of(&xf, clip),
                });
            }
        }
    }
    for fid in &geom.fids {
        let (on, xf) = track_clips(tk.on(fid), clips, t)?;
        for clip in &on {
            let f_t = fxt(clip)?;
            let (cols, env) = run_clip(clip, t, &geom.info[fid], Space::Local, music, f_t)?;
            layers.get_mut(fid.as_str()).unwrap().push(Layer { cols, mode: mode_of(clip.get("blend")), env, xf: xf_of(&xf, clip) });
        }
    }
    for part in &geom.parts {
        let (on, xf) = track_clips(tk.on(&part.id), clips, t)?;
        for clip in &on {
            if clip.get("effect").and_then(|e| e.as_str()) == Some("paint") {
                continue;
            }
            let f_t = fxt(clip)?;
            let (cols, env) = run_clip(clip, t, part, Space::Local, music, f_t)?;
            let n = geom.info[&part.fid].n;
            let mut full: Vec<Color> = vec![[0.0; 3]; n];
            let mut cover = vec![0.0; n];
            for (j, &i) in part.idx.iter().enumerate() {
                full[i] = cols[j];
                cover[i] = match &env {
                    Env::Each(a) => a[j],
                    Env::All(x) => *x,
                };
            }
            layers.get_mut(part.fid.as_str()).unwrap().push(Layer { cols: full, mode: mode_of(clip.get("blend")), env: Env::Each(cover), xf: xf_of(&xf, clip) });
        }
    }

    // automation that scales or recolours the finished picture: the whole show's, then each group's and light's
    let mut look: HashMap<&str, [f64; 3]> = geom.fids.iter().map(|f| (f.as_str(), [1.0, 0.0, 1.0])).collect();
    if !tk.autos.is_empty() {
        let apply = |look: &mut HashMap<&str, [f64; 3]>, scope: &str, fids: Vec<&str>| -> R<()> {
            let get = |k: &str| tk.autos.get(&(scope.to_string(), k.to_string()));
            let (b, h, sa) = (get("master"), get("hue"), get("sat"));
            if b.is_none() && h.is_none() && sa.is_none() {
                return Ok(());
            }
            let bv = match b {
                Some(l) => auto_at(l, clips, t, 1.0)?,
                None => 1.0,
            };
            let hv = match h {
                Some(l) => auto_at(l, clips, t, 0.0)?,
                None => 0.0,
            };
            let sv = match sa {
                Some(l) => auto_at(l, clips, t, 1.0)?,
                None => 1.0,
            };
            for fid in fids {
                let lk = look.get_mut(fid).unwrap();
                lk[0] *= bv;
                lk[1] += hv;
                lk[2] *= sv;
            }
            Ok(())
        };
        let all: Vec<&str> = geom.order.iter().map(|s| s.as_str()).collect();
        apply(&mut look, "all", all)?;
        for g in &geom.groups {
            apply(&mut look, &format!("group:{}", g.id), g.spans.iter().map(|s| s.0.as_str()).collect())?;
        }
        for fid in &geom.fids {
            apply(&mut look, &format!("light:{fid}"), vec![fid.as_str()])?;
        }
    }

    let mut out = Frame::default();
    let ground = truthy(show.get("showGround").unwrap_or(&NONE));
    for fid in &geom.fids {
        let n = geom.info[fid].n;
        let mut px: Vec<Color> = vec![[0.0; 3]; n];
        let stack = &layers[fid.as_str()];
        if stack.iter().any(|l| l.xf.is_some()) {
            px = crossfaded(px, stack);
        } else {
            for l in stack {
                px = blend(px, &l.cols, l.mode, &l.env);
            }
        }
        let [bri, hue, sat] = look[fid.as_str()];
        let hm = py::fmod(hue, 1.0)?;
        if hm > 1e-4 || sat < 0.999 {
            px = recolor(px, hm, sat)?;
        }
        let mut bytes = to_bytes(&px, master * bri)?;
        if let Some(r) = raw.as_deref_mut() {
            r.push((fid.clone(), px, master * bri));
        }
        if !ground {
            for &i in &geom.info[fid].dark {
                bytes[i] = [0, 0, 0];
            }
        }
        out.put(fid, bytes);
    }
    let mut white = HashSet::new();
    for fid in &geom.fids {
        if steady_white(show, geom, &tk, fid, &out.px[fid], t)? {
            white.insert(fid.clone());
        }
    }
    out.white = white;
    Ok(out)
}

// ------------------------------------------------------------------ Repeat: the end blends into the start
pub fn loop_fade(show: &Value) -> f64 {
    let v = match show.get("loopFade") {
        None | Some(Value::Null) => {
            if truthy(show.get("audio").unwrap_or(&NONE)) {
                0.0
            } else {
                1.0
            }
        }
        Some(v) => match float(v) {
            Ok(x) => x,
            Err(_) => return 0.0,
        },
    };
    py::max(0.0, py::min(LOOP_FADE_MAX, v))
}

/// 0 (as drawn) .. 1 (all the opening look): how far t is into the blend before `span` (start, end) repeats
pub fn fade_weight(show: &Value, t: f64, span: Option<(f64, f64)>) -> R<f64> {
    let (a, b) = match span {
        None => return Ok(0.0),
        Some(s) => s,
    };
    let f = py::min(loop_fade(show), (b - a) / 2.0);
    if f <= 0.0 || !(b - f <= t && t < b) {
        return Ok(0.0);
    }
    div(t - (b - f), f)
}

/// frame mixed with other: w = 0 is frame, 1 is other (a light missing from one counts as black there)
pub fn blend_frames(frame: &Frame, other: &Frame, w: f64) -> R<Frame> {
    let mut out = Frame { white: frame.white.intersection(&other.white).cloned().collect(), ..Default::default() };
    let mut ids: Vec<&String> = frame.ids.iter().collect();
    ids.extend(other.ids.iter().filter(|i| !frame.px.contains_key(*i)));
    for fid in ids {
        let a = frame.px.get(fid).map(|v| v.as_slice()).unwrap_or(&[]);
        let b = other.px.get(fid).map(|v| v.as_slice()).unwrap_or(&[]);
        let n = a.len().max(b.len());
        let mut px = Vec::with_capacity(n);
        for i in 0..n {
            let p = a.get(i).copied().unwrap_or([0; 3]).map(|x| x as f64);
            let q = b.get(i).copied().unwrap_or([0; 3]).map(|x| x as f64);
            let mut o = [0u8; 3];
            for c in 0..3 {
                o[c] = py::round(p[c] + (q[c] - p[c]) * w)?.clamp(0, 255) as u8;
            }
            px.push(o);
        }
        out.put(fid, px);
    }
    Ok(out)
}

/// render(), with the last loop_fade() seconds before `span` repeats blended into its opening frame.
/// opening: that frame, if already drawn.
pub fn render_looped(show: &Value, geom: &Geometry, t: f64, music: Option<&Music>, span: Option<(f64, f64)>, opening: Option<&Frame>) -> R<Frame> {
    let frame = render(show, geom, t, music, None)?;
    let w = fade_weight(show, t, span)?;
    if w <= 0.0 {
        return Ok(frame);
    }
    let drawn;
    let other = match opening {
        Some(o) => o,
        None => {
            drawn = render(show, geom, span.unwrap().0, music, None)?;
            &drawn
        }
    };
    blend_frames(&frame, other, w)
}

/// show.frame_hex: each light's colours as hex text, as the screens get them
pub fn frame_hex(f: &Frame) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    for id in &f.ids {
        let mut h = String::with_capacity(f.px[id].len() * 6);
        for p in &f.px[id] {
            for v in p {
                h.push_str(&format!("{:02x}", v));
            }
        }
        out.insert(id.clone(), Value::String(h));
    }
    out
}

/// show.effect_previews: a little loop of every effect at its defaults on one straight 20-bulb string, with a made-up
/// 120 BPM song so the music effects move too ({effect: {"n", "fps", "frames": [hex, ...]}}). Worked out once.
pub fn effect_previews() -> &'static Value {
    static ONCE: OnceLock<Value> = OnceLock::new();
    ONCE.get_or_init(|| {
        let (n, secs, fps) = (20usize, 4.0f64, 15usize);
        let beat = 0.5f64;
        let mfps = 50i64;
        let m = (secs * mfps as f64) as usize + 2;
        let phase = |i: usize| py::fmod(i as f64 / mfps as f64, beat).unwrap();
        let env: Vec<Value> = (0..m).map(|i| Value::from(py::round(100.0 * (0.55 + 0.45 * py::pexp(-phase(i) * 6.0))).unwrap() as i64)).collect();
        let bass: Vec<Value> = (0..m).map(|i| Value::from(py::round(100.0 * py::pexp(-phase(i) * 9.0)).unwrap() as i64)).collect();
        let beats: Vec<Value> = (0..(secs / beat) as usize + 2).map(|k| Value::from(k as f64 * beat)).collect();
        let downs: Vec<Value> = (0..(secs / beat / 4.0) as usize + 2).map(|k| Value::from(k as f64 * beat * 4.0)).collect();
        let song = serde_json::json!({"fps": mfps, "bpm": 120, "beats": beats, "downbeats": downs, "energy": env, "bass": bass});
        let music = Music::new(&song).ok();
        let local: Vec<Pt> = (0..n)
            .map(|i| {
                let x = i as f64 / (n - 1) as f64;
                (x, 0.5 + 0.35 * py::psin(x * std::f64::consts::PI * 2.0).unwrap())
            })
            .collect();
        let area = Area::bare("preview", 4242, local);
        let mut out = serde_json::Map::new();
        for e in fx::effects() {
            let clip = serde_json::json!({"effect": e.id, "start": 0, "dur": secs, "params": {}});
            let v = View::of(0, &clip);
            let mut frames: Vec<Value> = vec![];
            for f in 0..(secs * fps as f64) as usize {
                let got = run_clip(&v, f as f64 / fps as f64, &area, Space::Local, music.as_ref(), None).and_then(|(cols, env)| {
                    let mut h = String::new();
                    for (i, px) in cols.iter().take(n).enumerate() {
                        let k = match &env {
                            Env::All(k) => *k,
                            Env::Each(ks) => match ks.get(i) {
                                Some(k) => *k,
                                None => break, // (zip stops at the shorter)
                            },
                        };
                        for c in px {
                            let x = c * k;
                            if !x.is_finite() {
                                return err("cannot convert float to integer");
                            }
                            h.push_str(&format!("{:02x}", x.trunc().clamp(0.0, 255.0) as u8));
                        }
                    }
                    Ok(h)
                });
                match got {
                    Ok(h) => frames.push(Value::String(h)),
                    Err(_) => {
                        frames.clear();
                        break;
                    }
                }
            }
            out.insert(e.id.clone(), serde_json::json!({"n": n, "fps": fps, "frames": frames}));
        }
        Value::Object(out)
    })
}
