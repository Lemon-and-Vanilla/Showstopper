//! What the PC lights show at each moment, and the thread that sends it to OpenRGB.
//! Priority: screen-following or music, then a house show, then a show played here, then each light's own color.
use crate::effects::Live;
use crate::lights::{self, PcLight};
use crate::orgb::{Client, Device};
use crate::store::Store;
use serde_json::{json, Value};
use showstopper_engine::{blend_frames, loop_fade, render, show_lights, Frame, Geometry, Music};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub type Colors = HashMap<String, Vec<[u8; 3]>>;

/// How far apart two clocks on the same show can be, seconds
const NEAR: f64 = 0.5;

pub struct Play {
    pub show: Value,
    pub show_id: String,
    pub geom: Geometry,
    pub music: Option<Music>,
    /// layout fixture id -> PC light id
    pub targets: HashMap<String, String>,
    pub start: Instant,
    /// position in the show at `start`, seconds
    pub from: f64,
    pub looping: bool,
    pub part: Option<(f64, f64)>,
    pub output: bool,
    /// the clock was set back to the start because the show came round, not because someone went there
    again: bool,
    /// what repeats, and how its end goes on while the start fades in over it
    tail: Option<((f64, f64), Tail)>,
}

/// The end of what repeats, going on: the show with its last clips made longer, or the last moment held still
enum Tail {
    Moving(Value),
    Still,
}

/// The show as if what plays at `b` went on for `f` seconds more
fn going_on(show: &Value, b: f64, f: f64) -> Tail {
    let mut show = show.clone();
    let Some(clips) = show["clips"].as_array_mut() else { return Tail::Still };
    clips.retain(|c| c["start"].as_f64().is_some_and(|s| s < b));
    for c in clips {
        let (start, dur) = (c["start"].as_f64().unwrap_or(0.0), c["dur"].as_f64().unwrap_or(0.0));
        let (end, longer) = (start + dur, b + f - start);
        if end < b - 0.02 || end >= b + f || c["fadeOut"].as_f64().unwrap_or(0.0) > 0.0 {
            continue;
        }
        // what these show depends on how long the clip is: made longer, they would jump back a little
        if c["curve"].as_str().is_some_and(|k| k != "flat") || matches!(c["effect"].as_str(), Some("wipe" | "fade")) {
            return Tail::Still;
        }
        // a curve's points are placed by the share of its length
        for p in c["points"].as_array_mut().into_iter().flatten() {
            if let Some(t) = p["t"].as_f64() {
                p["t"] = (t * dur / longer).into();
            }
        }
        c["dur"] = longer.into();
    }
    Tail::Moving(show)
}

impl Play {
    pub fn new(show: Value, layout: &Value, groups: &[Value], analysis: Option<&Value>, rooms: Option<&HashMap<String, Value>>) -> Result<Play, String> {
        let ids = show_lights(&show, layout, groups, rooms).map_err(|e| e.0)?;
        let geom = Geometry::new(layout, groups, None, Some(&ids)).map_err(|e| e.0)?;
        let targets = geom
            .fixtures
            .iter()
            .filter_map(|f| Some((f["id"].as_str()?.to_string(), f.get("deviceId").unwrap_or(&f["id"]).as_str()?.to_string())))
            .collect();
        let show_id = show["id"].as_str().unwrap_or("").to_string();
        // the server answers {"analysis": {...}}; what is stored here is the inside of that
        let music = analysis.map(|a| a.get("analysis").unwrap_or(a)).and_then(|a| Music::new(a).ok());
        Ok(Play { show, show_id, geom, music, targets, start: Instant::now(), from: 0.0, looping: false, part: None, output: true, again: false, tail: None })
    }

    pub fn duration(&self) -> f64 {
        self.show["duration"].as_f64().filter(|d| *d > 0.0).unwrap_or(60.0)
    }

    /// The position now, or None once a show that doesn't repeat is over
    pub fn position(&self, now: Instant) -> Option<f64> {
        let t = self.from + now.saturating_duration_since(self.start).as_secs_f64();
        if let Some((a, b)) = self.part.filter(|(a, b)| b > a) {
            return Some(if t < b { t } else { a + (t - b) % (b - a) });
        }
        if t < self.duration() {
            Some(t)
        } else if self.looping {
            Some(t % self.duration())
        } else {
            None
        }
    }

    /// The colors at position `t`, by PC light id
    pub fn colors(&mut self, t: f64) -> Result<Colors, String> {
        let frame = self.frame(t)?;
        Ok(frame.px.into_iter().filter_map(|(f, px)| Some((self.targets.get(&f)?.clone(), px))).collect())
    }

    /// The frame at position `t`, by layout fixture id
    pub fn frame(&mut self, t: f64) -> Result<Frame, String> {
        let Some((a, b)) = self.span() else { return self.draw(&self.show, t) };
        // asked for a moment just past the end: it has come round by then
        let (t, past) = if t >= b { (a + (t - b) % (b - a), true) } else { (t, false) };
        let frame = self.draw(&self.show, t)?;
        // Both the end and the start keep moving while one fades into the other. (The engine's own blend fades into the
        // opening picture standing still, so everything stopped for a moment before each repeat.)
        let f = loop_fade(&self.show).min((b - a) / 2.0);
        if !(a..a + f).contains(&t) || !(past || self.came_round(Instant::now())) {
            return Ok(frame);
        }
        if self.tail.as_ref().is_none_or(|x| x.0 != (a, b)) {
            self.tail = Some(((a, b), going_on(&self.show, b, f)));
        }
        let end = match &self.tail.as_ref().unwrap().1 {
            Tail::Moving(show) => self.draw(show, t + b - a)?,
            Tail::Still => self.draw(&self.show, b - 0.001)?,
        };
        blend_frames(&end, &frame, (t - a) / f).map_err(|e| e.0)
    }

    fn draw(&self, show: &Value, t: f64) -> Result<Frame, String> {
        render(show, &self.geom, t, self.music.as_ref(), None).map_err(|e| e.0)
    }

    /// What repeats: start and end, seconds
    fn span(&self) -> Option<(f64, f64)> {
        self.part.filter(|(a, b)| b > a).or(self.looping.then(|| (0.0, self.duration())))
    }

    /// Whether it has repeated by now, or is about to (the editor's own clock can be a moment ahead)
    fn came_round(&self, now: Instant) -> bool {
        let t = self.from + now.saturating_duration_since(self.start).as_secs_f64();
        self.again || self.span().is_some_and(|(_, b)| t >= b - NEAR)
    }

    /// Set the clock. The editor sets it back to the start itself each time a part repeats, and nudges it to stay with the
    /// music: neither is someone going elsewhere in the show.
    pub fn seek(&mut self, t: f64) {
        let now = Instant::now();
        self.again = self.span().zip(self.position(now)).is_some_and(|((a, b), was)| {
            (t - was).abs() < NEAR && self.came_round(now) || (t + b - a - was).abs() < NEAR
        });
        (self.from, self.start) = (t, now);
    }
}

/// Something that makes its own pictures (screen-following, music): colors for the lights given
pub trait Source: Send {
    fn colors(&mut self, lights: &[PcLight], idle: &Value) -> Colors;
    /// Its settings were changed
    fn watch(&mut self, _screen: &Value) {}
    /// What it sees, for the screens
    fn picture(&self) -> Option<Value> {
        None
    }
    /// Whether it has had nothing to show for a while
    fn quiet(&self) -> bool {
        false
    }
}

/// How a light shows itself when it is looked for
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Try {
    /// a spot of light goes round it
    Round,
    /// all of it blinks, and every other light is dark
    Blink,
    /// all of it is white, to set how its colors mix
    White,
    /// only this bulb is on, and every other light is dark
    One(usize),
}

pub struct Test {
    pub id: String,
    pub how: Try,
    pub until: Instant,
}

impl Test {
    /// `ms`: the time, for what moves
    pub fn show(&self, ms: u64, out: &mut Colors) {
        if !out.contains_key(&self.id) {
            return; // it was unplugged or switched off meanwhile: the others aren't kept dark for it
        }
        if !matches!(self.how, Try::Round | Try::White) {
            out.iter_mut().filter(|(id, _)| **id != self.id).for_each(|(_, px)| px.fill([0; 3]));
        }
        let Some(px) = out.get_mut(&self.id) else { return };
        let n = px.len() as f32;
        // once round in two seconds, gliding from one bulb to the next
        let (at, wide) = ((ms % 2000) as f32 / 2000.0 * n, (n / 10.0).max(1.0));
        for (i, c) in px.iter_mut().enumerate() {
            let d = (i as f32 - at).rem_euclid(n);
            let k = match self.how {
                Try::Round => (1.0 - d.min(n - d) / wide).max(0.0),
                Try::White => 1.0,
                Try::Blink => (ms % 1000 < 500) as u8 as f32,
                Try::One(one) => (i == one) as u8 as f32,
            };
            *c = [(k * 255.0) as u8; 3];
        }
    }
}

#[derive(Default)]
pub struct State {
    pub devices: Vec<Device>,
    pub lights: Vec<PcLight>,
    pub connected: bool,
    /// whether the strip behind the monitor is answering
    pub backlight: bool,
    /// the mouse with the firmware that doesn't save is plugged in (`mouse`)
    pub mouse: bool,
    /// its settings as they are now, for the settings page
    pub mouse_set: Value,
    pub local: Option<Play>,
    pub house: Option<Play>,
    /// whether the server answered last time it was asked
    pub server_online: bool,
    /// what listens to music or watches the screen, by the mode it is for, while a light has that mode
    pub sources: BTreeMap<&'static str, Box<dyn Source>>,
    /// what the lights show right now, one color per bulb
    pub now: Colors,
    /// set to have the light list and header sizes worked out again
    pub rescan: bool,
    /// a light being looked for or tried out
    pub test: Option<Test>,
    /// a look was just put on: what the lights showed before, since when, and how many seconds it takes to change
    pub fade: Option<(Colors, Instant, f32)>,
    /// when the owner last changed something, and when looks that take turns change next
    pub touched: Option<Instant>,
    pub next_look: Option<Instant>,
    /// what moving lights remember
    pub live: Live,
    /// a color the owner asked to have saved in the mouse, once
    pub mouse_color: Option<[u8; 3]>,
}

pub struct App {
    pub store: Mutex<Store>,
    pub state: Mutex<State>,
    /// brings the window up (set once the tray app is running)
    pub show_window: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>>,
    /// makes the menu by the clock again, for the looks in it
    pub menu: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>>,
}

pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn rgb(hex: &str) -> Option<[u8; 3]> {
    let h = hex.trim_start_matches('#');
    let part = |i: usize| u8::from_str_radix(h.get(i..i + 2)?, 16).ok();
    Some([part(0)?, part(2)?, part(4)?])
}

/// The color a light sits on when nothing plays: what was picked for it, or a warm amber
pub fn idle_color(idle: &Value, id: &str) -> [u8; 3] {
    let v = &idle[id];
    if v["on"] == false {
        return [0; 3];
    }
    let c = v["color"].as_str().and_then(rgb).unwrap_or([255, 140, 50]);
    let k = v["brightness"].as_f64().unwrap_or(60.0).clamp(0.0, 100.0) / 100.0;
    c.map(|x| (x as f64 * k).round() as u8)
}

/// Its colors made stronger or paler, by the owner's percentage for the light (100: as they are, 0: white). The
/// strongest part of a color stays, so it doesn't get darker or brighter.
pub fn saturate(v: &Value, px: &mut [[u8; 3]]) {
    let k = v["saturation"].as_f64().unwrap_or(100.0).clamp(0.0, 200.0) / 100.0;
    if k != 1.0 {
        px.iter_mut().for_each(|c| *c = c.map(|x| { let top = c[0].max(c[1]).max(c[2]) as f64; (top - (top - x as f64) * k).round() as u8 }));
    }
}

/// A light's colors at rest: the owner's design for it, or its one color
pub fn still_colors(idle: &Value, l: &PcLight) -> Vec<[u8; 3]> {
    let (v, n) = (&idle[&l.id], lights::bulbs(l));
    let design = v["px"].as_array().filter(|p| v["painted"] == true && !p.is_empty());
    let Some(px) = design else { return vec![idle_color(idle, &l.id); n] };
    if v["on"] == false {
        return vec![[0; 3]; n];
    }
    let k = v["brightness"].as_f64().unwrap_or(60.0).clamp(0.0, 100.0) / 100.0;
    // one made for another number of lights is stretched to fit
    (0..n).map(|i| px[i * px.len() / n].as_str().and_then(rgb).unwrap_or([0; 3]).map(|x| (x as f64 * k).round() as u8)).collect()
}

/// What a light does when no show plays: "off" (its own colors), "screen" or "music". `all`: the mode of the lights without one of their own
pub fn mode_of<'a>(idle: &'a Value, all: &'a Value, id: &str) -> &'a str {
    idle[id]["mode"].as_str().or(all.as_str()).unwrap_or("off")
}

impl State {
    pub fn online(&self, l: &PcLight) -> bool {
        if l.id == crate::mouse::LIGHT { self.mouse } else if l.device == lights::OFF_BOARD { self.backlight } else { self.connected }
    }
}

impl App {
    pub fn menu_changed(&self) {
        if let Some(again) = self.menu.get() {
            again();
        }
    }

    /// One tick: what every light shows now
    pub fn tick(&self) -> Colors {
        let (idle, desk, layout, settings) = {
            let store = lock(&self.store);
            let desk = Some(store.data["desk_fx"].clone()).filter(|d| d["on"] == true);
            let layout = desk.as_ref().map(|_| store.data["layout"].clone()).unwrap_or_default();
            (store.data["idle"].clone(), desk, layout, store.data["settings"].clone())
        };
        let away = settings["away"].as_f64().unwrap_or(0.0);
        let mut st = lock(&self.state);
        let State { local, house, sources, lights, live, devices, .. } = &mut *st;
        let mut out = live.resting(lights, &idle, desk.as_ref().map(|d| (d, &layout)), |l| {
            let mut px = still_colors(&idle, l);
            lights::settle(devices.iter().find(|d| d.index == l.device), l, &mut px);
            px
        });
        let now = Instant::now();
        let mut playing = false;
        for (slot, theirs) in [(local, false), (house, true)] {
            let Some(play) = slot else { continue };
            // a house show past its end holds its last picture: the server says "stop" or what comes next in a moment
            match play.position(now).or(theirs.then(|| play.duration() - 0.001)) {
                None => *slot = None,
                Some(t) if play.output => match play.colors(t) {
                    Ok(c) => {
                        playing = true;
                        c.into_iter().filter(|(id, _)| out.contains_key(id)).collect::<Vec<_>>().into_iter().for_each(|(id, px)| {
                            out.insert(id, px);
                        });
                    }
                    Err(_) => *slot = None, // a show the engine can't draw is stopped
                },
                Some(_) => {}
            }
        }
        // a show wins over screen-following and music: they come back after it
        let mut quiet = true;
        let free = house.is_none() && !playing;
        for mode in ["screen", "music"] {
            let mine: Vec<PcLight> = lights.iter().filter(|l| mode_of(&idle, &settings["mode"], &l.id) == mode).cloned().collect();
            if mine.is_empty() {
                sources.remove(mode);
                continue;
            }
            let source = sources.entry(mode).or_insert_with(|| match mode {
                "screen" => Box::new(crate::follow::Follow::start(crate::follow::Watch::of(&settings["screen"]))),
                _ => Box::new(crate::music::Listen::start(crate::music::apps(&settings))),
            });
            if free {
                out.extend(source.colors(&mine, &idle));
                quiet &= source.quiet();
            }
        }
        let typing = lights.iter().find(|l| l.grid.is_some() && (idle[&l.id]["typing"]["kind"].is_string() || !crate::effects::picked(&idle[&l.id]).is_empty())).filter(|_| !playing);
        match typing.and_then(|l| Some((l, out.get_mut(&l.id)?))) {
            Some((l, px)) => {
                let names = || devices.iter().find(|d| d.index == l.device).and_then(|d| lights::key_names(d, l)).unwrap_or_default();
                live.typing(l, &idle[&l.id], names, px);
            }
            None => live.forget_keys(),
        }
        out.iter_mut().for_each(|(id, px)| saturate(&idle[id], px)); // before the fade: what it comes from had it already
        if let Some((before, since, secs)) = &st.fade {
            let k = since.elapsed().as_secs_f32() / secs.max(0.01);
            for (id, px) in out.iter_mut() {
                let Some(b) = before.get(id).filter(|b| b.len() == px.len() && k < 1.0) else { continue };
                px.iter_mut().zip(b).for_each(|(c, b)| *c = [0, 1, 2].map(|i| (b[i] as f32 + (c[i] as f32 - b[i] as f32) * k) as u8));
            }
            if k >= 1.0 {
                st.fade = None;
            }
        }
        // nobody there: the lights fade out, but not under a show, a film or a song
        let here = st.live.presence(if playing || !quiet { 0.0 } else { away });
        if here < 1.0 {
            out.values_mut().flatten().for_each(|c| *c = c.map(|v| (v as f32 * here) as u8));
        }
        if let Some(test) = st.test.as_ref().filter(|t| t.until > now) {
            test.show(crate::store::now_ms(), &mut out);
        }
        st.now = out.clone();
        out
    }

    /// A light's colors in the order of its LEDs
    pub fn wired(&self, l: &PcLight, colors: &[[u8; 3]]) -> Vec<[u8; 3]> {
        let store = lock(&self.store);
        let v = &store.data["idle"][&l.id];
        let mut out = match l.shape() {
            lights::Shape::Ring | lights::Shape::Loop => lights::wired(colors, v["turn"].as_u64().unwrap_or(0) as usize, v["flip"] == true),
            _ => colors.to_vec(),
        };
        // lights that mix white with a tint of their own: how much of each color they get, in percent
        if let Some(tint) = v["tint"].as_array().filter(|t| t.len() == 3) {
            let k = [0, 1, 2].map(|i| tint[i].as_f64().unwrap_or(100.0).clamp(0.0, 100.0) / 100.0);
            out.iter_mut().for_each(|c| *c = [0, 1, 2].map(|i| (c[i] as f64 * k[i]).round() as u8));
        }
        out
    }

    /// Look at OpenRGB's devices and get ours ready. Orders go by a device's number, and when the list changes a number can
    /// become the mouse's: so before each one, and if it did, this stops and the next turn looks again.
    fn scan(&self, client: &mut Client) -> std::io::Result<()> {
        let counts = lock(&self.store).data["settings"]["zones"].as_object().cloned().unwrap_or_default();
        let mut devices = client.devices()?;
        {
            let mut store = lock(&self.store);
            let known = store.data["settings"]["keyboard"].as_str().map(String::from);
            let now = lights::keep_keyboard(&mut devices, known.as_deref());
            let mut owners = store.data["settings"]["plugs"].as_object().cloned().unwrap_or_default();
            let new_plug = lights::keep_plugs(&mut devices, &mut owners);
            // the first one ever: while it is away another stands in, and gives way again
            let new_keyboard = now.is_some() && known.is_none();
            if new_keyboard {
                store.data["settings"]["keyboard"] = json!(now);
            }
            if new_plug {
                store.data["settings"]["plugs"] = Value::Object(owners.clone());
            }
            if new_keyboard || new_plug {
                let _ = store.save();
            }
        }
        let mut changed = false;
        // only devices with a light of ours are taken over
        for l in lights::lights(&devices, &counts) {
            let Some(d) = devices.iter().find(|d| d.index == l.device) else { continue };
            if !d.paintable() {
                if !client.still(d)? {
                    return Ok(());
                }
                client.go_direct(d)?;
                changed = true;
            }
            if l.header && d.zones[l.zone].count != l.leds {
                if !client.still(d)? {
                    return Ok(());
                }
                client.resize(d, l.zone, l.leds)?;
                changed = true;
            }
        }
        // a header switched off here: black it out, then give it no length
        for h in lights::headers(&devices, &counts).into_iter().filter(|h| h.leds == 0 && counts.contains_key(&h.id)) {
            let Some(d) = devices.iter().find(|d| d.index == h.device && d.zones[h.zone].count > 0) else { continue };
            if !client.still(d)? {
                return Ok(());
            }
            client.go_direct(d)?;
            let start: usize = d.zones[..h.zone].iter().map(|z| z.count).sum();
            let mut out = d.colors.clone();
            out.iter_mut().skip(start).take(d.zones[h.zone].count).for_each(|c| *c = [0; 3]);
            client.paint(&Device { active: d.direct_mode().unwrap_or(d.active), ..d.clone() }, &out)?; // it is in Direct by now
            std::thread::sleep(Duration::from_millis(200));
            if !client.still(d)? {
                return Ok(());
            }
            client.resize(d, h.zone, 0)?;
            changed = true;
        }
        if changed {
            std::thread::sleep(Duration::from_millis(700));
            devices = client.devices()?;
            let store = lock(&self.store);
            lights::keep_keyboard(&mut devices, store.data["settings"]["keyboard"].as_str());
            lights::keep_plugs(&mut devices, &mut store.data["settings"]["plugs"].as_object().cloned().unwrap_or_default());
        }
        let mut st = lock(&self.state);
        let others: Vec<PcLight> = st.lights.iter().filter(|l| l.device == lights::OFF_BOARD).cloned().collect();
        st.lights = lights::lights(&devices, &counts);
        st.lights.extend(others);
        st.devices = devices;
        st.connected = true;
        if !st.devices.iter().any(|d| d.saving_mouse()) {
            st.mouse_color = None;
        }
        Ok(())
    }

    /// Talk to OpenRGB until the connection breaks
    fn drive(&self, port: u16) -> std::io::Result<()> {
        let mut client = Client::connect(port)?;
        self.scan(&mut client)?;
        crate::log::note("OpenRGB", "Connected.");
        let mut sent: HashMap<u32, (Vec<[u8; 3]>, Instant)> = HashMap::new();
        let mut scanned = Instant::now();
        // OpenRGB changes its list many times in a row while it looks for devices. A picture already on its way at a
        // change can land on another device, so nothing is sent until the list has been quiet for a moment.
        let mut moved: Option<Instant> = None;
        loop {
            let started = Instant::now();
            if client.list_changed()? {
                client.changed = false;
                moved = Some(started);
            }
            if moved.is_some_and(|m| m.elapsed() < Duration::from_millis(500)) {
                self.tick(); // lights that don't need OpenRGB carry on
                std::thread::sleep(Duration::from_millis(33).saturating_sub(started.elapsed()));
                continue;
            }
            let rescan = std::mem::take(&mut lock(&self.state).rescan);
            if rescan || moved.take().is_some() || scanned.elapsed() > Duration::from_secs(2) {
                self.scan(&mut client)?;
                scanned = Instant::now();
            }
            let colors = self.tick();
            let (devices, lights) = {
                let st = lock(&self.state);
                (st.devices.clone(), st.lights.clone())
            };
            let mouse = lock(&self.state).mouse_color;
            if let (Some(color), Some(d)) = (mouse, devices.iter().find(|d| d.saving_mouse())) {
                if !client.still(d)? {
                    continue; // look again first; the color waits
                }
                lock(&self.state).mouse_color = None;
                client.save_mouse_color(d, color)?;
            }
            for d in &devices {
                let mine: Vec<&PcLight> = lights.iter().filter(|l| l.device == d.index).collect();
                if mine.is_empty() {
                    continue;
                }
                let mut out = d.colors.clone();
                for l in mine {
                    if let Some(c) = colors.get(&l.id) {
                        lights::place(d, l, &self.wired(l, c), &mut out);
                    }
                }
                // a still picture is sent again every second: keyboards fall back to their own look otherwise
                if sent.get(&d.index).is_none_or(|(last, at)| *last != out || at.elapsed() > Duration::from_secs(1)) {
                    if client.list_changed()? {
                        break; // the numbers may belong to other devices now: look again before painting
                    }
                    client.paint(d, &out)?;
                    sent.insert(d.index, (out, Instant::now()));
                }
            }
            std::thread::sleep(Duration::from_millis(33).saturating_sub(started.elapsed()));
        }
    }

    /// `port`: OpenRGB's
    pub fn run(self: Arc<Self>, port: u16) {
        std::thread::spawn(move || loop {
            // a crash must not leave the lights dead until the next start; log.txt has it
            let end = catch_unwind(AssertUnwindSafe(|| self.drive(port))).unwrap_or(Ok(()));
            if let Err(e) = end {
                let why = match e.kind() {
                    std::io::ErrorKind::InvalidData => format!("It gave an answer Showstopper can't use: {e}."),
                    _ => "It isn't running, or its server is off.".into(),
                };
                crate::log::note("OpenRGB", &why);
            }
            let mut st = lock(&self.state);
            (st.connected, st.mouse_color) = (false, None);
            drop(st);
            // OpenRGB not up yet, or restarted: lights that don't need it carry on
            for _ in 0..90 {
                let _ = catch_unwind(AssertUnwindSafe(|| self.tick()));
                std::thread::sleep(Duration::from_millis(33));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;


    fn play(dur: f64) -> Play {
        let layout = json!({"fixtures": [{"id": "pc-x", "deviceId": "pc-x", "type": "string", "count": 4, "points": [[0, 0], [100, 0]]}]});
        let show = json!({"id": "s", "duration": dur, "clips": [{"id": "c", "track": "all", "start": 0, "dur": dur, "effect": "solid", "params": {"color": "#00ff00"}}]});
        Play::new(show, &layout, &[], None, None).unwrap()
    }

    #[test]
    fn a_show_is_drawn_onto_its_light_then_ends_or_repeats() {
        let mut p = play(10.0);
        assert_eq!(p.colors(1.0).unwrap()["pc-x"], vec![[0, 255, 0]; 4]);
        let later = |s| p.start + Duration::from_secs_f64(s);
        assert_eq!(p.position(later(9.0)).map(f64::round), Some(9.0));
        assert_eq!(p.position(later(11.0)), None);
        p.looping = true;
        assert_eq!(p.position(p.start + Duration::from_secs(11)).map(f64::round), Some(1.0));
        p.part = Some((2.0, 4.0));
        assert_eq!(p.position(p.start + Duration::from_secs(7)).map(f64::round), Some(3.0));
    }

    #[test]
    fn a_part_that_repeats_keeps_moving_through_the_blend() {
        let layout = json!({"fixtures": [{"id": "pc-x", "deviceId": "pc-x", "type": "string", "count": 30, "points": [[0, 0], [100, 0]]}]});
        let clip = json!({"id": "c", "track": "all", "start": 0, "dur": 16, "effect": "chase",
                          "params": {"colors": ["#ff0000", "#00ff00"], "size": 3, "speed": 8, "direction": "center_out"}});
        let show = json!({"id": "s", "duration": 60, "loopFade": 3, "clips": [clip]});
        let new = || {
            let mut p = Play::new(show.clone(), &layout, &[], None, None).unwrap();
            (p.looping, p.part) = (true, Some((0.0, 16.0)));
            p
        };
        let apart = |a: &Colors, b: &Colors| a["pc-x"].iter().flatten().zip(b["pc-x"].iter().flatten()).map(|(x, y)| x.abs_diff(*y) as u32).sum::<u32>();
        let mut p = new();
        let first = p.colors(0.0).unwrap(); // the first time there is nothing to blend with
        // the editor sets the clock back to the start as the part ends
        p.from = 15.98;
        p.seek(0.0);
        let mut was = p.colors(13.0).unwrap();
        for i in 1..=60 {
            let t = 13.0 + i as f64 * 0.1; // through the end, and three seconds past it
            let now = p.colors(t).unwrap();
            assert!(apart(&was, &now) > 500, "it stands still at {t}");
            was = now;
        }
        // no jump where it comes round, and the start is all there is once the blend is over
        assert!(apart(&p.colors(15.999).unwrap(), &p.colors(0.0).unwrap()) < 200);
        assert!(apart(&first, &p.colors(0.0).unwrap()) > 500);
        assert_eq!(p.colors(3.5).unwrap(), new().colors(3.5).unwrap());
        // someone going to the start from the middle gets the start as it is
        p.seek(8.0);
        p.seek(0.0);
        assert_eq!(p.colors(0.0).unwrap(), first);
    }

    #[test]
    fn a_light_looked_for_is_the_only_one_on() {
        let lit = |how, ms| {
            let mut out = Colors::from([("a".into(), vec![[9; 3]; 4]), ("b".into(), vec![[9; 3]; 2])]);
            Test { id: "a".into(), how, until: Instant::now() }.show(ms, &mut out);
            (out["a"].iter().map(|c| c[0]).collect::<Vec<_>>(), out["b"][0][0])
        };
        assert_eq!(lit(Try::One(2), 0), (vec![0, 0, 255, 0], 0));
        assert_eq!(lit(Try::Blink, 100), (vec![255; 4], 0));
        assert_eq!(lit(Try::Blink, 600), (vec![0; 4], 0));
        assert_eq!(lit(Try::Round, 500), (vec![0, 255, 0, 0], 9));
        let mut out = Colors::from([("b".into(), vec![[9; 3]; 2])]);
        Test { id: "gone".into(), how: Try::Blink, until: Instant::now() }.show(0, &mut out);
        assert_eq!(out["b"], [[9; 3]; 2]);
    }

    #[test]
    fn idle_color_follows_the_pick() {
        assert_eq!(idle_color(&json!({"a": {"color": "#ff0000", "brightness": 50}}), "a"), [128, 0, 0]);
        let with = |v: Value| { let mut px = [[200, 150, 100], [90; 3], [0; 3]]; saturate(&v, &mut px); px };
        assert_eq!(with(json!({})), [[200, 150, 100], [90; 3], [0; 3]]);
        assert_eq!(with(json!({"saturation": 150})), [[200, 125, 50], [90; 3], [0; 3]]);
        assert_eq!((with(json!({"saturation": 200}))[0], with(json!({"saturation": 0}))[0]), ([200, 100, 0], [200; 3]));
        assert_eq!(idle_color(&json!({"a": {"on": false}}), "a"), [0; 3]);
        let l = PcLight { id: "a".into(), name: "a".into(), device: 0, zone: 0, grid: None, leds: 4, header: true };
        let mut v = json!({"a": {"color": "#ff0000", "brightness": 50, "painted": true, "px": ["#ffffff", "#0000ff"]}});
        assert_eq!(still_colors(&v, &l), [[128; 3], [128; 3], [0, 0, 128], [0, 0, 128]]);
        v["a"]["painted"] = json!(false);
        assert_eq!(still_colors(&v, &l), [[128, 0, 0]; 4]);
    }
}
