//! What the owner saves by name: palettes, designs for one device, and looks for the whole desk (every light's colors,
//! effects and music settings, and the mode).
use crate::player::{lock, rgb, App};
use crate::store::{new_id, Store};
use crate::web;
use serde_json::{json, Map, Value};

/// How a light is wired, how fast it can be sent to, and how it mixes and follows a screen: true whatever look is on, so
/// looks leave them alone
const WIRING: [&str; 13] = ["toggles", "turn", "flip", "fps", "tint", "saturation", "with_screen", "with_music", "vivid", "calm", "ember", "reach", "after"];
const MOST: usize = 200;

pub fn is_color(c: &Value) -> bool {
    c.as_str().is_some_and(|c| c.len() == 7 && c.starts_with('#') && rgb(c).is_some())
}

pub fn is_palette(v: &Value) -> bool {
    v.as_array().is_some_and(|p| (1..=12).contains(&p.len()) && p.iter().all(is_color))
}

fn name_of(v: &Value) -> Option<String> {
    let name: String = v.as_str()?.trim().chars().take(60).collect();
    (!name.is_empty()).then_some(name)
}

fn list<'a>(store: &'a mut Store, kind: &str) -> &'a mut Vec<Value> {
    if !store.data[kind].is_array() {
        store.data[kind] = json!([]);
    }
    store.data[kind].as_array_mut().expect("just made")
}

pub fn shelf(store: &Store) -> Value {
    let of = |kind: &str| store.data[kind].as_array().cloned().unwrap_or_default();
    json!({"palettes": of("palettes"), "designs": of("designs"), "looks": of("looks")})
}

/// Save something or take it off the shelf
pub fn put(store: &mut Store, body: &Value) -> Result<(), &'static str> {
    let kind = body["kind"].as_str().filter(|k| ["palettes", "designs", "looks"].contains(k)).ok_or("Not found.")?;
    if let Some(id) = body["remove"].as_str() {
        list(store, kind).retain(|v| v["id"] != id);
        return Ok(());
    }
    if let (Some(id), Some(name)) = (body["rename"].as_str(), name_of(&body["name"])) {
        let found = list(store, kind).iter_mut().find(|v| v["id"] == id).ok_or("That isn't there any more.")?;
        found["name"] = json!(name);
        if id == UNSAVED {
            found["id"] = json!(new_id()); // now it's one of the owner's own, and not replaced any more
        }
        return Ok(());
    }
    let name = name_of(&body["name"]).ok_or("Give it a name first.")?;
    let made = match kind {
        "palettes" if is_palette(&body["colors"]) => json!({"id": new_id(), "name": name, "colors": body["colors"]}),
        "designs" if body["px"].as_array().is_some_and(|p| (1..=1000).contains(&p.len()) && p.iter().all(is_color)) => {
            json!({"id": new_id(), "name": name, "shape": body["shape"].as_str().unwrap_or(""), "px": body["px"]})
        }
        "looks" => look(store, name),
        _ => return Err("That can't be saved."),
    };
    let all = list(store, kind);
    if all.len() >= MOST {
        return Err("That's as many as fit. Remove one first.");
    }
    all.push(made);
    Ok(())
}

/// Everything as it is now, as a look
fn look(store: &Store, name: String) -> Value {
    let idle: Map<String, Value> = store.data["idle"].as_object().into_iter().flatten().map(|(id, v)| {
        let kept: Map<String, Value> = v.as_object().into_iter().flatten().filter(|(k, _)| !WIRING.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
        (id.clone(), Value::Object(kept))
    }).collect();
    json!({"id": new_id(), "name": name, "idle": idle, "desk_fx": store.data["desk_fx"], "mode": store.data["settings"]["mode"].as_str().unwrap_or("off")})
}

/// Designs that a look would replace and that are saved nowhere go on the shelf first, a full one too
fn keep_designs(store: &mut Store, look: &Value) {
    let (idle, looks) = (store.data["idle"].clone(), store.data["looks"].clone());
    for (light, v) in idle.as_object().into_iter().flatten().filter(|(light, v)| v["px"].is_array() && look["idle"][*light]["px"].is_array()) {
        let known = looks.as_array().into_iter().flatten().any(|l| l["id"] != UNSAVED && l["idle"][light]["px"] == v["px"]); // that one is soon replaced
        let all = list(store, "designs");
        if known || all.iter().any(|d| d["px"] == v["px"]) {
            continue;
        }
        let name: String = format!("Before {}", look["name"].as_str().unwrap_or("a look")).chars().take(60).collect();
        all.push(json!({"id": new_id(), "name": name, "shape": "", "px": v["px"]}));
    }
}

/// Put a saved look on the lights; the mode it had
fn wear(store: &mut Store, id: &str) -> Option<String> {
    let look = store.data["looks"].as_array()?.iter().find(|l| l["id"] == id)?.clone();
    keep_designs(store, &look);
    for (light, dress) in look["idle"].as_object()? {
        let mut dress = dress.clone();
        for k in WIRING.iter().filter(|k| !store.data["idle"][light][**k].is_null()) {
            dress[*k] = store.data["idle"][light][*k].clone();
        }
        if dress["px"].is_null() && store.data["idle"][light]["px"].is_array() {
            dress["px"] = store.data["idle"][light]["px"].clone(); // hidden, not lost: Design can bring it back
        }
        if !store.data["idle"].is_object() {
            store.data["idle"] = json!({});
        }
        store.data["idle"][light] = dress;
    }
    store.data["desk_fx"] = look["desk_fx"].clone();
    Some(look["mode"].as_str().unwrap_or("off").to_string())
}

/// Put a saved look on; the lights take `secs` to change to it
pub fn use_look(app: &App, id: &str, secs: f32) -> bool {
    let (mode, was) = {
        let mut store = lock(&app.store);
        let was = store.data["settings"]["mode"].as_str().unwrap_or("off").to_string();
        let mode = wear(&mut store, id);
        if mode.is_some() {
            store.data["worn"] = json!(id);
        }
        if mode.as_ref() == Some(&was) {
            let _ = store.save(); // what listens or looks at the screen just goes on
        }
        (mode, was)
    };
    let Some(mode) = mode else { return false };
    {
        let mut st = lock(&app.state);
        st.fade = Some((st.now.clone(), std::time::Instant::now(), secs));
    }
    if mode != was {
        web::set_mode(app, &mode); // keeps it all on disk too
    }
    true
}

/// The look that keeps what was on the lights and saved nowhere, when something changed them by itself
pub const UNSAVED: &str = "unsaved";

/// What of a light's settings a look would change and somebody could miss
fn seen(v: &Value) -> Map<String, Value> {
    let hidden = |k: &str| WIRING.contains(&k) || (k == "px" || k == "painted") && v["painted"] != true;
    v.as_object().into_iter().flatten().filter(|(k, v)| !v.is_null() && !hidden(k)).map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// Before the lights change by themselves: when how they are now is in no saved look, it is kept as one
pub fn keep_unsaved(store: &mut Store) {
    let mut now = look(store, "Before it changed by itself".into());
    let desk = |v: &Value| if v["on"] == true { v.clone() } else { Value::Null };
    let same = |l: &Value| l["mode"] == now["mode"] && desk(&l["desk_fx"]) == desk(&now["desk_fx"])
        && l["idle"].as_object().is_some_and(|all| all.iter().all(|(id, v)| seen(v) == seen(&now["idle"][id])));
    let all = list(store, "looks");
    if all.iter().any(same) || now["idle"].as_object().is_none_or(Map::is_empty) {
        return;
    }
    now["id"] = json!(UNSAVED);
    all.retain(|l| l["id"] != UNSAVED);
    all.push(now);
}

/// Names and ids, for the menu by the clock
pub fn names(store: &Store) -> Vec<(String, String)> {
    store.data["looks"].as_array().into_iter().flatten().filter_map(|l| Some((l["id"].as_str()?.to_string(), l["name"].as_str()?.to_string()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_look_brings_everything_back_but_not_the_wiring() {
        let dir = std::env::temp_dir().join(format!("showstopper-looks-{}", new_id()));
        let mut s = Store::open(dir.clone()).unwrap();
        s.data["idle"] = json!({"a": {"color": "#ff0000", "turn": 2, "fps": 30, "fx": {"kind": "flow"}}});
        s.data["settings"]["mode"] = json!("music");
        put(&mut s, &json!({"kind": "looks", "name": "  Red  "})).unwrap();
        let id = s.data["looks"][0]["id"].as_str().unwrap().to_string();
        assert_eq!(names(&s), [(id.clone(), "Red".to_string())]);
        assert!(s.data["looks"][0]["idle"]["a"]["turn"].is_null());
        s.data["idle"] = json!({"a": {"color": "#00ff00", "turn": 3, "typing": {"kind": "spark"}}, "b": {"color": "#0000ff"}});
        assert_eq!(wear(&mut s, &id).as_deref(), Some("music"));
        assert_eq!(s.data["idle"], json!({"a": {"color": "#ff0000", "turn": 3, "fx": {"kind": "flow"}}, "b": {"color": "#0000ff"}}));
        assert_eq!(wear(&mut s, "nope"), None);
        s.data["idle"]["a"]["px"] = json!(["#123456"]); // a design made after the look was saved
        s.data["idle"]["a"]["painted"] = json!(true);
        wear(&mut s, &id);
        assert_eq!((&s.data["idle"]["a"]["px"], &s.data["idle"]["a"]["painted"]), (&json!(["#123456"]), &Value::Null));

        // one that a look with its own design replaces is kept on the shelf, once
        put(&mut s, &json!({"kind": "looks", "name": "Mine"})).unwrap();
        let mine = s.data["looks"][1]["id"].as_str().unwrap().to_string();
        s.data["idle"]["a"]["px"] = json!(["#abcdef"]);
        wear(&mut s, &mine);
        wear(&mut s, &mine);
        assert_eq!(s.data["idle"]["a"]["px"], json!(["#123456"]));
        assert_eq!(s.data["designs"].as_array().unwrap().iter().map(|d| (&d["name"], &d["px"])).collect::<Vec<_>>(), [(&json!("Before Mine"), &json!(["#abcdef"]))]);
        put(&mut s, &json!({"kind": "looks", "remove": mine})).unwrap();

        assert!(put(&mut s, &json!({"kind": "palettes", "name": "Sea", "colors": ["#0000ff", "#00ffff"]})).is_ok());
        for bad in [json!({"kind": "palettes", "name": "x", "colors": ["blue"]}), json!({"kind": "palettes", "name": " ", "colors": ["#0000ff"]}),
                    json!({"kind": "designs", "name": "x", "px": []}), json!({"kind": "shows", "name": "x"})] {
            assert!(put(&mut s, &bad).is_err(), "{bad}");
        }
        put(&mut s, &json!({"kind": "looks", "rename": id, "name": "Blue"})).unwrap();
        assert_eq!(names(&s)[0].1, "Blue");
        put(&mut s, &json!({"kind": "looks", "remove": id})).unwrap();
        assert!(names(&s).is_empty());
        std::fs::remove_dir_all(dir).ok();
    }
}
