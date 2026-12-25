//! The program with pretend lights, for trying the screens: it never talks to OpenRGB, Govee or the house, so no real
//! light can change. `cargo run --release --example pretend -- <an empty folder> [port]`, then open the address it prints.
use serde_json::json;
use showstopper_pc::orgb::{Device, Zone};
use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use showstopper_pc::{desk, govee, lights, web};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const KEYS: [[&str; 22]; 6] = [
    ["Escape", "", "F1", "F2", "F3", "F4", "", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "Print Screen", "Scroll Lock", "Pause/Break", "", "", "", ""],
    ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace", "", "Insert", "Home", "Page Up", "Num Lock", "Number Pad /", "Number Pad *", "Number Pad -"],
    ["Tab", "", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\ (ANSI)", "Delete", "End", "Page Down", "Number Pad 7", "Number Pad 8", "Number Pad 9", "Number Pad +"],
    ["Caps Lock", "", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "Enter", "", "", "", "", "Number Pad 4", "Number Pad 5", "Number Pad 6", ""],
    ["Left Shift", "", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "Right Shift", "", "", "", "Up Arrow", "", "Number Pad 1", "Number Pad 2", "Number Pad 3", "Number Pad Enter"],
    ["Left Control", "Left Windows", "Left Alt", "", "", "", "", "Space", "", "", "", "Right Alt", "Right Windows", "Right Fn", "Right Control", "Left Arrow", "Down Arrow", "Right Arrow", "Number Pad 0", "", "Number Pad .", ""],
];

fn main() {
    let mut args = std::env::args().skip(1);
    let dir = args.next().expect("the folder to keep its data in");
    let port = args.next().and_then(|p| p.parse().ok()).unwrap_or(8390);
    let gmmk3 = args.next().as_deref() == Some("gmmk3"); // the keyboard to pretend
    let mut store = Store::open(dir.into()).expect("can't use that folder");
    desk::begin(&mut store);
    let app = Arc::new(App { store: Mutex::new(store), state: Default::default(), show_window: Default::default(), menu: Default::default() });

    let mut names: Vec<&str> = KEYS.iter().flatten().copied().collect();
    if gmmk3 {
        names.iter_mut().for_each(|k| *k = match *k { "Right Windows" => "Right Fn", "Right Fn" => "Menu", k => k });
        names[19] = "Indicator LED";
    }
    let mut led = 0;
    let cells = names.iter().map(|k| if k.is_empty() { u32::MAX } else { led += 1; led - 1 }).collect();
    let keyboard = Device {
        index: 0, name: "Pretend keyboard".into(), kind: 5, modes: vec![("Direct".into(), 0)],
        zones: vec![Zone { name: "Keyboard".into(), count: led as usize, min: led as usize, max: led as usize, matrix: Some((KEYS.len(), KEYS[0].len(), cells)), plug: None }],
        leds: names.iter().filter(|k| !k.is_empty()).map(|k| format!("Key: {k}")).collect(), ..Default::default()
    };
    let plug = |n: u8| Zone { name: format!("JRAINBOW{n}"), count: 0, min: 0, max: 240, matrix: None, plug: None };
    let board = Device { index: 1, name: "Pretend board".into(), modes: vec![("Direct".into(), 0)], zones: vec![plug(1), plug(2)], ..Default::default() };
    let mut devices = vec![keyboard, board];
    if gmmk3 {
        let sides = Zone { name: "Underglow".into(), count: 20, min: 20, max: 20, ..plug(3) };
        devices.push(Device { index: 2, name: "Pretend edge lights".into(), kind: 4, modes: vec![("Direct".into(), 0)], zones: vec![sides], ..Default::default() });
    }
    {
        let mut store = lock(&app.store);
        if store.data["settings"]["zones"].is_null() {
            store.data["settings"]["zones"] = json!({"pc-jrainbow1": 8, "pc-jrainbow2": 0});
        }
    }
    web::serve(app.clone(), port).expect("that port is taken");
    println!("http://127.0.0.1:{port}/setup");
    showstopper_pc::timer::run(app.clone()); // (no shortcut keys: they would be taken from the real program)
    loop {
        let counts = lock(&app.store).data["settings"]["zones"].as_object().cloned().unwrap_or_default();
        let mut all = lights::lights(&devices, &counts);
        let leds = counts.get(govee::LIGHT).and_then(|n| n.as_u64()).unwrap_or(20).min(120) as usize;
        all.push(lights::PcLight { id: govee::LIGHT.into(), name: "Pretend backlight".into(), device: lights::OFF_BOARD, zone: 0, grid: None, leds, header: false });
        let mut st = lock(&app.state);
        (st.connected, st.backlight, st.devices, st.lights) = (true, true, devices.clone(), all);
        drop(st);
        app.tick();
        std::thread::sleep(Duration::from_millis(33));
    }
}
