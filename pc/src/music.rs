//! Music-reactive: listens to chosen music apps only (not game sound), and moves each light's color with the beat.
use crate::lights::{self, PcLight, Shape};
use crate::player::{idle_color, lock, Colors, Source};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};

pub const DEFAULT_APPS: [&str; 1] = ["Spotify.exe"];

/// How loud the music is now, 0..1 against what it has been lately, so quiet songs move the lights too
#[derive(Default)]
pub struct Meter {
    peak: f32,
    low: f32,
    pub level: f32,
}

impl Meter {
    /// Mono-mixed samples at 48 kHz; follows the bass, which is what a beat is
    pub fn feed(&mut self, samples: &[f32]) {
        if samples.is_empty() {
            return;
        }
        let sum: f32 = samples
            .iter()
            .map(|s| {
                self.low += (s - self.low) * 0.03; // about 230 Hz
                self.low * self.low
            })
            .sum();
        let rms = (sum / samples.len() as f32).sqrt();
        self.peak = (self.peak * 0.998).max(rms).max(0.004);
        let now = (rms / self.peak).clamp(0.0, 1.0);
        self.level = if now > self.level { now } else { self.level * 0.8 + now * 0.2 };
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

pub fn capture(pid: u32, on: &AtomicBool, level: &Mutex<HashMap<u32, f32>>) -> Result<(), Box<dyn std::error::Error>> {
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
            meter.level *= 0.8;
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
        lock(level).insert(pid, meter.level);
    }
    client.stop_stream()?;
    Ok(())
}

pub struct Listen {
    level: Arc<Mutex<HashMap<u32, f32>>>,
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
                    lock(&l).insert(pid, 0.0);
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
        Listen { level, on }
    }
}

impl Drop for Listen {
    fn drop(&mut self) {
        self.on.store(false, Ordering::Relaxed);
    }
}

/// The light's color, lit out from its middle as far as the music is loud
pub fn meter_colors(l: &PcLight, color: [u8; 3], level: f32) -> Vec<[u8; 3]> {
    let n = lights::bulbs(l);
    let across = l.grid.map_or(n, |(_, w)| w);
    (0..n)
        .map(|i| {
            // the backlight goes around, so it has no middle: all of it moves together
            let out = if l.shape() == Shape::Loop { 0.0 } else { ((i % across) as f32 + 0.5 - across as f32 / 2.0).abs() / (across as f32 / 2.0) };
            let lit = ((level - out) * 3.0).clamp(0.0, 1.0);
            let k = 0.08 + 0.92 * lit * (0.4 + 0.6 * level);
            color.map(|c| (c as f32 * k) as u8)
        })
        .collect()
}

impl Source for Listen {
    fn colors(&mut self, lights: &[PcLight], idle: &Value) -> Colors {
        let level = lock(&self.level).values().copied().fold(0.0, f32::max);
        lights.iter().map(|l| (l.id.clone(), meter_colors(l, idle_color(idle, &l.id), level))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bass_hit_lights_more_than_silence() {
        let mut m = Meter::default();
        let tone: Vec<f32> = (0..4800).map(|i| (i as f32 * 60.0 * std::f32::consts::TAU / 48000.0).sin() * 0.5).collect();
        m.feed(&tone);
        assert!(m.level > 0.9);
        for _ in 0..40 {
            m.feed(&vec![0.0; 1600]);
        }
        assert!(m.level < 0.05);
        let l = PcLight { id: "k".into(), name: "k".into(), device: 0, zone: 0, grid: None, leds: 10, header: true };
        let lit = |v: &Vec<[u8; 3]>| v.iter().filter(|c| c[0] > 100).count();
        assert_eq!(lit(&meter_colors(&l, [255, 0, 0], 0.0)), 0);
        assert!(lit(&meter_colors(&l, [255, 0, 0], 1.0)) >= 8);
    }
}
