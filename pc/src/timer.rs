//! Looks that change by themselves: one after the other every so many minutes, or each at its own time of day.
//! Settings: {"kind": "off" | "turns" | "clock", "every": minutes, "shuffle", "looks": [id], "times": [{"at": "20:00", "look": id}]},
//! and what it remembers: "last", the look put on last, and "done", the time of day it last changed for.
use crate::player::{lock, App};
use crate::{log, looks};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How long the lights are left alone after the owner changed something
const HANDS_OFF: Duration = Duration::from_secs(120);

fn is_time(at: &str) -> bool {
    let b = at.as_bytes();
    b.len() == 5 && b[2] == b':' && at[..2].parse::<u8>().is_ok_and(|h| h < 24) && at[3..].parse::<u8>().is_ok_and(|m| m < 60)
}

/// The settings as asked for, with only what makes sense in them. None: they can't be used.
pub fn checked(v: &Value) -> Option<Value> {
    let kind = v["kind"].as_str().filter(|k| ["off", "turns", "clock"].contains(k))?;
    let every = v["every"].as_f64().unwrap_or(30.0);
    if !(1.0..=1440.0).contains(&every) {
        return None;
    }
    let picked: Vec<&str> = v["looks"].as_array().into_iter().flatten().filter_map(Value::as_str).take(200).collect();
    let mut times: Vec<(&str, &str)> = v["times"].as_array().into_iter().flatten().filter_map(|t| Some((t["at"].as_str().filter(|a| a.is_ascii() && is_time(a))?, t["look"].as_str()?))).take(48).collect();
    times.sort();
    times.dedup_by_key(|t| t.0);
    let times: Vec<Value> = times.into_iter().map(|(at, look)| json!({"at": at, "look": look})).collect();
    Some(json!({"kind": kind, "every": every, "shuffle": v["shuffle"] == true, "looks": picked, "times": times}))
}

/// The look for this moment by the clock, and the name of its stretch of time. `now`: "2026-01-31 20:15"
fn by_clock(timer: &Value, there: &[String], now: &str) -> Option<(String, String)> {
    let (day, clock) = now.split_at_checked(10)?;
    let clock = clock.trim().get(..5)?;
    let times: Vec<(&str, &str)> = timer["times"].as_array()?.iter().filter_map(|t| Some((t["at"].as_str()?, t["look"].as_str()?))).filter(|t| there.iter().any(|l| l == t.1)).collect();
    let name = |day: &str, (at, look): (&str, &str)| (format!("{day} {at} {look}"), look.to_string());
    if let Some(t) = times.iter().rev().find(|t| t.0 <= clock) {
        return Some(name(day, *t));
    }
    // before the day's first time: yesterday's last goes on, and one that is on already isn't put on again
    let t = *times.last()?;
    let done = timer["done"].as_str().filter(|d| d.ends_with(&format!(" {} {}", t.0, t.1)));
    Some(done.map_or_else(|| name("before", t), |d| (d.to_string(), t.1.to_string())))
}

/// The look whose turn it is
fn by_turns(timer: &Value, there: &[String], any: usize) -> Option<String> {
    let list: Vec<&str> = timer["looks"].as_array()?.iter().filter_map(Value::as_str).filter(|l| there.iter().any(|t| t == l)).collect();
    let at = list.iter().position(|l| timer["last"] == *l);
    let next = match at {
        Some(_) if list.len() < 2 => return None,
        Some(at) if timer["shuffle"] == true => (at + 1 + any % (list.len() - 1)) % list.len(), // never the same twice
        Some(at) => (at + 1) % list.len(),
        None => 0,
    };
    list.get(next).map(|l| l.to_string())
}

/// Look whether something is due. `now`: this PC's date and time
pub fn step(app: &App, now: &str) {
    let held = {
        let st = lock(&app.state);
        // a show being played, edited or watched, a light being looked for, or the owner busy with the lights
        st.local.is_some() || st.house.is_some() || st.test.as_ref().is_some_and(|t| t.until > Instant::now()) || st.touched.is_some_and(|t| t.elapsed() < HANDS_OFF)
    };
    let (timer, there) = {
        let store = lock(&app.store);
        let there: Vec<String> = looks::names(&store).into_iter().map(|l| l.0).filter(|id| id != looks::UNSAVED).collect();
        (store.data["timer"].clone(), there)
    };
    let every = Duration::from_secs_f64(timer["every"].as_f64().unwrap_or(30.0).clamp(1.0, 1440.0) * 60.0);
    let (look, stretch) = match timer["kind"].as_str() {
        Some("clock") => match by_clock(&timer, &there, now) {
            Some((stretch, look)) if timer["done"] != stretch.as_str() => (look, Some(stretch)),
            _ => return,
        },
        Some("turns") => {
            let due = *lock(&app.state).next_look.get_or_insert_with(|| Instant::now() + every);
            if due > Instant::now() {
                return;
            }
            match by_turns(&timer, &there, crate::store::now_ms() as usize / 7) {
                Some(look) => (look, None),
                None => return,
            }
        }
        _ => return,
    };
    if held {
        return; // it stays due
    }
    {
        let mut store = lock(&app.store);
        if store.data["timer"] != timer {
            return; // changed meanwhile: looked at again in a moment
        }
        looks::keep_unsaved(&mut store);
        store.data["timer"]["last"] = json!(look);
        if let Some(stretch) = stretch {
            store.data["timer"]["done"] = json!(stretch);
        }
    }
    lock(&app.state).next_look = Some(Instant::now() + every);
    looks::use_look(app, &look, 3.0);
    app.menu_changed();
}

/// New settings: a look is put on at once when it is switched on
pub fn set(app: &App, v: &Value) -> bool {
    let Some(mut new) = checked(v) else { return false };
    let mut store = lock(&app.store);
    let was = std::mem::take(&mut store.data["timer"]);
    let on = new["kind"] != was["kind"];
    if !on || new["kind"] == "turns" {
        new["last"] = was["last"].clone();
    }
    if !on {
        new["done"] = was["done"].clone();
    }
    store.data["timer"] = new;
    let _ = store.save();
    drop(store);
    let mut st = lock(&app.state);
    st.next_look = on.then(Instant::now);
    st.touched = None;
    true
}

pub fn run(app: Arc<App>) {
    std::thread::spawn(move || loop {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| step(&app, &log::clock())));
        std::thread::sleep(Duration::from_secs(1));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use std::sync::Mutex;

    #[test]
    fn looks_change_at_their_times_and_take_turns() {
        let there = ["a".to_string(), "b".to_string()];
        let t = checked(&json!({"kind": "clock", "times": [{"at": "20:00", "look": "b"}, {"at": "07:30", "look": "a"}, {"at": "25:00", "look": "a"}, {"at": "12:00", "look": "gone"}]})).unwrap();
        assert_eq!(t["times"].as_array().unwrap().len(), 3);
        let at = |now: &str| by_clock(&t, &there, now).unwrap();
        assert_eq!(at("2026-01-02 07:30:00"), ("2026-01-02 07:30 a".into(), "a".into()));
        assert_eq!(at("2026-01-02 13:00:00").1, "a"); // one that was removed is passed over
        assert_eq!(at("2026-01-02 23:00:00"), ("2026-01-02 20:00 b".into(), "b".into()));
        assert_eq!(at("2026-01-03 01:00:00").1, "b"); // still yesterday's
        let mut on = t.clone();
        on["done"] = json!("2026-01-02 20:00 b");
        assert_eq!(by_clock(&on, &there, "2026-01-03 01:00:00").unwrap().0, "2026-01-02 20:00 b"); // so it isn't put on again
        assert!(checked(&json!({"kind": "sometimes"})).is_none() && checked(&json!({"kind": "turns", "every": 0})).is_none());

        let turn = |last: &str, shuffle: bool| by_turns(&json!({"looks": ["a", "gone", "b"], "last": last, "shuffle": shuffle}), &there, 3);
        assert_eq!((turn("", false).as_deref(), turn("a", false).as_deref(), turn("b", false).as_deref(), turn("a", true).as_deref()), (Some("a"), Some("b"), Some("a"), Some("b")));
        assert_eq!(by_turns(&json!({"looks": ["a"], "last": "a"}), &there, 0), None);
    }

    #[test]
    fn nothing_the_owner_made_is_lost_and_a_show_is_not_stopped() {
        let dir = std::env::temp_dir().join(format!("showstopper-timer-{}", crate::store::new_id()));
        let app = App { store: Mutex::new(Store::open(dir.clone()).unwrap()), state: Default::default(), show_window: Default::default(), menu: Default::default() };
        let color = |app: &App| lock(&app.store).data["idle"]["l"]["color"].clone();
        for c in ["#ff0000", "#00ff00"] {
            let mut store = lock(&app.store);
            store.data["idle"] = json!({"l": {"color": c}});
            looks::put(&mut store, &json!({"kind": "looks", "name": c})).unwrap();
        }
        let ids: Vec<String> = looks::names(&lock(&app.store)).into_iter().map(|l| l.0).collect();
        lock(&app.store).data["idle"]["l"]["color"] = json!("#123456"); // saved nowhere
        assert!(set(&app, &json!({"kind": "turns", "every": 10, "looks": ids})));
        step(&app, "2026-01-02 10:00:00");
        assert_eq!(color(&app), "#ff0000");
        let kept = lock(&app.store).data["looks"].as_array().unwrap().iter().find(|l| l["id"] == looks::UNSAVED).cloned().unwrap();
        assert_eq!(kept["idle"]["l"]["color"], "#123456");
        step(&app, "2026-01-02 10:01:00");
        assert_eq!(color(&app), "#ff0000"); // not due yet
        lock(&app.state).next_look = Some(Instant::now());
        lock(&app.state).touched = Some(Instant::now());
        step(&app, "2026-01-02 10:10:00");
        assert_eq!(color(&app), "#ff0000"); // the owner is busy with the lights
        lock(&app.state).touched = None;
        let show = json!({"id": "s", "duration": 100, "clips": []});
        let play = || crate::player::Play::new(show.clone(), &json!({"fixtures": []}), &[], None, None).unwrap();
        lock(&app.state).local = Some(play());
        step(&app, "2026-01-02 10:10:00");
        assert_eq!(color(&app), "#ff0000");
        assert!(lock(&app.state).local.take().is_some());
        step(&app, "2026-01-02 10:10:00");
        assert_eq!(color(&app), "#00ff00"); // it had stayed due
        assert_eq!(lock(&app.store).data["looks"].as_array().unwrap().len(), 3); // a saved look isn't kept again
        // a painted design saved nowhere is still there after two changes; a renamed look is the owner's own
        let turn = || { lock(&app.state).next_look = Some(Instant::now()); step(&app, "2026-01-02 10:20:00"); };
        {
            let mut store = lock(&app.store);
            store.data["looks"].as_array_mut().unwrap().iter_mut().filter(|l| l["id"] != looks::UNSAVED).for_each(|l| l["idle"]["l"]["px"] = json!(["#000001"]));
            looks::put(&mut store, &json!({"kind": "looks", "rename": looks::UNSAVED, "name": "Mine"})).unwrap();
            store.data["idle"]["l"] = json!({"color": "#0000ff", "painted": true, "px": ["#abcdef"]});
        }
        turn();
        lock(&app.store).data["idle"]["l"]["brightness"] = json!(33);
        turn();
        let store = lock(&app.store);
        assert!(store.data["designs"].as_array().unwrap().iter().any(|d| d["px"] == json!(["#abcdef"])));
        assert!(store.data["looks"].as_array().unwrap().iter().any(|l| l["name"] == "Mine" && l["idle"]["l"]["color"] == "#123456"));
        drop(store);
        std::fs::remove_dir_all(dir).ok();
    }
}
