//! The link to the home server (docs/PC-LINK.md): the PC always asks, the server never connects in. Also the PC
//! program's own settings addresses (/api/pc/...).
use crate::effects::{self, BLENDS, GAUGES, MOVES, TYPING};
use crate::{desk, hotkeys, lights, looks, scenes, sensors};
use crate::player::{lock, rgb, App, Play, Test, Try};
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
    match s.split_once("://") {
        None if !s.is_empty() => Some(format!("http://{s}")), // typed without it
        Some(("http" | "https", _)) => Some(s.to_string()),
        _ => None,
    }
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
    let keep = ["id", "name", "deviceId", "type", "count", "perLight", "size", "points", "segCounts", "handles"];
    layout["fixtures"].as_array().into_iter().flatten().filter(ours)
        .map(|f| Value::Object(keep.iter().filter(|k| !f[**k].is_null()).map(|k| (k.to_string(), f[*k].clone())).collect()))
        .collect()
}

/// What a "play" answer asks for, ready to draw. `gap`: the server's clock minus ours, ms.
fn joined(base: &str, answer: &Value, gap: f64) -> Option<Play> {
    let id = safe_id(&answer["show_id"])?;
    // as it is playing, unsaved edits included; an older server only has it as it was saved
    let show = get(base, &format!("/api/pc/show/{id}")).or_else(|| get(base, &format!("/api/shows/{id}")))?;
    let analysis = analysis_of(base, id);
    // a show can be limited to rooms: the same list of rooms as the server's
    let rooms = get(base, "/api/devices")?["devices"].as_array()?.iter()
        .filter_map(|d| Some((d["id"].as_str()?.to_string(), json!(d["room"].as_str().filter(|r| !r.is_empty()).unwrap_or("Other"))))).collect();
    let layout = get(base, "/api/layout")?;
    let groups = get(base, "/api/groups")?.as_array().cloned().unwrap_or_default();
    let mut play = Play::new(show, &layout, &groups, analysis.as_ref(), Some(&rooms)).ok()?;
    set_clock(&mut play, answer, gap);
    Some(play)
}

fn set_clock(play: &mut Play, answer: &Value, gap: f64) {
    let start = answer["start_ms"].as_f64().unwrap_or(0.0);
    play.seek((now_ms() as f64 + gap - start) / 1000.0);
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
    crate::log::note("house", "Connected.");
    let since = Instant::now();
    let mut state = Value::Null;
    let mut shown: Option<(String, u64, u64)> = None;
    while since.elapsed() < Duration::from_secs(240) {
        // new settings, or lights that appeared since the hello: start over
        let now = server(&lock(&app.store));
        if now.as_deref() != Some(base) || light_ids(app) != ids {
            return Some(());
        }
        let Ok(answer) = post(base, "/api/pc/next", &json!({"name": NAME, "state": state}), 30) else {
            std::thread::sleep(Duration::from_millis(300));
            return Some(()); // say hello again at once; the show plays on by its own clock unless that fails too
        };
        if answer["do"] == "play" {
            let which = (answer["show_id"].as_str().unwrap_or("").to_string(), answer["rev"].as_u64().unwrap_or(0), answer["edits"].as_u64().unwrap_or(0));
            let mut st = lock(&app.state);
            match st.house.as_mut().filter(|_| shown.as_ref() == Some(&which)) {
                Some(play) => set_clock(play, &answer, gap),
                None => {
                    drop(st);
                    let play = joined(base, &answer, gap);
                    st = lock(&app.state);
                    let ok = play.is_some();
                    // the same show, only edited: what is known of it plays on until it can be fetched
                    if ok || shown.as_ref().is_none_or(|s| s.0 != which.0) {
                        st.house = play;
                    }
                    crate::log::note("house show", if ok { "Playing along." } else { "It couldn't be fetched or drawn; asking again." });
                    if !ok {
                        drop(st);
                        std::thread::sleep(Duration::from_secs(1));
                        state = Value::Null; // ask again, instead of waiting for a change
                        continue;
                    }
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
        let ok = base.as_ref().is_some_and(|b| follow(&app, b).is_some());
        if !ok {
            // with no lights to say hello with, the server may still be there
            let wanted = base.is_some();
            let there = light_ids(&app).is_empty() && base.is_some_and(|b| get(&b, "/api/version").is_some());
            let mut st = lock(&app.state);
            st.server_online = there;
            st.house = None;
            drop(st);
            if wanted && !there {
                crate::log::note("house", "No connection to the server.");
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

/// Where the house screens are and whether they answer now, for the page that waits for them (ui/house.html)
fn door(app: &App) -> Value {
    let base = server(&lock(&app.store));
    let there = base.as_ref().is_some_and(|b| agent(3).get(&format!("{b}/api/version")).call().is_ok());
    json!({"server": base, "there": there})
}

fn settings(app: &App) -> Value {
    let mode = web::mode_now(app);
    let (s, server) = {
        let store = lock(&app.store);
        (store.data["settings"].clone(), server(&store))
    };
    let eternal = crate::mouse::eternal_here(); // before the lock: it lists the USB devices
    let st = lock(&app.state);
    let lights: Vec<Value> = st.lights.iter().map(|l| json!({"id": l.id, "name": l.name, "header": l.header, "leds": l.leds})).collect();
    let counts = s["zones"].as_object().cloned().unwrap_or_default();
    let headers: Vec<Value> = lights::headers(&st.devices, &counts).into_iter().map(|h| json!({"id": h.id, "name": h.name, "leds": h.leds, "max": h.max.min(120)})).collect();
    json!({
        "screen": {"monitor": s["screen"]["monitor"].as_str().unwrap_or(""), "bars": s["screen"]["bars"] != false, "part": crate::follow::part_of(&s["screen"]["part"]).unwrap_or([0.0, 0.0, 1.0, 1.0])},
        "mode": mode, "server": server.unwrap_or_default(), "server_online": st.server_online,
        "music_apps": s["music_apps"].as_array().filter(|a| !a.is_empty()).cloned().unwrap_or_else(|| vec![json!(crate::music::DEFAULT_APPS[0])]),
        "mouse": st.devices.iter().find(|d| d.saving_mouse()).map(|d| d.name.clone()), "eternal": eternal, "openrgb": st.connected, "lights": lights, "headers": headers, "away": s["away"].as_f64().unwrap_or(0.0), "house_show": st.house.is_some(), "playing": st.local.as_ref().is_some_and(|p| p.output),
    })
}

/// How looks change by themselves
fn timer(app: &App) -> Value {
    let t = lock(&app.store).data["timer"].clone();
    json!({"kind": t["kind"].as_str().unwrap_or("off"), "every": t["every"].as_f64().unwrap_or(30.0), "shuffle": t["shuffle"] == true,
           "looks": t["looks"].as_array().cloned().unwrap_or_default(), "times": t["times"].as_array().cloned().unwrap_or_default()})
}

/// Set how many LEDs a header has, and draw its light again in the layout
fn set_leds(app: &App, id: &str, leds: u64) {
    let strip = lock(&app.state).lights.iter().find(|l| l.id == id && id == crate::govee::LIGHT).cloned();
    if strip.is_some() && !crate::govee::ZONES.contains(&(leds as usize)) {
        return;
    }
    let counts = lock(&app.store).data["settings"]["zones"].as_object().cloned().unwrap_or_default();
    let header = lights::headers(&lock(&app.state).devices, &counts).into_iter().find(|h| h.id == id);
    let light = match (strip, header) {
        (Some(l), _) => lights::PcLight { leds: leds as usize, ..l },
        (_, Some(h)) => lights::PcLight { leds: (leds as usize).min(h.max).min(120), id: h.id, name: h.name, device: h.device, zone: h.zone, grid: None, header: true },
        _ => return,
    };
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
        for shown in ["placed", "photo_layout_placed", "drawn_layout_placed"] {
            if let Some(m) = store.data[shown].as_object_mut() {
                m.shift_remove(id);
            }
        }
    }
    if light.leds > 0 {
        desk::refit(&light, &mut store.data["layout"]); // it stays where it was put; only its bulbs change
    }
    let _ = store.save();
    drop(store);
    let mut st = lock(&app.state);
    st.lights.iter_mut().filter(|l| l.id == id && l.device == lights::OFF_BOARD).for_each(|l| l.leds = light.leds);
    if light.leds == 0 {
        st.lights.retain(|l| l.id != id); // now, not at the next look: a page asking meanwhile would place it again
    }
    st.rescan = true;
}

const MOST_SONG: u64 = 80 << 20;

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
        agent(120).get(&format!("{base}/media/{name}")).call().ok()?.into_reader().take(MOST_SONG + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MOST_SONG {
            return None; // half a song is no song
        }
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

fn shape_name(l: &lights::PcLight) -> &'static str {
    match l.shape() {
        lights::Shape::Grid(..) => "grid",
        lights::Shape::Ring => "ring",
        lights::Shape::Loop => "loop",
        lights::Shape::Strip => "strip",
    }
}

fn drawn(l: &lights::PcLight, f: &Value) -> Value {
    let bulbs: Vec<[f64; 2]> = showstopper_engine::geom::fixture_bulbs(f).map(|(p, _)| p.iter().map(|b| [b.0, b.1]).collect()).unwrap_or_default();
    json!({"id": f["id"], "light": l.id, "name": l.name, "shape": shape_name(l), "handles": lights::handles(l, f), "bulbs": bulbs})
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
    json!({"photo": layout["background"], "lights": on_it, "shapes": layout["shapes"], "drawn": desk::drawn(&store)})
}

/// The device pages: every light, how its bulbs lie, and the owner's design for it
fn devices(app: &App) -> Value {
    let (all, boards, mouse) = {
        let st = lock(&app.state);
        (st.lights.iter().map(|l| (l.clone(), st.online(l))).collect::<Vec<_>>(), st.devices.clone(), st.mouse_set.clone())
    };
    {
        let new: Vec<_> = all.iter().map(|a| a.0.clone()).collect();
        let mut store = lock(&app.store);
        if web::place_new(&mut store, &new) {
            let _ = store.save();
        }
    }
    let testing = lock(&app.state).test.as_ref().filter(|t| t.until > std::time::Instant::now()).map(|t| {
        let how = match t.how {
            Try::Round => json!("round"),
            Try::Blink => json!("blink"),
            Try::White => json!("white"),
            Try::One(i) => json!(i),
        };
        json!({"id": t.id, "how": how})
    });
    let store = lock(&app.store);
    let list: Vec<Value> = all.iter().map(|(l, online)| {
        let v = &store.data["idle"][&l.id];
        let one = v["color"].as_str().unwrap_or("#ff8c32");
        let (n, design) = (lights::bulbs(l), v["px"].as_array().filter(|p| !p.is_empty()));
        let mut px = design.filter(|_| v["painted"] == true).map_or(vec![json!(one); n], |p| (0..n).map(|i| p[i * p.len() / n].clone()).collect());
        let board = boards.iter().find(|d| d.index == l.device);
        lights::settle(board, l, &mut px);
        let keys = board.and_then(|d| lights::key_names(d, l));
        let strip = l.id == crate::govee::LIGHT;
        json!({"mouse": (l.id == crate::mouse::LIGHT).then_some(&mouse), "fps": strip.then(|| v["fps"].as_u64().unwrap_or(crate::govee::FPS)), "zones": strip.then_some(crate::govee::ZONES),
               "header": l.header, "leds": l.leds, "id": l.id, "name": l.name, "shape": shape_name(l), "grid": l.grid, "keys": keys, "px": px, "online": online,
               "painted": v["painted"] == true, "design": design.is_some(), "on": v["on"] != false,
               "brightness": v["brightness"].as_f64().unwrap_or(60.0), "turn": v["turn"].as_u64().unwrap_or(0), "flip": v["flip"] == true,
               "music": v["music"].as_str().unwrap_or(crate::music::usual_look(l)), "fx": v["fx"], "typing": v["typing"], "toggles": v["toggles"], "palette": v["palette"],
               "colors": match effects::Tone::of(v) { effects::Tone::Own => "own", effects::Tone::Rainbow => "rainbow", effects::Tone::Palette(_) => "palette" },
               "hear": v["hear"].as_str().unwrap_or("bass"), "gain": v["gain"].as_f64().unwrap_or(1.0), "mode": crate::player::mode_of(&store.data["idle"], &store.data["settings"]["mode"], &l.id), "vivid": v["vivid"].as_f64().unwrap_or(1.0), "calm": v["calm"].as_f64().unwrap_or(0.0),
               "ember": v["ember"].as_f64().unwrap_or(0.0), "reach": v["reach"].as_f64().unwrap_or(1.0), "tint": v["tint"].as_array().cloned().unwrap_or_else(|| vec![json!(100); 3]), "after": strip.then(|| v["after"].as_str().unwrap_or("before")),
               "glow": v["glow"].as_f64().unwrap_or(0.06), "pace": v["pace"].as_f64().unwrap_or(1.0)})
    }).collect();
    json!({"test": testing, "lights": list, "desk_fx": store.data["desk_fx"],
           "gpu": sensors::card().map(|c| json!({"heat": c.heat, "load": c.load}))})
}

/// Something of the light's own is to be seen now: what would hide it is switched off (an effect with colors of its own,
/// or one across the whole desk)
pub fn uncover(store: &mut Store, id: &str) {
    if store.data["desk_fx"]["on"] == true {
        store.data["desk_fx"]["on"] = json!(false);
    }
    if store.data["idle"][id]["fx"]["kind"].as_str().is_some_and(effects::covers) {
        store.data["idle"][id]["fx"] = Value::Null;
    }
}

/// Nothing, or a number from `low` to `high`
fn between(v: &Value, low: f64, high: f64) -> bool {
    v.is_null() || v.as_f64().is_some_and(|x| (low..=high).contains(&x))
}

/// Whether this is a ready-made effect, or shows something about the PC. These go on one light or across the desk.
fn fits_ready(fx: &Value) -> bool {
    let known = fx["kind"].as_str().is_some_and(|k| k == "scene" && scenes::READY.iter().any(|r| fx["effect"] == r.0) || GAUGES.contains(&k));
    known && between(&fx["speed"], 0.1, 5.0) && between(&fx["size"], 0.3, 3.0) && between(&fx["low"], 0.0, 120.0) && between(&fx["high"], 0.0, 120.0)
        && (fx["colors"].is_null() || looks::is_palette(&fx["colors"])) && (fx["fill"].is_null() || fx["fill"].is_boolean())
}

/// Whether these are settings an effect can have. None: no.
fn fits_fx(fx: &Value, l: &lights::PcLight) -> bool {
    fits_ready(fx) || fx.is_null() || between(&fx["speed"], 0.05, 5.0) && match fx["kind"].as_str() {
        Some("show") => effects::try_effect(fx, l).is_ok(),
        Some(k) => MOVES.contains(&k),
        None => false,
    }
}

fn fits_typing(t: &Value, l: &lights::PcLight) -> bool {
    let or_none = |v: &Value, ok: bool| v.is_null() || ok;
    t.is_null() || l.grid.is_some() && t["kind"].as_str().is_some_and(|k| TYPING.contains(&k)) && or_none(&t["color"], looks::is_color(&t["color"]))
        && or_none(&t["palette"], looks::is_palette(&t["palette"])) && or_none(&t["colors"], COLORS.contains(&t["colors"].as_str().unwrap_or("")))
        && or_none(&t["speed"], t["speed"].as_f64().is_some_and(|s| (0.2..=4.0).contains(&s)))
        && or_none(&t["blend"], BLENDS.contains(&t["blend"].as_str().unwrap_or(""))) && or_none(&t["strength"], t["strength"].as_f64().is_some_and(|s| (0.05..=1.0).contains(&s)))
}

/// The keys that stay lit while they're on, their color and how it mixes
fn fits_toggles(t: &Value, l: &lights::PcLight) -> bool {
    t.is_null() || l.grid.is_some() && t["keys"].as_array().is_some_and(|k| k.len() <= 150 && k.iter().all(|k| k.as_str().is_some_and(effects::can_press)))
        && looks::is_color(&t["color"]) && BLENDS.contains(&t["blend"].as_str().unwrap_or("")) && between(&t["strength"], 0.05, 1.0) && t["strength"].is_number()
}

/// A light's settings for a picture of it: easier to see at full brightness
fn shown(mut v: Value) -> Value {
    if v.is_object() {
        v["brightness"] = json!(100);
        v["on"] = json!(true);
    }
    v
}

/// A light's colors at rest with these settings
fn design(app: &App, l: &lights::PcLight, v: &Value) -> Vec<[u8; 3]> {
    let mut px = crate::player::still_colors(&json!({&l.id: v}), l);
    lights::settle(lock(&app.state).devices.iter().find(|d| d.index == l.device), l, &mut px);
    px
}

/// What each way of moving does to the design a light has; nothing when that is all dark
fn moves(app: &App, id: &str) -> Option<Value> {
    let l = lock(&app.state).lights.iter().find(|l| l.id == id)?.clone();
    let v = shown(lock(&app.store).data["idle"][id].clone());
    effects::moves(&l, &design(app, &l, &v))
}

/// The typing light of a keyboard, or its keys that stay lit, mixed in every way over what it shows; nothing when it has none on
fn blends(app: &App, id: &str, which: &str) -> Option<Value> {
    let (l, keys) = {
        let st = lock(&app.state);
        let l = st.lights.iter().find(|l| l.id == id)?.clone();
        let keys = st.devices.iter().find(|d| d.index == l.device).and_then(|d| lights::key_names(d, &l))?;
        (l, keys)
    };
    let (v, desk, layout) = {
        let store = lock(&app.store);
        (shown(store.data["idle"][id].clone()), store.data["desk_fx"].clone(), store.data["layout"].clone())
    };
    let design = design(app, &l, &v);
    effects::blends(which, &l, &v, &keys, (desk["on"] == true).then_some((&desk, &layout)), &design)
}

const COLORS: [&str; 3] = ["own", "rainbow", "palette"];

/// One effect across every light at once, or none
fn across(app: &App, body: &Value) -> Reply {
    let mut store = lock(&app.store);
    if body["on"] == true {
        let ready = fits_ready(body);
        if let Err(e) = if ready { Ok(()) } else { effects::effect_show(body, &store.data["layout"], "all").map(|_| ()) } {
            return reply(400, json!({"error": e}));
        }
        let keys: &[&str] = if ready { &["kind", "effect", "speed", "size", "colors", "low", "high", "fill"] } else { &["effect", "params", "speed"] };
        store.data["desk_fx"] = keys.iter().filter(|k| !body[**k].is_null()).map(|k| (k.to_string(), body[*k].clone())).collect();
        store.data["desk_fx"]["on"] = json!(true);
    } else if store.data["desk_fx"].is_object() {
        store.data["desk_fx"]["on"] = json!(false);
    }
    if store.save().is_err() {
        return reply(500, json!({"error": "Couldn't save on this PC."}));
    }
    drop(store);
    reply(200, devices(app))
}

/// Keep part of what a light shows: its design (`px`), its wiring (`turn`, `flip`), or how it follows music
fn dress(app: &App, body: &Value) -> Reply {
    let id = body["id"].as_str().unwrap_or("");
    if body["test"] == false {
        lock(&app.state).test = None; // also when the light was unplugged meanwhile
        return reply(200, devices(app));
    }
    let Some(l) = lock(&app.state).lights.iter().find(|l| l.id == id).cloned() else { return reply(404, json!({"error": "That light isn't connected."})) };
    let n = lights::bulbs(&l);
    if !body["test"].is_null() {
        let how = match (&body["test"], body["test"].as_u64()) {
            (_, Some(i)) if (i as usize) < n => Some(Try::One(i as usize)),
            (Value::String(s), _) if s == "round" => Some(Try::Round),
            (Value::String(s), _) if s == "blink" => Some(Try::Blink),
            (Value::String(s), _) if s == "white" => Some(Try::White),
            _ => None,
        };
        let until = std::time::Instant::now() + std::time::Duration::from_secs(60); // a forgotten one ends by itself
        lock(&app.state).test = how.map(|how| Test { id: l.id.clone(), how, until });
    }
    // the mouse's own settings (DPI and so on): kept here and sent to it, as its changed firmware saves nothing
    if !body["mouse"].is_null() {
        if id != crate::mouse::LIGHT || !crate::mouse::fits(&body["mouse"]) {
            return reply(400, json!({"error": "That can't be set on this light."}));
        }
        let mut store = lock(&app.store);
        for (k, v) in body["mouse"].as_object().into_iter().flatten() {
            store.data["settings"]["mouse"][k] = v.clone();
        }
        if store.save().is_err() {
            return reply(500, json!({"error": "Couldn't save on this PC."}));
        }
        drop(store);
        let mut st = lock(&app.state);
        if st.mouse_set.is_object() {
            // the page sees it at once; the mouse follows within a moment
            body["mouse"].as_object().into_iter().flatten().for_each(|(k, v)| st.mouse_set[k] = v.clone());
        }
    }
    let mut keep = serde_json::Map::new();
    if let Some(px) = body["px"].as_array() {
        if px.len() != n || !px.iter().all(looks::is_color) {
            return reply(400, json!({"error": "That design doesn't fit this light."}));
        }
        keep.insert("px".into(), body["px"].clone());
        keep.insert("painted".into(), json!(true));
    }
    for (key, fits) in [("painted", body["painted"].is_boolean()), ("flip", body["flip"].is_boolean()),
                        ("fps", id == crate::govee::LIGHT && body["fps"].as_u64().is_some_and(|f| crate::govee::FPS_RANGE.contains(&f))),
                        ("turn", body["turn"].as_u64().is_some_and(|t| (t as usize) < n)),
                        ("music", body["music"].as_str().is_some_and(|m| crate::music::LOOKS.contains(&m))),
                        ("colors", body["colors"].as_str().is_some_and(|c| COLORS.contains(&c))), ("palette", looks::is_palette(&body["palette"])),
                        ("hear", body["hear"].as_str().is_some_and(|h| crate::music::HEAR.contains(&h))),
                        ("mode", body["mode"].as_str().is_some_and(|m| ["off", "screen", "music"].contains(&m))),
                        ("vivid", between(&body["vivid"], 0.0, 3.0)), ("calm", between(&body["calm"], 0.0, 1.0)), ("ember", between(&body["ember"], 0.0, 0.6)), ("reach", between(&body["reach"], 0.3, 3.0)),
                        ("after", id == crate::govee::LIGHT && (body["after"] == "before" || body["after"] == "off")),
                        ("tint", body["tint"].as_array().is_some_and(|t| t.len() == 3 && t.iter().all(|c| c.is_number() && between(c, 0.0, 100.0)))),
                        ("gain", body["gain"].as_f64().is_some_and(|x| (0.2..=3.0).contains(&x))), ("glow", body["glow"].as_f64().is_some_and(|x| (0.0..=0.6).contains(&x))), ("pace", body["pace"].as_f64().is_some_and(|x| (0.25..=3.0).contains(&x))),] {
        if fits && !body[key].is_null() {
            keep.insert(key.into(), body[key].clone());
        } else if !body[key].is_null() {
            return reply(400, json!({"error": "That can't be set on this light."}));
        }
    }
    // these can be set to nothing
    for (key, fits) in [("fx", fits_fx(&body["fx"], &l)), ("typing", fits_typing(&body["typing"], &l)), ("toggles", fits_toggles(&body["toggles"], &l))] {
        let Some(v) = body.get(key) else { continue };
        if !fits {
            return reply(400, json!({"error": "That effect can't be set on this light."}));
        }
        keep.insert(key.into(), v.clone());
    }
    {
        let mut store = lock(&app.store);
        if !store.data["idle"].is_object() {
            store.data["idle"] = json!({});
        }
        if !store.data["idle"][id].is_object() {
            store.data["idle"][id] = json!({});
        }
        if ["px", "painted", "fx"].iter().any(|k| keep.contains_key(*k)) {
            uncover(&mut store, id);
        }
        for (k, v) in keep {
            store.data["idle"][id][k] = v;
        }
        if store.save().is_err() {
            return reply(500, json!({"error": "Couldn't save on this PC."}));
        }
    }
    if body["mode"] == "screen" || body["mode"] == "music" {
        lock(&app.state).local = None; // as when all lights get it
    }
    reply(200, devices(app))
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
                drop(store);
                if moved {
                    let mut st = lock(&app.state);
                    (st.server_online, st.house) = (false, None); // not known to answer yet
                }
                if body["music_apps"].is_array() {
                    lock(&app.state).sources.remove("music"); // the next picture starts it again, with these
                }
            }
            if let Some(minutes) = body["away"].as_f64().filter(|m| (0.0..=600.0).contains(m)) {
                let mut store = lock(&app.store);
                store.data["settings"]["away"] = json!(minutes);
                let _ = store.save();
            }
            if body["screen"].is_object() {
                let screen = {
                    let mut store = lock(&app.store);
                    let now = &mut store.data["settings"]["screen"];
                    if !now.is_object() {
                        *now = json!({});
                    }
                    for (key, fits) in [("monitor", body["screen"]["monitor"].is_string()), ("bars", body["screen"]["bars"].is_boolean()), ("part", crate::follow::part_of(&body["screen"]["part"]).is_some())] {
                        if fits {
                            now[key] = body["screen"][key].clone();
                        }
                    }
                    let screen = now.clone();
                    let _ = store.save();
                    screen
                };
                if let Some(source) = lock(&app.state).sources.get_mut("screen") {
                    source.watch(&screen);
                }
            }
            if let (Some(id), Some(n)) = (body["light"].as_str(), body["leds"].as_u64()) {
                set_leds(app, id, n);
            }
            reply(200, settings(app))
        }
        ("POST", ["mouse"]) => match body["color"].as_str().and_then(rgb) {
            Some(c) => {
                let mut st = lock(&app.state);
                if !st.connected || !st.devices.iter().any(|d| d.saving_mouse()) {
                    return reply(409, json!({"error": "The mouse can't be reached now. Is OpenRGB running?"}));
                }
                st.mouse_color = Some(c);
                reply(200, json!({}))
            }
            None => reply(400, json!({"error": "That isn't a color."})),
        },
        // the Model O Eternal's three colors: read, or saved into the mouse when the owner presses the button
        (_, ["eternal"]) => {
            let new: Option<Vec<[u8; 3]>> = (method == "POST").then(|| body["colors"].as_array().into_iter().flatten().filter_map(|c| c.as_str().and_then(rgb)).collect());
            if new.as_ref().is_some_and(|c| c.len() != 3) {
                return reply(400, json!({"error": "It takes three colors."}));
            }
            match crate::mouse::eternal(new.map(|c| [c[0], c[1], c[2]])) {
                Some(c) => reply(200, json!({"colors": c.map(|[r, g, b]| format!("#{r:02x}{g:02x}{b:02x}"))})),
                None => reply(409, json!({"error": "The mouse didn't take it. Is it plugged in?"})),
            }
        }
        // what Immersive sees (nothing while it's off), and the screens it can follow
        ("GET", ["screen"]) => reply(200, json!({"sees": lock(&app.state).sources.get("screen").and_then(|s| s.picture())})),
        ("GET", ["programs"]) => reply(200, json!(crate::music::programs())),
        ("GET", ["screens"]) => reply(200, json!(crate::follow::screens().into_iter().map(|(id, name, wide)| json!({"id": id, "name": name, "wide": wide})).collect::<Vec<_>>())),
        ("GET", ["setup"]) => reply(200, setup(app)),
        ("GET", ["devices"]) => reply(200, devices(app)),
        ("POST", ["devices"]) => dress(app, body),
        ("POST", ["place"]) => place(app, body),
        ("POST", ["across"]) => across(app, body),
        ("GET", ["previews"]) => reply(200, effects::previews().clone()),
        ("GET", ["moves", id]) => reply(200, moves(app, id).unwrap_or_else(|| json!({}))),
        ("GET", ["blends", id, which @ ("typing" | "toggles")]) => reply(200, blends(app, id, which).unwrap_or_else(|| json!({}))),
        ("POST", ["desk"]) if body["drawn"].is_boolean() => {
            let all = lock(&app.state).lights.clone();
            let mut store = lock(&app.store);
            desk::show(&mut store, body["drawn"] == true, &all);
            let saved = store.save();
            drop(store);
            if saved.is_ok() { reply(200, setup(app)) } else { reply(500, json!({"error": "Couldn't save on this PC."})) }
        }
        ("GET", ["shelf"]) => reply(200, looks::shelf(&lock(&app.store))),
        ("POST", ["shelf"]) => {
            let mut store = lock(&app.store);
            let done = looks::put(&mut store, body).and_then(|_| store.save().map_err(|_| "Couldn't save on this PC."));
            let now = looks::shelf(&store);
            drop(store);
            if let (true, Some(gone)) = (body["kind"] == "looks", body["remove"].as_str()) {
                let _ = hotkeys::set(app, &Map::from_iter([(format!("look:{gone}"), Value::Null)])); // its keys are free again
            }
            app.menu_changed();
            match done {
                Ok(()) => reply(200, now),
                Err(e) => reply(400, json!({"error": e})),
            }
        }
        ("POST", ["looks", id]) => if looks::use_look(app, id, 0.6) { reply(200, settings(app)) } else { reply(404, json!({"error": "That look isn't there any more."})) },
        ("GET", ["timer"]) => reply(200, timer(app)),
        ("POST", ["timer"]) => if crate::timer::set(app, body) { reply(200, timer(app)) } else { reply(400, json!({"error": "Those times can't be used."})) },
        ("GET", ["keys"]) => reply(200, hotkeys::list(app)),
        // {"pause": true} while a new one is pressed in
        ("POST", ["keys"]) if body["pause"] == true => {
            hotkeys::pause();
            reply(200, json!({}))
        }
        ("POST", ["keys"]) => match hotkeys::set(app, body["keys"].as_object().unwrap_or(&Map::new())) {
            Ok(()) => reply(200, hotkeys::list(app)),
            Err(e) => reply(400, json!({"error": e})),
        },
        ("GET", ["house"]) => reply(200, door(app)),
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
        assert_eq!(drawings(&layout, &["pc-x".into()]), [json!({"id": "f", "deviceId": "pc-x", "count": 2, "handles": [[0, 0]], "points": [[0, 0], [1, 0]]})]);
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
    fn a_server_address_works_as_people_type_it() {
        let dir = std::env::temp_dir().join(format!("showstopper-address-{}", crate::store::new_id()));
        let mut store = Store::open(dir.clone()).unwrap();
        for (typed, used) in [(" homeserver:8081/ ", Some("http://homeserver:8081")), ("http://a:1", Some("http://a:1")), ("https://a", Some("https://a")), ("", None), ("file://a", None)] {
            store.data["settings"]["server"] = json!(typed);
            assert_eq!(server(&store).as_deref(), used, "{typed}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn server_times_become_show_positions() {
        let layout = json!({"fixtures": [{"id": "f", "deviceId": "pc-x", "count": 2, "points": [[0, 0], [1, 0]]}]});
        let show = json!({"id": "s", "duration": 100, "clips": [{"id": "c", "track": "all", "start": 0, "dur": 100, "effect": "solid"}]});
        let mut play = Play::new(show, &layout, &[], None, None).unwrap();
        let gap = 5000.0; // the server's clock is 5 s ahead of ours
        set_clock(&mut play, &json!({"start_ms": now_ms() + 5000 - 30_000, "loop": true, "part": null}), gap);
        assert!((play.from - 30.0).abs() < 0.1 && play.looping && play.part.is_none());
        assert_eq!(safe_id(&json!("9168576e")), Some("9168576e"));
        assert_eq!(safe_id(&json!("../x")), None);
    }
}
