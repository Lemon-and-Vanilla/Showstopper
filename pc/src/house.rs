//! The link to the home server (docs/PC-LINK.md): the PC always asks, the server never connects in. Also the PC
//! program's own settings addresses (/api/pc/...).
use crate::lights;
use crate::player::{lock, rgb, App, Play};
use crate::store::{now_ms, Store};
use crate::web::{self, Reply};
use serde_json::{json, Map, Value};
use std::io::Read;
use std::sync::Arc;
use std::time::{Duration, Instant};

const NAME: &str = "Gaming PC";
const NO_SERVER: &str = "No connection to the server.";

/// The server's address as typed in settings, or None when none is set
pub fn server(store: &Store) -> Option<String> {
    let s = store.data["settings"]["server"].as_str()?.trim().trim_end_matches('/');
    (s.starts_with("http://") || s.starts_with("https://")).then(|| s.to_string())
}

fn agent(seconds: u64) -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(3)).timeout(Duration::from_secs(seconds)).build()
}

fn get(base: &str, path: &str) -> Option<Value> {
    agent(10).get(&format!("{base}{path}")).call().ok()?.into_json().ok()
}

fn post(base: &str, path: &str, body: &Value, seconds: u64) -> Result<Value, u16> {
    match agent(seconds).post(&format!("{base}{path}")).send_json(body) {
        Ok(r) => r.into_json().map_err(|_| 0),
        Err(ureq::Error::Status(code, _)) => Err(code),
        Err(_) => Err(0),
    }
}

/// An id from the server, only if it is safe to put in an address
fn safe_id(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

/// A song's beats and loudness; an older server only has the screens' shorter version
fn analysis_of(base: &str, id: &str) -> Option<Value> {
    let whole = get(base, &format!("/api/pc/analysis/{id}"));
    whole.or_else(|| get(base, &format!("/api/shows/{id}/analysis"))).map(|a| a["analysis"].clone()).filter(Value::is_object)
}

/// The PC's lights as they are drawn here, for the house to add to its own list (docs/PC-LINK.md)
fn drawings(layout: &Value, ids: &[String]) -> Vec<Value> {
    let ours = |f: &&Value| f["deviceId"].as_str().is_some_and(|d| ids.iter().any(|i| i == d));
    let keep = ["id", "name", "deviceId", "type", "count", "perLight", "size", "points", "segCounts"];
    layout["fixtures"].as_array().into_iter().flatten().filter(ours)
        .map(|f| Value::Object(keep.iter().filter(|k| !f[**k].is_null()).map(|k| (k.to_string(), f[*k].clone())).collect()))
        .collect()
}

/// What a "play" answer asks for, ready to draw. `gap`: the server's clock minus ours, ms.
fn joined(base: &str, answer: &Value, gap: f64) -> Option<Play> {
    let id = safe_id(&answer["show_id"])?;
    let show = get(base, &format!("/api/shows/{id}"))?;
    let analysis = analysis_of(base, id);
    let layout = get(base, "/api/layout")?;
    let groups = get(base, "/api/groups")?.as_array().cloned().unwrap_or_default();
    let mut play = Play::new(show, &layout, &groups, analysis.as_ref()).ok()?;
    set_clock(&mut play, answer, gap);
    Some(play)
}

fn set_clock(play: &mut Play, answer: &Value, gap: f64) {
    let start = answer["start_ms"].as_f64().unwrap_or(0.0);
    play.from = (now_ms() as f64 + gap - start) / 1000.0;
    play.start = Instant::now();
    play.looping = answer["loop"] == true;
    play.part = answer["part"].as_array().and_then(|p| Some((p.first()?.as_f64()?, p.get(1)?.as_f64()?)));
}

fn light_ids(app: &App) -> Vec<String> {
    lock(&app.state).lights.iter().map(|l| l.id.clone()).collect()
}

/// One connected stretch: hello, then follow what the server says until something fails or the settings change
fn follow(app: &App, base: &str) -> Option<()> {
    let ids = light_ids(app);
    if ids.is_empty() {
        return None; // OpenRGB hasn't been read yet: nothing to say hello with
    }
    let sent = now_ms() as f64;
    let drawn = {
        let all = lock(&app.state).lights.clone();
        let mut store = lock(&app.store);
        if web::place_new(&mut store, &all) {
            let _ = store.save();
        }
        drawings(&store.data["layout"], &ids)
    };
    let hello = match post(base, "/api/pc/hello", &json!({"name": NAME, "lights": ids, "fixtures": drawn}), 3) {
        Err(400) => post(base, "/api/pc/hello", &json!({"name": NAME, "lights": ids}), 3), // it didn't like a drawing
        answer => answer,
    }
    .ok()?;
    let gap = hello["server_ms"].as_f64()? - (sent + now_ms() as f64) / 2.0;
    lock(&app.state).server_online = true;
    let since = Instant::now();
    let mut state = Value::Null;
    let mut shown: Option<(String, u64)> = None;
    while since.elapsed() < Duration::from_secs(240) {
        // new settings, or lights that appeared since the hello: start over
        if server(&lock(&app.store)).as_deref() != Some(base) || light_ids(app) != ids {
            return Some(());
        }
        let answer = post(base, "/api/pc/next", &json!({"name": NAME, "state": state}), 30).ok()?;
        if answer["do"] == "play" {
            let which = (answer["show_id"].as_str().unwrap_or("").to_string(), answer["rev"].as_u64().unwrap_or(0));
            let mut st = lock(&app.state);
            match st.house.as_mut().filter(|_| shown.as_ref() == Some(&which)) {
                Some(play) => set_clock(play, &answer, gap),
                None => {
                    drop(st);
                    let play = joined(base, &answer, gap);
                    st = lock(&app.state);
                    st.house = play;
                    shown = Some(which);
                }
            }
        } else {
            lock(&app.state).house = None;
            shown = None;
        }
        state = answer;
    }
    Some(())
}

pub fn run(app: Arc<App>) {
    std::thread::spawn(move || loop {
        let base = server(&lock(&app.store));
        let ok = base.is_some_and(|b| follow(&app, &b).is_some());
        if !ok {
            let mut st = lock(&app.state);
            st.server_online = false;
            st.house = None;
            drop(st);
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

/// The way to the house screens: straight there when the server answers, otherwise say so and keep trying
pub fn door(app: &App) -> String {
    let base = server(&lock(&app.store)).filter(|b| !b.contains(['"', '<', '>', '\'', ' ']));
    let (refresh, words) = match base {
        Some(b) if agent(3).get(&format!("{b}/api/version")).call().is_ok() => (format!("0;url={b}/"), "Opening the house…"),
        Some(_) => ("5".to_string(), NO_SERVER),
        None => ("5".to_string(), "No server address yet. Add it under Gaming modes."),
    };
    format!("<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=\"{refresh}\"><title>House · Showstopper</title><body style=\"font:18px 'Segoe UI';background:#0f1218;color:#e8eaf0;padding:3rem\"><p>{words}</p><p><a style=color:#8ab4ff href=/setup>Back to Gaming</a></p>")
}

fn settings(app: &App) -> Value {
    let (s, server) = {
        let store = lock(&app.store);
        (store.data["settings"].clone(), server(&store))
    };
    let st = lock(&app.state);
    let lights: Vec<Value> = st.lights.iter().map(|l| json!({"id": l.id, "name": l.name, "header": l.header, "leds": l.leds})).collect();
    let counts = s["zones"].as_object().cloned().unwrap_or_default();
    let headers: Vec<Value> = lights::headers(&st.devices, &counts).into_iter().map(|(id, name, leds, max)| json!({"id": id, "name": name, "leds": leds, "max": max.min(120)})).collect();
    json!({
        "mode": s["mode"].as_str().unwrap_or("off"), "server": server.unwrap_or_default(), "server_online": st.server_online,
        "music_apps": s["music_apps"].as_array().cloned().unwrap_or_else(|| vec![json!(crate::music::DEFAULT_APPS[0])]),
        "mouse": st.devices.iter().find(|d| d.saving_mouse()).map(|d| d.name.clone()), "openrgb": st.connected, "lights": lights, "headers": headers, "playing": st.local.as_ref().is_some_and(|p| p.output),
    })
}

/// Set how many LEDs a header has, and draw its light again in the layout
fn set_leds(app: &App, id: &str, leds: u64) {
    let counts = lock(&app.store).data["settings"]["zones"].as_object().cloned().unwrap_or_default();
    let header = lights::headers(&lock(&app.state).devices, &counts).into_iter().find(|h| h.0 == id);
    let Some((_, name, _, max)) = header else { return };
    let light = lights::PcLight { id: id.into(), name, device: 0, zone: 0, grid: None, leds: (leds as usize).min(max).min(120), header: true };
    let mut store = lock(&app.store);
    if !store.data["settings"]["zones"].is_object() {
        store.data["settings"]["zones"] = json!(Map::new());
    }
    store.data["settings"]["zones"][id] = json!(light.leds);
    if light.leds == 0 {
        // switched off: off the drawing too, and placed afresh if switched on again
        if let Some(a) = store.data["layout"]["fixtures"].as_array_mut() {
            a.retain(|f| f["deviceId"] != id);
        }
        if let Some(m) = store.data["placed"].as_object_mut() {
            m.shift_remove(id);
        }
    }
    for f in store.data["layout"]["fixtures"].as_array_mut().into_iter().flatten().filter(|f| f["deviceId"] == id && light.leds > 0) {
        // it stays where it was put (read with the bulbs it had); only its bulbs change
        let had = f["count"].as_u64().unwrap_or(0) as usize;
        let place = lights::handles(&lights::PcLight { leds: had, ..light.clone() }, f);
        if !lights::put(&light, f, &place) {
            *f = lights::fixture(&light, 0);
        }
    }
    let _ = store.save();
    drop(store);
    let mut st = lock(&app.state);
    if light.leds == 0 {
        st.lights.retain(|l| l.id != id); // now, not at the next look: a page asking meanwhile would place it again
    }
    st.rescan = true;
}

/// Copy one house show, its song and its beats to the PC
fn copy_show(app: &App, base: &str, id: &str) -> Option<()> {
    let mut show = get(base, &format!("/api/shows/{id}"))?;
    // the server's answer is not trusted: a show is an object, and its clips are objects
    if !show.is_object() || !show["clips"].as_array().is_none_or(|c| c.iter().all(Value::is_object)) {
        return None;
    }
    let analysis = analysis_of(base, id);
    let dir = lock(&app.store).dir.join("media");
    if let Some(name) = show["audio"].as_str().and_then(|a| a.strip_prefix("/media/")).map(String::from) {
        if name.contains("..") || !web::is_media(&name) || !name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
            return None;
        }
        let mut bytes = vec![];
        agent(120).get(&format!("{base}/media/{name}")).call().ok()?.into_reader().take(80 << 20).read_to_end(&mut bytes).ok()?;
        std::fs::write(dir.join(name), bytes).ok()?;
    }
    // the house's lights aren't the PC's: clips on them move to the whole display, and its sets and rooms are dropped
    let mine: Vec<String> = lock(&app.state).lights.iter().map(|l| l.id.clone()).collect();
    for c in show["clips"].as_array_mut().into_iter().flatten() {
        let track = c["track"].as_str().unwrap_or("");
        if !track.starts_with("auto:") && track != "all" && !mine.iter().any(|m| m == track) {
            c["track"] = json!("all");
        }
    }
    for gone in ["views", "rooms"] {
        if let Some(m) = show.as_object_mut() {
            m.remove(gone);
        }
    }
    let mut store = lock(&app.store);
    show["id"] = json!(id);
    store.data["shows"][id] = show;
    match analysis {
        Some(a) => store.data["analysis"][id] = a,
        None => {
            if let Some(m) = store.data["analysis"].as_object_mut() {
                m.shift_remove(id);
            }
        }
    }
    store.save().ok()
}

fn drawn(l: &lights::PcLight, f: &Value) -> Value {
    let bulbs: Vec<[f64; 2]> = showstopper_engine::geom::fixture_bulbs(f).map(|(p, _)| p.iter().map(|b| [b.0, b.1]).collect()).unwrap_or_default();
    let shape = match l.shape() {
        lights::Shape::Grid(..) => "grid",
        lights::Shape::Ring => "ring",
        lights::Shape::Loop => "loop",
        lights::Shape::Strip => "strip",
    };
    json!({"id": f["id"], "light": l.id, "name": l.name, "shape": shape, "handles": lights::handles(l, f), "bulbs": bulbs})
}

/// The photo page: the photo, and where every PC light is on it
fn setup(app: &App) -> Value {
    let all = lock(&app.state).lights.clone();
    let mut store = lock(&app.store);
    if web::place_new(&mut store, &all) {
        let _ = store.save();
    }
    let layout = &store.data["layout"];
    let on_it: Vec<Value> = layout["fixtures"].as_array().into_iter().flatten()
        .filter_map(|f| Some(drawn(all.iter().find(|l| f["deviceId"] == l.id.as_str())?, f)))
        .collect();
    json!({"photo": layout["background"], "lights": on_it})
}

/// Move a light on the photo; only drawn, not kept, until "save" is sent with it
fn place(app: &App, body: &Value) -> Reply {
    let all = lock(&app.state).lights.clone();
    let corners: Option<Vec<[f64; 2]>> = body["handles"].as_array().into_iter().flatten().map(|p| Some([p[0].as_f64()?, p[1].as_f64()?])).collect();
    let mut store = lock(&app.store);
    let found = store.data["layout"]["fixtures"].as_array_mut().into_iter().flatten().find(|f| f["id"] == body["id"]);
    let (Some(f), Some(corners)) = (found, corners) else { return reply(404, json!({"error": "That light isn't on the photo."})) };
    let Some(l) = all.iter().find(|l| f["deviceId"] == l.id.as_str()) else { return reply(404, json!({"error": "That light isn't connected."})) };
    let mut moved = f.clone();
    if !lights::put(l, &mut moved, &corners) {
        return reply(400, json!({"error": "The light can't go there."}));
    }
    let shown = drawn(l, &moved);
    if body["save"] == true {
        *f = moved;
        if store.save().is_err() {
            return reply(500, json!({"error": "Couldn't save on this PC."}));
        }
    }
    reply(200, shown)
}

fn reply(status: u16, v: Value) -> Reply {
    Reply { status, kind: "application/json", body: v.to_string().into_bytes() }
}

pub fn pc_api(app: &Arc<App>, method: &str, path: &[&str], body: &Value) -> Reply {
    let base = server(&lock(&app.store));
    match (method, path) {
        ("GET", ["settings"]) => reply(200, settings(app)),
        ("POST", ["settings"]) => {
            if let Some(mode) = body["mode"].as_str() {
                web::set_mode(app, mode);
            }
            if body["server"].is_string() || body["music_apps"].is_array() {
                let mut store = lock(&app.store);
                for key in ["server", "music_apps"] {
                    if !body[key].is_null() {
                        store.data["settings"][key] = body[key].clone();
                    }
                }
                let _ = store.save();
                let moved = !body["server"].is_null() && server(&store) != base;
                let mode = store.data["settings"]["mode"].as_str().unwrap_or("off").to_string();
                drop(store);
                if moved {
                    let mut st = lock(&app.state);
                    (st.server_online, st.house) = (false, None); // not known to answer yet
                }
                if body["music_apps"].is_array() && mode == "music" {
                    web::set_mode(app, "music");
                }
            }
            if let (Some(id), Some(n)) = (body["light"].as_str(), body["leds"].as_u64()) {
                set_leds(app, id, n);
            }
            reply(200, settings(app))
        }
        ("POST", ["mouse"]) => match body["color"].as_str().and_then(rgb) {
            Some(c) => {
                lock(&app.state).mouse_color = Some(c);
                reply(200, json!({}))
            }
            None => reply(400, json!({"error": "That isn't a color."})),
        },
        ("GET", ["setup"]) => reply(200, setup(app)),
        ("POST", ["place"]) => place(app, body),
        ("GET", ["house", "shows"]) => match base.and_then(|b| get(&b, "/api/shows")) {
            Some(list) => reply(200, list),
            None => reply(502, json!({"error": NO_SERVER})),
        },
        ("POST", ["house", "copy"]) if body["replace"] != true && safe_id(&body["id"]).is_some_and(|id| lock(&app.store).data["shows"].get(id).is_some()) => {
            reply(409, json!({"error": "That show is already on this PC."}))
        }
        ("POST", ["house", "copy"]) => match (base, safe_id(&body["id"])) {
            (Some(b), Some(id)) => match copy_show(app, &b, id) {
                Some(()) => reply(200, json!({})),
                None => reply(502, json!({"error": "That show couldn't be copied."})),
            },
            _ => reply(502, json!({"error": NO_SERVER})),
        },
        _ => reply(404, json!({"error": "Not found."})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_house_gets_only_our_lights_and_only_what_it_asks_for() {
        let layout = json!({"fixtures": [{"id": "f", "deviceId": "pc-x", "count": 2, "handles": [[0, 0]], "points": [[0, 0], [1, 0]]}, {"id": "g", "deviceId": "gone"}]});
        assert_eq!(drawings(&layout, &["pc-x".into()]), [json!({"id": "f", "deviceId": "pc-x", "count": 2, "points": [[0, 0], [1, 0]]})]);
    }

    #[test]
    fn a_fan_keeps_its_size_when_its_count_changes() {
        let fan = |leds| lights::PcLight { id: "f".into(), name: "f".into(), device: 0, zone: 0, grid: None, leds, header: true };
        let mut f = lights::fixture(&fan(10), 0);
        let at = [[281.0, 346.0], [305.0, 418.0]];
        lights::put(&fan(10), &mut f, &at);
        let kept = lights::handles(&fan(10), &f);
        assert!(lights::put(&fan(11), &mut f, &kept));
        assert_eq!(lights::handles(&fan(11), &f), at);
    }

    #[test]
    fn server_times_become_show_positions() {
        let layout = json!({"fixtures": [{"id": "f", "deviceId": "pc-x", "count": 2, "points": [[0, 0], [1, 0]]}]});
        let show = json!({"id": "s", "duration": 100, "clips": [{"id": "c", "track": "all", "start": 0, "dur": 100, "effect": "solid"}]});
        let mut play = Play::new(show, &layout, &[], None).unwrap();
        let gap = 5000.0; // the server's clock is 5 s ahead of ours
        set_clock(&mut play, &json!({"start_ms": now_ms() + 5000 - 30_000, "loop": true, "part": null}), gap);
        assert!((play.from - 30.0).abs() < 0.1 && play.looping && play.part.is_none());
        assert_eq!(safe_id(&json!("9168576e")), Some("9168576e"));
        assert_eq!(safe_id(&json!("../x")), None);
    }
}
