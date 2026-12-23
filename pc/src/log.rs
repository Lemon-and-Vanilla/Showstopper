//! A short diary of what went wrong and when, in log.txt next to the settings, so a fault can be looked up afterwards.
//! It never holds addresses, keys pressed, names of songs or programs, or anything else about the owner.
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

const FULL: u64 = 200_000; // bytes; then it starts again, and the one before is kept

struct Log {
    file: PathBuf,
    /// what each part of the program said last: the same again isn't written
    last: HashMap<&'static str, String>,
}

static LOG: Mutex<Option<Log>> = Mutex::new(None);

/// This PC's date and time, as "2026-01-31 20:15:00"
#[cfg(windows)]
pub fn clock() -> String {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(t: *mut [u16; 8]);
    }
    let mut t = [0u16; 8]; // year, month, day of the week, day, hour, minute, second, ms
    unsafe { GetLocalTime(&mut t) };
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", t[0], t[1], t[3], t[4], t[5], t[6])
}
#[cfg(not(windows))]
pub fn clock() -> String {
    crate::store::now_ms().to_string()
}

/// Today, as in a file's name
pub fn today() -> String {
    clock().chars().take(10).collect()
}

/// Start writing in this folder, crashes included
pub fn begin(dir: &Path) {
    *LOG.lock().unwrap_or_else(PoisonError::into_inner) = Some(Log { file: dir.join("log.txt"), last: HashMap::new() });
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |p| {
        // only what the code itself says: the rest can quote settings, or the folder it was built in
        let at = p.location().map_or(String::new(), |l| format!("{} line {}", l.file().rsplit(['/', '\\']).next().unwrap_or(""), l.line()));
        note("crash", &format!("{at}: {}", p.payload().downcast_ref::<&'static str>().unwrap_or(&"")));
        usual(p);
    }));
}

/// `part`: the part of the program it is about
pub fn note(part: &'static str, what: &str) {
    let mut log = LOG.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(log) = log.as_mut() else { return };
    if log.last.get(part).is_some_and(|l| l == what) {
        return;
    }
    log.last.insert(part, what.into());
    if std::fs::metadata(&log.file).is_ok_and(|m| m.len() > FULL) {
        let _ = std::fs::rename(&log.file, log.file.with_file_name("log-before.txt"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log.file) {
        let _ = writeln!(f, "{} {part}: {}", clock(), what.replace('\n', " "));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_writes_what_changed_once_and_crashes_too() {
        let dir = std::env::temp_dir().join(format!("showstopper-log-{}", crate::store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        begin(&dir);
        for what in ["connected", "connected", "gone", "connected"] {
            note("test", what);
        }
        let _ = std::thread::spawn(|| panic!("a test crash")).join();
        let text = std::fs::read_to_string(dir.join("log.txt")).unwrap();
        let said: Vec<_> = text.lines().filter_map(|l| l.split_once(" test: ").map(|p| p.1)).collect();
        assert_eq!(said, ["connected", "gone", "connected"]);
        assert!(text.contains("crash: log.rs line") && text.contains("a test crash") && today().len() == 10);
        *LOG.lock().unwrap() = None;
        std::fs::remove_dir_all(dir).unwrap();
    }
}
