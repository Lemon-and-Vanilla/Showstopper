//! How fast the program is, with pretend lights only: `cargo run --release --example bench`. Results: bench/results.md.
//! Times are processor time where it can be, so another busy program disturbs them less.
#[path = "../tests/standin/mod.rs"]
#[allow(dead_code)]
mod standin;
use serde_json::{json, Value};
use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use showstopper_pc::web;
use standin::{board, mouse, openrgb, Dev};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{ProcessesToUpdate, System};

const ROUNDS: usize = 7;

fn keyboard() -> Dev {
    Dev { name: "Keyboard", kind: 5, modes: vec![("Direct", 0)], active: 0, zones: vec![("Keyboard", 104, 104, 104)] }
}

/// (processor time in ms, memory in MB) of this program so far
fn used() -> (u64, u64) {
    let (mut s, me) = (System::new(), sysinfo::get_current_pid().unwrap());
    s.refresh_processes(ProcessesToUpdate::Some(&[me]), true);
    s.process(me).map_or((0, 0), |p| (p.accumulated_cpu_time(), p.memory() >> 20))
}

fn say(what: &str, unit: &str, mut v: Vec<f64>) {
    v.sort_by(f64::total_cmp);
    println!("| {what} | {:.2} {unit} | {:.2} to {:.2} |", v[v.len() / 2], v[0], v[v.len() - 1]);
}

fn main() {
    let dir = std::env::temp_dir().join(format!("showstopper-bench-{}", std::process::id()));
    let mut store = Store::open(dir.clone()).unwrap();
    store.data["settings"]["zones"] = json!({"pc-jrainbow1": 8});
    // as full as after a year of use
    let px: Vec<Value> = (0..132).map(|i| json!(format!("#{:02x}00ff", i))).collect();
    store.data["designs"] = json!((0..60).map(|i| json!({"id": i.to_string(), "name": "d", "shape": "grid", "px": px})).collect::<Vec<_>>());
    store.data["looks"] = json!((0..20).map(|i| json!({"id": i.to_string(), "name": "l", "mode": "off", "idle": {"pc-keyboard": {"px": px}}})).collect::<Vec<_>>());
    let app = Arc::new(App { store: Mutex::new(store), state: Default::default(), show_window: Default::default(), menu: Default::default() });
    let (port, rgb) = openrgb(vec![keyboard(), board(), mouse()]);
    app.clone().run(port);
    while !lock(&app.state).connected || lock(&app.state).lights.len() < 2 {
        std::thread::sleep(Duration::from_millis(50));
    }
    let ids: Vec<String> = lock(&app.state).lights.iter().map(|l| l.id.clone()).collect();
    let api = |method: &str, url: &str, body: Value| web::handle(&app, method, url, body.to_string().as_bytes());
    let dress = |v: Value, desk: Value| {
        let mut s = lock(&app.store);
        s.data["idle"] = Value::Object(ids.iter().map(|id| (id.clone(), v.clone())).collect());
        s.data["desk_fx"] = desk;
    };
    assert!(lock(&app.state).lights.iter().any(|l| l.grid.is_some()), "the keyboard has its keys");
    api("GET", "/api/layout", Value::Null); // puts the lights on the desk
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == "soak") {
        let minutes: u64 = args.get(2).and_then(|m| m.parse().ok()).unwrap_or(60);
        let kinds = [json!({"kind": "flow"}), json!({"kind": "busy"}), json!({"kind": "show", "effect": "rainbow", "params": {}}), json!({"kind": "show", "effect": "fire", "params": {}})];
        // no typing light: asking for the keys would take taps away from the copy that is in use
        let (start, mut turn, mut cpu) = (Instant::now(), 0usize, used().0);
        let pause = args.get(3).and_then(|m| m.parse().ok()).unwrap_or(3000);
        let (mut stray, mut shifts, mut painted, mut silent) = (0, 0, 0, 0);
        while start.elapsed().as_secs() < minutes * 60 {
            turn += 1;
            dress(json!({"px": px, "painted": turn % 5 == 0, "fx": kinds[turn % 4]}), if turn % 7 == 0 { json!({"on": true, "effect": "rainbow", "params": {"speed": turn % 9}}) } else { Value::Null });
            for url in ["/api/pc/devices", "/api/pc/setup", "/api/live", "/api/pc/shelf"] {
                assert_eq!(api("GET", url, Value::Null).status, 200, "{url}");
            }
            let _ = lock(&app.store).save();
            let mut r = lock(&rgb);
            if turn % 20 == 0 {
                r.clients.drain(..).for_each(|c| { let _ = c.shutdown(std::net::Shutdown::Both); }); // OpenRGB restarts
            } else if turn % 3 == 0 {
                let mut order = r.devices.clone();
                order.rotate_left(1);
                r.shift(order);
                shifts += 1;
            }
            for g in r.got.iter().filter(|g| g.1 == "Mouse" && g.0 >= 1000) {
                stray += 1;
                println!("{:.1} min: packet {} of {} bytes for another device reached the mouse's number ({stray} in {shifts} shifts)", start.elapsed().as_secs_f64() / 60.0, g.0, g.2.len());
            }
            let n = r.colors_for("Keyboard");
            painted += n;
            silent += usize::from(n == 0); // expected right after a restart, 1 turn in 20
            r.got.clear();
            r.clients.retain(|c| c.peer_addr().is_ok());
            drop(r);
            if turn % 120 == 1 {
                let (c, mb) = used();
                println!("{:>4} min: {mb} MB, {:.1} s of processor time since the last line, {painted} keyboard pictures, {silent} turns without any", start.elapsed().as_secs() / 60, (c - cpu) as f64 / 1e3);
                (cpu, painted, silent) = (c, 0, 0);
            }
            std::thread::sleep(Duration::from_millis(pause));
        }
        println!("{stray} strays in {shifts} shifts");
        let _ = std::fs::remove_dir_all(dir);
        return;
    }
    println!("| What | Middle | From to |\n|---|---|---|");
    let looks = [
        ("a design", json!({"px": px, "painted": true}), Value::Null),
        ("a moving design", json!({"px": px, "painted": true, "fx": {"kind": "flow"}}), Value::Null),
        ("a show effect on each", json!({"fx": {"kind": "show", "effect": "rainbow", "params": {}}}), Value::Null),
        ("one effect across the desk", json!({}), json!({"on": true, "effect": "rainbow", "params": {}})),
        ("a design with typing light", json!({"px": px, "painted": true, "typing": {"kind": "ripple", "color": "#ffffff"}}), Value::Null),
    ];
    for (name, v, desk) in looks {
        dress(v, desk);
        assert!(app.tick().values().flatten().any(|c| *c != [0; 3]), "{name}: something is lit");
        let runs = (0..ROUNDS).map(|_| {
            let t = Instant::now();
            (0..300).for_each(|_| { app.tick(); });
            t.elapsed().as_secs_f64() * 1e6 / 300.0
        }).collect();
        say(&format!("One picture: {name}"), "µs", runs);
        let runs = (0..3).map(|_| {
            let (t, before) = (Instant::now(), used().0);
            std::thread::sleep(Duration::from_secs(5));
            (used().0 - before) as f64 / t.elapsed().as_millis() as f64 * 100.0
        }).collect();
        say(&format!("Running, OpenRGB included: {name}"), "% of one core", runs);
    }
    for url in ["/api/pc/devices", "/api/pc/setup", "/api/pc/settings", "/api/pc/shelf", "/api/live", "/devices", "/api/effects/previews", "/api/pc/previews"] {
        let first = Instant::now();
        let size = api("GET", url, Value::Null).body.len();
        let first = first.elapsed().as_secs_f64() * 1e3;
        let runs = (0..ROUNDS * 5).map(|_| { let t = Instant::now(); api("GET", url, Value::Null); t.elapsed().as_secs_f64() * 1e3 }).collect();
        say(&format!("{url} ({} KB, first time {first:.1} ms)", size / 1024), "ms", runs);
    }
    let runs = (0..ROUNDS * 3).map(|_| { let t = Instant::now(); let _ = lock(&app.store).save(); t.elapsed().as_secs_f64() * 1e3 }).collect();
    say("Saving the settings", "ms", runs);
    let runs = (0..ROUNDS).map(|_| { let t = Instant::now(); showstopper_pc::music::playing(); t.elapsed().as_secs_f64() * 1e3 }).collect();
    say("Asking whether there's sound (once a second, only when nobody is there)", "ms", runs);
    // it looks at the real screen, keeps 48 x 27 averaged colors in memory for a moment, and lights nothing
    let screen = showstopper_pc::follow::Follow::start(showstopper_pc::follow::Watch::of(&serde_json::json!({})));
    std::thread::sleep(Duration::from_secs(1));
    let runs = (0..3).map(|_| {
        let before = used().0;
        std::thread::sleep(Duration::from_secs(5));
        (used().0 - before) as f64 / 50.0
    }).collect();
    say("Immersive mode, watching the screen", "% of one core", runs);
    drop(screen);
    println!("\nMemory: {} MB", used().1);
    let _ = std::fs::remove_dir_all(dir);
}
