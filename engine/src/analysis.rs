//! Stage 5, piece 4: song analysis (tempo, beats, bars, hits and loudness), ported from analysis.py step by step so
//! that the same samples give the same answer to the last digit: the same order of every sum (Python 3.12+ adds a
//! list of decimals with a compensated sum: py::sum), the same rounding (half to even), and the first of equal maxima.
//! ffmpeg decodes the song, as today's does. In the engine so the PC program finds the same beats as the server.
use serde_json::{json, Value};
use crate::py;
use std::path::Path;
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::Duration;

const SR: usize = 8000;
const FPS: usize = 50;
const HOP: usize = SR / FPS;
const FINE: usize = SR / 1000;
const WIN: usize = 10 * FINE;
const LAG: f64 = 0.006;
/// The longest a song is listened to, and the longest its decoding may take (both in seconds): a damaged or hours-long
/// file mustn't hold the server up or use up its memory
const LONGEST: u32 = 60 * 60;
const PATIENCE: u64 = 120;

/// ffmpeg (which must be on the PATH) to mono 16-bit samples at 8 kHz (optionally through a filter); low priority, as today's runs it apart
pub fn decode(path: &Path, filt: Option<&str>) -> Result<Vec<i16>, String> {
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("nice");
        c.args(["-n", "10", "ffmpeg"]);
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("ffmpeg");
        c.creation_flags(0x0800_0000 | 0x0000_4000);   // no console window, below normal priority
        c
    };
    cmd.args(["-nostdin", "-v", "error", "-i"]).arg(path).args(["-ac", "1", "-ar", &SR.to_string()]);
    if let Some(f) = filt {
        cmd.args(["-af", f]);
    }
    cmd.args(["-t", &LONGEST.to_string(), "-f", "s16le", "-"]);
    let (ok, out, err) = run(cmd, Duration::from_secs(PATIENCE))?;
    if !ok {
        let err = String::from_utf8_lossy(&err);
        let err = err.trim();
        let tail: String = err.chars().rev().take(200).collect::<Vec<_>>().into_iter().rev().collect();
        return Err(format!("Could not read the music: {tail}"));
    }
    Ok(out.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect())
}

/// Command::output, but given up on after a while: (whether it went well, what it wrote, its errors)
fn run(mut cmd: Command, patience: Duration) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|_| "Beat detection needs ffmpeg on the server.".to_string())?;
    let (mut out, mut err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let errors = std::thread::spawn(move || { let mut b = vec![]; let _ = err.read_to_end(&mut b); b });
    let (done, wait) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let mut b = vec![]; let _ = out.read_to_end(&mut b); let _ = done.send(b); });
    let Ok(out) = wait.recv_timeout(patience) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Finding the beats took too long".into());
    };
    let ok = child.wait().map_err(|e| e.to_string())?.success();
    Ok((ok, out, errors.join().unwrap_or_default()))
}

/// Python's float % (sign of the divisor)
fn pmod(a: f64, b: f64) -> f64 {
    let r = a % b;
    if r != 0.0 && (r < 0.0) != (b < 0.0) { r + b } else { r }
}

/// round(x) to an int, half to even
fn round(x: f64) -> i64 {
    x.round_ties_even() as i64
}

/// the index of the first largest (max(range, key=...))
fn argmax(v: impl Iterator<Item = f64>) -> usize {
    let mut best = (0, f64::NEG_INFINITY);
    for (i, x) in v.enumerate() {
        if i == 0 || x > best.1 {
            best = (i, x);
        }
    }
    best.0
}

fn sorted(v: &[f64]) -> Vec<f64> {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    s
}

fn rms(samples: &[i16]) -> Vec<f64> {
    let mut out = vec![];
    let mut i = 0;
    while samples.len() >= HOP && i <= samples.len() - HOP {
        let s: i64 = samples[i..i + HOP].iter().map(|&x| x as i64 * x as i64).sum();
        out.push((s as f64 / HOP as f64).sqrt());
        i += HOP;
    }
    out
}

fn normalize(env: &[f64], pct: f64) -> Vec<Value> {
    if env.is_empty() {
        return vec![];
    }
    let s = sorted(env);
    let mut r = s[((env.len() - 1) as f64 * pct) as usize];
    if r == 0.0 { r = py::max_of(env); }
    if r == 0.0 { r = 1.0; }
    env.iter().map(|v| json!(round(v / r * 100.0).min(100))).collect()
}

fn smooth(x: &[f64], n: usize) -> Vec<f64> {
    if n <= 1 {
        return x.to_vec();
    }
    let (mut out, mut acc, mut q) = (vec![], 0.0, std::collections::VecDeque::new());
    for &v in x {
        q.push_back(v);
        acc += v;
        if q.len() > n {
            acc -= q.pop_front().unwrap();
        }
        out.push(acc / q.len() as f64);
    }
    out
}

fn onset_envelope(full: &[f64], bass: &[f64]) -> Vec<f64> {
    let flux = |env: &[f64]| -> Vec<f64> {
        let lg: Vec<f64> = env.iter().map(|v| (1e-3 + v).ln()).collect();
        std::iter::once(0.0).chain((1..lg.len()).map(|i| py::max(0.0, lg[i] - lg[i - 1]))).collect()
    };
    let (f, b) = (flux(full), flux(bass));
    let o: Vec<f64> = (0..f.len().min(b.len())).map(|i| f[i] + 1.5 * b[i]).collect();
    let base = smooth(&o, 25);
    (0..o.len()).map(|i| py::max(0.0, o[i] - base[i])).collect()
}

fn tempo_and_phase(o: &[f64]) -> (f64, f64) {
    let n = o.len();
    if n < FPS * 4 {
        return (120.0, 0.0);
    }
    let mut mean = py::sum(o.iter().copied()) / n as f64;
    if mean == 0.0 { mean = 1e-9; }
    let mut best = (-1.0, 120.0, 0.0);
    let mut bpm = 70.0;
    while bpm <= 190.0 {
        let period = FPS as f64 * 60.0 / bpm;
        let beats = ((n - 1) as f64 / period) as usize;
        let step = 1.max((period / 24.0) as usize);
        let stride = if period > 24.0 { step * 10 } else { 10 };
        let mut off10 = 0;
        while off10 < (period * 10.0) as usize {
            let off = off10 as f64 / 10.0;
            let mut tot = 0.0;
            for k in 0..beats {
                tot += o[(off + k as f64 * period + 0.5) as usize];
            }
            let mut score = tot / 1.max(beats) as f64 / mean;
            score *= 1.0 - 0.18 * (bpm / 118.0f64).log2().abs();
            if score > best.0 {
                best = (score, bpm, off);
            }
            off10 += stride;
        }
        bpm += 0.5;
    }
    (best.1, best.2)
}

fn refine(o: &[f64], period: f64, off: f64) -> Vec<usize> {
    let n = o.len() as i64;
    let win = 1.max((period * 0.12) as i64);
    let (mut out, mut pos) = (vec![], off);
    while pos < n as f64 {
        let c = round(pos);
        let (lo, hi) = (0.max(c - win), (n - 1).min(c + win));
        let mut j = if hi >= lo { lo + argmax((lo..=hi).map(|i| o[i as usize])) as i64 } else { c };
        let oc = if 0 <= c && c < n { o[c as usize] } else { 0.0 };
        let oj = if 0 <= j && j < n { o[j as usize] } else { 0.0 };
        if oj < 0.5 * oc + 1e-6 {
            j = c;
        }
        out.push(j);
        pos = j as f64 + period * 0.25 + (pos + period - j as f64) * 0.75;
    }
    out.into_iter().filter(|&b| 0 <= b && b < n).map(|b| b as usize).collect()
}

fn peaks(o: &[f64], min_gap: i64) -> Vec<usize> {
    let thr = smooth(o, 15);
    let (mut out, mut last) = (vec![], -min_gap);
    for i in 1..o.len().saturating_sub(1) {
        if o[i] > o[i - 1] && o[i] >= o[i + 1] && o[i] > thr[i] * 1.8 + 0.05 && i as i64 - last >= min_gap {
            out.push(i);
            last = i as i64;
        }
    }
    out
}

fn fine_onsets(samples: &[i16]) -> Vec<(f64, f64)> {
    let n = samples.len();
    if n < WIN * 20 {
        return vec![];
    }
    // the running sum, kept only where a window starts or ends (every FINE samples)
    let mut cs = Vec::with_capacity(n / FINE + 1);
    let mut acc = 0.0;
    cs.push(acc);
    for (i, &v) in samples.iter().enumerate() {
        acc += (v as i64 * v as i64) as f64;
        if (i + 1) % FINE == 0 { cs.push(acc); }
    }
    let env: Vec<f64> = (0..(n - WIN).div_ceil(FINE)).map(|i| (1.0 + (cs[i + WIN / FINE] - cs[i]) / WIN as f64).ln()).collect();
    let mut d = vec![0.0; 5.min(env.len())];
    d.extend((5..env.len()).map(|i| env[i] - env[i - 5]));
    let thr = sorted(&d)[(d.len() as f64 * 0.95) as usize];
    let mut out = vec![];
    for i in 1..d.len().saturating_sub(1) {
        if d[i] > thr && d[i] >= d[i - 1] && d[i] > d[i + 1] {
            out.push(((i * FINE) as f64 / SR as f64 + LAG, d[i]));
        }
    }
    out
}

/// (phase in seconds, share of all hit strength at that phase)
fn fold(onsets: &[(f64, f64)], period: f64, t0: f64, t1: f64) -> (f64, f64) {
    let nb = 8.max(round(period * 1000.0)) as usize;
    let mut acc = vec![0.0f64; nb];
    let mut tot = 0.0;
    for &(t, w) in onsets {
        if t0 <= t && t < t1 {
            acc[(pmod(t, period) / period * nb as f64) as usize % nb] += w;
            tot += w;
        }
    }
    if tot <= 0.0 {
        return (0.0, 0.0);
    }
    let at = |i: i64| acc[i.rem_euclid(nb as i64) as usize];
    let sm: Vec<f64> = (0..nb as i64).map(|i| py::sum((-3..4).map(|k| at(i + k)))).collect();
    let j = argmax(sm.iter().copied()) as i64;
    let num = py::sum((-3..4).map(|k| k as f64 * at(j + k)));
    let mut den = py::sum((-3..4).map(|k| at(j + k)));
    if den == 0.0 { den = 1.0; }
    (pmod((j as f64 + 0.5 + num / den) / nb as f64 * period, period), sm[j as usize] / tot)
}

fn steady_grid(onsets: &[(f64, f64)], bpm: f64, duration: f64) -> Option<(f64, f64)> {
    if onsets.len() < 40 || duration < 20.0 {
        return None;
    }
    let p0 = 60.0 / bpm;
    let mut best = (0.0, p0);
    for (span, step) in [(p0 * 0.006, 2e-5), (4e-5, 2e-6)] {
        let centre = best.1;
        let mut k = -((span / step) as i64);
        while k as f64 * step <= span {
            let p = centre + k as f64 * step;
            let sharp = fold(onsets, p, 0.0, 1e18).1;
            if sharp > best.0 {
                best = (sharp, p);
            }
            k += 1;
        }
    }
    let period = best.1;
    let phase = fold(onsets, period, 0.0, 1e18).0;
    let seg = period * 32.0;
    let mut parts = vec![];
    let mut t = 0.0;
    while t < duration {
        let (ph, sharp) = fold(onsets, period, t, t + seg);
        if sharp > 0.0 {
            parts.push((sharp, ph));
        }
        t += seg;
    }
    if parts.len() < 4 {
        return None;
    }
    parts.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    let clear = &parts[..parts.len().min(4.max(parts.len() / 2))];
    let off = |ph: f64| (pmod(ph - phase + period / 2.0, period) - period / 2.0).abs();
    let agree = clear.iter().filter(|(_, ph)| off(*ph) < 0.008).count();
    (agree as f64 >= 0.7 * clear.len() as f64).then_some((period, phase))
}

/// analyze() on decoded samples: keep_bars, the bar starts found last time for the same song
pub fn analyze_samples(full: &[i16], bass: &[i16], keep_bars: Option<&[f64]>) -> Value {
    let (e_full, e_bass) = (rms(full), rms(bass));
    let m = e_full.len().min(e_bass.len());
    let (e_full, e_bass) = (&e_full[..m], &e_bass[..m]);
    let o = onset_envelope(e_full, e_bass);
    let (mut bpm, off) = tempo_and_phase(&o);
    let period = FPS as f64 * 60.0 / bpm;
    let mut beats: Vec<f64> = refine(&o, period, off).into_iter().map(|f| f as f64 / FPS as f64).collect();
    let duration = m as f64 / FPS as f64;
    let grid = steady_grid(&fine_onsets(bass), bpm, duration).or_else(|| steady_grid(&fine_onsets(full), bpm, duration));
    if let Some((step, phase)) = grid {
        bpm = 60.0 / step;
        beats = (0..((duration - phase) / step) as i64 + 1).map(|k| phase + k as f64 * step).collect();
    }
    let loud = |t: f64| {
        let i = (m as i64 - 1).min((t * FPS as f64) as i64).max(0) as usize; // (python slices from a negative index too;
        py::sum(e_bass[i.min(m)..(i + 5).min(m)].iter().copied())         //  m >= 1 whenever there are beats)
    };
    let every4 = |p: usize| beats.iter().skip(p).step_by(4).copied().collect::<Vec<f64>>();
    let score: Vec<f64> = (0..4).map(|p| py::sum(every4(p).into_iter().map(loud))).collect();
    let mut best_phase = argmax(score.iter().copied());
    if let Some(keep) = keep_bars.filter(|k| !k.is_empty() && beats.len() > 8) {
        let miss = |p: usize| {
            let bars = every4(p);
            let d = sorted(&keep.iter().map(|t| py::min_of(&bars.iter().map(|x| (t - x).abs()).collect::<Vec<_>>())).collect::<Vec<_>>());
            d[d.len() / 2]
        };
        let misses: Vec<f64> = (0..4).map(miss).collect();
        best_phase = 0;
        for p in 1..4 {
            if misses[p] < misses[best_phase] {
                best_phase = p;
            }
        }
    }
    let downbeats = every4(best_phase);
    let onsets: Vec<f64> = peaks(&o, (FPS as f64 * 0.09) as i64).into_iter().map(|f| f as f64 / FPS as f64).collect();
    let sec = |v: &[f64]| v.iter().map(|t| json!(py::round_n(*t, 4))).collect::<Vec<_>>();
    json!({"bpm": py::round_n(bpm, 2), "steady": grid.is_some(), "beats": sec(&beats), "downbeats": sec(&downbeats),
           "onsets": sec(&onsets), "fps": FPS, "energy": normalize(&smooth(e_full, 3), 0.95),
           "bass": normalize(&smooth(e_bass, 2), 0.95), "duration": py::round_n(m as f64 / FPS as f64, 2)})
}

pub fn analyze(path: &Path, keep_bars: Option<&[f64]>) -> Result<Value, String> {
    let full = decode(path, None)?;
    let bass = decode(path, Some("lowpass=f=150,lowpass=f=150"))?;
    Ok(analyze_samples(&full, &bass, keep_bars))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn a_program_that_hangs_is_given_up_on() {
        let sh = |s: &str| { let mut c = Command::new("sh"); c.args(["-c", s]); c };
        assert_eq!(run(sh("exec sleep 30"), Duration::from_millis(100)).unwrap_err(), "Finding the beats took too long");
        assert_eq!(run(sh("echo hi; echo no >&2; exit 3"), Duration::from_secs(10)).unwrap(), (false, b"hi\n".to_vec(), b"no\n".to_vec()));
    }

    #[test]
    fn small_pieces_like_python() {
        assert_eq!(smooth(&[1.0, 2.0, 3.0, 4.0], 2), vec![1.0, 1.5, 2.5, 3.5]);
        assert_eq!(round(2.5), 2);
        assert_eq!(argmax([1.0, 3.0, 3.0].into_iter()), 1);
        assert_eq!(pmod(-1.0, 3.0), 2.0);
        assert_eq!(normalize(&[0.0, 1.0, 2.0], 0.95), vec![json!(0), json!(100), json!(100)]);
        assert_eq!(peaks(&[0.0, 0.0, 5.0, 0.0, 0.0, 6.0, 0.0], 2), vec![2, 5]);
    }

    /// tools/analysis_fixture.py's made-up song, made the same way (whole numbers only)
    fn song(n: usize, seed: i64, period: i64, click: i64, loud_every: i64, wobble: i64) -> Vec<i16> {
        let mut x = seed;
        (0..n as i64).map(|i| {
            x = (x * 1103515245 + 12345).rem_euclid(2147483648);
            let noise = (x >> 16) % 2001 - 1000;
            let drift = (i / 8000) % 7 * wobble;
            let (beat, ph) = ((i + drift).div_euclid(period), (i + drift).rem_euclid(period));
            let size = if beat % loud_every == 0 { 26000 } else { 14000 };
            let hit = if ph < click { (size * (click - ph)).div_euclid(click) } else { 0 };
            (noise + if (i / 3) % 2 == 0 { hit } else { -hit }).clamp(-32768, 32767) as i16
        }).collect()
    }

    /// Three made-up songs (one keeping an exact tempo, one drifting, one too short for a tempo): the same analysis as
    /// today's analysis.py to the last digit, bar numbering kept from an earlier analysis included
    #[test]
    fn the_same_beats_bars_and_loudness_as_todays_version() {
        let cases: Value = serde_json::from_str(include_str!("../tests/analysis.json")).unwrap();
        for c in cases.as_array().unwrap() {
            let a = |k: &str| -> Vec<i64> { c[k].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect() };
            let (f, b, n) = (a("full"), a("bass"), c["n"].as_u64().unwrap() as usize);
            let keep: Option<Vec<f64>> = c["keep"].as_array().map(|k| k.iter().map(|v| v.as_f64().unwrap()).collect());
            let got = analyze_samples(&song(n, f[0], f[1], f[2], f[3], f[4]), &song(n, b[0], b[1], b[2], b[3], b[4]), keep.as_deref());
            let want = &c["want"];
            for k in want.as_object().unwrap().keys() {
                assert_eq!(got[k], want[k], "{}: {k}", c["name"]);
            }
            assert_eq!(got.as_object().unwrap().keys().collect::<Vec<_>>(), want.as_object().unwrap().keys().collect::<Vec<_>>());
        }
    }

    /// Real songs (not in the repo): BETA_PCM names a folder of samples decoded once by today's ffmpeg and today's
    /// answers for them (tools/analysis_fixture.py FOLDER). Run with --ignored.
    #[test]
    #[ignore]
    fn real_songs_match_todays_version() {
        let dir = std::path::PathBuf::from(std::env::var("BETA_PCM").unwrap_or("target/pcm".into()));
        let read = |p: &std::path::Path| -> Vec<i16> { std::fs::read(p).unwrap().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect() };
        let mut n = 0;
        for e in std::fs::read_dir(&dir).unwrap().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let Some(stem) = name.strip_suffix(".full.raw") else { continue };
            let got = analyze_samples(&read(&e.path()), &read(&dir.join(format!("{stem}.bass.raw"))), None);
            let want: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{stem}.python.json"))).unwrap()).unwrap();
            for k in want.as_object().unwrap().keys() {
                assert_eq!(got[k], want[k], "{stem}: {k}");
            }
            println!("{stem}: bpm {} steady {} beats {} the same", got["bpm"], got["steady"], got["beats"].as_array().unwrap().len());
            n += 1;
        }
        assert!(n > 0, "no songs in {}", dir.display());
    }
}
