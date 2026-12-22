//! Everything the PC program remembers, in one JSON file in the user's AppData (never in the repo).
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
        let saved = match std::fs::read(&file) {
            Ok(bytes) => parse(bytes).map(Some).unwrap_or_else(|| {
                // unreadable: keep it aside rather than writing over it, and go back to the copy before
                let _ = std::fs::rename(&file, dir.join(format!("data-unreadable-{}.json", now_ms())));
                std::fs::read(dir.join("data.json.bak")).ok().and_then(parse)
            }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        // something of the wrong kind (a file edited by hand) would stop the program later
        let fits = |usual: &Value, v: &Value| usual.is_null() || std::mem::discriminant(usual) == std::mem::discriminant(v);
        saved.into_iter().flatten().for_each(|(k, v)| if fits(&data[&k], &v) { data[k] = v });
        Ok(Store { dir, data })
    }

    pub fn save(&self) -> io::Result<()> {
        let tmp = self.dir.join("data.json.tmp");
        let mut out = std::fs::File::create(&tmp)?;
        out.write_all(&serde_json::to_vec(&self.data)?)?;
        out.sync_all()?; // on disk before it takes the old one's place
        drop(out);
        let file = self.dir.join("data.json");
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
