//! The 28 effects and what they're given (show.py's Ctx and effect functions), line for line.
use crate::geom::Pt;
use crate::py::{self, div, err, float, fmod, hex_str, hex_to_rgb, i2f, imod, int, num, ppow, truthy, Color, R};
use serde_json::{Map, Value};
use std::borrow::Cow;
use std::f64::consts::PI;
use std::sync::OnceLock;

// ------------------------------------------------------------------ the effect list (made from show.py: tools/effects_json)
pub struct Effect {
    pub id: String,
    pub defaults: Map<String, Value>,
}

pub fn effects() -> &'static Vec<Effect> {
    static E: OnceLock<Vec<Effect>> = OnceLock::new();
    E.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("effects.json")).expect("effects.json");
        v.as_array()
            .unwrap()
            .iter()
            .map(|e| Effect {
                id: e["id"].as_str().unwrap().to_string(),
                defaults: e["params"].as_array().unwrap().iter().map(|p| (p["key"].as_str().unwrap().to_string(), p["default"].clone())).collect(),
            })
            .collect()
    })
}

pub fn effect(id: &str) -> Option<&'static Effect> {
    effects().iter().find(|e| e.id == id)
}

pub fn effects_json() -> &'static str {
    include_str!("effects.json")
}

// ------------------------------------------------------------------ the song's beats and loudness
/// A list as the effects read it: items that aren't numbers raise only when read.
#[derive(Debug, Clone)]
pub enum Seq {
    Falsy,
    Items(Vec<Option<f64>>),
    /// truthy but has no length (a number): any use raises
    Bad,
}

fn seq(v: Option<&Value>) -> Seq {
    match v {
        None => Seq::Falsy,
        Some(v) if !truthy(v) => Seq::Falsy,
        Some(Value::Array(a)) => Seq::Items(a.iter().map(|x| num(x).ok()).collect()),
        // a text or a dict has a length, but reading an item from it by position raises
        Some(Value::String(s)) => Seq::Items(vec![None; s.chars().count()]),
        Some(Value::Object(o)) => Seq::Items(vec![None; o.len()]),
        Some(_) => Seq::Bad,
    }
}

#[derive(Debug, Clone)]
pub struct Music {
    truthy: bool,
    energy: Seq,
    bass: Seq,
    fps: Option<Value>,
    beats: Seq,
    downbeats: Seq,
    bpm: Value,
}

impl Music {
    pub fn new(v: &Value) -> R<Music> {
        let d = v.as_object().map_or_else(|| err("the music analysis must be a dict"), Ok)?;
        Ok(Music {
            truthy: !d.is_empty(),
            energy: seq(d.get("energy")),
            bass: seq(d.get("bass")),
            fps: d.get("fps").cloned(),
            beats: seq(d.get("beats")),
            downbeats: seq(d.get("downbeats")),
            bpm: d.get("bpm").cloned().unwrap_or(Value::Null),
        })
    }

    /// (self.music or {}).get("bpm") or 120, as a value (used in arithmetic only where an effect needs it)
    fn bpm(&self) -> Value {
        if self.truthy && truthy(&self.bpm) {
            self.bpm.clone()
        } else {
            Value::from(120)
        }
    }
}

// ------------------------------------------------------------------ Ctx
pub struct Ctx<'a> {
    pub t: f64,
    pub dur: f64,
    pub n: usize,
    pub u: &'a [f64],
    pub xy: &'a [Pt],
    pub seed: i128,
    pub p: &'a Map<String, Value>,
    pub fid: &'a str,
    pub at: f64,
    pub music: Option<&'a Music>,
    pub ang: Cow<'a, [Option<f64>]>,
    pub wh: (f64, f64),
    /// None when positions are measured across the whole display ("global")
    pub gap: Option<f64>,
}

static NONE: Value = Value::Null;

impl<'a> Ctx<'a> {
    fn get(&self, key: &str) -> Option<&Value> {
        self.p.get(key)
    }

    /// c.p.get(key, default), used in arithmetic
    fn num(&self, key: &str, default: f64) -> R<f64> {
        match self.get(key) {
            Some(v) => num(v),
            None => Ok(default),
        }
    }

    /// float(c.p.get(key, default))
    fn float(&self, key: &str, default: f64) -> R<f64> {
        match self.get(key) {
            Some(v) => float(v),
            None => Ok(default),
        }
    }

    /// float(c.p.get(key, default) or fallback)
    fn float_or(&self, key: &str, default: f64, fallback: f64) -> R<f64> {
        match self.get(key) {
            Some(v) if truthy(v) => float(v),
            Some(_) => Ok(fallback),
            None => Ok(if default != 0.0 { default } else { fallback }),
        }
    }

    /// int(c.p.get(key, default))
    fn int(&self, key: &str, default: i128) -> R<i128> {
        match self.get(key) {
            Some(v) => int(v),
            None => Ok(default),
        }
    }

    fn is(&self, key: &str, default: &str, want: &str) -> bool {
        match self.get(key) {
            Some(v) => v.as_str() == Some(want),
            None => default == want,
        }
    }

    pub fn color(&self, key: &str, default: &str) -> R<Color> {
        match self.get(key) {
            Some(v) => hex_to_rgb(v),
            None => hex_str(default),
        }
    }

    pub fn colors(&self) -> R<Vec<Color>> {
        let v = self.get("colors").unwrap_or(&NONE);
        let mut cs = vec![];
        if truthy(v) {
            match v {
                Value::Array(a) => {
                    for c in a {
                        cs.push(hex_to_rgb(c)?);
                    }
                }
                Value::String(s) => {
                    for ch in s.chars() {
                        cs.push(hex_str(&ch.to_string())?);
                    }
                }
                Value::Object(o) => {
                    for k in o.keys() {
                        cs.push(hex_str(k)?);
                    }
                }
                _ => return err("object is not iterable"),
            }
        }
        if cs.is_empty() {
            cs.push([255.0; 3]);
        }
        Ok(cs)
    }

    fn real(&self) -> Option<(f64, f64, f64)> {
        match self.gap {
            Some(g) if g != 0.0 => Some((self.wh.0, self.wh.1, g)),
            _ => None,
        }
    }

    /// max(0.0, min(1.0, float(c.p.get(key, 0.5) or 0)))
    fn middle(&self, key: &str) -> R<f64> {
        Ok(py::max(0.0, py::min(1.0, self.float_or(key, 0.5, 0.0)?)))
    }

    fn round_(&self, x: f64, y: f64, m: f64, my: f64) -> R<f64> {
        match self.real() {
            None => {
                let a = (x - m) / py::max_of(&[m, 1.0 - m, 1e-6]);
                let b = (y - my) / py::max_of(&[my, 1.0 - my, 1e-6]);
                Ok(py::min(1.0, py::hypot2(a, b) / 1.4143))
            }
            Some((w, h, _)) => {
                let far0 = py::hypot2(py::max(m, 1.0 - m) * w, py::max(my, 1.0 - my) * h);
                let far = if far0 != 0.0 { far0 } else { 1e-6 };
                Ok(py::min(1.0, div(py::hypot2((x - m) * w, (y - my) * h), far)?))
            }
        }
    }

    fn direction(&self) -> &Value {
        self.get("direction").unwrap_or(&NONE)
    }

    fn dir_is(&self, d: &str) -> bool {
        match self.get("direction") {
            Some(v) => v.as_str() == Some(d),
            None => d == "forward",
        }
    }

    /// How many bulbs the 0..1 of coords() covers
    pub fn span(&self) -> R<f64> {
        let n1 = (self.n as i128 - 1).max(1) as f64;
        let real = self.real();
        let d = self.direction().as_str().unwrap_or(if self.get("direction").is_none() { "forward" } else { "" });
        let by_pos = ["left", "right", "up", "down", "line_out", "line_in", "center_out", "edges_in"];
        let (w, h, gap) = match real {
            Some(r) if by_pos.contains(&d) => r,
            _ => return Ok(n1),
        };
        let m = self.middle("middle")?;
        let my = self.middle("middle_y")?;
        let reach = if d == "left" || d == "right" {
            w
        } else if d == "up" || d == "down" {
            h
        } else if d == "line_out" || d == "line_in" {
            py::max(m, 1.0 - m) * w
        } else {
            py::hypot2(py::max(m, 1.0 - m) * w, py::max(my, 1.0 - my) * h)
        };
        Ok(py::max(1.0, reach / gap))
    }

    /// Each bulb's place 0..1 the way the effect's Direction runs
    pub fn coords(&self) -> R<Cow<'a, [f64]>> {
        let u = self.u;
        if self.dir_is("forward") {
            return Ok(Cow::Borrowed(u));
        }
        if self.dir_is("reverse") {
            return Ok(Cow::Owned(u.iter().map(|v| 1.0 - v).collect()));
        }
        let m = self.middle("middle")?;
        let den = py::max_of(&[m, 1.0 - m, 1e-6]);
        let d = self.direction().as_str().unwrap_or("");
        let xy = self.xy;
        let out: Vec<f64> = match d {
            "mid_out" => u.iter().map(|v| (v - m).abs() / den).collect(),
            "ends_in" => u.iter().map(|v| 1.0 - (v - m).abs() / den).collect(),
            "line_out" => xy.iter().map(|p| (p.0 - m).abs() / den).collect(),
            "line_in" => xy.iter().map(|p| 1.0 - (p.0 - m).abs() / den).collect(),
            "center_out" | "edges_in" => {
                let my = self.middle("middle_y")?;
                let mut rs = Vec::with_capacity(xy.len());
                for p in xy {
                    rs.push(self.round_(p.0, p.1, m, my)?);
                }
                if d == "edges_in" {
                    for r in rs.iter_mut() {
                        *r = 1.0 - *r;
                    }
                }
                rs
            }
            "spin" | "spin_rev" => {
                // (ang or [None] * len(xy)), zipped with xy: stops at the shorter list
                let mut rs = Vec::with_capacity(xy.len());
                if self.ang.is_empty() {
                    for p in xy {
                        rs.push(spin_at(None, p.0)?);
                    }
                } else {
                    for (a, p) in self.ang.iter().zip(xy) {
                        rs.push(spin_at(*a, p.0)?);
                    }
                }
                if d == "spin_rev" {
                    for r in rs.iter_mut() {
                        *r = 1.0 - *r;
                    }
                }
                rs
            }
            "left" => xy.iter().map(|p| p.0).collect(),
            "right" => xy.iter().map(|p| 1.0 - p.0).collect(),
            "up" => xy.iter().map(|p| 1.0 - p.1).collect(),
            "down" => xy.iter().map(|p| p.1).collect(),
            _ => return Ok(Cow::Borrowed(u)),
        };
        Ok(Cow::Owned(out))
    }

    // ---- song analysis
    fn env(&self, key: &str) -> R<Option<f64>> {
        let m = match self.music {
            Some(m) if m.truthy => m,
            _ => return Ok(None),
        };
        let arr = if key == "energy" { &m.energy } else { &m.bass };
        if matches!(arr, Seq::Falsy) {
            return Ok(None);
        }
        let fps = match &m.fps {
            None => 50.0,
            Some(v) => num(v)?,
        };
        let i = py::trunc(self.at * fps)?;
        match arr {
            Seq::Items(items) => {
                if 0 <= i && (i as usize) < items.len() {
                    match items[i as usize] {
                        Some(x) => Ok(Some(x / 100.0)),
                        None => err("unsupported operand type(s) for /"),
                    }
                } else {
                    Ok(Some(0.0))
                }
            }
            _ => err("object has no len()"),
        }
    }

    pub fn energy(&self) -> R<f64> {
        Ok(self.env("energy")?.unwrap_or(0.6))
    }

    pub fn bass(&self) -> R<f64> {
        Ok(self.env("bass")?.unwrap_or(0.0))
    }

    /// Beats (or bars, key "downbeats") passed so far, as a float
    pub fn beat_count(&self, key: &str) -> R<f64> {
        let at = self.at;
        let m = self.music.filter(|m| m.truthy);
        let beats = match m {
            None => &Seq::Falsy,
            Some(m) => {
                if key == "downbeats" {
                    &m.downbeats
                } else {
                    &m.beats
                }
            }
        };
        let b = match beats {
            Seq::Falsy => {
                let bpm = m.map_or(Value::from(120), |m| m.bpm());
                let per = div(60.0, num(&bpm)?)? * if key == "downbeats" { 4.0 } else { 1.0 };
                return div(at, per);
            }
            Seq::Bad => return err("object has no len()"),
            Seq::Items(b) => b,
        };
        let get = |i: usize| b[i].map_or_else(|| err("'<' not supported between float and str"), Ok);
        let (mut lo, mut hi) = (0usize, b.len());
        while lo < hi {
            let mid = (lo + hi) / 2;
            if at < get(mid)? {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        let i = lo;
        if i == 0 {
            let b0 = get(0)?;
            return if b0 > 0.0 { Ok(div(at, b0)? - 1.0) } else { Ok(0.0) };
        }
        let n = b.len();
        if i >= n {
            let last = if n > 1 { get(n - 1)? - get(n - 2)? } else { 0.5 };
            let l = if last != 0.0 { last } else { 0.5 };
            return Ok((i as f64 - 1.0) + div(at - get(n - 1)?, l)?);
        }
        let gapb = get(i)? - get(i - 1)?;
        Ok((i as f64 - 1.0) + div(at - get(i - 1)?, if gapb != 0.0 { gapb } else { 0.5 })?)
    }
}

pub fn spin_at(a: Option<f64>, x: f64) -> R<f64> {
    match a {
        None => Ok(x),
        Some(a) => fmod((a - PI) / (2.0 * PI), 1.0),
    }
}

#[inline]
pub fn mix(a: Color, b: Color, k: f64) -> Color {
    [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

#[inline]
pub fn scale(c: Color, k: f64) -> Color {
    [c[0] * k, c[1] * k, c[2] * k]
}

#[inline]
fn pick(cols: &[Color], k: i128) -> R<Color> {
    Ok(cols[imod(k, cols.len() as i128)? as usize])
}

/// min(1, c.t / c.dur if c.dur else 1)
fn progress(c: &Ctx) -> R<f64> {
    Ok(py::min(1.0, if c.dur != 0.0 { div(c.t, c.dur)? } else { 1.0 }))
}

// ------------------------------------------------------------------ the effects
pub type Fx = fn(&Ctx) -> R<Vec<Color>>;

pub fn fx_of(id: &str) -> Fx {
    match id {
        "solid" => solid,
        "fade" => fade,
        "pulse" => pulse,
        "twinkle" => twinkle,
        "sparkle" => sparkle,
        "chase" => chase,
        "candy" => candy,
        "alternate" => alternate,
        "jump" => jump,
        "rainbow" => rainbow,
        "wipe" => wipe,
        "sweep" => sweep,
        "strobe" => strobe,
        "flicker" => flicker,
        "snow" => snow,
        "paint" => paint,
        "comet" => comet,
        "bounce" => bounce,
        "bars" => bars,
        "fireworks" => fireworks,
        "spiral" => spiral,
        "palette" => palette,
        "music_pulse" => music_pulse,
        "music_bass" => music_bass,
        "music_vu" => music_vu,
        "music_chase" => music_chase,
        "music_sparkle" => music_sparkle,
        _ => off,
    }
}

fn solid(c: &Ctx) -> R<Vec<Color>> {
    Ok(vec![c.color("color", "#ffffff")?; c.n])
}

fn fade(c: &Ctx) -> R<Vec<Color>> {
    let a = c.color("from", "#ffffff")?;
    let b = c.color("to", "#ffffff")?;
    Ok(vec![mix(a, b, progress(c)?); c.n])
}

fn pulse(c: &Ctx) -> R<Vec<Color>> {
    let k = 0.5 - 0.5 * py::pcos(2.0 * PI * c.t * c.num("speed", 1.0)?)?;
    let low = c.num("low", 0.05)?;
    Ok(vec![scale(c.color("color", "#ffffff")?, low + (1.0 - low) * k); c.n])
}

fn twinkle(c: &Ctx) -> R<Vec<Color>> {
    let (col, bg) = (c.color("color", "#ffffff")?, c.color("background", "#ffffff")?);
    let (dens, sp) = (c.num("density", 0.4)?, c.num("speed", 1.5)?);
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let s = c.seed + i as i128;
        let ph = c.t * sp + py::rnd2(s, 7);
        let slot = py::floor(ph)?;
        if py::rnd2(s, slot) < dens {
            out.push(mix(bg, col, py::psin(PI * (ph - i2f(slot)))?));
        } else {
            out.push(bg);
        }
    }
    Ok(out)
}

fn sparkle(c: &Ctx) -> R<Vec<Color>> {
    let (bg, col) = (c.color("background", "#ffffff")?, c.color("color", "#ffffff")?);
    let dens = c.num("density", 0.08)?;
    let slot = py::floor(c.t * c.num("speed", 12.0)?)?;
    Ok((0..c.n).map(|i| if py::rnd3(c.seed + i as i128, slot, 3) < dens { col } else { bg }).collect())
}

fn chase(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let size = py::max(1.0, c.num("size", 3.0)?);
    let speed = c.num("speed", 8.0)?;
    let (span, shift, width) = (c.span()?, c.t * speed, div(1.0, size)?);
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let pos = div(cs[i] * span - shift, size)?;
        let k = py::floor(pos + 1e-6)?;
        let col = pick(&cols, k)?;
        let into_next = div(pos - i2f(k) + width - 1.0, width)?;
        out.push(if speed != 0.0 && into_next > 1e-4 { mix(col, pick(&cols, k + 1)?, py::min(1.0, into_next)) } else { col });
    }
    Ok(out)
}

fn candy(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let size = py::max(1.0, c.num("size", 4.0)?);
    let shift = c.t * c.num("speed", 4.0)?;
    let span = c.span()?;
    (0..c.n).map(|i| pick(&cols, py::floor(div(cs[i] * span - shift, size)? + 1e-6)?)).collect()
}

fn alternate(c: &Ctx) -> R<Vec<Color>> {
    let cols = c.colors()?;
    let step = py::floor(c.t * c.num("speed", 2.0)?)?;
    (0..c.n).map(|i| pick(&cols, i as i128 + step)).collect()
}

fn jump(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let size = c.int("size", 1)?.max(1);
    let step = py::floor(c.t * c.num("speed", 2.0)?)?;
    let span = c.span()?;
    let n = c.n as i128;
    if c.is("style", "move", "single") {
        let mut order: Vec<usize> = (0..c.n).collect();
        order.sort_by(|&a, &b| py::order(cs[a], cs[b]));
        let mut rank = vec![0i128; c.n];
        for (r, &i) in order.iter().enumerate() {
            rank[i] = r as i128;
        }
        let lit = imod(step, n)?;
        let bg = c.color("background", "#000000")?;
        let on = pick(&cols, py::idiv(step, n)?)?;
        return Ok(rank.iter().map(|&r| if lit <= r && r < lit + size { on } else { bg }).collect());
    }
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let p = py::floor(cs[i] * span + 0.5)?;
        out.push(pick(&cols, py::idiv(p - step, size)?)?);
    }
    Ok(out)
}

fn rainbow(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let (sp, spread) = (c.num("speed", 0.5)?, c.num("spread", 1.0)?);
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let (r, g, b) = py::hsv_to_rgb(fmod(cs[i] * spread - c.t * sp, 1.0)?, 1.0, 1.0)?;
        out.push([r * 255.0, g * 255.0, b * 255.0]);
    }
    Ok(out)
}

fn wipe(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let mut prog = progress(c)?;
    if c.get("mode").and_then(|v| v.as_str()) == Some("out") {
        prog = 1.0 - prog;
    }
    let soft = py::max(0.01, py::min(1.0, c.float_or("soft", 0.05, 0.05)?));
    let (col, bg) = (c.color("color", "#ffffff")?, c.color("background", "#ffffff")?);
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        out.push(mix(bg, col, py::max(0.0, py::min(1.0, div(prog * (1.0 + soft) - cs[i], soft)?))));
    }
    Ok(out)
}

fn sweep(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let mut w = c.num("width", 0.2)?;
    let ph = c.t * c.num("speed", 0.5)?;
    let motion = c.get("motion").and_then(|v| v.as_str()).unwrap_or(if c.get("motion").is_none() { "wrap" } else { "" });
    let back = motion == "bounce" || motion == "swing";
    let mut center = if back {
        let k = fmod(ph, 2.0)?;
        let mut u = if k <= 1.0 { k } else { 2.0 - k };
        if motion == "swing" {
            u = 0.5 - 0.5 * py::pcos(PI * u)?;
        }
        u
    } else {
        fmod(ph, 1.0)? * (1.0 + 2.0 * w) - w
    };
    let (col, bg) = (c.color("color", "#ffffff")?, c.color("background", "#ffffff")?);
    if c.get("ends").and_then(|v| v.as_str()) == Some("squeeze") {
        if !back {
            center = fmod(ph, 1.0)?;
        }
        let bulb = div(1.0, c.span()?)?;
        w = py::max(py::min_of(&[w, center, 1.0 - center]), bulb * 0.6);
    }
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        out.push(mix(bg, col, py::max(0.0, 1.0 - div((cs[i] - center).abs(), w)?)));
    }
    Ok(out)
}

fn strobe(c: &Ctx) -> R<Vec<Color>> {
    let on = fmod(c.t * c.num("rate", 8.0)?, 1.0)? < 0.3;
    Ok(vec![if on { c.color("color", "#ffffff")? } else { [0.0; 3] }; c.n])
}

fn flicker(c: &Ctx) -> R<Vec<Color>> {
    let col = c.color("color", "#ffffff")?;
    let amt = c.num("amount", 0.6)?;
    let slot = py::floor(c.t * 14.0)?;
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let i = i as i128;
        let k = py::rnd2(c.seed + i, slot) * 0.6 + py::rnd3(c.seed + i.div_euclid(3), slot, 9) * 0.4;
        out.push(scale(col, 1.0 - amt * k));
    }
    Ok(out)
}

fn snow(c: &Ctx) -> R<Vec<Color>> {
    let (col, bg) = (c.color("color", "#ffffff")?, c.color("background", "#ffffff")?);
    let flakes = c.int("density", 6)?;
    let mut at = vec![];
    if flakes > 0 {
        let sp = c.num("speed", 0.6)?; // (read only when there are flakes, as in Python)
        for k in 0..flakes {
            let x = py::rnd(&[k, 11]);
            let y = fmod(c.t * sp * (0.6 + py::rnd(&[k, 5]) * 0.8) + py::rnd(&[k, 3]), 1.2)? - 0.1;
            at.push((x, y));
        }
    }
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let (x, y) = c.xy[i];
        let mut best = 0.0;
        for &(fx, fy) in &at {
            let (dx, dy) = ((x - fx) * 1.5, y - fy);
            if dx > 0.1201 || dx < -0.1201 || dy > 0.1201 || dy < -0.1201 {
                continue;
            }
            let d = py::hypot2(dx, dy);
            if 1.0 - d / 0.12 > best {
                best = 1.0 - d / 0.12;
            }
        }
        out.push(mix(bg, col, best));
    }
    Ok(out)
}

fn paint(c: &Ctx) -> R<Vec<Color>> {
    let bg = c.color("background", "#000000")?;
    let pixels = c.get("pixels").unwrap_or(&NONE);
    let painted: &Value = if truthy(pixels) {
        match pixels {
            Value::Object(o) => o.get(c.fid).unwrap_or(&NONE),
            _ => return err("'pixels' has no attribute 'get'"),
        }
    } else {
        &NONE
    };
    let mut out = Vec::with_capacity(c.n);
    match painted {
        p if !truthy(p) => out.resize(c.n, bg),
        Value::Array(a) => {
            for i in 0..c.n {
                out.push(if i < a.len() && truthy(&a[i]) { hex_to_rgb(&a[i])? } else { bg });
            }
        }
        Value::String(s) => {
            let cs: Vec<char> = s.chars().collect();
            for i in 0..c.n {
                out.push(if i < cs.len() { hex_str(&cs[i].to_string())? } else { bg });
            }
        }
        _ => return err("painted bulbs must be a list"),
    }
    Ok(out)
}

fn comet(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let col = c.color("color", "#ffffff")?;
    let bg = c.color("background", "#ffffff")?;
    let tail = py::max(0.02, c.num("tail", 0.25)?);
    let tcol = c.color("tailcolor", "#ffffff")?;
    let tint = c.float_or("tailtint", 0.0, 0.0)?;
    let cnt = c.int("count", 1)?.max(1);
    let mode = c.get("bounce").and_then(|v| v.as_str()).unwrap_or(if c.get("bounce").is_none() { "wrap" } else { "" });
    let gap = py::max(0.0, py::min(0.95, c.float_or("gap", 0.0, 0.0)?));
    let sync = c.get("sync").and_then(|v| v.as_str()).unwrap_or(if c.get("sync").is_none() { "free" } else { "" });
    let trips = match sync {
        "bar" => c.beat_count("downbeats")?,
        "beat" => c.beat_count("beats")?,
        "half" => c.beat_count("beats")? / 2.0,
        _ => c.t * c.num("speed", 0.5)?,
    };
    let mut heads: Vec<(f64, f64)> = vec![];
    for j in 0..cnt {
        let ph = trips + i2f(j) / i2f(cnt);
        if mode == "bounce" {
            let k = fmod(ph, 2.0)?;
            heads.push((if k <= 1.0 { k } else { 2.0 - k }, if k <= 1.0 { 1.0 } else { -1.0 }));
            continue;
        }
        let f = fmod(ph, 1.0)? / (1.0 - gap);
        if f > 1.0 {
            continue;
        }
        let h = f * (1.0 + tail);
        if mode == "return" && imod(py::floor(ph)?, 2)? == 1 {
            heads.push((1.0 - h, -1.0));
        } else {
            heads.push((h, 1.0));
        }
    }
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let (x, mut best, mut bc) = (cs[i], 0.0, col);
        for &(h, d) in &heads {
            let behind = (h - x) * d;
            if 0.0 <= behind && behind <= tail {
                let k = ppow(1.0 - behind / tail, 2.0)?;
                if k > best {
                    best = k;
                    bc = if tint > 0.0 { mix(col, tcol, tint * behind / tail) } else { col };
                }
            }
        }
        out.push(mix(bg, bc, best));
    }
    Ok(out)
}

fn bounce(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let bg = c.color("background", "#ffffff")?;
    let cnt = c.int("count", 1)?.max(1);
    let size = py::max(0.02, c.float("size", 0.07)?);
    let top = c.float("height", 1.0)? * (1.0 - size);
    let decay = c.is("style", "decay", "decay");
    let trail = c.float("trail", 0.35)?;
    let flash = c.float("flash", 0.6)?;
    let sync = c.get("sync").and_then(|v| v.as_str()).unwrap_or(if c.get("sync").is_none() { "free" } else { "" });
    let bpm = || -> R<f64> { num(&c.music.map_or(Value::from(120), |m| m.bpm())) };
    let (now, per_sec) = match sync {
        "bar" => (c.beat_count("downbeats")?, bpm()? / 240.0),
        "beat" | "half" => {
            let dv = if sync == "half" { 2.0 } else { 1.0 };
            (c.beat_count("beats")? / dv, bpm()? / 60.0 / dv)
        }
        _ => {
            let ps = c.float("speed", 1.5)?;
            (c.t * ps, ps)
        }
    };
    let ball = |j: i128, dt: f64| -> R<(f64, f64)> {
        let ph = (now - dt * per_sec) + i2f(j) / i2f(cnt) * (if decay { 0.5 } else { 1.0 });
        let (k, f) = (py::floor(ph)?, fmod(ph, 1.0)?);
        let amp = if decay { ppow(0.72, i2f(imod(k, 6)?))? } else { 1.0 };
        let h = top * amp * 4.0 * f * (1.0 - f);
        Ok((h + size / 2.0, py::max(0.0, 1.0 - f * 6.0) * amp))
    };
    let mut samples = vec![0.0];
    if trail > 0.0 {
        for s in 1..9 {
            samples.push(trail * 0.035 * s as f64);
        }
    }
    let mut balls: Vec<Vec<(f64, f64)>> = Vec::with_capacity(py::size(cnt)?);
    for j in 0..cnt {
        let mut b = Vec::with_capacity(samples.len());
        for &dt in &samples {
            b.push(ball(j, dt)?);
        }
        balls.push(b);
    }
    let mut reach = Vec::with_capacity(balls.len());
    for tp in &balls {
        let ps: Vec<f64> = tp.iter().map(|p| p.0).collect();
        reach.push((
            py::min_of(&ps) - size - 1e-9,
            py::max_of(&ps) + size + 1e-9,
            if tp[0].1 * flash > 0.0 { size * 2.5 + 1e-9 } else { f64::NEG_INFINITY },
        ));
    }
    let ns = samples.len() as f64;
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let x = cs[i];
        let (mut r, mut g, mut b) = (0.0, 0.0, 0.0);
        let mut hit = 0.0;
        for (j, tp) in balls.iter().enumerate() {
            let (lo, hi, splash) = reach[j];
            if (x < lo || x > hi) && x >= splash {
                continue;
            }
            let col = cols[j % cols.len()];
            let mut best = 0.0;
            for (si, &(pos, _)) in tp.iter().enumerate() {
                let k = py::max(0.0, 1.0 - div((x - pos).abs(), size)?) * if si == 0 { 1.0 } else { (1.0 - si as f64 / ns) * trail };
                best = py::max(best, k);
            }
            let land = tp[0].1 * flash * py::max(0.0, 1.0 - div(x, size * 2.5)?);
            best = py::max(best, land);
            r = py::max(r, col[0] * best);
            g = py::max(g, col[1] * best);
            b = py::max(b, col[2] * best);
            hit = py::max(hit, best);
        }
        out.push(if hit > 0.0 { mix(bg, [r / hit, g / hit, b / hit], hit) } else { bg });
    }
    Ok(out)
}

fn bars(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let bg = c.color("background", "#ffffff")?;
    let w = py::max(0.01, c.num("width", 0.12)?);
    let g = py::max(0.0, c.num("gap", 0.08)?);
    let (period, shift) = (w + g, c.t * c.num("speed", 0.4)?);
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let pos = cs[i] - shift;
        let k = py::floor(div(pos, period)?)?;
        out.push(if pos - i2f(k) * period < w { pick(&cols, k)? } else { bg });
    }
    Ok(out)
}

fn fireworks(c: &Ctx) -> R<Vec<Color>> {
    let cols = c.colors()?;
    let bg = c.color("background", "#ffffff")?;
    let rate = c.num("rate", 1.5)?;
    let life = c.num("life", 1.2)?;
    let nc = cols.len() as i128;
    let mut bursts: Vec<(f64, f64, Color, f64)> = vec![];
    let (a, b) = (py::floor((c.t - life) * rate)?, py::floor(c.t * rate)? + 1);
    py::size(b - a)?; // (a billion bursts: see py::size)
    let mut slot = a;
    while slot < b {
        let t0 = div(i2f(slot) + py::rnd(&[c.seed, slot, 1]) * 0.8, rate)?;
        let age = c.t - t0;
        if 0.0 <= age && age < life {
            let col = cols[imod(py::trunc(py::rnd(&[c.seed, slot, 4]) * nc as f64)?, nc)? as usize];
            bursts.push((py::rnd(&[c.seed, slot, 2]), py::rnd(&[c.seed, slot, 3]) * 0.8 + 0.1, col, div(age, life)?));
        }
        slot += 1;
    }
    let mut shapes = vec![];
    if !bursts.is_empty() {
        let size = c.num("size", 0.35)?; // (read only when a burst is showing, as in Python)
        for &(bx, by, col, k) in &bursts {
            let radius = size * (0.15 + 0.85 * py::psqrt(k)?);
            shapes.push((bx, by, col, k, radius, 0.06 + 0.1 * k, ppow(1.0 - k, 1.5)?, radius + 0.08));
        }
    }
    let tick = py::trunc(c.t * 20.0)?;
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let (x, y) = c.xy[i];
        let mut px = bg;
        for &(bx, by, col, k, radius, width, fade, reach) in &shapes {
            let dx = x - bx;
            if dx > reach || dx < -reach {
                continue;
            }
            let d = py::hypot2(dx, (y - by) * 0.8);
            if d > reach {
                continue;
            }
            let ring = py::max(0.0, 1.0 - div((d - radius).abs(), width)?);
            let core = py::max(0.0, 1.0 - div(d, radius + 1e-6)?) * 0.35;
            let mut a = py::max(ring, core) * fade;
            if a <= 0.0 {
                continue;
            }
            if py::rnd3(c.seed + i as i128, tick, 5) < 0.25 * k {
                a *= 0.3;
            }
            px = mix(px, col, py::min(1.0, a));
        }
        out.push(px);
    }
    Ok(out)
}

fn spiral(c: &Ctx) -> R<Vec<Color>> {
    let cols = c.colors()?;
    let arms = c.int("arms", 2)?.max(1);
    let twist = c.num("twist", 1.5)?;
    let sp = c.num("speed", 0.4)?;
    let mx = c.middle("middle")?;
    let my = c.middle("middle_y")?;
    let nc = cols.len() as i128;
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let (x, y) = c.xy[i];
        let ang = py::patan2(y - my, x - mx) / (2.0 * PI);
        let r = py::hypot2(x - mx, y - my);
        let k = fmod(ang * i2f(arms) + r * twist - c.t * sp, 1.0)?;
        out.push(pick(&cols, py::trunc(k * nc as f64)?)?);
    }
    Ok(out)
}

fn palette(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let hold = py::max(0.05, c.num("hold", 2.0)?);
    let spread = c.num("spread", 0.0)?;
    let nc = cols.len() as f64;
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        let ph = div(c.t, hold)? - cs[i] * spread * nc;
        let k = py::floor(ph)?;
        out.push(mix(pick(&cols, k)?, pick(&cols, k + 1)?, ph - i2f(k)));
    }
    Ok(out)
}

/// _span: the Min and Max sliders of a music effect, as 0..1
fn min_max(c: &Ctx, lo: f64, hi: f64) -> R<(f64, f64)> {
    Ok((c.float("min", lo)? / 100.0, c.float("max", hi)? / 100.0))
}

fn music_pulse(c: &Ctx) -> R<Vec<Color>> {
    let cols = c.colors()?;
    let every = c.get("every").and_then(|v| v.as_str()).unwrap_or(if c.get("every").is_none() { "beat" } else { "" });
    let idx = if every == "never" { 0 } else { py::trunc(c.beat_count(if every == "bar" { "downbeats" } else { "beats" })?)? };
    let beat_ph = fmod(c.beat_count("beats")?, 1.0)?;
    let level = py::min(1.0, c.energy()? * c.num("gain", 1.2)?) * (0.65 + 0.35 * ppow(1.0 - beat_ph, 2.0)?);
    let (lo, hi) = min_max(c, 15.0, 100.0)?;
    Ok(vec![scale(pick(&cols, idx)?, lo + (hi - lo) * level); c.n])
}

fn music_bass(c: &Ctx) -> R<Vec<Color>> {
    let (lo, hi) = min_max(c, 0.0, 100.0)?;
    let k = lo + (hi - lo) * py::min(1.0, ppow(c.bass()? * c.num("gain", 1.5)?, 2.0)?);
    let bg = c.color("background", "#ffffff")?;
    Ok(vec![mix(bg, c.color("color", "#ffffff")?, k); c.n])
}

fn music_vu(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let (lo, hi) = min_max(c, 0.0, 100.0)?;
    let lvl = lo + (hi - lo) * py::min(1.0, c.energy()? * c.num("gain", 1.2)?);
    let (low, high, bg) = (c.color("low", "#ffffff")?, c.color("high", "#ffffff")?, c.color("background", "#ffffff")?);
    let center = c.get("from").and_then(|v| v.as_str()) == Some("center");
    Ok((0..c.n)
        .map(|i| {
            let x = cs[i];
            let pos = if center { (x - 0.5).abs() * 2.0 } else { x };
            if pos <= lvl {
                mix(low, high, pos)
            } else {
                bg
            }
        })
        .collect())
}

fn music_chase(c: &Ctx) -> R<Vec<Color>> {
    let cs = c.coords()?;
    let cols = c.colors()?;
    let size = c.int("size", 1)?.max(1);
    let step = py::floor(c.beat_count("beats")? * c.num("steps", 1.0)?)?;
    let span = c.span()?;
    let mut out = Vec::with_capacity(c.n);
    for i in 0..c.n {
        out.push(pick(&cols, py::idiv(py::floor(cs[i] * span + 0.5)? - step, size)?)?);
    }
    Ok(out)
}

fn music_sparkle(c: &Ctx) -> R<Vec<Color>> {
    let (lo, hi) = min_max(c, 0.0, 70.0)?;
    let dens = lo + (hi - lo) * py::min(1.0, c.energy()? * c.num("gain", 1.2)? * 0.45 / 0.7);
    let slot = py::trunc(c.at * 14.0)?;
    let (col, bg) = (c.color("color", "#ffffff")?, c.color("background", "#ffffff")?);
    Ok((0..c.n).map(|i| if py::rnd3(c.seed + i as i128, slot, 3) < dens { col } else { bg }).collect())
}

fn off(c: &Ctx) -> R<Vec<Color>> {
    Ok(vec![[0.0; 3]; c.n])
}
