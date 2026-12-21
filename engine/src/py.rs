//! Python's own rules for numbers and values, so the engine gives exactly the colors show.py gives.
//!
//! Every operation whose result Python decides in its own way goes through here: float `%`, `**`, `min`/`max`, the
//! math functions (from the same C library Python calls, never Rust's own), `hypot`/`dist` (CPython's vector_norm),
//! `sum()` (compensated), `round()`, `int()`/`float()` of a value, and what raises an error. An error here is what
//! Python would raise: the caller draws that clip black, as show.py's run_clip does.
//! Sources: CPython 3.13.18 Objects/floatobject.c (float_rem, float_pow, float_div), Modules/mathmodule.c (math_1,
//! m_atan2, vector_norm, math_floor), Python/bltinmodule.c (sum), Lib/colorsys.py.
use serde_json::Value;
use std::hint::black_box;

#[derive(Debug, Clone, PartialEq)]
pub struct PyErr(pub String);
pub type R<T> = Result<T, PyErr>;

pub fn err<T>(m: impl Into<String>) -> R<T> {
    Err(PyErr(m.into()))
}

// The C library's functions, called directly (black_box: so the compiler can't fold or rewrite a call, e.g. pow(x, 2)
// into x * x, or sin and cos into one sincos: Python calls each one as it is written).
extern "C" {
    fn sin(x: f64) -> f64;
    fn cos(x: f64) -> f64;
    fn atan2(y: f64, x: f64) -> f64;
    fn pow(x: f64, y: f64) -> f64;
    fn frexp(x: f64, e: *mut i32) -> f64;
    fn ldexp(x: f64, e: i32) -> f64;
    fn exp(x: f64) -> f64;
}

/// math.exp for arguments that can't overflow (the effect previews' made-up song)
pub fn pexp(x: f64) -> f64 {
    unsafe { exp(black_box(x)) }
}

// ------------------------------------------------------------------ arithmetic
/// a / b (ZeroDivisionError on 0).
#[inline]
pub fn div(a: f64, b: f64) -> R<f64> {
    if b == 0.0 {
        return err("float division by zero");
    }
    Ok(a / b)
}

/// a % b for floats (float_rem: the result takes the divisor's sign).
#[inline]
pub fn fmod(a: f64, b: f64) -> R<f64> {
    if b == 0.0 {
        return err("float modulo by zero");
    }
    let m = a % b; // fmod: exact
    Ok(if m != 0.0 {
        if (b < 0.0) != (m < 0.0) {
            m + b
        } else {
            m
        }
    } else {
        0.0f64.copysign(b)
    })
}

/// Python's max(a, b): the first unless the second is greater (so NaN and -0.0 behave as in Python).
#[inline]
pub fn max(a: f64, b: f64) -> f64 {
    if b > a {
        b
    } else {
        a
    }
}

#[inline]
pub fn min(a: f64, b: f64) -> f64 {
    if b < a {
        b
    } else {
        a
    }
}

pub fn max_of(v: &[f64]) -> f64 {
    v[1..].iter().fold(v[0], |a, &b| max(a, b))
}

pub fn min_of(v: &[f64]) -> f64 {
    v[1..].iter().fold(v[0], |a, &b| min(a, b))
}

// ------------------------------------------------------------------ whole numbers (Python ints)
/// Python ints here are i128. shortcut: a float beyond ±1.7e38 turned into a whole number raises here (Python would
/// carry on with a huge int); only a hand-edited absurd setting could get there.
fn f2i(x: f64) -> R<i128> {
    if x.is_nan() {
        return err("cannot convert float NaN to integer");
    }
    if x.is_infinite() {
        return err("cannot convert float infinity to integer");
    }
    if x.abs() >= 1.7e38 {
        return err("integer too large for this engine");
    }
    Ok(x as i128)
}

/// math.floor(x) of a float.
#[inline]
pub fn floor(x: f64) -> R<i128> {
    f2i(x.floor())
}

/// int(x) of a float: towards zero.
#[inline]
pub fn trunc(x: f64) -> R<i128> {
    f2i(x.trunc())
}

/// round(x) of a float: to the nearest whole number, halves to even.
pub fn round(x: f64) -> R<i128> {
    if x.is_nan() {
        return err("cannot convert float NaN to integer");
    }
    f2i(x.round_ties_even())
}

/// An int as a float (exact for every int the engine meets; rounds to nearest even beyond 2**53, as Python does).
#[inline]
pub fn i2f(i: i128) -> f64 {
    i as f64
}

/// a // b for ints (towards minus infinity).
#[inline]
pub fn idiv(a: i128, b: i128) -> R<i128> {
    if b == 0 {
        return err("integer division or modulo by zero");
    }
    Ok(a.div_euclid(b) - if b < 0 && a.rem_euclid(b) != 0 { 1 } else { 0 })
}

/// a % b for ints (the result takes the divisor's sign).
#[inline]
pub fn imod(a: i128, b: i128) -> R<i128> {
    if b == 0 {
        return err("integer division or modulo by zero");
    }
    let r = a.rem_euclid(b);
    Ok(if b < 0 && r != 0 { r + b } else { r })
}

// ------------------------------------------------------------------ math functions (math_1 / m_atan2 / float_pow)
fn math_1(x: f64, r: f64) -> R<f64> {
    if r.is_nan() && !x.is_nan() {
        return err("math domain error");
    }
    if r.is_infinite() && x.is_finite() {
        return err("math domain error");
    }
    Ok(r)
}

pub fn psin(x: f64) -> R<f64> {
    math_1(x, unsafe { sin(black_box(x)) })
}

pub fn pcos(x: f64) -> R<f64> {
    math_1(x, unsafe { cos(black_box(x)) })
}

pub fn psqrt(x: f64) -> R<f64> {
    math_1(x, x.sqrt())
}

pub fn patan2(y: f64, x: f64) -> f64 {
    use std::f64::consts::PI;
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    if y.is_infinite() {
        if x.is_infinite() {
            return if 1f64.copysign(x) == 1.0 { (0.25 * PI).copysign(y) } else { (0.75 * PI).copysign(y) };
        }
        return (0.5 * PI).copysign(y);
    }
    if x.is_infinite() || y == 0.0 {
        return if 1f64.copysign(x) == 1.0 { 0f64.copysign(y) } else { PI.copysign(y) };
    }
    unsafe { atan2(black_box(y), black_box(x)) }
}

fn is_odd_integer(x: f64) -> bool {
    // DOUBLE_IS_ODD_INTEGER: fmod(fabs(x), 2.0) == 1.0
    (x.abs() % 2.0) == 1.0
}

/// a ** b with floats (float_pow). A negative number to a fractional power is a complex number in Python, which no
/// effect can use: an error here.
pub fn ppow(iv: f64, iw: f64) -> R<f64> {
    if iw == 0.0 {
        return Ok(1.0);
    }
    if iv.is_nan() {
        return Ok(iv);
    }
    if iw.is_nan() {
        return Ok(if iv == 1.0 { 1.0 } else { iw });
    }
    if iw.is_infinite() {
        let a = iv.abs();
        return Ok(if a == 1.0 {
            1.0
        } else if (iw > 0.0) == (a > 1.0) {
            iw.abs()
        } else {
            0.0
        });
    }
    if iv.is_infinite() {
        let odd = is_odd_integer(iw);
        return Ok(if iw > 0.0 {
            if odd {
                iv
            } else {
                iv.abs()
            }
        } else if odd {
            0f64.copysign(iv)
        } else {
            0.0
        });
    }
    if iv == 0.0 {
        let odd = is_odd_integer(iw);
        if iw < 0.0 {
            return err("0.0 cannot be raised to a negative power");
        }
        return Ok(if odd { iv } else { 0.0 });
    }
    let mut v = iv;
    let mut negate = false;
    if v < 0.0 {
        if iw != iw.floor() {
            return err("a negative number to a fractional power is complex");
        }
        v = -v;
        negate = is_odd_integer(iw);
    }
    if v == 1.0 {
        return Ok(if negate { -1.0 } else { 1.0 });
    }
    let ix = unsafe { pow(black_box(v), black_box(iw)) };
    if ix.is_infinite() {
        return err("(34, 'Numerical result out of range')");
    }
    Ok(if negate { -ix } else { ix })
}

// ------------------------------------------------------------------ hypot / dist (CPython vector_norm)
#[inline]
fn dl_fast_sum(a: f64, b: f64) -> (f64, f64) {
    let x = a + b;
    let y = (a - x) + b;
    (x, y)
}

#[inline]
fn dl_mul(x: f64, y: f64) -> (f64, f64) {
    let z = x * y;
    let zz = x.mul_add(y, -z);
    (z, zz)
}

fn vector_norm(vec: &mut [f64], max: f64, found_nan: bool) -> f64 {
    if max.is_infinite() {
        return max;
    }
    if found_nan {
        return f64::NAN;
    }
    if max == 0.0 || vec.len() <= 1 {
        return max;
    }
    let mut max_e: i32 = 0;
    unsafe { frexp(max, &mut max_e) };
    if max_e < -1023 {
        for v in vec.iter_mut() {
            *v /= f64::MIN_POSITIVE;
        }
        return f64::MIN_POSITIVE * vector_norm(vec, max / f64::MIN_POSITIVE, found_nan);
    }
    let scale = unsafe { ldexp(1.0, -max_e) };
    let (mut csum, mut frac1, mut frac2) = (1.0f64, 0.0f64, 0.0f64);
    for &v in vec.iter() {
        let x = v * scale;
        let pr = dl_mul(x, x);
        let sm = dl_fast_sum(csum, pr.0);
        csum = sm.0;
        frac1 += pr.1;
        frac2 += sm.1;
    }
    let mut h = (csum - 1.0 + (frac1 + frac2)).sqrt();
    let pr = dl_mul(-h, h);
    let sm = dl_fast_sum(csum, pr.0);
    csum = sm.0;
    frac1 += pr.1;
    frac2 += sm.1;
    let x = csum - 1.0 + (frac1 + frac2);
    h += x / (2.0 * h);
    h / scale
}

/// math.hypot(*coords)
pub fn hypot(coords: &[f64]) -> f64 {
    let mut v: Vec<f64> = coords.iter().map(|x| x.abs()).collect();
    let mut max = 0.0;
    let mut nan = false;
    for &x in &v {
        nan |= x.is_nan();
        if x > max {
            max = x;
        }
    }
    vector_norm(&mut v, max, nan)
}

#[inline]
pub fn hypot2(a: f64, b: f64) -> f64 {
    hypot(&[a, b])
}

/// math.dist(p, q) for 2D points
pub fn dist(p: (f64, f64), q: (f64, f64)) -> f64 {
    let mut v = [(p.0 - q.0).abs(), (p.1 - q.1).abs()];
    let mut max = 0.0;
    let mut nan = false;
    for &x in &v {
        nan |= x.is_nan();
        if x > max {
            max = x;
        }
    }
    vector_norm(&mut v, max, nan)
}

/// sum() of floats from the int 0: the first added plainly, then Neumaier's compensated sum (CPython 3.12+).
pub fn sum(xs: impl IntoIterator<Item = f64>) -> f64 {
    let mut it = xs.into_iter();
    let mut f = match it.next() {
        None => return 0.0,
        Some(x) => 0.0 + x,
    };
    let mut c = 0.0f64;
    for x in it {
        let t = f + x;
        if f.abs() >= x.abs() {
            c += (f - t) + x;
        } else {
            c += (x - t) + f;
        }
        f = t;
    }
    if c != 0.0 && c.is_finite() {
        f += c;
    }
    f
}

// ------------------------------------------------------------------ colorsys
pub fn hsv_to_rgb(h: f64, s: f64, v: f64) -> R<(f64, f64, f64)> {
    if s == 0.0 {
        return Ok((v, v, v));
    }
    let i = trunc(h * 6.0)?;
    let f = (h * 6.0) - i2f(i);
    let p = v * (1.0 - s);
    let q = v * (1.0 - s * f);
    let t = v * (1.0 - s * (1.0 - f));
    Ok(match imod(i, 6)? {
        0 => (v, t, p),
        1 => (q, v, p),
        2 => (p, v, t),
        3 => (p, q, v),
        4 => (t, p, v),
        _ => (v, p, q),
    })
}

pub fn rgb_to_hsv(r: f64, g: f64, b: f64) -> R<(f64, f64, f64)> {
    let maxc = max_of(&[r, g, b]);
    let minc = min_of(&[r, g, b]);
    let rangec = maxc - minc;
    let v = maxc;
    if minc == maxc {
        return Ok((0.0, 0.0, v));
    }
    let s = div(rangec, maxc)?;
    let rc = div(maxc - r, rangec)?;
    let gc = div(maxc - g, rangec)?;
    let bc = div(maxc - b, rangec)?;
    let h = if r == maxc {
        bc - gc
    } else if g == maxc {
        2.0 + rc - bc
    } else {
        4.0 + gc - rc
    };
    Ok((fmod(h / 6.0, 1.0)?, s, v))
}

// ------------------------------------------------------------------ the effects' random numbers
#[inline]
fn low32(v: i128) -> u32 {
    (v as u128 & 0xFFFF_FFFF) as u32
}

#[inline]
fn fnv(h: u32, v: i128) -> u32 {
    (h ^ low32(v)).wrapping_mul(16777619)
}

#[inline]
fn finish(mut h: u32) -> f64 {
    h ^= h >> 13;
    h = h.wrapping_mul(0x5BD1E995);
    h ^= h >> 15;
    h as f64 / 4294967295.0
}

/// show.rnd: deterministic pseudo-random 0..1.
pub fn rnd(vals: &[i128]) -> f64 {
    finish(vals.iter().fold(2166136261u32, |h, &v| fnv(h, v)))
}

#[inline]
pub fn rnd2(a: i128, b: i128) -> f64 {
    finish(fnv(fnv(2166136261, a), b))
}

#[inline]
pub fn rnd3(a: i128, b: i128, c: i128) -> f64 {
    finish(fnv(fnv(fnv(2166136261, a), b), c))
}

// ------------------------------------------------------------------ values (JSON, as Python sees them)
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0).unwrap_or(true),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

/// `v or default`
pub fn or<'a>(v: Option<&'a Value>, default: &'a Value) -> &'a Value {
    match v {
        Some(x) if truthy(x) => x,
        _ => default,
    }
}

pub fn is_int(v: &Value) -> bool {
    matches!(v, Value::Number(n) if !n.is_f64())
}

/// A value used in arithmetic (int, float or bool); anything else is a TypeError.
pub fn num(v: &Value) -> R<f64> {
    match v {
        Value::Number(n) => Ok(n.as_f64().unwrap_or(f64::NAN)),
        Value::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
        _ => err(format!("unsupported operand type: {}", type_name(v))),
    }
}

/// A missing key is a KeyError, a present one must be a number.
pub fn num_at(v: &Value, key: &str) -> R<f64> {
    match v.get(key) {
        Some(x) => num(x),
        None => err(format!("KeyError: {key}")),
    }
}

pub fn type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "NoneType",
        Value::Bool(_) => "bool",
        Value::Number(n) if n.is_f64() => "float",
        Value::Number(_) => "int",
        Value::String(_) => "str",
        Value::Array(_) => "list",
        Value::Object(_) => "dict",
    }
}

/// The spaces int() and float() ignore around a number: exactly Rust's is_whitespace (checked against Python over every
/// character; str.strip's \x1c-\x1f separators are NOT ignored by int() or float())
fn py_space(c: char) -> bool {
    c.is_whitespace()
}

/// The most items one list may hold. Past it Python would run out of memory or hang (a show asking for a billion balls);
/// here it is an ordinary error instead (the clip draws nothing), so one absurd value can't kill the engine.
pub const MAX_ITEMS: i128 = 1 << 26;

/// A list size from a number in a show: 0 if negative, an error past MAX_ITEMS
pub fn size(n: i128) -> R<usize> {
    if n > MAX_ITEMS {
        return err(format!("MemoryError: {n} items"));
    }
    Ok(n.max(0) as usize)
}

/// a < b as Python's sort sees it, made a total order so Rust's sort can't panic: NaN (where Python's own order depends
/// on its sorting algorithm) goes last; -0.0 and 0.0 stay equal, as in Python
pub fn order(a: f64, b: f64) -> std::cmp::Ordering {
    match (a.is_nan(), b.is_nan()) {
        (false, false) => a.partial_cmp(&b).unwrap(),
        (x, y) => x.cmp(&y),
    }
}

/// round(x, 2): to the nearest hundredth of the exact value, ties to even (Rust's formatting rounds the same way:
/// checked against Python on 605,011 values, ties included)
pub fn round2(x: f64) -> f64 {
    round_n(x, 2)
}

/// round(x, digits) for 1 or 2 digits, the same way as round2
pub fn round_n(x: f64, digits: usize) -> f64 {
    if !x.is_finite() {
        return x;
    }
    format!("{:.*}", digits, x).parse().unwrap()
}

fn int_text(s: &str, base16: bool) -> R<i128> {
    // int(str[, 16]): surrounding white space, a sign, then digits with single underscores between them (base 16 may
    // start 0x). shortcut: non-ASCII digits (which Python also accepts) are refused here.
    let t = s.trim_matches(py_space);
    let bad = || err(format!("invalid literal for int(): {s:?}"));
    let (neg, mut body) = match t.as_bytes().first() {
        Some(b'-') => (true, &t[1..]),
        Some(b'+') => (false, &t[1..]),
        _ => (false, t),
    };
    let mut after_prefix = false;
    if base16 && (body.starts_with("0x") || body.starts_with("0X")) {
        body = &body[2..];
        after_prefix = true;
    }
    let radix = if base16 { 16 } else { 10 };
    let mut v: i128 = 0;
    let mut digits = 0;
    let mut prev_us = false;
    for (i, ch) in body.chars().enumerate() {
        if ch == '_' {
            if prev_us || (i == 0 && !after_prefix) {
                return bad();
            }
            prev_us = true;
            continue;
        }
        let d = match ch.to_digit(radix) {
            Some(d) if ch.is_ascii() => d,
            _ => return bad(),
        };
        v = match v.checked_mul(radix as i128).and_then(|x| x.checked_add(d as i128)) {
            Some(x) => x,
            None => return err("integer too large for this engine"),
        };
        digits += 1;
        prev_us = false;
    }
    if digits == 0 || prev_us {
        return bad();
    }
    Ok(if neg { -v } else { v })
}

/// int(v)
pub fn int(v: &Value) -> R<i128> {
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(i as i128)
            } else if let Some(u) = n.as_u64() {
                Ok(u as i128)
            } else {
                trunc(n.as_f64().unwrap_or(f64::NAN))
            }
        }
        Value::Bool(b) => Ok(*b as i128),
        Value::String(s) => int_text(s, false),
        _ => err(format!("int() argument must be a string or a number, not '{}'", type_name(v))),
    }
}

/// float(v)
pub fn float(v: &Value) -> R<f64> {
    match v {
        Value::Number(_) | Value::Bool(_) => num(v),
        Value::String(s) => float_text(s),
        _ => err(format!("float() argument must be a string or a real number, not '{}'", type_name(v))),
    }
}

fn float_text(s: &str) -> R<f64> {
    let t = s.trim_matches(py_space);
    let bad = || err(format!("could not convert string to float: {s:?}"));
    // underscores only between two digits
    let cs: Vec<char> = t.chars().collect();
    let mut clean = String::with_capacity(t.len());
    for (i, &c) in cs.iter().enumerate() {
        if c == '_' {
            let ok = i > 0 && i + 1 < cs.len() && cs[i - 1].is_ascii_digit() && cs[i + 1].is_ascii_digit();
            if !ok {
                return bad();
            }
            continue;
        }
        if !c.is_ascii() {
            return bad();
        }
        clean.push(c);
    }
    // Rust and Python agree on the rest of the grammar (sign, digits, point, exponent, inf/infinity/nan in any case)
    clean.parse::<f64>().or_else(|_| bad())
}

/// repr() of a float, as Python writes it.
pub fn float_repr(x: f64) -> String {
    if x.is_nan() {
        return "nan".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "inf".into() } else { "-inf".into() };
    }
    if x == 0.0 {
        return if x.is_sign_negative() { "-0.0".into() } else { "0.0".into() };
    }
    let e = format!("{:e}", x.abs()); // shortest digits that read back the same, e.g. 1.5e-5
    let (mant, exp) = e.split_once('e').unwrap_or((&e, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let decpt = exp + 1; // value = 0.DIGITS x 10**decpt
    let sign = if x < 0.0 { "-" } else { "" };
    let nd = digits.len() as i32;
    if decpt <= -4 || decpt > 16 {
        let m = if nd == 1 { digits.clone() } else { format!("{}.{}", &digits[..1], &digits[1..]) };
        let ee = decpt - 1;
        return format!("{sign}{m}e{}{:02}", if ee < 0 { '-' } else { '+' }, ee.abs());
    }
    if decpt <= 0 {
        return format!("{sign}0.{}{}", "0".repeat((-decpt) as usize), digits);
    }
    if decpt >= nd {
        return format!("{sign}{}{}.0", digits, "0".repeat((decpt - nd) as usize));
    }
    format!("{sign}{}.{}", &digits[..decpt as usize], &digits[decpt as usize..])
}

fn str_repr(s: &str) -> String {
    // shortcut: non-ASCII characters are taken as printable (Python escapes a few unusual ones); only the length of
    // this ever matters to the engine.
    let q = if s.contains('\'') && !s.contains('"') { '"' } else { '\'' };
    let mut out = String::new();
    out.push(q);
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c == q => {
                out.push('\\');
                out.push(c)
            }
            c if (c as u32) < 0x20 || c as u32 == 0x7f => out.push_str(&format!("\\x{:02x}", c as u32)),
            c if c.is_control() => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push(q);
    out
}

/// repr(v)
pub fn repr(v: &Value) -> String {
    match v {
        Value::String(s) => str_repr(s),
        Value::Array(a) => format!("[{}]", a.iter().map(repr).collect::<Vec<_>>().join(", ")),
        Value::Object(o) => format!("{{{}}}", o.iter().map(|(k, v)| format!("{}: {}", str_repr(k), repr(v))).collect::<Vec<_>>().join(", ")),
        _ => pystr(v),
    }
}

/// str(v)
pub fn pystr(v: &Value) -> String {
    match v {
        Value::Null => "None".into(),
        Value::Bool(b) => if *b { "True" } else { "False" }.into(),
        Value::Number(n) if n.is_f64() => float_repr(n.as_f64().unwrap_or(f64::NAN)),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        _ => repr(v),
    }
}

// ------------------------------------------------------------------ colors
pub type Color = [f64; 3];

fn chars_slice(cs: &[char], a: usize, b: usize) -> String {
    cs[a.min(cs.len())..b.min(cs.len())].iter().collect()
}

/// show.hex_to_rgb(h)
pub fn hex_to_rgb(v: &Value) -> R<Color> {
    let s = if truthy(v) {
        match v {
            Value::String(s) => s.as_str(),
            _ => return err(format!("'{}' object has no attribute 'lstrip'", type_name(v))),
        }
    } else {
        "#000000"
    };
    hex_str(s)
}

pub fn hex_str(s: &str) -> R<Color> {
    let mut cs: Vec<char> = s.trim_start_matches('#').chars().collect();
    if cs.len() == 8 {
        cs.truncate(6);
    }
    if cs.len() != 6 {
        return Ok([0.0; 3]);
    }
    Ok([
        int_text(&chars_slice(&cs, 0, 2), true)? as f64,
        int_text(&chars_slice(&cs, 2, 4), true)? as f64,
        int_text(&chars_slice(&cs, 4, 6), true)? as f64,
    ])
}

/// int(s, 16), for the colour checks outside the effects
pub fn int16(s: &str) -> R<i128> {
    int_text(s, true)
}

/// show._see_through(v): "clear", or #rrggbbaa whose last two digits aren't ff.
pub fn see_through(v: &Value) -> bool {
    match v {
        Value::String(s) => {
            if s == "clear" {
                return true;
            }
            let cs: Vec<char> = s.chars().collect();
            cs.len() == 9 && cs[0] == '#' && chars_slice(&cs, 7, 9).to_lowercase() != "ff"
        }
        _ => false,
    }
}

fn hex02(n: i128) -> String {
    if n < 0 {
        format!("-{:x}", -n)
    } else {
        format!("{:02x}", n)
    }
}

/// show._over(v, base): a see-through colour laid over black (0) or white (255), as #rrggbb.
pub fn over(v: &Value, base: f64) -> R<Value> {
    let s = match v {
        Value::String(s) => s.as_str(),
        _ => return err("not a colour"),
    };
    let cs: Vec<char> = s.chars().collect();
    let (a, rgb) = if s == "clear" {
        (0.0, [0.0; 3])
    } else {
        (int_text(&chars_slice(&cs, 7, 9), true)? as f64 / 255.0, hex_str(&chars_slice(&cs, 0, 7))?)
    };
    let mut out = String::from("#");
    for c in rgb {
        out.push_str(&hex02(round(c * a + base * (1.0 - a))?));
    }
    Ok(Value::String(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_helpers() {
        assert_eq!(round2(0.125), 0.12);
        assert_eq!(round2(0.375), 0.38);
        assert_eq!(round2(2.675), 2.67);
        assert!(int(&serde_json::json!("\u{1c} 7 \u{1f}")).is_err());
        assert_eq!(int(&serde_json::json!("\u{a0}7\u{3000}")).unwrap(), 7);
        assert!(size(MAX_ITEMS + 1).is_err());
        assert_eq!(size(-5).unwrap(), 0);
        let mut v = vec![f64::NAN, 2.0, -0.0, 0.0, 1.0];
        v.sort_by(|a, b| order(*a, *b));
        assert_eq!(v[..4].iter().map(|x| x.to_bits()).collect::<Vec<_>>(), [(-0.0f64).to_bits(), 0, 1.0f64.to_bits(), 2.0f64.to_bits()]);
    }

    #[test]
    fn python_rules() {
        assert_eq!(fmod(-1.5, 1.0).unwrap(), 0.5);
        assert_eq!(fmod(1.5, -1.0).unwrap(), -0.5);
        assert!(fmod(0.0, -1.0).unwrap().is_sign_negative());
        assert!(fmod(1.0, 0.0).is_err());
        assert_eq!(idiv(-7, 2).unwrap(), -4);
        assert_eq!(imod(-7, 2).unwrap(), 1);
        assert_eq!(imod(7, -2).unwrap(), -1);
        assert_eq!(idiv(7, -2).unwrap(), -4);
        assert_eq!(round(2.5).unwrap(), 2);
        assert_eq!(round(3.5).unwrap(), 4);
        assert_eq!(float_repr(1e16), "1e+16");
        assert_eq!(float_repr(1234567890123456.0), "1234567890123456.0");
        assert_eq!(float_repr(0.0001), "0.0001");
        assert_eq!(float_repr(0.00001), "1e-05");
        assert_eq!(float_repr(1.5), "1.5");
        assert_eq!(float_repr(100.0), "100.0");
        assert_eq!(float_repr(-2.5e-7), "-2.5e-07");
        assert_eq!(int16("+f").unwrap(), 15);
        assert_eq!(int16(" f").unwrap(), 15);
        assert_eq!(int16("-f").unwrap(), -15);
        assert!(int16("_f").is_err());
        assert!(int16("0x").is_err());
        assert_eq!(hex02(-15), "-f");
        assert_eq!(hex02(5), "05");
        assert!(ppow(-2.0, 0.5).is_err());
        assert_eq!(ppow(-2.0, 3.0).unwrap(), -8.0);
        assert!(ppow(0.0, -1.0).is_err());
        assert!(ppow(1e200, 2.0).is_err());
        assert!(psin(f64::INFINITY).is_err());
        assert_eq!(max(0.0, -0.0).to_bits(), 0.0f64.to_bits());
        assert_eq!(max(-0.0, 0.0).to_bits(), (-0.0f64).to_bits());
        assert_eq!(hypot2(3.0, 4.0), 5.0);
        assert_eq!(rnd(&[1, 2]), rnd2(1, 2));
        assert_eq!(rnd(&[-5, 7, 9]), rnd3(-5, 7, 9));
    }
}
