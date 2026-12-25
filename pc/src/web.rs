//! The server inside the app (127.0.0.1 only): the built screens, and the addresses they ask for, answered for the
//! PC's own lights (docs/SCREENS.md). PC-only addresses are under /api/pc/.
use crate::lights::PcLight;
use crate::player::{lock, mode_of, rgb, App, Play};
use crate::store::{new_id, now_ms, Store};
use crate::house;
use base64::Engine;
use include_dir::{include_dir, Dir};
use serde_json::{json, Map, Value};
use showstopper_engine::{area_of, effect_previews, effects_json, frame_hex};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::io::{Cursor, Read};
use std::sync::Arc;
use std::time::Instant;

pub const PORT: u16 = 8377;
static SCREENS: Dir = include_dir!("$CARGO_MANIFEST_DIR/web-dist");
const DESIGN_PAGE: &str = include_str!("../ui/design.html");
const SETTINGS_PAGE: &str = include_str!("../ui/settings.html");
const LIGHTS_PAGE: &str = include_str!("../ui/lights.html");
const HOUSE_PAGE: &str = include_str!("../ui/house.html");
const PC_LIGHTS: &str = include_str!("../ui/lights.js");
const PC_STYLE: &str = include_str!("../ui/pc.css");
const PC_HOOK: &str = include_str!("../ui/hook.js");

pub struct Reply {
    pub status: u16,
    pub kind: &'static str,
    pub body: Vec<u8>,
}

fn ok(v: Value) -> Reply {
    Reply { status: 200, kind: "application/json", body: serde_json::to_vec(&v).unwrap_or_default() }
}

fn fail(status: u16, words: &str) -> Reply {
    Reply { status, ..ok(json!({"error": words})) }
}

fn kind_of(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript",
        "css" => "text/css",
        "woff2" => "font/woff2",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

fn layout_of(store: &Store) -> (Value, Vec<Value>) {
    (store.data["layout"].clone(), store.data["groups"].as_array().cloned().unwrap_or_default())
}

fn fixtures_mut(store: &mut Store) -> &mut Vec<Value> {
    if !store.data["layout"]["fixtures"].is_array() {
        store.data["layout"]["fixtures"] = json!([]);
    }
    store.data["layout"]["fixtures"].as_array_mut().unwrap()
}

/// Give a light that has never been in the layout its starting place (one deleted by hand stays deleted)
pub fn place_new(store: &mut Store, lights: &[PcLight]) -> bool {
    let mut added = false;
    for l in lights {
        if store.data["placed"][&l.id] == true {
            continue;
        }
        let slot = store.data["placed"].as_object().map_or(0, Map::len);
        if !store.data["placed"].is_object() {
            store.data["placed"] = json!({});
        }
        store.data["placed"][&l.id] = json!(true);
        let f = crate::desk::fixture(store, l, slot);
        fixtures_mut(store).push(f);
        added = true;
    }
    added
}

fn state_of(store: &Store, id: &str, online: bool) -> Value {
    let v = &store.data["idle"][id];
    let color = v["color"].as_str().and_then(rgb).unwrap_or([255, 140, 50]);
    json!({"on": v["on"] != false, "brightness": v["brightness"].as_u64().unwrap_or(60), "color": color, "online": online,
           "saturation": v["saturation"].as_u64().unwrap_or(100)})
}

/// A warm or cool white, roughly, for the screens' white slider
fn kelvin_rgb(k: f64) -> [u8; 3] {
    let t = ((k - 2700.0) / 3800.0).clamp(0.0, 1.0);
    [255, (167.0 + 82.0 * t) as u8, (87.0 + 166.0 * t) as u8]
}

/// The screens' light command, kept as the light's color for when nothing plays
fn control(store: &mut Store, id: &str, cmd: &Value) {
    if cmd["color"].is_array() || cmd["kelvin"].is_number() {
        house::uncover(store, id);
    }
    if !store.data["idle"][id].is_object() {
        if !store.data["idle"].is_object() {
            store.data["idle"] = json!({});
        }
        store.data["idle"][id] = json!({});
    }
    let v = &mut store.data["idle"][id];
    if cmd["on"].is_boolean() {
        v["on"] = cmd["on"].clone();
    }
    if let Some(b) = cmd["brightness"].as_f64() {
        v["brightness"] = json!(b.clamp(0.0, 100.0).round() as u64);
        if b > 0.0 && !cmd["on"].is_boolean() {
            v["on"] = json!(true); // the screens show a dimmed light as on
        }
    }
    if let Some(s) = cmd["saturation"].as_f64() {
        v["saturation"] = json!(s.clamp(0.0, 200.0).round() as u64);
    }
    let color = cmd["color"].as_array().map(|c| [0, 1, 2].map(|i| c.get(i).and_then(Value::as_u64).unwrap_or(0).min(255) as u8));
    if let Some([r, g, b]) = color.or_else(|| cmd["kelvin"].as_f64().map(kelvin_rgb)) {
        v["color"] = json!(format!("#{r:02x}{g:02x}{b:02x}"));
        v["on"] = json!(true);
        v["painted"] = json!(false); // one color again; a design made for it is kept (`px`)
    }
}

/// Give every light the same mode; screen-following and music stop a show played here
pub fn set_mode(app: &App, mode: &str) {
    {
        let mut store = lock(&app.store);
        store.data["settings"]["mode"] = json!(mode);
        for v in store.data["idle"].as_object_mut().into_iter().flat_map(|all| all.values_mut()).filter_map(Value::as_object_mut) {
            v.remove("mode");
        }
        let _ = store.save();
    }
    if mode != "off" {
        lock(&app.state).local = None;
    }
}

/// The mode all lights have, or "mixed"
pub fn mode_now(app: &App) -> String {
    let ids: Vec<String> = lock(&app.state).lights.iter().map(|l| l.id.clone()).collect();
    let store = lock(&app.store);
    let (idle, all) = (&store.data["idle"], &store.data["settings"]["mode"]);
    let first = ids.first().map_or(all.as_str().unwrap_or("off"), |id| mode_of(idle, all, id));
    if ids.iter().all(|id| mode_of(idle, all, id) == first) { first.into() } else { "mixed".into() }
}

fn player_status(app: &App) -> Value {
    let st = lock(&app.state);
    let play = st.local.as_ref().and_then(|p| Some((p, p.position(Instant::now())?)));
    json!({
        "playing": play.is_some(), "t": play.map_or(0.0, |p| p.1), "output": play.is_some_and(|p| p.0.output),
        "show_id": play.map(|p| p.0.show_id.clone()), "loop": play.is_some_and(|p| p.0.looping),
        "part": play.and_then(|p| p.0.part).map(|(a, b)| json!({"a": a, "b": b})),
        "playlist": null, "others": [], "session": "front", "frame": {}, "warnings": [], "server_audio": false,
    })
}

fn live(app: &App) -> Value {
    let hex = |px: &[[u8; 3]]| px.iter().map(|c| format!("{:02x}{:02x}{:02x}", c[0], c[1], c[2])).collect::<String>();
    let (layout, _) = layout_of(&lock(&app.store));
    let st = lock(&app.state);
    let playing = st.house.as_ref().or(st.local.as_ref().filter(|p| p.output));
    let mut frame = Map::new();
    for f in layout["fixtures"].as_array().into_iter().flatten() {
        let (Some(id), Some(dev)) = (f["id"].as_str(), f["deviceId"].as_str()) else { continue };
        if let Some(px) = st.now.get(dev) {
            frame.insert(id.into(), json!(hex(px)));
        }
    }
    // the PC's own pages go by the light, which can be off the drawing or have been put back there under another id
    for (id, px) in &st.now {
        frame.entry(id.clone()).or_insert_with(|| json!(hex(px)));
    }
    let name = playing.map(|p| p.show["name"].clone());
    let shows = name.clone().map_or(json!({}), |n| json!({"front": n}));
    json!({"source": if playing.is_some() { "show" } else { "lights" }, "frame": frame, "show": name,
           "t": playing.and_then(|p| p.position(Instant::now())), "shows": shows, "playlist": null, "offline": [], "scene": []})
}

fn part_of(v: &Value) -> Option<(f64, f64)> {
    let a = v.get("a").or_else(|| v.get(0))?.as_f64()?;
    let b = v.get("b").or_else(|| v.get(1))?.as_f64()?;
    (b > a).then_some((a, b))
}

fn play(app: &App, body: &Value) -> Reply {
    let show = body["show"].clone();
    if !show.is_object() {
        return fail(400, "No show to play.");
    }
    let output = body["output"] == true;
    let (layout, groups, analysis) = {
        let store = lock(&app.store);
        let (l, g) = layout_of(&store);
        (l, g, store.data["analysis"].get(show["id"].as_str().unwrap_or("")).cloned())
    };
    match Play::new(show, &layout, &groups, analysis.as_ref(), None) {
        Ok(mut p) => {
            p.from = body["t"].as_f64().unwrap_or(0.0);
            p.looping = body["loop"] == true;
            p.part = part_of(&body["part"]);
            p.output = output;
            lock(&app.state).local = Some(p);
            ok(player_status(app))
        }
        Err(e) => fail(400, &e),
    }
}

fn player_frame(app: &App, body: &Value) -> Value {
    let mut st = lock(&app.state);
    let now = Instant::now();
    let asked = body["t"].as_f64();
    let drawn = st.local.as_mut().and_then(|p| {
        let t = p.position(now)?;
        let at = asked.unwrap_or(t);
        Some((t, at, frame_hex(&p.frame(at).ok()?), p.show_id.clone()))
    });
    match drawn {
        Some((t, at, frame, id)) => json!({"playing": true, "t": t, "frame": frame, "frame_t": at, "show_id": id, "waited": 0, "warnings": []}),
        None => json!({"playing": false, "t": 0, "frame": {}, "warnings": []}),
    }
}

fn draw(app: &App, body: &Value) -> Reply {
    let (layout, groups, analysis) = {
        let store = lock(&app.store);
        let (l, g) = layout_of(&store);
        (l, g, store.data["analysis"].get(body["show"]["id"].as_str().unwrap_or("")).cloned())
    };
    let mut p = match Play::new(body["show"].clone(), &layout, &groups, analysis.as_ref(), None) {
        Ok(p) => p,
        Err(e) => return fail(400, &e),
    };
    match p.frame(body["t"].as_f64().unwrap_or(0.0)) {
        Ok(f) => ok(json!({"frame": frame_hex(&f)})),
        Err(e) => fail(400, &e),
    }
}

/// Save a "data:...;base64,..." upload under /media and return its address
fn upload(store: &Store, stem: &str, data: &Value) -> Result<String, &'static str> {
    let (head, b64) = data.as_str().and_then(|d| d.split_once(";base64,")).ok_or("That file couldn't be read.")?;
    let ext = match head.trim_start_matches("data:") {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/ogg" => "ogg",
        "audio/mp4" | "audio/x-m4a" | "audio/aac" => "m4a",
        "audio/flac" | "audio/x-flac" => "flac",
        _ => return Err("That kind of file isn't supported."),
    };
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "That file couldn't be read.")?;
    let stem: String = stem.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let name = format!("{stem}-{}.{ext}", now_ms());
    std::fs::write(store.dir.join("media").join(&name), bytes).map_err(|_| "The file couldn't be saved.")?;
    Ok(format!("/media/{name}"))
}

pub fn is_media(name: &str) -> bool {
    matches!(name.rsplit('.').next(), Some("jpg" | "png" | "mp3" | "wav" | "ogg" | "m4a" | "flac"))
}

fn media(dir: &std::path::Path, name: &str) -> Reply {
    let safe = !name.is_empty() && !name.contains("..") && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    // pictures and sound only: nothing under /media may run as a page of ours
    match (safe && is_media(name)).then(|| std::fs::read(dir.join("media").join(name)).ok()).flatten() {
        Some(body) => Reply { status: 200, kind: kind_of(name), body },
        None => fail(404, "No such file."),
    }
}

/// Find the beats of a show's song (needs ffmpeg) and keep them, unless the song was changed meanwhile
fn find_beats(app: &App, id: &str) -> Result<Value, String> {
    let song = |store: &Store| store.data["shows"].get(id).and_then(|s| s["audio"].as_str().map(String::from));
    let (dir, audio, bars) = {
        let store = lock(&app.store);
        let bars: Vec<f64> = store.data["analysis"][id]["downbeats"].as_array().into_iter().flatten().filter_map(Value::as_f64).collect();
        (store.dir.join("media"), song(&store).ok_or("This show has no music.")?, bars)
    };
    let name = audio.strip_prefix("/media/").filter(|n| is_media(n) && !n.contains(['/', '\\'])).ok_or("This show has no music.")?;
    // on a thread of its own, so that a song it can't make sense of can't take anything else down
    let path = dir.join(name);
    let work = std::thread::spawn(move || showstopper_engine::analysis::analyze(&path, Some(&bars).filter(|b| !b.is_empty()).map(|b| b.as_slice())));
    let found = work.join().map_err(|_| "The beats couldn't be found.".to_string())?.map_err(|e| e.replace(" on the server", ""))?;
    let mut store = lock(&app.store);
    if song(&store).as_deref() == Some(&audio) {
        store.data["analysis"][id] = found.clone();
        store.save().map_err(|_| "Couldn't save on this PC.")?;
    }
    Ok(found)
}

/// Addresses about saved things: everything that only reads or writes the store
fn stored(store: &mut Store, lights: &[PcLight], away: &[String], method: &str, path: &[&str], body: &Value) -> Reply {
    let save = |store: &Store, v: Value| match store.save() {
        Ok(()) => ok(v),
        Err(_) => fail(500, "Couldn't save on this PC."),
    };
    let state = |store: &Store, id: &str| state_of(store, id, lights.iter().any(|l| l.id == id) && !away.iter().any(|a| a == id));
    let states = |store: &Store| lights.iter().map(|l| (l.id.clone(), state(store, &l.id))).collect::<Map<_, _>>();
    match (method, path) {
        ("GET", ["devices"]) => {
            let devices: Vec<Value> = lights
                .iter()
                .map(|l| json!({"id": l.id, "name": l.name, "kind": "pc", "room": "PC", "lan": true, "state": state(store, &l.id),
                                "capabilities": {"color": true, "white": true, "per_bulb": true}}))
                .collect();
            ok(json!({"devices": devices, "scenes": [], "has_govee_key": false, "govee_lan_error": null}))
        }
        ("GET", ["states"]) => ok(Value::Object(states(store))),
        ("GET", ["devices", id, "state"]) => ok(state(store, id)),
        ("GET", ["devices", _, "meta"]) => ok(json!({"scenes": [], "note": "No scenes for this light."})),
        ("POST", ["devices", id, "control"]) => {
            control(store, id, body);
            let v = state(store, id);
            save(store, v)
        }
        ("POST", ["control"]) => {
            let ids: Vec<&str> = body["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let mut out = Map::new();
            for id in ids {
                control(store, id, body);
                out.insert(id.into(), state(store, id));
            }
            save(store, Value::Object(out))
        }
        ("GET", ["layout"]) => {
            if place_new(store, lights) {
                let _ = store.save();
            }
            ok(store.data["layout"].clone())
        }
        ("PUT", ["layout"]) if body["fixtures"].is_array() => {
            store.data["layout"] = body.clone();
            save(store, json!({}))
        }
        ("POST", ["layout", "background"]) => match upload(store, "photo", &body["data"]) {
            Err(e) => fail(400, e),
            Ok(url) => {
                let view = body["view"].as_str().unwrap_or("front");
                if view == "front" {
                    store.data["layout"]["background"] = json!(url);
                } else if let Some(v) = store.data["layout"]["views"].as_array_mut().and_then(|a| a.iter_mut().find(|v| v["id"] == view)) {
                    v["background"] = json!(url);
                }
                save(store, json!({"background": url}))
            }
        },
        ("DELETE", ["layout", "background", rest @ ..]) => {
            match rest.first() {
                None => store.data["layout"]["background"] = Value::Null,
                Some(view) => {
                    if let Some(v) = store.data["layout"]["views"].as_array_mut().and_then(|a| a.iter_mut().find(|v| v["id"] == *view)) {
                        v["background"] = Value::Null;
                    }
                }
            }
            save(store, json!({}))
        }
        ("GET", ["groups"]) => ok(store.data["groups"].clone()),
        ("PUT", ["groups"]) if body["groups"].is_array() => {
            let mut groups = body["groups"].clone();
            for g in groups.as_array_mut().unwrap() {
                if g.is_object() && !g["id"].as_str().is_some_and(|i| i.starts_with("grp_")) {
                    g["id"] = json!(format!("grp_{}", new_id()));
                }
            }
            store.data["groups"] = groups.clone();
            save(store, groups)
        }
        ("GET", ["presets"]) => ok(store.data["presets"].clone()),
        ("POST", ["presets"]) if body.is_object() => {
            let mut p = body.clone();
            p["id"] = json!(new_id());
            if let Some(a) = store.data["presets"].as_array_mut() {
                a.push(p.clone());
            }
            save(store, p)
        }
        ("DELETE", ["presets", id]) => {
            if let Some(a) = store.data["presets"].as_array_mut() {
                a.retain(|p| p["id"] != *id);
            }
            save(store, json!({}))
        }
        ("GET", ["colors"]) => ok(json!({"colors": store.data.get("colors").cloned().unwrap_or(json!([]))})),
        ("PUT", ["colors"]) if body["colors"].is_array() => {
            store.data["colors"] = body["colors"].clone();
            save(store, json!({"colors": body["colors"]}))
        }
        ("GET", ["shows"]) => {
            let list: Vec<Value> = store.data["shows"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.values())
                .map(|s| {
                    json!({"id": s["id"], "name": s["name"], "duration": s["duration"], "audio": s.get("audio").unwrap_or(&Value::Null),
                           "updated": s["updated"], "clips": s["clips"].as_array().map_or(0, Vec::len)})
                })
                .collect();
            ok(json!(list))
        }
        ("POST", ["shows"]) => {
            let id = new_id();
            let name = body["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("New show");
            let show = json!({"id": id, "name": name, "duration": 60, "clips": [], "rev": 1, "updated": now_ms() / 1000});
            store.data["shows"][&id] = show.clone();
            save(store, show)
        }
        ("GET", ["shows", id]) => store.data["shows"].get(*id).map_or_else(|| fail(404, "That show is gone."), |s| ok(s.clone())),
        ("PUT", ["shows", id]) if body.is_object() => {
            let Some(old) = store.data["shows"].get(*id) else { return fail(404, "That show is gone.") };
            let rev = old["rev"].as_u64().unwrap_or(0);
            if body["force"] != true && body["base"].as_u64().is_some_and(|b| b != rev) {
                return fail(409, "This show was changed somewhere else.");
            }
            let mut show = body.clone();
            let m = show.as_object_mut().unwrap();
            m.remove("base");
            m.remove("force");
            show["id"] = json!(id);
            show["rev"] = json!(rev + 1);
            show["updated"] = json!(now_ms() / 1000);
            store.data["shows"][*id] = show;
            save(store, json!({"rev": rev + 1}))
        }
        ("DELETE", ["shows", id]) => {
            for key in ["shows", "analysis"] {
                if let Some(m) = store.data[key].as_object_mut() {
                    m.shift_remove(*id);
                }
            }
            save(store, json!({}))
        }
        ("POST", ["shows", "area"]) => {
            let (layout, groups) = layout_of(store);
            let track = body["track"].as_str().unwrap_or("all");
            match Play::new(body["show"].clone(), &layout, &groups, None, None).and_then(|p| area_of(&p.geom, track, &layout).map_err(|e| e.0)) {
                Ok(area) => ok(area),
                Err(e) => fail(400, &e),
            }
        }
        ("POST", ["shows", id, "audio"]) => {
            if store.data["shows"].get(*id).is_none() {
                return fail(404, "That show is gone.");
            }
            match upload(store, &format!("show-{id}"), &body["data"]) {
                Err(e) => fail(400, e),
                Ok(url) => {
                    let show = &mut store.data["shows"][*id];
                    let rev = show["rev"].as_u64().unwrap_or(0) + 1;
                    show["audio"] = json!(url);
                    show["audioName"] = body["name"].clone();
                    show["duration"] = body["duration"].as_f64().filter(|d| *d > 0.0).map_or(show["duration"].clone(), |d| json!(d));
                    show["rev"] = json!(rev);
                    let v = json!({"audio": url, "audioName": show["audioName"], "duration": show["duration"], "rev": rev});
                    if let Some(m) = store.data["analysis"].as_object_mut() {
                        m.shift_remove(*id); // the old song's beats
                    }
                    save(store, v)
                }
            }
        }
        ("DELETE", ["shows", id, "audio"]) => {
            let Some(show) = store.data["shows"].get_mut(*id) else { return fail(404, "That show is gone.") };
            let rev = show["rev"].as_u64().unwrap_or(0) + 1;
            show["audio"] = Value::Null;
            show["audioName"] = Value::Null;
            show["rev"] = json!(rev);
            save(store, json!({"rev": rev}))
        }
        ("GET", ["shows", id, "analysis"]) => ok(json!({"analysis": store.data["analysis"].get(*id)})),
        _ => fail(404, "That isn't available on the PC."),
    }
}

/// Screens that ask about things only the house has
fn stub(path: &[&str]) -> Option<Value> {
    Some(match path {
        ["version"] => json!({"build": env!("CARGO_PKG_VERSION"), "beta": []}),
        ["settings"] => json!({"govee_api_key_set": false, "govee_api_key_hint": ""}),
        ["automations"] => json!({"automations": [], "location": null}),
        ["playlists"] => json!({"playlists": [], "running": null}),
        ["health"] => json!({"health": null, "alerts": []}),
        ["stats"] => json!({"engine": {}, "govee_cloud": null}),
        ["audio"] => json!({"enabled": false, "offset": 0, "volume": 1, "testing": false}),
        ["ignored"] => json!({"ignored": []}),
        ["scenes"] => json!({"scenes": [], "held": {}}),
        ["scenes", "held"] => json!({"held": {}, "revs": []}),
        _ => return None,
    })
}

/// One request for an /api or page address
pub fn handle(app: &Arc<App>, method: &str, url: &str, body: &[u8]) -> Reply {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    if method == "POST" && matches!(parts.as_slice(), ["api", "control"] | ["api", "devices", _, "control"] | ["api", "pc", "devices" | "across" | "looks" | "settings", ..]) {
        lock(&app.state).touched = Some(Instant::now());
    }
    match parts.as_slice() {
        ["api", rest @ ..] => match (method, rest) {
            ("GET", ["effects"]) => Reply { status: 200, kind: "application/json", body: effects_json().into() },
            ("GET", ["effects", "previews"]) => ok(effect_previews().clone()),
            ("GET", ["player"]) => ok(player_status(app)),
            ("GET", ["live"]) => ok(live(app)),
            ("POST", ["player", "play"]) => play(app, &body),
            ("POST", ["player", "frame"]) => ok(player_frame(app, &body)),
            ("POST", ["player", "render"]) => draw(app, &body),
            ("POST", ["player", "seek"]) => {
                if let (Some(p), Some(t)) = (lock(&app.state).local.as_mut(), body["t"].as_f64()) {
                    p.seek(t);
                    if body.get("part").is_some() {
                        p.part = part_of(&body["part"]);
                    }
                }
                ok(json!({}))
            }
            ("POST", ["player", "stop"]) => {
                let t = lock(&app.state).local.take().and_then(|p| p.position(Instant::now()));
                ok(json!({"t": t.unwrap_or(0.0)}))
            }
            ("POST", ["shows", id, "analyze"]) => match find_beats(app, id) {
                Ok(found) => ok(json!({"analysis": found})),
                Err(e) => fail(400, &e),
            },
            (_, ["client-log"]) => ok(json!({})),
            ("POST", ["pc", "show"]) => {
                if let Some(show) = app.show_window.get() {
                    show();
                }
                ok(json!({}))
            }
            (_, ["pc", rest @ ..]) => house::pc_api(app, method, rest, &body),
            ("GET", r) if stub(r).is_some() => ok(stub(r).unwrap()),
            _ => {
                let (lights, away) = {
                    let st = lock(&app.state);
                    let away: Vec<String> = st.lights.iter().filter(|l| !st.online(l)).map(|l| l.id.clone()).collect();
                    (st.lights.clone(), away)
                };
                let reply = stored(&mut lock(&app.store), &lights, &away, method, rest, &body);
                if let ("POST", ["shows", id, "audio"], 200) = (method, rest, reply.status) {
                    let (app, id) = (app.clone(), id.to_string());
                    std::thread::spawn(move || find_beats(&app, &id)); // the screens keep asking until it's there
                }
                reply
            }
        },
        ["media", name] if method == "GET" => {
            let dir = lock(&app.store).dir.clone(); // a big song is read without holding up the lights
            media(&dir, name)
        }
        ["pc", "house"] if method == "GET" => Reply { status: 200, kind: kind_of("x.html"), body: HOUSE_PAGE.into() },
        ["design"] if method == "GET" => Reply { status: 200, kind: kind_of("x.html"), body: DESIGN_PAGE.into() },
        ["settings"] if method == "GET" => Reply { status: 200, kind: kind_of("x.html"), body: SETTINGS_PAGE.into() },
        // (hook.js sends the old addresses on)
        ["lights" | "setup" | "pc" | "devices" | "find"] if method == "GET" => Reply { status: 200, kind: kind_of("x.html"), body: LIGHTS_PAGE.into() },
        ["pc-lights.js"] if method == "GET" => Reply { status: 200, kind: kind_of("x.js"), body: PC_LIGHTS.into() },
        ["pc.css"] if method == "GET" => Reply { status: 200, kind: kind_of("x.css"), body: PC_STYLE.into() },
        ["pc-hook.js"] if method == "GET" => Reply { status: 200, kind: kind_of("x.js"), body: PC_HOOK.into() },
        _ if method == "GET" => {
            let name = if parts.is_empty() { "index.html".to_string() } else { parts.join("/") };
            match SCREENS.get_file(&name) {
                Some(f) if name == "index.html" => {
                    let html = String::from_utf8_lossy(f.contents()).replace("</head>", "<script src=\"/pc-hook.js\"></script></head>");
                    Reply { status: 200, kind: kind_of(&name), body: html.into() }
                }
                Some(f) => Reply { status: 200, kind: kind_of(&name), body: f.contents().to_vec() },
                None => fail(404, "Not found."),
            }
        }
        _ => fail(404, "Not found."),
    }
}

/// Only pages this server itself served may use it: a web page elsewhere can't reach the lights, not even by pointing
/// a name of its own at 127.0.0.1
pub fn allowed(port: u16, host: Option<&str>, origin: Option<&str>) -> bool {
    let ours = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    host.is_some_and(|h| ours.iter().any(|o| o == h)) && origin.is_none_or(|g| ours.iter().any(|o| g == format!("http://{o}")))
}

/// Listen on 127.0.0.1. Fails when the port is taken (another copy is running).
pub fn serve(app: Arc<App>, port: u16) -> Result<(), String> {
    let server = Arc::new(tiny_http::Server::http(("127.0.0.1", port)).map_err(|e| e.to_string())?);
    for _ in 0..6 {
        let (server, app) = (server.clone(), app.clone());
        std::thread::spawn(move || {
            for mut req in server.incoming_requests() {
                let header = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.to_string());
                let reply = if !allowed(port, header("Host").as_deref(), header("Origin").as_deref()) {
                    fail(403, "Not allowed.")
                } else {
                    let mut body = vec![];
                    match req.as_reader().take(90 << 20).read_to_end(&mut body) {
                        // a crash answers this one request with an error, and the next ones still get theirs
                        Ok(_) => catch_unwind(AssertUnwindSafe(|| handle(&app, req.method().as_str(), req.url(), &body))).unwrap_or_else(|_| fail(500, "Something went wrong. It's written in log.txt.")),
                        Err(_) => fail(400, "The request didn't arrive."),
                    }
                };
                // no other site may show these pages inside its own, where a click could be steered
                let headers = vec![tiny_http::Header::from_bytes("X-Frame-Options", "DENY").unwrap(), tiny_http::Header::from_bytes("Content-Type", reply.kind).unwrap(), tiny_http::Header::from_bytes("Cache-Control", "no-store").unwrap()];
                let len = reply.body.len();
                let _ = req.respond(tiny_http::Response::new(reply.status.into(), headers, Cursor::new(reply.body), Some(len), None));
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn app() -> Arc<App> {
        let dir = std::env::temp_dir().join(format!("showstopper-web-{}", new_id()));
        let app = Arc::new(App { store: Mutex::new(Store::open(dir).unwrap()), state: Default::default(), show_window: Default::default(), menu: Default::default() });
        lock(&app.state).lights = vec![PcLight { id: "pc-jrainbow1".into(), name: "CPU fan".into(), device: 0, zone: 0, grid: None, leds: 8, header: true }];
        app
    }

    fn call(app: &Arc<App>, method: &str, url: &str, body: Value) -> (u16, Value) {
        let r = handle(app, method, url, body.to_string().as_bytes());
        (r.status, serde_json::from_slice(&r.body).unwrap_or(Value::Null))
    }

    #[test]
    fn a_show_can_be_made_saved_and_played_on_the_pc_light() {
        let app = app();
        let (_, layout) = call(&app, "GET", "/api/layout", Value::Null);
        assert_eq!(layout["fixtures"][0]["deviceId"], "pc-jrainbow1");
        let (_, show) = call(&app, "POST", "/api/shows", json!({"name": "Test"}));
        let url = format!("/api/shows/{}", show["id"].as_str().unwrap());
        let mut full = show.clone();
        full["clips"] = json!([{"id": "c", "track": "all", "start": 0, "dur": 60, "effect": "solid", "params": {"color": "#0000ff"}}]);
        full["base"] = json!(1);
        assert_eq!(call(&app, "PUT", &url, full.clone()).1["rev"], 2);
        assert_eq!(call(&app, "PUT", &url, full.clone()).0, 409); // an old copy can't replace a newer one
        let (status, st) = call(&app, "POST", "/api/player/play", json!({"show": full, "t": 1, "output": true}));
        assert_eq!((status, &st["playing"]), (200, &json!(true)));
        let (_, f) = call(&app, "POST", "/api/player/frame", json!({"t": 2}));
        assert_eq!(f["frame"]["pc-jrainbow1"], "0000ff".repeat(8));
        app.tick();
        assert_eq!(call(&app, "GET", "/api/live", Value::Null).1["frame"]["pc-jrainbow1"], "0000ff".repeat(8));
        call(&app, "POST", "/api/player/stop", json!({}));
        call(&app, "POST", "/api/control", json!({"ids": ["pc-jrainbow1"], "color": [255, 0, 0], "brightness": 100}));
        app.tick();
        assert_eq!(call(&app, "GET", "/api/live", Value::Null).1["frame"]["pc-jrainbow1"], "ff0000".repeat(8));
        // put on the drawing again under another id: its own page still finds it
        lock(&app.store).data["layout"]["fixtures"][0]["id"] = json!("f9");
        let (_, now) = call(&app, "GET", "/api/live", Value::Null);
        assert_eq!((&now["frame"]["f9"], &now["frame"]["pc-jrainbow1"]), (&json!("ff0000".repeat(8)), &json!("ff0000".repeat(8))));
        // a test can be stopped when its light is gone
        assert_eq!(call(&app, "POST", "/api/pc/devices", json!({"id": "pc-jrainbow1", "test": "blink"})).0, 200);
        lock(&app.state).lights.clear();
        assert_eq!(call(&app, "POST", "/api/pc/devices", json!({"id": "pc-jrainbow1", "test": false})).0, 200);
        assert!(lock(&app.state).test.is_none());
    }

    #[test]
    fn the_editor_is_told_where_an_effects_center_can_go() {
        let app = app();
        call(&app, "GET", "/api/layout", Value::Null);
        let show = json!({"id": "x", "duration": 5, "clips": [{"id": "c", "track": "all", "start": 0, "dur": 5, "effect": "wave", "params": {"direction": "center_out"}}]});
        for track in ["all", "pc-jrainbow1"] {
            let (status, area) = call(&app, "POST", "/api/shows/area", json!({"show": show, "track": track}));
            assert_eq!(status, 200);
            let b: Vec<f64> = area["box"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
            assert!(b[2] > b[0], "{area}");
            assert!(area["points"].as_array().unwrap().len() >= 8, "{area}");
        }
    }

    /// A screen or a song that is all red
    struct Red;
    impl crate::player::Source for Red {
        fn colors(&mut self, lights: &[PcLight], _: &Value) -> crate::player::Colors {
            lights.iter().map(|l| (l.id.clone(), vec![[255, 0, 0]; l.leds])).collect()
        }
    }

    #[test]
    fn a_show_that_cannot_play_changes_nothing_and_a_house_show_wins_over_music() {
        let app = app();
        call(&app, "GET", "/api/layout", Value::Null);
        lock(&app.store).data["settings"]["mode"] = json!("music");
        lock(&app.state).sources.insert("music", Box::new(Red));
        assert_eq!(call(&app, "POST", "/api/player/play", json!({"show": {"id": "x", "duration": 5, "clips": "none"}, "output": true})).0, 400);
        assert_eq!(lock(&app.store).data["settings"]["mode"], "music");
        assert_eq!(app.tick()["pc-jrainbow1"], [[255, 0, 0]; 8]);
        // one played here has the lights too, and the mode is still there after it
        let blue = json!({"id": "l", "duration": 60, "clips": [{"id": "c", "track": "all", "start": 0, "dur": 60, "effect": "solid", "params": {"color": "#0000ff"}}]});
        assert_eq!(call(&app, "POST", "/api/player/play", json!({"show": blue, "output": true})).0, 200);
        assert_eq!(app.tick()["pc-jrainbow1"], [[0, 0, 255]; 8]);
        call(&app, "POST", "/api/player/stop", json!({}));
        assert_eq!(app.tick()["pc-jrainbow1"], [[255, 0, 0]; 8]);
        let (layout, groups) = layout_of(&lock(&app.store));
        let show = json!({"id": "h", "duration": 60, "clips": [{"id": "c", "track": "all", "start": 0, "dur": 60, "effect": "solid", "params": {"color": "#00ff00"}}]});
        let mut house = Play::new(show, &layout, &groups, None, None).unwrap();
        house.output = true;
        lock(&app.state).house = Some(house);
        assert_eq!(app.tick()["pc-jrainbow1"], [[0, 255, 0]; 8]);
    }

    #[test]
    fn each_light_can_have_its_own_mode() {
        let app = app();
        let other = PcLight { id: "pc-jrainbow2".into(), ..lock(&app.state).lights[0].clone() };
        lock(&app.state).lights.push(other);
        let ids = ["pc-jrainbow1", "pc-jrainbow2"];
        lock(&app.state).sources.insert("music", Box::new(Red));
        let give = |id: &str, mode: &str| call(&app, "POST", "/api/pc/devices", json!({"id": id, "mode": mode})).0;
        assert_eq!((give(ids[0], "music"), give(ids[0], "party")), (200, 400));
        let red = |app: &App, id: &str| app.tick()[id].iter().all(|c| *c == [255, 0, 0]);
        assert!(red(&app, ids[0]) && !red(&app, ids[1]));
        assert_eq!(mode_now(&app), "mixed");
        set_mode(&app, "off"); // for all of them: its own goes too, and nothing listens any more
        assert!(!red(&app, ids[0]) && lock(&app.state).sources.is_empty());
        assert_eq!(mode_now(&app), "off");
    }

    #[test]
    fn only_the_apps_own_pages_get_in_and_media_stays_in_its_folder() {
        assert!(allowed(8377, Some("127.0.0.1:8377"), None));
        assert!(allowed(8377, Some("127.0.0.1:8377"), Some("http://127.0.0.1:8377")));
        assert!(!allowed(8377, Some("127.0.0.1:8377"), Some("https://example.com")));
        assert!(!allowed(8377, Some("evil.example:8377"), None));
        let app = app();
        assert_eq!(call(&app, "GET", "/media/..%2Fdata.json", Value::Null).0, 404);
        assert_eq!(call(&app, "GET", "/media/..", Value::Null).0, 404);
        std::fs::write(lock(&app.store).dir.join("media/x.html"), "<script>").unwrap();
        assert_eq!(call(&app, "GET", "/media/x.html", Value::Null).0, 404);
        let id = call(&app, "POST", "/api/shows", json!({"name": "s"})).1["id"].as_str().unwrap().to_string();
        let song = |kind: &str| call(&app, "POST", &format!("/api/shows/{id}/audio"), json!({"data": format!("data:{kind};base64,ZkxhQw=="), "name": "s", "duration": 5}));
        assert_eq!(song("text/html").0, 400);
        let url = song("audio/flac").1["audio"].as_str().unwrap().to_string();
        let got = handle(&app, "GET", &url, b"");
        assert_eq!((got.status, got.kind, got.body), (200, "audio/flac", b"fLaC".to_vec()));
        call(&app, "POST", "/api/control", json!({"ids": ["pc-jrainbow1"], "on": false}));
        assert_eq!(call(&app, "POST", "/api/devices/pc-jrainbow1/control", json!({"brightness": 50})).1["on"], true);
    }
}
