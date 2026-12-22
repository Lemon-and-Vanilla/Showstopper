//! The program against a stand-in OpenRGB: what is painted, and above all what never is.
use serde_json::json;
use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SAVES: u32 = 1 << 9;

#[derive(Clone, PartialEq)]
struct Dev {
    name: &'static str,
    kind: u32,
    modes: Vec<(&'static str, u32)>,
    active: u32,
    /// (name, least, most, now)
    zones: Vec<(&'static str, u32, u32, u32)>,
}

fn mouse() -> Dev {
    Dev { name: "Mouse", kind: 6, modes: vec![("Custom", SAVES), ("Off", SAVES)], active: 0, zones: vec![("Mouse", 1, 1, 1)] }
}
fn strip() -> Dev {
    Dev { name: "Strip", kind: 4, modes: vec![("Static", 0), ("Direct", 0)], active: 0, zones: vec![("Strip", 10, 10, 10)] }
}
fn board() -> Dev {
    Dev { name: "Board", kind: 0, modes: vec![("Direct", 0)], active: 0, zones: vec![("JRAINBOW1", 0, 240, 0)] }
}

fn data(d: &Dev) -> Vec<u8> {
    let mut b = vec![];
    let n16 = |b: &mut Vec<u8>, n: usize| b.extend((n as u16).to_le_bytes());
    let text = |b: &mut Vec<u8>, t: &str| { b.extend((t.len() as u16 + 1).to_le_bytes()); b.extend(t.bytes()); b.push(0) };
    b.extend(d.kind.to_le_bytes());
    text(&mut b, d.name);
    (0..5).for_each(|_| text(&mut b, ""));
    n16(&mut b, d.modes.len());
    b.extend(d.active.to_le_bytes());
    for (name, flags) in &d.modes {
        text(&mut b, name);
        b.extend(0u32.to_le_bytes());
        b.extend(flags.to_le_bytes());
        b.extend([0; 40]);
        n16(&mut b, 0);
    }
    n16(&mut b, d.zones.len());
    for (name, min, max, now) in &d.zones {
        text(&mut b, name);
        [0, *min, *max, *now].iter().for_each(|v| b.extend(v.to_le_bytes()));
        n16(&mut b, 0);
    }
    let leds = d.zones.iter().map(|z| z.3 as usize).sum();
    n16(&mut b, leds);
    (0..leds).for_each(|_| { text(&mut b, "LED"); b.extend([0; 4]) });
    n16(&mut b, leds);
    (0..leds).for_each(|_| b.extend([0; 4]));
    let mut all = (b.len() as u32 + 4).to_le_bytes().to_vec();
    all.extend(b);
    all
}

struct Rgb {
    devices: Vec<Dev>,
    /// (packet, the name of the device that had that number just then, body)
    got: Vec<(u32, &'static str, Vec<u8>)>,
    clients: Vec<TcpStream>,
    /// the list to shift to right after the last device of this one has been read
    then: Option<Vec<Dev>>,
}

impl Rgb {
    /// A new list, told to everybody the way OpenRGB does
    fn shift(&mut self, devices: Vec<Dev>) {
        self.devices = devices;
        let mut m = b"ORGB".to_vec();
        [0u32, 100, 0].iter().for_each(|n| m.extend(n.to_le_bytes()));
        self.clients.iter_mut().for_each(|c| { let _ = c.write_all(&m); });
    }
    fn colors_for(&self, name: &str) -> usize {
        self.got.iter().filter(|g| g.0 == 1050 && g.1 == name).count()
    }
}

fn openrgb(devices: Vec<Dev>) -> (u16, Arc<Mutex<Rgb>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let rgb = Arc::new(Mutex::new(Rgb { devices, got: vec![], clients: vec![], then: None }));
    let all = rgb.clone();
    std::thread::spawn(move || for s in listener.incoming().flatten() {
        let rgb = all.clone();
        lock(&rgb).clients.push(s.try_clone().unwrap());
        std::thread::spawn(move || serve(s, &rgb));
    });
    (port, rgb)
}

fn serve(mut s: TcpStream, rgb: &Mutex<Rgb>) {
    let mut head = [0u8; 16];
    while s.read_exact(&mut head).is_ok() {
        let word = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().unwrap());
        let (dev, packet) = (word(4) as usize, word(8));
        let mut body = vec![0; word(12) as usize];
        s.read_exact(&mut body).unwrap();
        let mut r = lock(rgb);
        let name = r.devices.get(dev).map_or("", |d| d.name);
        r.got.push((packet, name, body.clone()));
        let answer = match packet {
            40 => Some(4u32.to_le_bytes().to_vec()),
            0 => Some((r.devices.len() as u32).to_le_bytes().to_vec()),
            1 => r.devices.get(dev).map(data),
            1100 => { // into its Direct mode
                if let Some(d) = r.devices.get_mut(dev) {
                    d.active = d.modes.iter().position(|m| m.0 == "Direct").unwrap_or(0) as u32;
                }
                None
            }
            1000 => {
                let n = |i: usize| u32::from_le_bytes(body[i..i + 4].try_into().unwrap());
                if let Some(z) = r.devices.get_mut(dev).and_then(|d| d.zones.get_mut(n(0) as usize)) {
                    z.3 = n(4);
                }
                None
            }
            _ => None,
        };
        if let Some(a) = answer {
            let mut m = b"ORGB".to_vec();
            [dev as u32, packet, a.len() as u32].iter().for_each(|n| m.extend(n.to_le_bytes()));
            m.extend(a);
            let _ = s.write_all(&m);
        }
        if packet == 1 && dev + 1 == r.devices.len() {
            if let Some(next) = r.then.take() {
                r.shift(next);
            }
        }
    }
}

fn pc(name: &str, port: u16) -> Arc<App> {
    let dir = std::env::temp_dir().join(format!("showstopper-rgb-{name}-{}", std::process::id()));
    let mut store = Store::open(dir).unwrap();
    store.data["settings"]["zones"] = json!({"pc-jrainbow1": 8});
    // lights that move, so a picture is sent at every tick
    store.data["idle"] = json!({"pc-strip": {"fx": {"kind": "show", "effect": "rainbow", "params": {}}}, "pc-jrainbow1": {"fx": {"kind": "show", "effect": "rainbow", "params": {}}}});
    let app = Arc::new(App { store: Mutex::new(store), state: Default::default(), show_window: Default::default(), menu: Default::default() });
    app.clone().run(port);
    app
}

fn until(what: &str, secs: u64, mut so: impl FnMut() -> bool) {
    let t = Instant::now();
    while !so() {
        assert!(t.elapsed() < Duration::from_secs(secs), "still not after {secs} s: {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn the_mouse_gets_nothing_even_as_the_list_shifts() {
    let (port, rgb) = openrgb(vec![board(), strip(), mouse()]);
    let app = pc("mouse", port);
    until("both lights painted", 6, || lock(&rgb).colors_for("Strip") > 5 && lock(&rgb).colors_for("Board") > 5);
    let orders = [vec![mouse(), board(), strip()], vec![board(), mouse(), strip()], vec![strip(), mouse()], vec![board(), strip(), mouse()]];
    for round in 0..12 { // a color already on its way when the list shifts can't be held back, so not hundreds of times
        let before = lock(&rgb).colors_for("Strip");
        let mut r = lock(&rgb);
        // each keeps the mode and size it was given, as real ones do
        let known = r.devices.clone();
        r.shift(orders[round % 4].iter().map(|d| known.iter().find(|k| k.name == d.name).unwrap_or(d).clone()).collect());
        drop(r);
        until("painting goes on after a shift", 4, || lock(&rgb).colors_for("Strip") > before + 2);
    }
    let r = lock(&rgb);
    let wrong: Vec<_> = r.got.iter().filter(|g| g.1 == "Mouse" && g.0 >= 1000).map(|g| g.0).collect();
    assert!(wrong.is_empty(), "the mouse was sent {wrong:?}");
    // nothing that saves: only a size, colors and "Direct" are ever sent
    assert!(r.got.iter().all(|g| [0, 1, 40, 50, 1000, 1050, 1100].contains(&g.0)), "{:?}", r.got.iter().map(|g| g.0).collect::<std::collections::BTreeSet<_>>());
    drop(r);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn the_mouse_gets_nothing_when_the_list_shifts_during_a_look_at_it() {
    let (port, rgb) = openrgb(vec![strip(), board(), mouse()]);
    // the strip needs its Direct mode and the fan's plug its size: by then, those numbers are the mouse's
    lock(&rgb).then = Some(vec![mouse(), mouse(), strip(), board()]);
    let app = pc("during", port);
    until("both lights painted", 8, || lock(&rgb).colors_for("Strip") > 5 && lock(&rgb).colors_for("Board") > 5);
    let wrong: Vec<_> = lock(&rgb).got.iter().filter(|g| g.1 == "Mouse" && g.0 >= 1000).map(|g| g.0).collect();
    assert!(wrong.is_empty(), "the mouse was sent {wrong:?}");
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn one_press_saves_the_mouse_one_color_and_only_when_it_is_there() {
    let press = |app: &Arc<App>| showstopper_pc::web::handle(app, "POST", "/api/pc/mouse", br##"{"color": "#1030ff"}"##).status;
    let (port, rgb) = openrgb(vec![strip(), mouse()]);
    let app = pc("press", port);
    assert_eq!(press(&app), 409);
    until("painted", 6, || lock(&rgb).colors_for("Strip") > 5);
    assert_eq!(press(&app), 200);
    until("saved", 2, || lock(&rgb).colors_for("Mouse") > 0);
    std::thread::sleep(Duration::from_millis(500));
    let r = lock(&rgb);
    let sent: Vec<_> = r.got.iter().filter(|g| g.1 == "Mouse" && g.0 >= 1000).collect();
    assert_eq!((sent.len(), &sent[0].2[6..9]), (1, &[0x10, 0x30, 0xff][..]));
    drop(r);
    lock(&rgb).shift(vec![strip()]);
    until("the mouse is gone", 3, || lock(&app.state).devices.len() == 1);
    assert_eq!(press(&app), 409);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn it_comes_back_by_itself_when_openrgb_restarts() {
    let (port, rgb) = openrgb(vec![strip(), board()]);
    let app = pc("restart", port);
    until("painted", 6, || lock(&rgb).colors_for("Strip") > 5);
    assert_eq!(lock(&rgb).devices[1].zones[0].3, 8, "the fan's plug got its size");
    let mut r = lock(&rgb);
    r.clients.drain(..).for_each(|c| { let _ = c.shutdown(std::net::Shutdown::Both); });
    r.devices = vec![strip(), board()]; // it forgot the mode and the size
    r.got.clear();
    drop(r);
    until("noticed", 2, || !lock(&app.state).connected);
    until("painted again", 8, || lock(&rgb).colors_for("Strip") > 5 && lock(&rgb).colors_for("Board") > 5);
    assert!(lock(&app.state).connected);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}
