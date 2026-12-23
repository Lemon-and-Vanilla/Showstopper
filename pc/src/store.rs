//! Everything the PC program remembers, in one JSON file in the user's AppData (never in the repo).
use crate::log;
use serde_json::{json, Value};
use std::io::{self, Write};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Store {
    pub dir: PathBuf,
    pub data: Value,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// A new id, unique on this PC
pub fn new_id() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    format!("{:08x}{:02x}", now_ms() as u32, N.fetch_add(1, Ordering::Relaxed) & 0xff)
}

fn empty() -> Value {
    json!({"layout": {"shapes": [], "fixtures": []}, "groups": [], "presets": [], "shows": {}, "analysis": {}, "scenes": [],
           "idle": {}, "settings": {}})
}

impl Store {
    pub fn open(dir: PathBuf) -> io::Result<Store> {
        std::fs::create_dir_all(dir.join("media"))?;
        let file = dir.join("data.json");
        let mut data = empty();
        let parse = |bytes: Vec<u8>| match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Object(saved)) => Some(saved),
            _ => None,
        };
        let before = || std::fs::read(dir.join("data.json.bak")).ok().and_then(parse);
        let saved = match std::fs::read(&file) {
            Ok(bytes) => parse(bytes).map(Some).unwrap_or_else(|| {
                // unreadable: keep it aside rather than writing over it, and go back to the copy before
                log::note("settings", "The settings file couldn't be read. It was kept aside, and the copy before it is used.");
                let _ = std::fs::rename(&file, dir.join(format!("data-unreadable-{}.json", now_ms())));
                before()
            }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => before(), // lost, or the first start ever
            Err(e) => return Err(e),
        };
        // something of the wrong kind (a file edited by hand) would stop the program later
        let fits = |usual: &Value, v: &Value| usual.is_null() || std::mem::discriminant(usual) == std::mem::discriminant(v);
        saved.into_iter().flatten().for_each(|(k, v)| if fits(&data[&k], &v) { data[k] = v });
        Ok(Store { dir, data })
    }

    /// A copy of the settings as they are, once a day; the last seven days with one are kept
    fn keep_todays(&self) {
        let days = self.dir.join("days");
        let today = days.join(format!("{}.json", log::today()));
        if today.exists() || std::fs::create_dir_all(&days).is_err() || std::fs::copy(self.dir.join("data.json"), today).is_err() {
            return;
        }
        let mut all: Vec<_> = std::fs::read_dir(days).into_iter().flatten().flatten().map(|f| f.path()).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
        all.sort();
        all.iter().rev().skip(7).for_each(|old| { let _ = std::fs::remove_file(old); });
    }

    /// Delete songs and pictures that nothing names any more: not the settings, nor any copy of them that could be put
    /// back. One from the last day is left, and all of them when a copy can't be read.
    pub fn clear_media(&self) {
        let files = |dir: PathBuf| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|f| f.path()).filter(|p| p.is_file());
        let mut known = self.data.to_string();
        for copy in files(self.dir.clone()).chain(files(self.dir.join("days"))).filter(|p| p.extension().is_some_and(|e| e == "json" || e == "bak")) {
            let Ok(text) = std::fs::read(copy) else { return };
            known += &String::from_utf8_lossy(&text);
        }
        let old = |p: &PathBuf| p.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e.as_secs() > 86_400));
        for f in files(self.dir.join("media")).filter(old) {
            if f.file_name().and_then(|n| n.to_str()).is_some_and(|n| crate::web::is_media(n) && !known.contains(n)) {
                let _ = std::fs::remove_file(f);
            }
        }
    }

    pub fn save(&self) -> io::Result<()> {
        let done = self.write();
        log::note("saving", &done.as_ref().map_or_else(|e| format!("The settings couldn't be saved: {e}"), |_| "The settings are being saved.".into()));
        done
    }

    fn write(&self) -> io::Result<()> {
        let tmp = self.dir.join("data.json.tmp");
        let mut out = std::fs::File::create(&tmp)?;
        out.write_all(&serde_json::to_vec(&self.data)?)?;
        out.sync_all()?; // on disk before it takes the old one's place
        drop(out);
        let file = self.dir.join("data.json");
        self.keep_todays(); // as they were before the day's first change
        if file.exists() {
            std::fs::copy(&file, self.dir.join("data.json.bak"))?;
        }
        std::fs::rename(tmp, file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lost_file_comes_back_from_its_copy_and_days_are_kept() {
        let dir = std::env::temp_dir().join(format!("showstopper-store-{}", new_id()));
        let mut s = Store::open(dir.clone()).unwrap();
        assert_eq!(s.data, empty()); // the first start ever
        s.data["settings"]["away"] = json!(5);
        s.save().unwrap(); // nothing to keep yet
        for day in 10..20 {
            std::fs::create_dir_all(dir.join("days")).unwrap();
            std::fs::write(dir.join(format!("days/2020-01-{day}.json")), "{}").unwrap();
        }
        s.save().unwrap();
        let mut days: Vec<_> = std::fs::read_dir(dir.join("days")).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        days.sort();
        assert_eq!((days.len(), days[0].as_str()), (7, "2020-01-14.json"));
        assert!(days[6].starts_with(&log::today()));
        std::fs::remove_file(dir.join("data.json")).unwrap();
        assert_eq!(Store::open(dir.clone()).unwrap().data["settings"]["away"], 5);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_old_media_that_no_copy_names_is_cleared() {
        let dir = std::env::temp_dir().join(format!("showstopper-store-{}", new_id()));
        let mut s = Store::open(dir.clone()).unwrap();
        s.data["photo_layout"] = json!({"background": "/media/photo-1.jpg"});
        std::fs::create_dir_all(dir.join("days")).unwrap();
        std::fs::write(dir.join("days/2020-01-01.json"), r#"{"shows":{"a":{"audio":"/media/day.mp3"}}}"#).unwrap();
        std::fs::write(dir.join("data.json.bak"), r#"{"shows":{"a":{"audio":"/media/bak.mp3"}}}"#).unwrap();
        for name in ["photo-1.jpg", "day.mp3", "bak.mp3", "gone.mp3", "notes.txt", "new.mp3"] {
            let f = std::fs::File::create(dir.join("media").join(name)).unwrap();
            if name != "new.mp3" {
                f.set_modified(SystemTime::now() - std::time::Duration::from_secs(200_000)).unwrap();
            }
        }
        s.clear_media();
        let mut left: Vec<_> = std::fs::read_dir(dir.join("media")).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["bak.mp3", "day.mp3", "new.mp3", "notes.txt", "photo-1.jpg"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saves_and_keeps_an_unreadable_file_aside() {
        let dir = std::env::temp_dir().join(format!("showstopper-store-{}", new_id()));
        let mut s = Store::open(dir.clone()).unwrap();
        s.data["settings"]["server"] = json!("http://homeserver:8081");
        s.save().unwrap();
        assert_eq!(Store::open(dir.clone()).unwrap().data["settings"]["server"], "http://homeserver:8081");
        let right = std::mem::replace(&mut s.data["settings"], json!("x"));
        s.save().unwrap();
        assert_eq!(Store::open(dir.clone()).unwrap().data["settings"], json!({}));
        s.data["settings"] = right;
        s.save().unwrap();
        s.save().unwrap();
        std::fs::write(dir.join("data.json"), [b'{', 0xff]).unwrap();
        assert_eq!(Store::open(dir.clone()).unwrap().data["settings"]["server"], "http://homeserver:8081");
        let kept = std::fs::read_dir(&dir).unwrap().any(|f| f.unwrap().file_name().to_string_lossy().starts_with("data-unreadable"));
        assert!(kept);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
