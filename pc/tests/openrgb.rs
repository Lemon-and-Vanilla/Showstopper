//! The program against a stand-in OpenRGB: what is painted, and above all what never is.
mod standin;
use serde_json::json;
use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use std::sync::{Arc, Mutex};
use standin::{board, mouse, openrgb, strip};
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
