//! The link to the house against a stand-in server: what its own test of the link found must stay fixed
//! (PC-AGENT-BRIEF.md, "what a test of the link found"). No real light, OpenRGB or house is used.
use serde_json::{json, Value};
use showstopper_pc::lights::PcLight;
use showstopper_pc::player::{lock, App};
use showstopper_pc::store::{now_ms, Store};
use showstopper_pc::house;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const RED: [u8; 3] = [255, 0, 0];
const BLUE: [u8; 3] = [0, 0, 255];
const REST: [u8; 3] = [0, 255, 0];

struct House {
    answer: Value,
    show: Value,
    /// how many of the next requests for this address fail
    fail: Vec<(&'static str, u32)>,
    hellos: Vec<Value>,
}

/// A server that knows the addresses the PC asks for
fn house() -> (String, Arc<Mutex<House>>) {
    let http = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
    let base = format!("http://{}", http.server_addr().to_ip().unwrap());
    let clip = |start, color| json!({"id": color, "track": "all", "start": start, "dur": 50, "effect": "solid", "params": {"color": color}});
    let show = json!({"id": "s1", "duration": 100, "clips": [clip(0, "#ff0000"), clip(50, "#0000ff")]});
    let house = Arc::new(Mutex::new(House { answer: json!({"do": "stop"}), show, fail: vec![], hellos: vec![] }));
    for _ in 0..4 {
        let (http, house) = (http.clone(), house.clone());
        std::thread::spawn(move || while let Ok(mut r) = http.recv() {
            let path = r.url().to_string();
            let mut body = String::new();
            let _ = r.as_reader().read_to_string(&mut body);
            let body: Value = serde_json::from_str(&body).unwrap_or_default();
            if path.starts_with("/media/") {
                let (code, song) = if lock(&house).fail.iter().any(|f| path.starts_with(f.0)) { (500, "") } else { (200, "fLaC song") };
                let _ = r.respond(tiny_http::Response::from_string(song).with_status_code(code));
                continue;
            }
            let failing = lock(&house).fail.iter_mut().find(|f| path.starts_with(f.0) && f.1 > 0).map(|f| f.1 -= 1).is_some();
            let answer = match path.as_str() {
                _ if failing => None,
                "/api/version" => Some(json!({"version": "test"})),
                "/api/pc/hello" => {
                    lock(&house).hellos.push(body);
                    Some(json!({"ok": true, "server_ms": now_ms()}))
                }
                "/api/pc/next" => {
                    let asked = Instant::now();
                    let what = |v: &Value| json!([v["do"], v["show_id"], v["rev"], v["edits"], v["start_ms"]]);
                    while what(&lock(&house).answer) == what(&body["state"]) && asked.elapsed() < Duration::from_secs(5) {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    let mut a = lock(&house).answer.clone();
                    a["server_ms"] = json!(now_ms());
                    Some(a)
                }
                "/api/pc/analysis/s1" => Some(json!({"analysis": {"bpm": 120}})),
                "/api/pc/show/s1" | "/api/shows/s1" => Some(lock(&house).show.clone()),
                "/api/devices" => Some(json!({"devices": [{"id": "pc-x", "room": "PC"}, {"id": "porch", "room": "Outside"}]})),
                "/api/layout" => Some(json!({"fixtures": [{"id": "pc-x", "deviceId": "pc-x", "type": "string", "count": 4, "points": [[0, 0], [100, 0]]}]})),
                "/api/groups" => Some(json!([])),
                _ => None,
            };
            let (code, text) = answer.map_or((500, "{}".into()), |a| (200, a.to_string()));
            let kind = tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap();
            let _ = r.respond(tiny_http::Response::from_string(text).with_status_code(code).with_header(kind));
        });
    }
    (base, house)
}

fn pc(name: &str, base: &str, lights: bool) -> Arc<App> {
    let dir = std::env::temp_dir().join(format!("showstopper-link-{name}-{}", std::process::id()));
    let mut store = Store::open(dir).unwrap();
    store.data["settings"]["server"] = json!(base);
    store.data["idle"] = json!({"pc-x": {"color": "#00ff00", "brightness": 100}});
    let app = Arc::new(App { store: Mutex::new(store), state: Default::default(), show_window: Default::default(), menu: Default::default() });
    if lights {
        lock(&app.state).lights = vec![PcLight { id: "pc-x".into(), name: "x".into(), device: 0, zone: 0, grid: None, leds: 4, header: false }];
    }
    house::run(app.clone());
    app
}

fn color(app: &App) -> [u8; 3] {
    app.tick().get("pc-x").map_or([1; 3], |px| px[0])
}

/// How long until it is so; fails after `secs`
fn until(what: &str, secs: f64, mut so: impl FnMut() -> bool) -> f64 {
    let t = Instant::now();
    while !so() {
        assert!(t.elapsed().as_secs_f64() < secs, "still not after {secs} s: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
    t.elapsed().as_secs_f64()
}

fn play(at_s: u64, rev: u32) -> Value {
    json!({"do": "play", "set": "front", "show_id": "s1", "rev": rev, "edits": 0, "loop": false, "part": null, "start_ms": now_ms() - at_s * 1000})
}

fn done(app: Arc<App>) {
    let dir = lock(&app.store).dir.clone();
    lock(&app.store).data["settings"]["server"] = json!("");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_house_show_comes_at_the_right_moment_and_goes_again() {
    let (base, house) = house();
    let app = pc("joins", &base, true);
    until("connected", 3.0, || lock(&app.state).server_online);
    assert_eq!(color(&app), REST);
    let hello = lock(&house).hellos[0].clone();
    assert_eq!((&hello["lights"], &hello["fixtures"][0]["deviceId"]), (&json!(["pc-x"]), &json!("pc-x")));
    lock(&house).answer = play(48, 1);
    let red = until("the show's first color", 1.5, || color(&app) == RED);
    let blue = until("the show's second color", 3.0, || color(&app) == BLUE);
    assert!((red + blue - 2.0).abs() < 0.25, "blue came {} s after the start, not 2", red + blue);
    lock(&house).answer = play(10, 1); // moved back
    until("the moved show", 1.0, || color(&app) == RED);
    lock(&house).answer = json!({"do": "stop"});
    until("its own color again", 1.0, || color(&app) == REST);
    done(app);
}

#[test]
fn a_failed_request_as_a_show_starts_is_asked_again() {
    let (base, house) = house();
    let app = pc("retry", &base, true);
    until("connected", 3.0, || lock(&app.state).server_online);
    lock(&house).fail = vec![("/api/layout", 1)];
    lock(&house).answer = play(5, 1);
    until("the show, one failure later", 4.0, || color(&app) == RED);
    done(app);
}

#[test]
fn a_dropped_connection_or_the_next_show_leaves_no_gap() {
    let (base, house) = house();
    let app = pc("gap", &base, true);
    lock(&house).answer = play(5, 1);
    until("the show", 4.0, || color(&app) == RED);
    let steady = |what: &str, secs: f64| {
        let t = Instant::now();
        while t.elapsed().as_secs_f64() < secs {
            assert_eq!(color(&app), RED, "{what}, after {:?}", t.elapsed());
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    let hellos = lock(&house).hellos.len();
    lock(&house).fail = vec![("/api/pc/next", 1)];
    lock(&house).answer = play(5, 1); // has it answer, with the failure
    steady("a dropped connection", 1.5);
    assert!(lock(&house).hellos.len() > hellos, "it said hello again");
    lock(&house).answer = play(0, 2); // the next show of a list
    steady("the next show", 1.5);
    lock(&house).fail = vec![("/api/pc/show/s1", 1)];
    lock(&house).answer = play(5, 3); // edited while it plays, and the first try to fetch it fails
    steady("an edit that can't be fetched at once", 2.5);
    done(app);
}

#[test]
fn a_show_for_some_rooms_only_lights_those() {
    let (base, house) = house();
    let app = pc("rooms", &base, true);
    lock(&house).show["rooms"] = json!(["PC"]);
    lock(&house).answer = play(5, 1);
    until("a show for the PC's room", 4.0, || color(&app) == RED);
    lock(&house).show["rooms"] = json!(["Outside"]);
    lock(&house).answer = play(5, 2);
    until("its own color in a show for another room", 3.0, || color(&app) == REST);
    done(app);
}

#[test]
fn the_server_counts_as_there_without_openrgb_and_as_gone_when_it_is() {
    let (base, _house) = house();
    let app = pc("nolights", &base, false);
    until("connected without a light", 3.0, || lock(&app.state).server_online);
    lock(&app.store).data["settings"]["server"] = json!("http://127.0.0.1:9");
    until("gone", 8.0, || !lock(&app.state).server_online);
    let door = || serde_json::from_slice::<Value>(&showstopper_pc::web::handle(&app, "GET", "/api/pc/house", b"").body).unwrap();
    assert_eq!(door(), json!({"server": "http://127.0.0.1:9", "there": false}));
    lock(&app.store).data["settings"]["server"] = json!(base);
    assert_eq!(door(), json!({"server": base, "there": true}));
    done(app);
}

#[test]
fn a_copied_house_show_brings_its_song_and_a_bad_answer_changes_nothing() {
    let (base, house) = house();
    let app = pc("copy", &base, true);
    let copy = |replace: bool| house::pc_api(&app, "POST", &["house", "copy"], &json!({"id": "s1", "replace": replace})).status;
    let song = |name: &str| lock(&house).show["audio"] = json!(format!("/media/{name}"));
    let saved = || lock(&app.store).data["shows"]["s1"].clone();
    let media = lock(&app.store).dir.join("media");
    let files = || std::fs::read_dir(&media).unwrap().count();
    lock(&house).show["rooms"] = json!(["Outside"]);
    lock(&house).show["clips"][0]["track"] = json!("porch");
    lock(&house).show["clips"][1]["track"] = json!("pc-x");

    // names that would leave the folder, or run as a page
    for bad in ["../data.json", "..", "a/b.mp3", "a%2Fb.mp3", "page.html", ""] {
        song(bad);
        assert_eq!(copy(false), 502, "{bad}");
    }
    song("song-1.flac");
    lock(&house).fail = vec![("/media/", 1)];
    assert_eq!(copy(false), 502); // no show without its song
    assert!(saved().is_null() && files() == 0);

    lock(&house).fail.clear();
    assert_eq!(copy(false), 200);
    let show = saved();
    assert_eq!((&show["clips"][0]["track"], &show["clips"][1]["track"], &show["rooms"]), (&json!("all"), &json!("pc-x"), &Value::Null));
    assert_eq!(std::fs::read(media.join("song-1.flac")).unwrap(), b"fLaC song");
    assert_eq!(lock(&app.store).data["analysis"]["s1"]["bpm"], 120);

    // the owner's changes stay until they say to replace them
    lock(&app.store).data["shows"]["s1"]["name"] = json!("mine");
    assert_eq!((copy(false), &saved()["name"]), (409, &json!("mine")));
    lock(&house).show["clips"] = json!([1]);
    assert_eq!((copy(true), &saved()["name"]), (502, &json!("mine")));
    lock(&house).show["clips"] = json!([]);
    assert_eq!((copy(true), &saved()["name"]), (200, &Value::Null));
    done(app);
}
