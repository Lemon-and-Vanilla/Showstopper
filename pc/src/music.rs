//! Music-reactive: listens to one chosen program (so not to game sound), or to anything that plays, and moves each light's color with the beat.
use crate::effects::{chance, places, power, Tone};
use crate::lights::{PcLight, Shape};
use crate::player::{lock, still_colors, Colors, Source};
use crate::scenes::{noise, ramp};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};

pub const DEFAULT_APPS: [&str; 1] = ["Spotify.exe"];
/// Chosen instead of a program: everything this PC plays. No file can have this name.
pub const ANYTHING: &str = "*";

/// The programs to listen to, as set
pub fn apps(settings: &Value) -> Vec<String> {
    let chosen: Vec<String> = settings["music_apps"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(String::from)).collect();
    if chosen.is_empty() { DEFAULT_APPS.map(String::from).to_vec() } else { chosen }
}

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

/// Parts of Windows and of other programs, which mean nothing in a list; Discord's is heard with Discord
const PARTS: [&str; 3] = ["audiodg.exe", "msedgewebview2.exe", "discord_media.exe"];

/// The programs that have sound open now, by file name. Showstopper and the parts it runs are left out.
pub fn programs() -> Vec<String> {
    let _ = wasapi::initialize_mta();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let ours = |id: u32| {
        // a process number can be used again, so a parent chain could go round: 32 steps is plenty
        std::iter::successors(Some(sysinfo::Pid::from_u32(id)), |p| sys.process(*p)?.parent()).take(32).any(|p| p.as_u32() == std::process::id())
    };
    let ids = |i: u32| -> Result<Vec<u32>, wasapi::WasapiError> {
        let sessions = wasapi::DeviceEnumerator::new()?.get_device_collection(Direction::Render)?.get_device_at_index(i)?.get_iaudiosessionmanager()?.get_audiosessionenumerator()?;
        Ok((0..sessions.get_count()?).filter_map(|n| sessions.get_session(n).and_then(|s| s.get_process_id()).ok()).collect())
    };
    let outputs = wasapi::DeviceEnumerator::new().and_then(|e| e.get_device_collection(Direction::Render)?.get_nbr_devices()).unwrap_or(0);
    let mut names: Vec<String> = (0..outputs)
        .flat_map(|i| ids(i).unwrap_or_default())
        .filter(|id| *id != 0 && !ours(*id)) // 0 is Windows' own sounds
        .filter_map(|id| Some(sys.process(sysinfo::Pid::from_u32(id))?.name().to_string_lossy().into_owned()))
        .collect();
    names.retain(|n| !PARTS.iter().any(|p| n.eq_ignore_ascii_case(p)));
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    names
}

/// Whether this PC makes any sound just now
pub fn playing() -> bool {
    let _ = wasapi::initialize_mta();
    let peak = || wasapi::DeviceEnumerator::new()?.get_default_device(Direction::Render)?.get_audiometerinformation()?.get_peak_value();
    peak().is_ok_and(|p| p > 0.0005)
}

/// Listen to a program and its children, or (`only` false) to everything but them
pub fn capture(pid: u32, only: bool, on: &AtomicBool, level: &Mutex<HashMap<u32, Sound>>) -> Result<(), Box<dyn std::error::Error>> {
    let _ = wasapi::initialize_mta();
    let format = WaveFormat::new(32, 32, SampleType::Float, 48000, 2, None);
    let mut client = AudioClient::new_application_loopback_client(pid, only)?;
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
    /// each light's own, since each can follow a different part of the sound
    motion: HashMap<String, Motion>,
    at: Option<Instant>,
    /// when there was last something to hear
    heard: Instant,
    level: Arc<Mutex<HashMap<u32, Sound>>>,
    on: Arc<AtomicBool>,
}

impl Listen {
    pub fn start(apps: Vec<String>) -> Listen {
        let level = Arc::new(Mutex::new(HashMap::new()));
        let on = Arc::new(AtomicBool::new(true));
        let (l, o) = (level.clone(), on.clone());
        std::thread::spawn(move || {
            let anything = apps.iter().any(|a| a == ANYTHING);
            // one listener for each running music app, so a paused one doesn't hide the one playing
            while o.load(Ordering::Relaxed) {
                for pid in if anything { vec![std::process::id()] } else { processes(&apps) } {
                    if lock(&l).contains_key(&pid) {
                        continue;
                    }
                    lock(&l).insert(pid, Sound::default());
                    let (l, o) = (l.clone(), o.clone());
                    std::thread::spawn(move || {
                        let failed = capture(pid, !anything, &o, &l).is_err();
                        if failed {
                            lock(&l).insert(pid, Sound::default()); // its last loudness doesn't hang on meanwhile
                            std::thread::sleep(Duration::from_secs(5));
                        }
                        lock(&l).remove(&pid);
                    });
                }
                std::thread::sleep(Duration::from_secs(2));
            }
        });
        Listen { motion: HashMap::new(), at: None, heard: Instant::now(), level, on }
    }
}

impl Drop for Listen {
    fn drop(&mut self) {
        self.on.store(false, Ordering::Relaxed);
    }
}

/// The ways a light can show the music, by the name the screens use
pub const LOOKS: [&str; 18] = ["pulse", "spread", "bars", "mirror", "peaks", "wave", "chase", "beats", "ripple", "burst", "sparkle", "rain", "bounce", "blocks", "flames", "clouds", "meter", "swirl"];
/// Which part of the sound a light follows
pub const HEAR: [&str; 4] = ["bass", "voice", "high", "all"];

/// How long a wave takes from where it starts to the far end, seconds
const WAVE: f32 = 0.6;
/// How long a beat's ring takes to fade, and a spark, seconds
const RING: f32 = 1.1;
const SPARK: f32 = 0.45;

/// How one light shows the music
pub struct Tune {
    pub look: String,
    pub tone: Tone,
    pub hear: String,
    /// how strongly it answers: 1 is as heard
    pub gain: f32,
    /// how much of its light stays on when it's quiet, 0 to 1
    pub glow: f32,
    /// how fast what moves moves
    pub pace: f32,
    /// how bright the light is set, 0 to 1 (0 when it's off)
    pub power: f32,
}

impl Tune {
    pub fn of(l: &PcLight, v: &Value) -> Tune {
        let part = |key: &str, usual: f64, low: f64, high: f64| v[key].as_f64().unwrap_or(usual).clamp(low, high) as f32;
        Tune {
            look: v["music"].as_str().unwrap_or(usual_look(l)).into(),
            tone: Tone::of(v),
            hear: v["hear"].as_str().unwrap_or("bass").into(),
            gain: part("gain", 1.0, 0.2, 3.0),
            glow: part("glow", 0.06, 0.0, 0.6),
            pace: part("pace", 1.0, 0.25, 3.0),
            power: power(v),
        }
    }

    /// The sound as this light hears it
    fn hears(&self, s: &Sound) -> Sound {
        let top = |b: &[f32]| b.iter().copied().fold(0.0, f32::max);
        let level = match self.hear.as_str() {
            "voice" => top(&s.bands[3..6]),
            "high" => top(&s.bands[6..]),
            "all" => s.bands.iter().sum::<f32>() / BANDS as f32,
            _ => s.level,
        };
        let more = |v: f32| (v * self.gain).min(1.0);
        Sound { level: more(level), bands: s.bands.map(more), beats: s.beats }
    }
}

/// What the looks that move remember between pictures
#[derive(Default)]
pub struct Motion {
    /// (seconds ago, level), newest first
    past: VecDeque<(f32, f32)>,
    /// how far round the chase is, and the colors have drifted: 0..1
    chase: f32,
    drift: f32,
    /// the color a beat has reached, and the one it is on the way to
    hue: f32,
    next: f32,
    beats: u32,
    /// the beats still showing: (seconds ago, how strong, which)
    hits: VecDeque<(f32, f32, u32)>,
    /// for a light that doesn't follow the bass: what its part of the sound usually is, and seconds since its last hit
    usual: f32,
    rest: f32,
    count: u32,
    /// the highest each band of pitch has been, sinking slowly
    tops: [f32; BANDS],
    /// how far what drifts has drifted, and where the ball is, 0 to 1
    clock: f32,
    ball: f32,
}

impl Motion {
    fn step(&mut self, s: &Sound, t: &Tune, dt: f32) {
        self.past.iter_mut().for_each(|p| p.0 += dt * t.pace);
        self.past.push_front((0.0, s.level));
        while self.past.back().is_some_and(|p| p.0 > WAVE * 1.5) {
            self.past.pop_back();
        }
        self.chase = (self.chase + dt * t.pace * (0.12 + s.level * 0.9)).fract();
        self.drift = (self.drift + dt * t.pace * 0.06).fract();
        self.clock = (self.clock + dt * t.pace * (0.4 + s.level * 1.6)) % 3600.0;
        for (top, now) in self.tops.iter_mut().zip(s.bands) {
            *top = (*top - dt * t.pace * 0.55).max(now);
        }
        // a hit is a beat of the bass, or for the other parts of the sound a jump above what they have been
        self.rest += dt;
        let jump = s.level > self.usual + 0.25 && self.rest > 0.15;
        self.usual += (s.level - self.usual) * (dt * 3.0).min(1.0);
        let hit = if t.hear == "bass" { s.beats != self.beats && s.beats > 0 } else { jump };
        self.beats = s.beats;
        self.hits.iter_mut().for_each(|h| h.0 += dt * t.pace);
        while self.hits.back().is_some_and(|h| h.0 > RING) {
            self.hits.pop_back();
        }
        if hit {
            self.rest = 0.0;
            self.count = self.count.wrapping_add(1);
            self.next += 0.17;
            self.hits.push_front((0.0, 0.4 + 0.6 * s.level, self.count));
        }
        self.hue += (self.next - self.hue) * (dt * 14.0).min(1.0);
        self.ball += ((self.count % 2) as f32 - self.ball) * (dt * 9.0 * t.pace).min(1.0);
    }

    /// The level some seconds ago
    fn level(&self, ago: f32) -> f32 {
        self.past.iter().find(|p| p.0 >= ago).map_or(0.0, |p| p.1)
    }
}

/// How far two places on a light are apart, the short way round
fn places_apart(a: f32, b: f32, round: bool) -> f32 {
    let d = (a - b).abs();
    if round { d.min(1.0 - d) } else { d }
}

/// One light's picture. `own`: the colors picked for it, already as bright as the light is set. `s`: the sound as it
/// hears it.
pub fn picture(l: &PcLight, t: &Tune, own: &[[u8; 3]], s: &Sound, m: &Motion) -> Vec<[u8; 3]> {
    let grid = l.grid.is_some();
    let round = matches!(l.shape(), Shape::Ring | Shape::Loop);
    let look = t.look.as_str();
    places(l).into_iter().zip(own).enumerate().map(|(i, (p, own))| {
        let from_low = if round { p.out } else { p.x };
        let band = |k: f32| ((k * BANDS as f32) as usize).min(BANDS - 1);
        let bar = |v: f32| if grid { ((v - (1.0 - p.y)) * 6.0 + 0.5).clamp(0.0, 1.0) } else { v * v };
        // how hot it is here: flames climb from the bottom, or on a row of lights flare up where they stand
        let flame = noise(p.x * 6.0, p.y * 3.0 + m.clock * 2.4, m.clock) * 0.8 + s.level * 0.95 - if grid || round { (1.0 - p.y) * 0.9 } else { 0.35 };
        let bright = match look {
            "mirror" => bar(s.bands[band(p.out)]),
            "peaks" => {
                let b = band(from_low);
                // the dot over each bar stays up a while and then sinks
                let dot = if grid { (1.0 - (m.tops[b] - (1.0 - p.y)).abs() * 7.0).max(0.0) * (m.tops[b] > 0.05) as u8 as f32 } else { m.tops[b].powi(3) };
                (bar(s.bands[b]) * 0.55).max(dot)
            }
            "burst" => m.hits.iter().map(|h| {
                let from = places_apart(p.along, chance(h.2, 5), round);
                let far = if grid { (p.x - chance(h.2, 5)).hypot((p.y - chance(h.2, 6)) * 0.28) } else { from };
                (1.0 - (far - h.0 * 0.45).max(0.0) * 9.0).clamp(0.0, 1.0) * (1.0 - h.0 / RING).powi(2) * h.1
            }).fold(0.0, f32::max),
            "rain" => m.hits.iter().map(|h| {
                // each hit lets go of some drops, that fall for as long as its ring would last
                let (lane, high) = if grid { ((p.x * 22.0) as u32, 1.0 - p.y) } else if round { ((p.x > 0.5) as u32, p.out) } else { ((p.x * 10.0) as u32, 0.5) };
                let starts = chance(lane, h.2) * 0.35;
                let behind = high - (1.0 - (h.0 / RING - starts) * 1.9);
                let falls = !grid && round || chance(lane + 40, h.2) < 0.45;
                if falls && behind >= 0.0 { (1.0 - behind * 2.2).max(0.0) * h.1 } else { 0.0 }
            }).fold(0.0, f32::max),
            "bounce" => (1.0 - (from_low - m.ball).abs() * 3.4).max(0.0).powf(1.4) * (0.2 + 0.8 * s.level),
            "blocks" => {
                let mine = ((p.along * 4.0) as u32).min(3);
                m.hits.iter().filter(|h| h.2 % 4 == mine).map(|h| (1.0 - h.0 / RING) * h.1).fold(s.level * 0.15, f32::max)
            }
            "flames" => flame.clamp(0.0, 1.0),
            "clouds" => (0.15 + 0.85 * s.level) * (0.35 + 0.65 * noise(p.x * 3.0 + m.clock * 0.6, p.y * 1.5, m.clock * 0.7)),
            "spread" => ((s.level - p.out) * 3.0).clamp(0.0, 1.0) * (0.4 + 0.6 * s.level),
            "bars" => bar(s.bands[band(from_low)]),
            "wave" => m.level(p.out * WAVE).powf(1.5),
            "chase" => (1.0 - (m.chase - p.along).rem_euclid(1.0) * 2.5).max(0.0).powi(2) * (0.15 + 0.85 * s.level),
            "beats" => 0.25 + 0.75 * s.level,
            "ripple" => {
                // on a keyboard the rings are round; the rest is a line they run along
                let far = if grid { ((p.x - 0.5) * 2.0).hypot((p.y - 0.5) * 0.55) } else { p.out };
                m.hits.iter().map(|h| (1.0 - (far - h.0 * 1.5).abs() / 0.22).max(0.0) * (1.0 - h.0 / RING) * h.1).fold(0.0, f32::max)
            }
            "sparkle" => m.hits.iter().filter(|h| h.0 < SPARK && chance(i as u32, h.2) < 0.12 + 0.25 * h.1).map(|h| 1.0 - h.0 / SPARK).fold(0.0, f32::max),
            "meter" => ((s.level - from_low) * 8.0 + 0.5).clamp(0.0, 1.0) * s.level.min(0.1) * 10.0,
            "swirl" => 0.2 + 0.8 * s.level,
            _ => (s.level * 3.0).min(1.0) * (0.4 + 0.6 * s.level),
        };
        // these have colors of their own until a palette is picked
        let toned = |k: f32| t.tone.at(k).map(|c| c * t.power);
        let color = match look {
            "beats" => toned(m.hue + p.along * 0.12),
            "swirl" => toned(p.along - m.chase),
            "clouds" => toned(noise(p.x * 2.0 - m.clock * 0.4, p.y + 5.0, m.clock * 0.5) * 1.4),
            "flames" if t.tone == Tone::Own => ramp(&[[255, 20, 0], [255, 90, 0], [255, 190, 50]], flame).map(|c| c * t.power),
            "meter" if t.tone == Tone::Own => toned((1.0 - from_low) / 3.0),
            "meter" => toned(from_low * 0.9),
            _ if t.tone != Tone::Own => toned(m.drift + p.along),
            _ => own.map(f32::from),
        };
        color.map(|c| (c * (t.glow + (1.0 - t.glow) * bright)) as u8)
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
        if sound.level > 0.05 {
            self.heard = Instant::now();
        }
        let dt = self.at.replace(Instant::now()).map_or(0.0, |t| t.elapsed().as_secs_f32()).min(0.2);
        lights.iter().map(|l| {
            let v = &idle[&l.id];
            let tune = Tune::of(l, v);
            let s = tune.hears(&sound);
            let motion = self.motion.entry(l.id.clone()).or_default();
            motion.step(&s, &tune, dt);
            (l.id.clone(), picture(l, &tune, &still_colors(idle, l), &s, motion))
        }).collect()
    }

    fn quiet(&self) -> bool {
        self.heard.elapsed() > Duration::from_secs(60)
    }
}

type Draw<'a> = &'a mut dyn FnMut(f32) -> Vec<[u8; 3]>;

/// Four seconds of every look on the light `l`, with a pretend song: `film` is given each one's name and what draws it
pub fn previews(l: &PcLight, own: &[[u8; 3]], film: &mut dyn FnMut(&str, Draw)) {
    for look in LOOKS {
        let tune = Tune { look: look.into(), ..Tune::of(l, &Value::Null) };
        let tune = Tune { power: 1.0, ..tune };
        let mut m = Motion::default();
        // 120 beats a minute; each band of pitch has a tune of its own
        let song = |t: f32| {
            let since = (t * 2.0).fract();
            let band = |b: usize| (0.35 + 0.65 * chance(b as u32, (t * 4.0) as u32 % 16)) * (1.0 - 0.6 * (t * 4.0).fract());
            Sound { level: (-since * 3.2).exp(), bands: std::array::from_fn(band), beats: (t * 2.0) as u32 + 1 }
        };
        (0..60).for_each(|f| m.step(&song(f as f32 / 15.0), &tune, 1.0 / 15.0)); // as if it had been playing
        film(look, &mut |t| {
            let s = song(t + 4.0);
            m.step(&s, &tune, 1.0 / 15.0);
            picture(l, &tune, own, &s, &m)
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lights;
    use serde_json::json;

    fn tune(look: &str, more: Value) -> Tune {
        let l = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: None, leds: 10, header: true };
        let mut v = json!({"music": look, "brightness": 100});
        more.as_object().into_iter().flatten().for_each(|(k, x)| v[k] = x.clone());
        Tune::of(&l, &v)
    }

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
            picture(&l, &tune("spread", json!({})), &[[255, 0, 0]; 10], &s, &Motion::default()).iter().filter(|c| c[0] > 100).count()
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
                for colors in ["own", "rainbow", "palette"] {
                    let t = tune(look, json!({"colors": colors, "palette": ["#ff8000", "#ff00ff"]}));
                    let hush = Sound::default();
                    let (mut quiet, mut loud) = (Motion::default(), Motion::default());
                    let song = |i: u32| Sound { level: 1.0, bands: [1.0; BANDS], beats: i / 8 };
                    (0..42).for_each(|i| { quiet.step(&hush, &t, 0.033); loud.step(&song(i), &t, 0.033); });
                    let (a, b) = (picture(l, &t, &own, &hush, &quiet), picture(l, &t, &own, &song(42), &loud));
                    assert_eq!(b.len(), own.len());
                    let off = Tune { power: 0.0, ..tune(look, json!({"colors": colors})) };
                    assert_eq!(sum(&picture(l, &off, &vec![[0; 3]; own.len()], &song(42), &loud)), 0, "{look} lights a light that is off");
                    assert!(sum(&b) > sum(&a), "{look} {colors} {:?}: {} then {}", l.shape(), sum(&a), sum(&b));
                }
            }
        }
        // bars: a low note fills the keyboard's left, not its right
        let low = Sound { bands: [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], ..Default::default() };
        let p = picture(&kb, &tune("bars", json!({})), &[[255; 3]; 132], &low, &Motion::default());
        assert!(p[0][0] > 200 && p[21][0] < 40);
    }
    #[test]
    fn a_light_can_follow_its_own_part_of_the_sound() {
        let bass = Sound { level: 1.0, bands: [1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], beats: 1 };
        let hears = |more| tune("pulse", more).hears(&bass).level;
        assert_eq!((hears(json!({})), hears(json!({"hear": "voice"})), hears(json!({"hear": "high"})), hears(json!({"hear": "all"}))), (1.0, 0.0, 0.0, 0.25));
        assert_eq!(hears(json!({"hear": "all", "gain": 2})), 0.5);
        assert_eq!(hears(json!({"gain": 0.5})), 0.5);
        // one that follows the voice answers when it starts, not to the bass
        let (t, mut m) = (tune("ripple", json!({"hear": "voice"})), Motion::default());
        (0..30).for_each(|i| m.step(&t.hears(&Sound { beats: i, ..bass.clone() }), &t, 0.033));
        assert!(m.hits.is_empty());
        m.step(&t.hears(&Sound { bands: [1.0; BANDS], ..bass.clone() }), &t, 0.033);
        assert_eq!(m.hits.len(), 1);
    }
}
