//! The Govee light strip behind the monitor, over the home network (no OpenRGB, no Govee account). The house has Govee
//! lights of its own, so the rule that matters: nothing but a scan is ever sent to a light whose model isn't in
//! `MODELS`. Colors are streamed, not set, so nothing is asked to be remembered by the strip.
use crate::lights::{PcLight, OFF_BOARD};
use crate::log;
use crate::player::{lock, App};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use socket2::{Domain, Protocol, Socket, Type};
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const LIGHT: &str = "pc-backlight";
/// (model, zones) of the monitor strips it may drive. The zones run clockwise from the bottom left, seen from the front.
const MODELS: [(&str, usize); 1] = [("H6609", 10)];
const LISTEN: u16 = 4002;
/// Zones the owner may choose between: people who drive this strip disagree about how many it has. More can blank it.
pub const ZONES: [usize; 2] = [10, 20];
/// Pictures a second until the owner picks another speed. Measured on the H6609: at 16 it answers every question put to
/// it; from 20 on it misses most of them. Whether it also misses pictures can only be seen, not measured.
pub const FPS: u64 = 16;
pub const FPS_RANGE: std::ops::RangeInclusive<u64> = 10..=30;
/// Set when the program is closing: the strip is handed back
pub static QUIT: AtomicBool = AtomicBool::new(false);
pub static DONE: AtomicBool = AtomicBool::new(true);

fn packet(kind: u8, data: &[u8]) -> Vec<u8> {
    let mut p = vec![0xBB];
    p.extend((data.len() as u16).to_be_bytes());
    p.push(kind);
    p.extend(data);
    p.push(p.iter().fold(0, |x, b| x ^ b));
    p
}

/// One picture for the strip: a color for each zone, blended where they meet
pub fn frame(colors: &[[u8; 3]]) -> Vec<u8> {
    let mut data = vec![1, colors.len() as u8];
    data.extend(colors.iter().flatten());
    packet(0xB0, &data)
}

fn stream(on: bool) -> Vec<u8> {
    packet(0xB1, &[on as u8])
}

struct Strip {
    s: UdpSocket,
    to: SocketAddr,
    /// its own number, the same whatever its address
    id: String,
    /// where a scan is sent: to every light at home
    all: SocketAddr,
    /// how long it may leave scans unanswered before it counts as gone
    patience: Duration,
}

const EVERYONE: SocketAddr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(239, 255, 255, 250), 4001));

fn number(data: &Value) -> &str {
    data["device"].as_str().unwrap_or("")
}

impl Strip {
    fn send(&self, cmd: &str, data: Value) -> io::Result<()> {
        self.s.send_to(json!({"msg": {"cmd": cmd, "data": data}}).to_string().as_bytes(), self.to).map(|_| ())
    }

    fn raw(&self, p: &[u8]) -> io::Result<()> {
        self.send("razer", json!({"pt": STANDARD.encode(p)}))
    }

    /// The next answer from this strip, if one is waiting: (command, data)
    fn answer(&self) -> Option<(String, Value)> {
        let mut buf = [0; 2048];
        loop {
            let (n, from) = self.s.recv_from(&mut buf).ok()?;
            let Ok(mut v) = serde_json::from_slice::<Value>(&buf[..n]) else { continue };
            if from.ip() == self.to.ip() {
                return Some((v["msg"]["cmd"].as_str()?.to_string(), v["msg"]["data"].take()));
            }
        }
    }

    /// Ask the strip how it is and wait a moment for the answer
    fn status(&self) -> Option<Value> {
        self.send("devStatus", json!({})).ok()?;
        let until = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < until {
            match self.answer() {
                Some((cmd, data)) if cmd == "devStatus" => return Some(data),
                Some(_) => {}
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        None
    }
}

/// A socket on one of this PC's networks. Asking and listening on the same port is what lets Windows' firewall
/// recognise the answers.
fn socket(ip: Ipv4Addr) -> io::Result<UdpSocket> {
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    s.set_multicast_if_v4(&ip)?;
    s.bind(&SocketAddrV4::new(ip, LISTEN).into())?;
    s.set_nonblocking(true)?;
    Ok(s.into())
}

/// This PC's addresses, one for each network it is on
fn networks() -> Vec<Ipv4Addr> {
    let name = std::env::var("COMPUTERNAME").unwrap_or_default();
    let found = (name.as_str(), 0).to_socket_addrs().into_iter().flatten();
    found.filter_map(|a| match a.ip() {
        std::net::IpAddr::V4(ip) if !ip.is_loopback() => Some(ip),
        _ => None,
    }).collect()
}

/// The zones of a strip we may drive, from its answer to a scan
fn ours(reply: &Value) -> Option<usize> {
    let sku = reply["msg"]["data"]["sku"].as_str().filter(|_| reply["msg"]["cmd"] == "scan")?;
    MODELS.iter().find(|m| m.0 == sku).map(|m| m.1)
}

fn scan(s: &UdpSocket, to: SocketAddr) -> io::Result<()> {
    let ask = json!({"msg": {"cmd": "scan", "data": {"account_topic": "reserve"}}}).to_string();
    s.send_to(ask.as_bytes(), to).map(|_| ())
}

fn find() -> Option<(Strip, usize)> {
    let sockets: Vec<UdpSocket> = networks().into_iter().filter_map(|ip| socket(ip).ok()).collect();
    for s in &sockets {
        let _ = scan(s, EVERYONE);
    }
    let until = Instant::now() + Duration::from_secs(2);
    while Instant::now() < until {
        for s in &sockets {
            let mut buf = [0; 2048];
            while let Ok((n, from)) = s.recv_from(&mut buf) {
                let Ok(reply) = serde_json::from_slice::<Value>(&buf[..n]) else { continue };
                if let (Some(zones), Ok(s)) = (ours(&reply), s.try_clone()) {
                    return Some((Strip { s, to: SocketAddr::new(from.ip(), 4003), id: number(&reply["msg"]["data"]).into(), all: EVERYONE, patience: Duration::from_secs(30) }, zones));
                }
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    None
}

/// The pictures since the last one sent, as one: movement stays smooth at the few pictures a second the strip takes
fn blend(pictures: &[Vec<[u8; 3]>]) -> Vec<[u8; 3]> {
    let Some(last) = pictures.last() else { return vec![] };
    let alike: Vec<_> = pictures.iter().filter(|p| p.len() == last.len()).collect();
    let mean = |i: usize, c: usize| (alike.iter().map(|p| p[i][c] as usize).sum::<usize>() / alike.len()) as u8;
    (0..last.len()).map(|i| [0, 1, 2].map(|c| mean(i, c))).collect()
}

/// Stream what the light shows until the strip stops answering or the program closes
fn drive(app: &App, strip: &Strip, model: usize) -> io::Result<()> {
    let chosen = lock(&app.store).data["settings"]["zones"][LIGHT].as_u64().map(|z| z as usize);
    let mut zones = chosen.filter(|z| ZONES.contains(z)).unwrap_or(model);
    let gone = || io::Error::new(io::ErrorKind::TimedOut, "the strip stopped answering");
    let pause = || std::thread::sleep(Duration::from_millis(150)); // back-to-back commands can be dropped
    // how it was before Showstopper took it: kept on disk until it is handed back, as the connection or the PC can go first
    let before = {
        let found = strip.status().ok_or_else(gone)?;
        let mut store = lock(&app.store);
        if !store.data["settings"]["strip_before"].is_object() {
            store.data["settings"]["strip_before"] = found;
            let _ = store.save();
        }
        store.data["settings"]["strip_before"].clone()
    };
    let dim = before["brightness"].as_u64().filter(|b| (1..100).contains(b));
    let start = || -> io::Result<()> {
        strip.send("turn", json!({"value": 1}))?;
        pause();
        strip.send("brightness", json!({"value": 100}))?; // the colors carry the brightness
        pause();
        strip.raw(&stream(true))?;
        pause();
        Ok(())
    };
    start()?;
    {
        let mut st = lock(&app.state);
        st.backlight = true;
        if !st.lights.iter().any(|l| l.id == LIGHT) {
            st.lights.push(PcLight { id: LIGHT.into(), name: "Monitor backlight".into(), device: OFF_BOARD, zone: 0, grid: None, leds: zones, header: false });
        }
    }
    // the first time, it keeps the color it had
    let had = ["r", "g", "b"].map(|k| before["color"][k].as_u64().unwrap_or(0).min(255));
    let mut store = lock(&app.store);
    if store.data["idle"][LIGHT].is_null() && had != [0; 3] {
        store.data["idle"][LIGHT] = json!({"on": true, "color": format!("#{:02x}{:02x}{:02x}", had[0], had[1], had[2]), "brightness": before["brightness"].as_u64().unwrap_or(100).clamp(1, 100)});
        let _ = store.save();
    }
    drop(store);
    DONE.store(false, Ordering::Relaxed);
    let (mut sent, mut sent_at) = (vec![], Instant::now());
    // what it should show now, and every picture since the last one sent
    let (mut now, mut fresh): (Vec<[u8; 3]>, Vec<Vec<[u8; 3]>>) = (vec![], vec![]);
    let (mut asked, mut heard, mut turn) = (Instant::now(), Instant::now(), 0);
    let mut lost = false; // it stopped taking the stream
    let mut hush: Option<Instant> = None; // no pictures since then, so that it can hear a question
    while !QUIT.load(Ordering::Relaxed) {
        let shown = lock(&app.state).now.get(LIGHT).cloned().unwrap_or_default();
        if shown != now {
            fresh.push(shown.clone());
            now = shown;
        }
        let light = lock(&app.state).lights.iter().find(|l| l.id == LIGHT).cloned();
        let gap = {
            let fps = lock(&app.store).data["idle"][LIGHT]["fps"].as_u64().filter(|f| FPS_RANGE.contains(f)).unwrap_or(FPS);
            Duration::from_millis(1000 / fps)
        };
        if let Some(l) = &light {
            zones = l.leds;
        }
        let shown = light.map_or(vec![], |l| app.wired(&l, &if fresh.is_empty() { now.clone() } else { blend(&fresh) }));
        // a layout that gives it another number of bulbs is stretched over its zones
        let colors: Vec<[u8; 3]> = (0..zones).filter_map(|i| shown.get(i * shown.len() / zones).copied()).collect();
        let wait = if colors == sent { Duration::from_secs(2) } else { gap };
        if !lost && hush.is_none() && colors.len() == zones && (sent.is_empty() || sent_at.elapsed() >= wait) {
            strip.raw(&frame(&colors))?;
            (sent, sent_at) = (colors, Instant::now());
            fresh.clear();
        }
        // it takes one message at a time, so a question costs it a picture: fewer of them while colors move
        let quiet = sent_at.elapsed() > gap;
        if lost && asked.elapsed() > Duration::from_secs(1) {
            scan(&strip.s, strip.all)?; // nothing else goes there until it says who it is
            asked = Instant::now();
        } else if let Some(since) = hush {
            // many pictures a second drown a question: it is asked once the last of them is dealt with
            if asked < since && since.elapsed() > Duration::from_millis(120) {
                scan(&strip.s, strip.all)?;
                asked = Instant::now();
            } else if since.elapsed() > Duration::from_millis(500) {
                hush = None; // no answer: the pictures go on, and it is asked again a little later
            }
        } else if !lost && heard.elapsed() > strip.patience / 2 && asked.elapsed() > strip.patience / 10 {
            hush = Some(Instant::now());
        } else if !lost && asked.elapsed() > Duration::from_secs(if quiet { 2 } else { 6 }) && sent_at.elapsed() > gap / 2 {
            match turn % 4 {
                0 => strip.send("status", json!({}))?, // is it still taking the stream?
                2 => strip.send("devStatus", json!({}))?,
                _ => scan(&strip.s, strip.all)?,
            }
            (asked, turn) = (Instant::now(), turn + 1);
        }
        while let Some((cmd, data)) = strip.answer() {
            if cmd == "scan" {
                // its address can pass to another light, one of the house's: only the right model keeps this going
                if number(&data) != strip.id || ours(&json!({"msg": {"cmd": cmd, "data": data}})) != Some(model) {
                    return Err(gone());
                }
                (heard, hush) = (Instant::now(), None);
                if std::mem::take(&mut lost) {
                    start()?;
                    sent.clear();
                }
            }
            // it lost power for a moment, or was switched off elsewhere: Showstopper is in charge of it, so take it back,
            // once a scan says it is still this strip at that address
            let armed = data["pt"].as_str().and_then(|p| STANDARD.decode(p).ok()).filter(|p| p.len() > 4 && p[3] == 0xB2).map(|p| p[4] == 1);
            let off = cmd == "devStatus" && data["onOff"] == 0;
            if (off || (cmd == "status" && armed == Some(false))) && !lost {
                lost = true;
                scan(&strip.s, strip.all)?;
            }
        }
        if heard.elapsed() > strip.patience {
            return Err(gone());
        }
        std::thread::sleep(Duration::from_millis(4)); // short: a new color goes out as soon as there is one
    }
    if lost {
        return Ok(()); // it may be another light: handed back the next time
    }
    strip.raw(&stream(false))?;
    pause();
    if let Some(b) = dim {
        strip.send("brightness", json!({"value": b}))?;
        pause();
    }
    let off = lock(&app.store).data["idle"][LIGHT]["after"] == "off"; // the owner wants it dark once Showstopper is gone
    if before["onOff"] == 0 || off {
        strip.send("turn", json!({"value": 0}))?;
    }
    let mut store = lock(&app.store);
    store.data["settings"]["strip_before"] = Value::Null;
    let _ = store.save();
    Ok(())
}

pub fn run(app: Arc<App>) {
    std::thread::spawn(move || {
        while !QUIT.load(Ordering::Relaxed) {
            if let Some((strip, zones)) = find() {
                log::note("backlight", "Connected.");
                let ended = drive(&app, &strip, zones);
                lock(&app.state).backlight = false;
                DONE.store(true, Ordering::Relaxed);
                if ended.is_err() {
                    log::note("backlight", "It stopped answering.");
                    std::thread::sleep(Duration::from_secs(1));
                    continue; // it may only have been a moment: look again at once
                }
            }
            std::thread::sleep(Duration::from_secs(8));
        }
    });
}

/// Hand the strip back before the program ends; waits no longer than a couple of seconds
pub fn stop() {
    QUIT.store(true, Ordering::Relaxed);
    let until = Instant::now() + Duration::from_secs(2);
    while !DONE.load(Ordering::Relaxed) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packets_are_what_the_strip_expects() {
        assert_eq!(STANDARD.encode(stream(true)), "uwABsQEK");
        assert_eq!(STANDARD.encode(stream(false)), "uwABsQAL");
        let f = frame(&[[255, 0, 0], [0, 0, 255]]);
        assert_eq!(f[..6], [0xBB, 0, 8, 0xB0, 1, 2]);
        assert_eq!((f.len(), f.iter().fold(0, |x, b| x ^ b)), (13, 0));
    }

    #[test]
    fn only_the_monitor_strip_is_ever_driven() {
        let reply = |cmd: &str, sku: &str| json!({"msg": {"cmd": cmd, "data": {"sku": sku}}});
        assert_eq!(ours(&reply("scan", "H6609")), Some(10));
        assert_eq!(ours(&reply("scan", "H702C")), None);
        assert_eq!(ours(&reply("devStatus", "H6609")), None);
        assert_eq!(ours(&json!({})), None);
    }
    /// A pretend strip on this PC: colors that change 30 times a second reach it promptly, and never faster than it can take
    #[test]
    fn the_strip_gets_fresh_colors_at_a_pace_it_can_take() {
        another_light_at_its_address_is_left_alone(); // one after the other: they share QUIT
        a_strip_too_busy_to_answer_is_not_given_up();
        let far = UdpSocket::bind("127.0.0.1:0").unwrap();
        let near = UdpSocket::bind("127.0.0.1:0").unwrap();
        near.set_nonblocking(true).unwrap();
        far.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        let strip = Strip { s: near, to: far.local_addr().unwrap(), id: String::new(), all: EVERYONE, patience: Duration::from_secs(30) };
        let dir = std::env::temp_dir().join(format!("showstopper-strip-{}", std::process::id()));
        let app = Arc::new(App { store: std::sync::Mutex::new(crate::store::Store::open(dir.clone()).unwrap()), state: Default::default(), show_window: Default::default(), menu: Default::default() });
        let a = app.clone();
        let driver = std::thread::spawn(move || drive(&a, &strip, 10));
        let begun = Instant::now();
        let a = app.clone();
        let painter = std::thread::spawn(move || {
            while begun.elapsed() < Duration::from_secs(3) {
                let ms = begun.elapsed().as_millis();
                lock(&a.state).now.insert(LIGHT.into(), vec![[(ms / 12) as u8, 0, 0]; 10]);
                std::thread::sleep(Duration::from_millis(33));
            }
            QUIT.store(true, Ordering::Relaxed);
        });
        let (mut buf, mut got) = ([0; 2048], vec![]);
        while let Ok((n, from)) = far.recv_from(&mut buf) {
            let v: Value = serde_json::from_slice(&buf[..n]).unwrap();
            if v["msg"]["cmd"] == "devStatus" {
                let state = json!({"msg": {"cmd": "devStatus", "data": {"onOff": 1, "brightness": 100, "color": {"r": 0, "g": 0, "b": 0}}}});
                far.send_to(state.to_string().as_bytes(), from).unwrap();
            }
            let p = v["msg"]["data"]["pt"].as_str().map(|p| STANDARD.decode(p).unwrap()).unwrap_or_default();
            if p.get(3) == Some(&0xB0) {
                got.push((begun.elapsed().as_millis() as i64, p[6] as i64 * 12));
            }
        }
        painter.join().unwrap();
        driver.join().unwrap().unwrap();
        let _ = std::fs::remove_dir_all(dir);
        let gaps: Vec<i64> = got.windows(2).map(|w| w[1].0 - w[0].0).collect();
        let late = got.iter().map(|(at, made)| at - made).sum::<i64>() / got.len() as i64;
        println!("{} pictures, {late} ms late on average, gaps {gaps:?}", got.len());
        assert!(got.len() > 25 && got.len() <= 3000 / 62 + 1, "{} pictures", got.len());
        assert!(late < 60, "{late} ms late");
    }

    /// At 30 pictures a second the strip misses every question that comes close to one, but it is still there
    fn a_strip_too_busy_to_answer_is_not_given_up() {
        let far = UdpSocket::bind("127.0.0.1:0").unwrap();
        let near = UdpSocket::bind("127.0.0.1:0").unwrap();
        near.set_nonblocking(true).unwrap();
        far.set_read_timeout(Some(Duration::from_millis(20))).unwrap();
        let to = far.local_addr().unwrap();
        let strip = Strip { s: near, to, id: "ours".into(), all: to, patience: Duration::from_secs(3) };
        let dir = std::env::temp_dir().join(format!("showstopper-strip-busy-{}", std::process::id()));
        let app = Arc::new(App { store: std::sync::Mutex::new(crate::store::Store::open(dir.clone()).unwrap()), state: Default::default(), show_window: Default::default(), menu: Default::default() });
        lock(&app.store).data["idle"][LIGHT] = json!({"on": true, "fps": 30});
        let a = app.clone();
        let driver = std::thread::spawn(move || drive(&a, &strip, 10));
        let (begun, mut buf, mut pictures, mut last, mut longest) = (Instant::now(), [0; 2048], 0, Instant::now(), Duration::ZERO);
        while begun.elapsed() < Duration::from_secs(8) && !driver.is_finished() {
            let ms = begun.elapsed().as_millis();
            lock(&app.state).now.insert(LIGHT.into(), vec![[(ms / 12) as u8, 0, 0]; 10]);
            let Ok((n, from)) = far.recv_from(&mut buf) else { continue };
            let v: Value = serde_json::from_slice(&buf[..n]).unwrap();
            let say = |cmd: &str, data: Value| { far.send_to(json!({"msg": {"cmd": cmd, "data": data}}).to_string().as_bytes(), from).unwrap(); };
            match v["msg"]["cmd"].as_str().unwrap() {
                "devStatus" if pictures == 0 => say("devStatus", json!({"onOff": 1, "brightness": 100})),
                "scan" if last.elapsed() > Duration::from_millis(100) => say("scan", json!({"sku": "H6609", "device": "ours"})),
                "razer" => {
                    if pictures > 0 { longest = longest.max(last.elapsed()); }
                    (pictures, last) = (pictures + 1, Instant::now());
                }
                _ => {}
            }
        }
        assert!(!driver.is_finished(), "it was given up after {:?}", begun.elapsed());
        QUIT.store(true, Ordering::Relaxed);
        driver.join().unwrap().unwrap();
        QUIT.store(false, Ordering::Relaxed);
        let _ = std::fs::remove_dir_all(dir);
        println!("{pictures} pictures, the longest pause {longest:?}");
        // a question that got no answer costs the half second it is waited for, no more
        assert!(pictures > 150 && longest < Duration::from_millis(600), "{pictures} pictures, the longest pause {longest:?}");
    }

    fn another_light_at_its_address_is_left_alone() {
        let far = UdpSocket::bind("127.0.0.1:0").unwrap();
        far.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let dir = std::env::temp_dir().join(format!("showstopper-strip-address-{}", std::process::id()));
        let app = Arc::new(App { store: std::sync::Mutex::new(crate::store::Store::open(dir.clone()).unwrap()), state: Default::default(), show_window: Default::default(), menu: Default::default() });
        // each time: how it says it is, then (after 1 s) what is said from its address, and the commands that came of it
        let round = |bright: u64, said: &[Value], quit: bool| {
            let near = UdpSocket::bind("127.0.0.1:0").unwrap();
            near.set_nonblocking(true).unwrap();
            let strip = Strip { s: near, to: far.local_addr().unwrap(), id: "ours".into(), all: EVERYONE, patience: Duration::from_secs(30) };
            let a = app.clone();
            let driver = std::thread::spawn(move || drive(&a, &strip, 10).is_ok());
            let (begun, mut buf, mut told, mut after, mut to) = (Instant::now(), [0; 2048], false, vec![], None);
            while !driver.is_finished() && begun.elapsed() < Duration::from_millis(2600) {
                if begun.elapsed() > Duration::from_secs(1) && !told {
                    told = true;
                    said.iter().for_each(|v| { far.send_to(json!({"msg": v}).to_string().as_bytes(), to.unwrap()).unwrap(); });
                }
                let Ok((n, from)) = far.recv_from(&mut buf) else { continue };
                to = Some(from);
                let v: Value = serde_json::from_slice(&buf[..n]).unwrap();
                match v["msg"]["cmd"].as_str().unwrap() {
                    "devStatus" if !told => { far.send_to(json!({"msg": {"cmd": "devStatus", "data": {"onOff": 1, "brightness": bright}}}).to_string().as_bytes(), from).unwrap(); }
                    c @ ("turn" | "brightness") if told => after.push(format!("{c} {}", v["msg"]["data"]["value"])),
                    c if told && begun.elapsed() > Duration::from_millis(1300) && !said.iter().any(|v| v["cmd"] == "scan") => after.push(c.into()),
                    _ => {}
                }
            }
            let ended = driver.is_finished();
            QUIT.store(quit, Ordering::Relaxed);
            while !driver.is_finished() || quit {
                let Ok((n, _)) = far.recv_from(&mut buf) else { if driver.is_finished() { break } else { continue } };
                let v: Value = serde_json::from_slice(&buf[..n]).unwrap();
                if v["msg"]["cmd"] == "turn" || v["msg"]["cmd"] == "brightness" { after.push(format!("back to {}", v["msg"]["data"]["value"])); }
            }
            driver.join().unwrap();
            (ended, after)
        };
        let off = json!({"cmd": "devStatus", "data": {"onOff": 0}});
        let scan = |sku: &str, id: &str| json!({"cmd": "scan", "data": {"sku": sku, "device": id}});
        // one of the house's own has the address now, and is off: it isn't switched on
        assert_eq!(round(40, &[off.clone(), scan("H702C", "other")], false), (true, vec![]));
        assert_eq!(round(100, &[off.clone(), scan("H6609", "another")], false), (true, vec![]));
        // nobody says who is there: it gets nothing more, not even at the end
        assert_eq!(round(40, &[off.clone()], true), (false, vec![]));
        QUIT.store(false, Ordering::Relaxed);
        // it is ours: taken back. And handed back as it was the first time, not as we left it when the line dropped
        assert_eq!(round(100, &[off.clone(), scan("H6609", "ours")], true), (false, ["turn 1", "brightness 100", "back to 40"].map(String::from).to_vec()));
        assert!(lock(&app.store).data["settings"]["strip_before"].is_null());
        QUIT.store(false, Ordering::Relaxed);
        let _ = std::fs::remove_dir_all(dir);
    }
}
