//! Shortcut keys that work in any program. Windows is asked for exactly these combinations and tells us when one is
//! pressed; no other key is looked at.
use crate::looks;
use crate::player::{lock, App};
use crate::web;
use serde_json::{json, Map, Value};
use std::sync::Arc;

/// What a shortcut can do; "look:<id>" puts that look on
pub const DOES: [&str; 7] = ["lights", "brighter", "dimmer", "next", "back", "screen", "music"];

const ALT: u32 = 1;
const CTRL: u32 = 2;
const SHIFT: u32 = 4;
const WIN: u32 = 8;

/// "Ctrl+Alt+KeyL" as Windows' numbers: the keys held, and the key. The last part is the browser's name for the key.
/// None when it can't be used: it needs two of Ctrl, Alt, Shift and Windows, so it doesn't take a key other programs use.
pub fn parse(combo: &str) -> Option<(u32, u32)> {
    let (held, key) = combo.rsplit_once('+').unwrap_or(("", combo));
    let mut mods = 0;
    for m in held.split('+').filter(|m| !m.is_empty()) {
        mods |= match m { "Ctrl" => CTRL, "Alt" => ALT, "Shift" => SHIFT, "Win" => WIN, _ => return None };
    }
    let number = |s: &str| s.parse::<u32>().ok();
    let one = |s: &str| s.bytes().next().filter(|_| s.len() == 1).map(u32::from);
    let vk = if let Some(c) = key.strip_prefix("Key") {
        one(c).filter(|c| (65..=90).contains(c))?
    } else if let Some(d) = key.strip_prefix("Digit") {
        one(d).filter(|c| (48..=57).contains(c))?
    } else if let Some(n) = key.strip_prefix("Numpad").and_then(number) {
        0x60 + Some(n).filter(|n| *n < 10)?
    } else if let Some(n) = key.strip_prefix('F').and_then(number) {
        0x6F + Some(n).filter(|n| (1..=24).contains(n))?
    } else {
        match key {
            "ArrowLeft" => 0x25, "ArrowUp" => 0x26, "ArrowRight" => 0x27, "ArrowDown" => 0x28,
            "PageUp" => 0x21, "PageDown" => 0x22, "End" => 0x23, "Home" => 0x24, "Insert" => 0x2D, "Delete" => 0x2E,
            "Space" => 0x20, "Pause" => 0x13, "ScrollLock" => 0x91,
            "Minus" => 0xBD, "Equal" => 0xBB, "Comma" => 0xBC, "Period" => 0xBE, "Slash" => 0xBF, "Semicolon" => 0xBA,
            "Quote" => 0xDE, "BracketLeft" => 0xDB, "BracketRight" => 0xDD, "Backslash" => 0xDC, "Backquote" => 0xC0,
            "NumpadAdd" => 0x6B, "NumpadSubtract" => 0x6D, "NumpadMultiply" => 0x6A, "NumpadDivide" => 0x6F, "NumpadDecimal" => 0x6E,
            _ => return None,
        }
    };
    let extra = (0x7C..=0x87).contains(&vk); // F13 to F24: keys only a macro pad has
    let theirs = mods == CTRL | ALT && vk == 0x2E; // Ctrl+Alt+Delete is Windows' own
    (!theirs && (extra || mods.count_ones() >= 2)).then_some((mods, vk))
}

/// Every shortcut that is set and can be used: what it does, and its keys
fn wanted(app: &App) -> Vec<(String, (u32, u32))> {
    lock(&app.store).data["settings"]["keys"].as_object().into_iter().flatten().filter_map(|(does, k)| Some((does.clone(), parse(k.as_str()?)?))).collect()
}

/// Set or take off shortcuts: {what it does: its keys, or null}
pub fn set(app: &App, keys: &Map<String, Value>) -> Result<(), &'static str> {
    for (does, k) in keys {
        if !DOES.contains(&does.as_str()) && !does.starts_with("look:") {
            return Err("There is no such shortcut.");
        }
        if !k.is_null() && k.as_str().and_then(parse).is_none() {
            return Err("Hold two of Ctrl, Alt, Shift and Windows with it, so it doesn't get in the way of other programs.");
        }
    }
    {
        let mut store = lock(&app.store);
        if !store.data["settings"]["keys"].is_object() {
            store.data["settings"]["keys"] = json!({});
        }
        let all = store.data["settings"]["keys"].as_object_mut().expect("just made");
        for (does, k) in keys {
            all.retain(|_, v| v != k || k.is_null()); // the same keys can't do two things: the newer one has them
            all.remove(does);
            if !k.is_null() {
                all.insert(does.clone(), k.clone());
            }
        }
        store.save().map_err(|_| "Couldn't save on this PC.")?;
    }
    sys::again(false);
    Ok(())
}

/// The shortcuts for the screens, with the ones another program has already taken
pub fn list(app: &App) -> Value {
    json!({"keys": lock(&app.store).data["settings"]["keys"].as_object().cloned().unwrap_or_default(), "taken": sys::taken()})
}

/// While a new shortcut is being pressed in, the ones there are don't answer
pub fn pause() {
    sys::again(true);
}

/// Do what a shortcut says
pub fn act(app: &App, does: &str) {
    let mode = |app: &App| lock(&app.store).data["settings"]["mode"].as_str().unwrap_or("off").to_string();
    let ids: Vec<String> = lock(&app.state).lights.iter().map(|l| l.id.clone()).collect();
    match does {
        "screen" | "music" => web::set_mode(app, if mode(app) == does { "off" } else { does }),
        "next" | "back" => {
            let (all, last) = {
                let store = lock(&app.store);
                (looks::names(&store).into_iter().filter(|l| l.0 != looks::UNSAVED).collect::<Vec<_>>(), store.data["worn"].clone())
            };
            if all.is_empty() {
                return;
            }
            let (n, at) = (all.len(), all.iter().position(|l| last == l.0.as_str()));
            let to = match (at, does) { (Some(i), "next") => (i + 1) % n, (Some(i), _) => (i + n - 1) % n, (None, "next") => 0, _ => n - 1 };
            put_on(app, &all[to].0);
        }
        "lights" => {
            let mut store = lock(&app.store);
            let lit: Vec<&String> = ids.iter().filter(|id| store.data["idle"][id.as_str()]["on"] != false).collect();
            // all dark: the ones that were lit before come back, or all of them
            let (on, which) = if lit.is_empty() {
                let before: Vec<&String> = ids.iter().filter(|id| store.data["lit"].as_array().is_some_and(|l| l.contains(&json!(id)))).collect();
                (true, if before.is_empty() { ids.iter().collect() } else { before })
            } else {
                (false, lit)
            };
            if !on {
                store.data["lit"] = json!(which);
            }
            which.iter().for_each(|id| change(&mut store, id, "on", json!(on)));
            let _ = store.save();
        }
        "brighter" | "dimmer" => {
            let usual = if mode(app) == "screen" { 100.0 } else { 60.0 }; // Immersive is at full strength until a light is set
            let mut store = lock(&app.store);
            for id in ids {
                let v = &store.data["idle"][&id];
                if v["on"] == false {
                    continue;
                }
                let now = v["brightness"].as_f64().unwrap_or(usual);
                let to = if does == "brighter" { now + 10.0 } else { now - 10.0 }.clamp(5.0, 100.0).round();
                change(&mut store, &id, "brightness", json!(to as u64));
            }
            let _ = store.save();
        }
        look => if let Some(id) = look.strip_prefix("look:") {
            put_on(app, id);
        }
    }
    lock(&app.state).touched = Some(std::time::Instant::now());
}

fn put_on(app: &App, look: &str) {
    looks::keep_unsaved(&mut lock(&app.store));
    looks::use_look(app, look, 0.6);
    app.menu_changed();
}

fn change(store: &mut crate::store::Store, id: &str, key: &str, v: Value) {
    if !store.data["idle"][id].is_object() {
        store.data["idle"][id] = json!({});
    }
    store.data["idle"][id][key] = v;
}

pub fn run(app: Arc<App>) {
    sys::run(app);
}

#[cfg(windows)]
mod sys {
    use super::{act, wanted, App};
    use crate::player::lock;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    #[repr(C)]
    #[derive(Default)]
    struct Msg {
        window: isize,
        what: u32,
        which: usize,
        more: isize,
        time: u32,
        at: [i32; 2],
        private: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(window: isize, id: i32, mods: u32, vk: u32) -> i32;
        fn UnregisterHotKey(window: isize, id: i32) -> i32;
        fn GetMessageW(msg: *mut Msg, window: isize, from: u32, to: u32) -> i32;
        fn PeekMessageW(msg: *mut Msg, window: isize, from: u32, to: u32, remove: u32) -> i32;
        fn PostThreadMessageW(thread: u32, what: u32, which: usize, more: isize) -> i32;
        fn SetTimer(window: isize, id: usize, ms: u32, call: usize) -> usize;
        fn KillTimer(window: isize, id: usize) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
    }
    const PRESSED: u32 = 0x312;
    const TIMER: u32 = 0x113;
    const AGAIN: u32 = 0x8000;
    const ONCE: u32 = 0x4000; // held down, it counts once
    /// Windows keeps shortcuts by thread: only this one can set and take them off
    static THREAD: AtomicU32 = AtomicU32::new(0);
    static ROUND: AtomicU32 = AtomicU32::new(0);
    static TAKEN: Mutex<Vec<String>> = Mutex::new(vec![]);

    pub fn taken() -> Vec<String> {
        lock(&TAKEN).clone()
    }

    /// Have the shortcuts set anew, or for `pause` taken off for a while, and wait until that's done
    pub fn again(pause: bool) {
        let (thread, round) = (THREAD.load(Ordering::Acquire), ROUND.load(Ordering::Acquire));
        if thread == 0 || unsafe { PostThreadMessageW(thread, AGAIN, pause as usize, 0) } == 0 {
            return;
        }
        let until = Instant::now() + Duration::from_millis(500);
        while ROUND.load(Ordering::Acquire) == round && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    pub fn run(app: Arc<App>) {
        std::thread::spawn(move || unsafe {
            let mut msg = Msg::default();
            PeekMessageW(&mut msg, 0, 0, 0, 0); // makes the thread's list of messages, so nothing sent to it is lost
            THREAD.store(GetCurrentThreadId(), Ordering::Release);
            let mut ours = register(&app);
            let mut timer = 0;
            while GetMessageW(&mut msg, 0, 0, 0) > 0 {
                match msg.what {
                    PRESSED => if let Some(does) = ours.get(msg.which) {
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| act(&app, does)));
                    },
                    AGAIN | TIMER => {
                        KillTimer(0, timer);
                        (0..ours.len()).for_each(|i| { UnregisterHotKey(0, i as i32); });
                        ours = vec![];
                        if msg.what == AGAIN && msg.which == 1 {
                            timer = SetTimer(0, 0, 20_000, 0); // in case the page that asked is closed
                        } else {
                            ours = register(&app);
                        }
                        ROUND.fetch_add(1, Ordering::AcqRel);
                    }
                    _ => {}
                }
            }
        });
    }

    fn register(app: &App) -> Vec<String> {
        let all = wanted(app);
        let failed = all.iter().enumerate().filter(|(i, (_, (mods, vk)))| unsafe { RegisterHotKey(0, *i as i32, mods | ONCE, *vk) } == 0).map(|(_, k)| k.0.clone()).collect();
        *lock(&TAKEN) = failed;
        all.into_iter().map(|k| k.0).collect()
    }

    #[cfg(test)]
    pub fn press(which: usize) {
        unsafe { PostThreadMessageW(THREAD.load(Ordering::Acquire), PRESSED, which, 0) };
    }
    #[cfg(test)]
    pub fn take(mods: u32, vk: u32) -> bool {
        unsafe { RegisterHotKey(0, 77, mods, vk) != 0 }
    }
}
#[cfg(not(windows))]
mod sys {
    pub fn taken() -> Vec<String> { vec![] }
    pub fn again(_: bool) {}
    pub fn run(_: std::sync::Arc<super::App>) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lights::PcLight;
    use crate::store::Store;
    use std::sync::Mutex;

    fn app() -> Arc<App> {
        let dir = std::env::temp_dir().join(format!("showstopper-keys-{}", crate::store::new_id()));
        let app = App { store: Mutex::new(Store::open(dir).unwrap()), state: Default::default(), show_window: Default::default(), menu: Default::default() };
        let l = PcLight { id: "a".into(), name: "a".into(), device: 0, zone: 0, grid: None, leds: 8, header: true };
        lock(&app.state).lights = vec![l.clone(), PcLight { id: "b".into(), ..l }];
        Arc::new(app)
    }

    #[test]
    fn only_combinations_nothing_else_uses_are_taken() {
        assert_eq!(parse("Ctrl+Alt+KeyL"), Some((3, 0x4C)));
        assert_eq!((parse("Ctrl+Shift+F5"), parse("F13"), parse("Ctrl+Alt+ArrowUp"), parse("Shift+Win+Numpad7")), (Some((6, 0x74)), Some((0, 0x7C)), Some((3, 0x26)), Some((12, 0x67))));
        for bad in ["Ctrl+KeyC", "KeyA", "F5", "Shift+KeyA", "Ctrl+Alt+", "Ctrl+Alt+Delete", "Ctrl+Alt+Keyé", "Hyper+Alt+KeyA", "Ctrl+Ctrl+KeyA", "Ctrl+Alt+F25"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn shortcuts_do_what_they_say() {
        let app = app();
        let idle = |k: &str| { let s = lock(&app.store); [s.data["idle"]["a"][k].clone(), s.data["idle"]["b"][k].clone()] };
        lock(&app.store).data["idle"] = json!({"a": {"on": false}, "b": {"brightness": 95}});
        act(&app, "brighter");
        assert_eq!(idle("brightness"), [Value::Null, json!(100)]);
        act(&app, "dimmer");
        assert_eq!(idle("brightness"), [Value::Null, json!(90)]);
        act(&app, "lights");
        assert_eq!(idle("on"), [json!(false), json!(false)]);
        act(&app, "lights");
        assert_eq!(idle("on"), [json!(false), json!(true)]); // only the one that was on
        for c in ["#ff0000", "#00ff00"] {
            let mut s = lock(&app.store);
            s.data["idle"] = json!({"a": {"color": c}});
            looks::put(&mut s, &json!({"kind": "looks", "name": c})).unwrap();
        }
        act(&app, "next");
        assert_eq!(idle("color")[0], "#ff0000");
        act(&app, "back");
        assert_eq!(idle("color")[0], "#00ff00");
        lock(&app.store).data["idle"]["a"]["color"] = json!("#123456"); // saved nowhere: kept, and not one of the looks to step through
        for color in ["#ff0000", "#00ff00", "#ff0000", "#00ff00"] {
            act(&app, "next");
            assert_eq!(idle("color")[0], color);
        }
        assert!(lock(&app.store).data["looks"].as_array().unwrap().iter().any(|l| l["idle"]["a"]["color"] == "#123456"));
        act(&app, "look:gone");
        assert_eq!(idle("color")[0], "#00ff00");

        // Windows really gives us the keys, says so when one is taken, and lets go of them again. Keys no keyboard has.
        let set = |v: Value| super::set(&app, v.as_object().unwrap());
        assert!(set(json!({"lights": "Ctrl+KeyC"})).is_err() && set(json!({"dance": null})).is_err());
        #[cfg(windows)]
        {
            assert!(sys::take(0, 0x86)); // F23, as if by another program
            run(app.clone());
            std::thread::sleep(std::time::Duration::from_millis(300));
            set(json!({"lights": "F22", "music": "F23"})).unwrap();
            assert_eq!(list(&app), json!({"keys": {"lights": "F22", "music": "F23"}, "taken": ["music"]}));
            assert!(!sys::take(0, 0x85));
            lock(&app.store).data["idle"] = json!({});
            sys::press(0);
            std::thread::sleep(std::time::Duration::from_millis(300));
            assert_eq!(idle("on"), [json!(false), json!(false)]);
            pause();
            set(json!({"dimmer": "F22"})).unwrap(); // the same keys for something else
            assert_eq!(list(&app)["keys"], json!({"music": "F23", "dimmer": "F22"}));
            set(json!({"dimmer": null, "music": null})).unwrap();
            assert!(sys::take(0, 0x85));
        }
    }
}
