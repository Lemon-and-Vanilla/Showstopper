//! A pretend OpenRGB, for the tests and the speed test
use showstopper_pc::player::lock;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

pub const SAVES: u32 = 1 << 9;

#[derive(Clone, PartialEq)]
pub struct Dev {
    pub name: &'static str,
    pub kind: u32,
    pub modes: Vec<(&'static str, u32)>,
    pub active: u32,
    /// (name, least, most, now)
    pub zones: Vec<(&'static str, u32, u32, u32)>,
}

pub fn mouse() -> Dev {
    Dev { name: "Mouse", kind: 6, modes: vec![("Custom", SAVES), ("Off", SAVES)], active: 0, zones: vec![("Mouse", 1, 1, 1)] }
}
pub fn strip() -> Dev {
    Dev { name: "Strip", kind: 4, modes: vec![("Static", 0), ("Direct", 0)], active: 0, zones: vec![("Strip", 10, 10, 10)] }
}
pub fn board() -> Dev {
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
        if d.kind == 5 { // a keyboard: 6 rows of keys, a gap at the end of the last
            let wide = now.div_ceil(6);
            n16(&mut b, 8 + 24 * wide as usize);
            [6, wide].iter().for_each(|v| b.extend(v.to_le_bytes()));
            (0..6 * wide).for_each(|i| b.extend(if i < *now { i } else { u32::MAX }.to_le_bytes()));
        } else {
            n16(&mut b, 0);
        }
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

pub struct Rgb {
    pub devices: Vec<Dev>,
    /// (packet, the name of the device that had that number just then, body)
    pub got: Vec<(u32, &'static str, Vec<u8>)>,
    pub clients: Vec<TcpStream>,
    /// the list to shift to right after the last device of this one has been read
    pub then: Option<Vec<Dev>>,
}

impl Rgb {
    /// A new list, told to everybody the way OpenRGB does
    pub fn shift(&mut self, devices: Vec<Dev>) {
        self.devices = devices;
        let mut m = b"ORGB".to_vec();
        [0u32, 100, 0].iter().for_each(|n| m.extend(n.to_le_bytes()));
        self.clients.iter_mut().for_each(|c| { let _ = c.write_all(&m); });
    }
    pub fn colors_for(&self, name: &str) -> usize {
        self.got.iter().filter(|g| g.0 == 1050 && g.1 == name).count()
    }
}

pub fn openrgb(devices: Vec<Dev>) -> (u16, Arc<Mutex<Rgb>>) {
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
        if s.read_exact(&mut body).is_err() {
            return; // hung up halfway
        }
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
