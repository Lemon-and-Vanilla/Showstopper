//! How hot and how busy the graphics card is, asked from NVIDIA's own library, which comes with its driver. Only asked
//! while something shows it. (Windows gives no true processor temperature without a driver of our own, so there is none.)
use crate::player::lock;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Card {
    /// degrees Celsius
    pub heat: f32,
    /// 0 to 1
    pub load: f32,
}

#[derive(Default)]
struct Seen {
    asked: Option<Instant>,
    card: Option<Card>,
    running: bool,
}
static SEEN: Mutex<Seen> = Mutex::new(Seen { asked: None, card: None, running: false });

/// The card as it was within the last second or so; None when there isn't one that can be read (or not yet)
pub fn card() -> Option<Card> {
    let mut seen = lock(&SEEN);
    seen.asked = Some(Instant::now());
    if !std::mem::replace(&mut seen.running, true) {
        std::thread::spawn(watch);
    }
    seen.card
}

/// Looks once a second, and ends when nobody has asked for a while
fn watch() {
    let mut read = sys::open();
    loop {
        let now = read.as_mut().and_then(|r| r());
        let mut seen = lock(&SEEN);
        seen.card = now;
        if seen.asked.is_none_or(|a| a.elapsed().as_secs() > 20) {
            (seen.running, seen.card) = (false, None);
            return;
        }
        drop(seen);
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

#[cfg(windows)]
mod sys {
    use super::Card;
    use std::ffi::{c_char, c_void, CStr};

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryExW(name: *const u16, file: *mut c_void, how: u32) -> *mut c_void;
        fn GetProcAddress(lib: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const SYSTEM_FOLDER_ONLY: u32 = 0x800;
    type Start = unsafe extern "C" fn() -> i32;
    type Find = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
    type Heat = unsafe extern "C" fn(*mut c_void, i32, *mut u32) -> i32;
    type Load = unsafe extern "C" fn(*mut c_void, *mut [u32; 2]) -> i32;

    /// What reads the first card; None when there is no NVIDIA driver
    pub fn open() -> Option<Box<dyn FnMut() -> Option<Card>>> {
        let name: Vec<u16> = "nvml.dll\0".encode_utf16().collect();
        // SAFETY: the types are the ones NVIDIA documents for these functions, and the library is never unloaded
        unsafe {
            let lib = LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), SYSTEM_FOLDER_ONLY);
            if lib.is_null() {
                return None;
            }
            let get = |name: &CStr| Some(GetProcAddress(lib, name.as_ptr())).filter(|p| !p.is_null());
            let start: Start = std::mem::transmute(get(c"nvmlInit_v2")?);
            let find: Find = std::mem::transmute(get(c"nvmlDeviceGetHandleByIndex_v2")?);
            let heat: Heat = std::mem::transmute(get(c"nvmlDeviceGetTemperature")?);
            let load: Load = std::mem::transmute(get(c"nvmlDeviceGetUtilizationRates")?);
            let mut card = std::ptr::null_mut();
            if start() != 0 || find(0, &mut card) != 0 {
                return None;
            }
            Some(Box::new(move || {
                let (mut c, mut busy) = (0, [0; 2]);
                (heat(card, 0, &mut c) == 0).then(|| {
                    let known = load(card, &mut busy) == 0;
                    Card { heat: c as f32, load: if known { busy[0] as f32 / 100.0 } else { 0.0 } }
                })
            }))
        }
    }
}
#[cfg(not(windows))]
mod sys {
    pub fn open() -> Option<Box<dyn FnMut() -> Option<super::Card>>> { None }
}
