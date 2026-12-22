//! Music-reactive: listens to chosen music apps only (not game sound), and moves each light's color with the beat.
use crate::lights::{self, PcLight, Shape};
use crate::player::{idle_colors, lock, Colors, Source};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};

pub const DEFAULT_APPS: [&str; 1] = ["Spotify.exe"];

/// The middle of each band of pitch, from bass to treble, in Hz
const PITCHES: [f32; BANDS] = [60.0, 120.0, 250.0, 500.0, 1000.0, 2200.0, 4800.0, 9500.0];
pub const BANDS: usize = 8;

/// What the music is doing now
#[derive(Clone, Default)]
pub struct Sound {
    /// how loud the bass is, 0..1 against what it has been lately, so quiet songs move the lights too
    pub level: f32,
    /// the same for each band of pitch
    pub bands: [f32; BANDS],
    /// beats heard so far
    pub beats: u32,
}

/// Works that out from the samples
#[derive(Default)]
pub struct Meter {
    peak: f32,
    low: f32,
    /// two samples of memory for each band's filter, and the band's own peak
    memory: [[f32; 2]; BANDS],
    peaks: [f32; BANDS],
    usual: f32,
    since_beat: usize,
    pub sound: Sound,
}

impl Meter {
    /// Mono-mixed samples at 48 kHz; the level follows the bass, which is what a beat is
    pub fn feed(&mut self, samples: &[f32]) {
        if samples.is_empty() {
            return;
        }
        let n = samples.len() as f32;
        let ease = |was: f32, now: f32| if now > was { now } else { was * 0.8 + now * 0.2 };
        let mut sum = 0.0;
        for s in samples {
            self.low += (s - self.low) * 0.03; // about 230 Hz
            sum += self.low * self.low;
        }
        let rms = (sum / n).sqrt();
        self.peak = (self.peak * 0.998).max(rms).max(0.004);
        let now = (rms / self.peak).clamp(0.0, 1.0);
        self.sound.level = ease(self.sound.level, now);
        // a beat: the bass jumps above what it has been over the last second, not twice within a fifth of a second
        self.since_beat += samples.len();
        if now > 0.45 && rms > self.usual * 1.4 && self.since_beat > 48000 / 5 {
            self.sound.beats = self.sound.beats.wrapping_add(1);
            self.since_beat = 0;
        }
        self.usual += (rms - self.usual) * (n / 48000.0).min(1.0);
        for (b, pitch) in PITCHES.iter().enumerate() {
            // a band-pass filter (the usual "biquad" recipe, about an octave wide)
            let (sin, cos) = (pitch / 48000.0 * std::f32::consts::TAU).sin_cos();
            let alpha = sin / 2.8;
            let (k, a1, a2) = (alpha / (1.0 + alpha), -2.0 * cos / (1.0 + alpha), (1.0 - alpha) / (1.0 + alpha));
            let [mut z1, mut z2] = self.memory[b];
            let mut sum = 0.0;
            for s in samples {
                let y = k * s + z1;
                z1 = z2 - a1 * y;
                z2 = -k * s - a2 * y;
                sum += y * y;
            }
            self.memory[b] = [z1, z2];
            let rms = (sum / n).sqrt();
            self.peaks[b] = (self.peaks[b] * 0.998).max(rms).max(self.peak * 0.05); // near-silence isn't blown up
            self.sound.bands[b] = ease(self.sound.bands[b], (rms / self.peaks[b]).clamp(0.0, 1.0));
        }
    }
}

/// The top process of each running app with this exe name (its children are captured with it)
fn processes(apps: &[String]) -> Vec<u32> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let named = |p: &sysinfo::Process| apps.iter().any(|a| p.name().eq_ignore_ascii_case(a));
    sys.processes()
        .values()
        .filter(|p| named(p) && !p.parent().and_then(|id| sys.process(id)).is_some_and(named))
        .map(|p| p.pid().as_u32())
        .collect()
}

pub fn capture(pid: u32, on: &AtomicBool, level: &Mutex<HashMap<u32, Sound>>) -> Result<(), Box<dyn std::error::Error>> {
    let _ = wasapi::initialize_mta();
    let format = WaveFormat::new(32, 32, SampleType::Float, 48000, 2, None);
    let mut client = AudioClient::new_application_loopback_client(pid, true)?;
    client.initialize_client(&format, Direction::Capture, StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 }, None)?;
    let event = client.set_get_eventhandle()?;
    let reader = client.get_audiocaptureclient()?;
    client.start_stream()?;
    let (mut bytes, mut meter, mut silent) = (VecDeque::<u8>::new(), Meter::default(), 0);
    while on.load(Ordering::Relaxed) && silent < 100 {
        // no event within the wait is silence, not an error; after ~10 s the app is looked for again
        if event.wait_for_event(100).is_err() {
            silent += 1;
            meter.sound.level *= 0.8;
            meter.sound.bands.iter_mut().for_each(|b| *b *= 0.8);
        } else {
            silent = 0;
        }
        while reader.get_next_packet_size()?.unwrap_or(0) > 0 {
            reader.read_from_device_to_deque(&mut bytes)?;
        }
        let whole = bytes.len() / 8 * 8;
        let data: Vec<u8> = bytes.drain(..whole).collect();
        let mono: Vec<f32> = data.chunks_exact(8).map(|f| (f32::from_le_bytes(f[..4].try_into().unwrap()) + f32::from_le_bytes(f[4..].try_into().unwrap())) / 2.0).collect();
        meter.feed(&mono);
        lock(level).insert(pid, meter.sound.clone());
    }
    client.stop_stream()?;
    Ok(())
}

pub struct Listen {
    motion: Motion,
    level: Arc<Mutex<HashMap<u32, Sound>>>,
    on: Arc<AtomicBool>,
}

impl Listen {
    pub fn start(apps: Vec<String>) -> Listen {
        let level = Arc::new(Mutex::new(HashMap::new()));
        let on = Arc::new(AtomicBool::new(true));
        let (l, o) = (level.clone(), on.clone());
        std::thread::spawn(move || {
            // one listener for each running music app, so a paused one doesn't hide the one playing
            while o.load(Ordering::Relaxed) {
                for pid in processes(&apps) {
                    if lock(&l).contains_key(&pid) {
                        continue;
                    }
                    lock(&l).insert(pid, Sound::default());
                    let (l, o) = (l.clone(), o.clone());
                    std::thread::spawn(move || {
                        let failed = capture(pid, &o, &l).is_err();
                        if failed {
                            std::thread::sleep(Duration::from_secs(5));
                        }
                        lock(&l).remove(&pid);
                    });
                }
                std::thread::sleep(Duration::from_secs(2));
            }
        });
        Listen { motion: Motion::default(), level, on }
    }
}

impl Drop for Listen {
    fn drop(&mut self) {
        self.on.store(false, Ordering::Relaxed);
    }
}

/// The ways a light can show the music, by the name the screens use
pub const LOOKS: [&str; 6] = ["pulse", "spread", "bars", "wave", "chase", "beats"];

/// How long a wave takes from where it starts to the far end, seconds
const WAVE: f32 = 0.6;

/// What the looks that move remember between pictures
#[derive(Default)]
pub struct Motion {
    at: Option<Instant>,
    /// (seconds ago, level), newest first
    past: VecDeque<(f32, f32)>,
    /// how far round the chase is, and the colors have drifted: 0..1
    chase: f32,
    drift: f32,
    /// the color a beat has reached, and the one it is on the way to
    hue: f32,
    next: f32,
    beats: u32,
}

impl Motion {
    fn step(&mut self, s: &Sound, dt: f32) {
        self.past.iter_mut().for_each(|p| p.0 += dt);
        self.past.push_front((0.0, s.level));
        while self.past.back().is_some_and(|p| p.0 > WAVE * 1.5) {
            self.past.pop_back();
        }
        self.chase = (self.chase + dt * (0.12 + s.level * 0.9)).fract();
        self.drift = (self.drift + dt * 0.06).fract();
        if s.beats != self.beats {
            self.beats = s.beats;
            self.next += 0.17;
        }
        self.hue += (self.next - self.hue) * (dt * 14.0).min(1.0);
    }

    /// The level some seconds ago
    fn level(&self, ago: f32) -> f32 {
        self.past.iter().find(|p| p.0 >= ago).map_or(0.0, |p| p.1)
    }
}

/// A full, bright color; `hue` goes round once from 0 to 1
fn hue(hue: f32) -> [f32; 3] {
    [0.0, 1.0 / 3.0, 2.0 / 3.0].map(|k| (((hue - k).rem_euclid(1.0) - 0.5).abs() * 6.0 - 1.0).clamp(0.0, 1.0) * 255.0)
}

/// One light's picture. `own`: the colors picked for it, already as bright as the light is set. `rainbow`: use moving
/// rainbow colors instead. `power`: how bright the light is set, 0 to 1 (0 when it's off).
pub fn picture(l: &PcLight, look: &str, rainbow: bool, power: f32, own: &[[u8; 3]], s: &Sound, m: &Motion) -> Vec<[u8; 3]> {
    let (n, grid) = (own.len(), l.grid.is_some());
    let round = matches!(l.shape(), Shape::Ring | Shape::Loop);
    lights::spots(l).into_iter().zip(own).enumerate().map(|(i, ((x, y), own))| {
        let (x, y, round_at) = (x as f32, y as f32, (i as f32 + 0.5) / n as f32);
        // how far from where the sound starts: the bottom of a light that goes round (climbing both sides), else the middle
        let out = match l.shape() {
            Shape::Loop => {
                // the bottom's middle is not halfway along: it is where x is 0.5 and y is 1
                let wide = 16.0 / 9.0;
                let way = if y >= 1.0 { (x - 0.5).abs() * wide } else if y <= 0.0 { wide / 2.0 + 1.0 + (0.5 - (x - 0.5).abs()) * wide } else { wide / 2.0 + 1.0 - y };
                way / (wide + 1.0)
            }
            Shape::Ring => 1.0 - y,
            _ => (x - 0.5).abs() * 2.0,
        };
        let along = if round { round_at } else { x };
        let bright = match look {
            "spread" => ((s.level - out) * 3.0).clamp(0.0, 1.0) * (0.4 + 0.6 * s.level),
            "bars" => {
                let pitch = if round { out } else { x };
                let v = s.bands[((pitch * BANDS as f32) as usize).min(BANDS - 1)];
                if grid { ((v - (1.0 - y)) * 6.0 + 0.5).clamp(0.0, 1.0) } else { v * v }
            }
            "wave" => m.level(out * WAVE).powf(1.5),
            "chase" => (1.0 - (m.chase - along).rem_euclid(1.0) * 2.5).max(0.0).powi(2) * (0.15 + 0.85 * s.level),
            "beats" => 0.25 + 0.75 * s.level,
            _ => (s.level * 3.0).min(1.0) * (0.4 + 0.6 * s.level),
        };
        let color = match look {
            "beats" => hue(m.hue + along * 0.12).map(|c| c * power),
            _ if rainbow => hue(m.drift + along).map(|c| c * power),
            _ => own.map(f32::from),
        };
        color.map(|c| (c * (0.06 + 0.94 * bright)) as u8)
    }).collect()
}

/// What a light does until something is picked for it: the backlight moves all together, the rest lights up outward
pub fn usual_look(l: &PcLight) -> &'static str {
    if l.shape() == Shape::Loop { "pulse" } else { "spread" }
}

impl Source for Listen {
    fn colors(&mut self, lights: &[PcLight], idle: &Value) -> Colors {
        // the app that is loudest leads
        let sound = lock(&self.level).values().max_by(|a, b| a.level.total_cmp(&b.level)).cloned().unwrap_or_default();
        let dt = self.motion.at.replace(Instant::now()).map_or(0.0, |t| t.elapsed().as_secs_f32()).min(0.2);
        self.motion.step(&sound, dt);
        lights.iter().map(|l| {
            let v = &idle[&l.id];
            let look = v["music"].as_str().unwrap_or(usual_look(l));
            let power = if v["on"] == false { 0.0 } else { v["brightness"].as_f64().unwrap_or(60.0).clamp(0.0, 100.0) as f32 / 100.0 };
            (l.id.clone(), picture(l, look, v["rainbow"] == true, power, &idle_colors(idle, l), &sound, &self.motion))
        }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, n: usize) -> Vec<f32> {
        (0..n).map(|i| (i as f32 * hz * std::f32::consts::TAU / 48000.0).sin() * 0.5).collect()
    }

    #[test]
    fn a_bass_hit_lights_more_than_silence() {
        let mut m = Meter::default();
        m.feed(&tone(60.0, 4800));
        assert!(m.sound.level > 0.9);
        for _ in 0..40 {
            m.feed(&vec![0.0; 1600]);
        }
        assert!(m.sound.level < 0.05);
        let l = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: None, leds: 10, header: true };
        let lit = |level: f32| {
            let s = Sound { level, ..Default::default() };
            picture(&l, "spread", false, 1.0, &[[255, 0, 0]; 10], &s, &Motion::default()).iter().filter(|c| c[0] > 100).count()
        };
        assert_eq!(lit(0.0), 0);
        assert!(lit(1.0) >= 7, "{}", lit(1.0));
    }

    #[test]
    fn pitches_land_in_their_own_band_and_beats_are_counted() {
        for (b, hz) in PITCHES.iter().enumerate() {
            let mut m = Meter::default();
            (0..20).for_each(|_| m.feed(&tone(*hz, 4800)));
            let energy = m.peaks;
            let top = (0..BANDS).max_by(|x, y| energy[*x].total_cmp(&energy[*y])).unwrap();
            assert_eq!(top, b, "{hz} Hz: {energy:?}");
        }
        // 120 beats a minute for 10 seconds, in the 10 ms pieces Windows gives
        let mut m = Meter::default();
        for i in 0..1000 {
            let loud = if i % 50 < 8 { 1.0 } else { 0.02 };
            let part: Vec<f32> = (0..480).map(|k| ((i * 480 + k) as f32 * 60.0 * std::f32::consts::TAU / 48000.0).sin() * 0.5 * loud).collect();
            m.feed(&part);
        }
        assert!((18..=21).contains(&m.sound.beats), "{} beats", m.sound.beats);
    }

    #[test]
    fn every_look_draws_every_light_and_follows_the_sound() {
        let kb = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: Some((6, 22)), leds: 112, header: false };
        let fan = PcLight { grid: None, leds: 16, header: true, ..kb.clone() };
        let back = PcLight { grid: None, leds: 10, device: lights::OFF_BOARD, ..kb.clone() };
        let sum = |p: &Vec<[u8; 3]>| p.iter().map(|c| c.iter().map(|v| *v as u32).sum::<u32>()).max().unwrap(); // the brightest light
        for l in [&kb, &fan, &back] {
            let own = vec![[200, 100, 50]; lights::bulbs(l)];
            for look in LOOKS {
                for rainbow in [false, true] {
                    let (mut quiet, mut loud) = (Motion::default(), Motion::default());
                    let (hush, song) = (Sound::default(), Sound { level: 1.0, bands: [1.0; BANDS], beats: 3 });
                    (0..40).for_each(|_| { quiet.step(&hush, 0.033); loud.step(&song, 0.033); });
                    let (a, b) = (picture(l, look, rainbow, 1.0, &own, &hush, &quiet), picture(l, look, rainbow, 1.0, &own, &song, &loud));
                    assert_eq!(b.len(), own.len());
                    let off = picture(l, look, rainbow, 0.0, &vec![[0; 3]; own.len()], &song, &loud);
                    assert_eq!(sum(&off), 0, "{look} lights a light that is off");
                    assert!(sum(&b) > sum(&a), "{look} {rainbow} {:?}: {} then {}", l.shape(), sum(&a), sum(&b));
                }
            }
        }
        // bars: a low note fills the keyboard's left, not its right
        let low = Sound { bands: [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], ..Default::default() };
        let p = picture(&kb, "bars", false, 1.0, &[[255; 3]; 132], &low, &Motion::default());
        assert!(p[0][0] > 200 && p[21][0] < 40);
    }
}
