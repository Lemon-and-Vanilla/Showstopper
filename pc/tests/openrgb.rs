//! The program against a stand-in OpenRGB: what is painted, and above all what never is.
mod standin;
use serde_json::json;
use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use std::sync::{Arc, Mutex};
use standin::{board, mouse, openrgb, strip, Dev};
use std::time::{Duration, Instant};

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
fn nothing_is_painted_while_the_list_keeps_changing() {
    let (port, rgb) = openrgb(vec![board(), strip(), mouse()]);
    let app = pc("burst", port);
    let pictures = || lock(&rgb).got.iter().filter(|g| g.0 == 1050).count();
    let was = pictures();
    until("they move", 6, || pictures() > was + 20);
    let turn = || { let mut r = lock(&rgb); let mut d = r.devices.clone(); d.rotate_left(1); r.shift(d) };
    turn();
    std::thread::sleep(Duration::from_millis(100)); // one already on its way can't be called back
    let was = pictures();
    (0..8).for_each(|_| { turn(); std::thread::sleep(Duration::from_millis(100)) });
    assert_eq!(pictures(), was);
    until("they move again", 5, || pictures() > was + 20);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn a_second_keyboard_or_hub_does_not_take_over_the_first() {
    let keys = |name| Dev { name, kind: 5, modes: vec![("Direct", 0)], active: 0, zones: vec![("Keyboard", 60, 60, 60)] };
    let hub = |name, now| Dev { name, zones: vec![("Channel 1", 0, 120, now)], ..board() };
    let (port, rgb) = openrgb(vec![keys("Old"), hub("Hub A", 0)]);
    let app = pc("second", port);
    let on = |id: &str| { let st = lock(&app.state); st.lights.iter().find(|l| l.id == id).and_then(|l| st.devices.iter().find(|d| d.index == l.device)).map(|d| d.name.clone()) };
    until("the keyboard is found", 6, || on("pc-keyboard").as_deref() == Some("Old"));
    // the new ones come first in OpenRGB's list, or are plugged in next to the old ones
    lock(&app.store).data["settings"]["zones"] = json!({"pc-channel-1": 0, "pc-channel-1-2": 10});
    lock(&rgb).shift(vec![keys("New"), keys("Old"), hub("Hub A", 10), hub("Hub B", 0)]);
    until("both are found", 6, || on("pc-keyboard-2").is_some() && on("pc-channel-1-2").is_some());
    assert_eq!((on("pc-keyboard").as_deref(), on("pc-keyboard-2").as_deref()), (Some("Old"), Some("New")));
    until("the first hub's plug is off", 5, || lock(&rgb).devices[2].zones[0].3 == 0);
    let sizes = || lock(&rgb).got.iter().filter(|g| g.0 == 1000 && g.1 == "Hub B").count();
    std::thread::sleep(Duration::from_secs(5));
    let now = lock(&rgb).devices[3].zones[0].3;
    assert_eq!((now, sizes()), (10, 1), "the second keeps its lights, set once");
    // the old one is gone for good: the new one takes its place
    lock(&rgb).shift(vec![keys("New")]);
    until("the new one is the keyboard", 5, || on("pc-keyboard").as_deref() == Some("New"));
    lock(&rgb).shift(vec![keys("New"), keys("Old")]); // no: OpenRGB was only slow to find it
    until("the old one is back in its place", 5, || on("pc-keyboard").as_deref() == Some("Old") && on("pc-keyboard-2").as_deref() == Some("New"));
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn a_hub_listed_first_or_alone_does_not_get_the_other_ones_plug() {
    let hub = |name| Dev { name, zones: vec![("Channel 1", 0, 120, 0)], ..board() };
    let (port, rgb) = openrgb(vec![hub("Hub A")]);
    let app = pc("hubs", port);
    lock(&app.store).data["settings"]["zones"] = json!({"pc-channel-1": 20, "pc-channel-1-2": 10});
    let size = |name: &str| lock(&rgb).devices.iter().find(|d| d.name == name).map_or(0, |d| d.zones[0].3);
    until("the first has its size", 6, || size("Hub A") == 20);
    lock(&rgb).shift(vec![hub("Hub B"), hub("Hub A")]);
    until("each has its own size", 6, || size("Hub A") == 20 && size("Hub B") == 10);
    lock(&rgb).shift(vec![hub("Hub B")]); // the first is away
    until("the second is given a size", 6, || size("Hub B") > 0);
    assert_eq!(size("Hub B"), 10);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn a_plug_switched_off_and_on_is_back_on_the_desk() {
    let (port, _rgb) = openrgb(vec![board()]);
    let app = pc("desk", port);
    let ask = |method: &str, url: &str, body: serde_json::Value| {
        let r = showstopper_pc::web::handle(&app, method, url, &serde_json::to_vec(&body).unwrap());
        assert_eq!(r.status, 200, "{method} {url}");
        serde_json::from_slice::<serde_json::Value>(&r.body).unwrap()
    };
    let drawn = || ask("GET", "/api/layout", json!(null))["fixtures"].as_array().unwrap().iter().filter(|f| f["deviceId"] == "pc-jrainbow1").count();
    let on = || lock(&app.state).lights.iter().any(|l| l.id == "pc-jrainbow1");
    until("the plug is found", 6, on);
    assert_eq!(drawn(), 1);
    ask("POST", "/api/pc/settings", json!({"light": "pc-jrainbow1", "leds": 0}));
    until("it is off", 6, || !on());
    assert_eq!(drawn(), 0);
    ask("POST", "/api/pc/settings", json!({"light": "pc-jrainbow1", "leds": 8}));
    until("it is on", 6, on);
    assert_eq!(drawn(), 1);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn a_plug_that_is_switched_off_goes_dark_first() {
    let lit = Dev { modes: vec![("Static", 0), ("Direct", 0)], zones: vec![("JRAINBOW1", 0, 240, 8)], ..board() };
    let (port, rgb) = openrgb(vec![strip()]);
    let app = pc("dark", port);
    lock(&app.store).data["settings"]["zones"] = json!({"pc-jrainbow1": 0});
    lock(&rgb).shift(vec![strip(), lit]);
    until("the plug is off", 6, || lock(&rgb).devices[1].zones[0].3 == 0);
    let got: Vec<_> = lock(&rgb).got.iter().filter(|g| g.1 == "Board" && g.0 >= 1000).map(|g| (g.0, g.2.clone())).collect();
    assert_eq!(got.iter().map(|g| g.0).collect::<Vec<_>>(), [1100, 1050, 1000]);
    assert!(got[1].1.len() == 38 && got[1].1[6..].iter().all(|b| *b == 0), "{:?}", got[1]);
    let _ = std::fs::remove_dir_all(lock(&app.store).dir.clone());
}

#[test]
fn the_mouse_gets_no_size_and_the_backlight_stays_as_the_list_shifts() {
    let (port, rgb) = openrgb(vec![board(), mouse()]);
    lock(&rgb).then = Some(vec![mouse(), board()]);
    let app = pc("size", port);
    let far = showstopper_pc::lights::PcLight { id: "pc-backlight".into(), name: "Backlight".into(), device: showstopper_pc::lights::OFF_BOARD, zone: 0, grid: None, leds: 5, header: false };
    lock(&app.state).lights.push(far);
    until("the board is painted", 6, || lock(&rgb).colors_for("Board") > 5);
    std::thread::sleep(Duration::from_millis(2500)); // it has looked again
    let wrong: Vec<_> = lock(&rgb).got.iter().filter(|g| g.1 == "Mouse" && g.0 >= 1000).map(|g| g.0).collect();
    assert!(wrong.is_empty(), "the mouse was sent {wrong:?}");
    assert!(lock(&app.state).lights.iter().any(|l| l.id == "pc-backlight"));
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
