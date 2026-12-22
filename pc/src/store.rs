//! Everything the PC program remembers, in one JSON file in the user's AppData (never in the repo).
use serde_json::{json, Value};
use std::io;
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
        match std::fs::read_to_string(&file) {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(Value::Object(saved)) => saved.into_iter().for_each(|(k, v)| data[k] = v),
                // unreadable: keep it aside rather than writing over it
                _ => std::fs::rename(&file, dir.join(format!("data-unreadable-{}.json", now_ms())))?,
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        Ok(Store { dir, data })
    }

    pub fn save(&self) -> io::Result<()> {
        let tmp = self.dir.join("data.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(&self.data)?)?;
        std::fs::rename(tmp, self.dir.join("data.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_keeps_an_unreadable_file_aside() {
        let dir = std::env::temp_dir().join(format!("showstopper-store-{}", new_id()));
        let mut s = Store::open(dir.clone()).unwrap();
        s.data["settings"]["server"] = json!("http://homeserver:8081");
        s.save().unwrap();
        assert_eq!(Store::open(dir.clone()).unwrap().data["settings"]["server"], "http://homeserver:8081");
        std::fs::write(dir.join("data.json"), "{half").unwrap();
        assert_eq!(Store::open(dir.clone()).unwrap().data["settings"], json!({}));
        let kept = std::fs::read_dir(&dir).unwrap().any(|f| f.unwrap().file_name().to_string_lossy().starts_with("data-unreadable"));
        assert!(kept);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
