//! The old wired Glorious Model O, straight over USB (no OpenRGB). Its own firmware saves every color to the mouse's
//! memory, which wears out. So the rule that matters: nothing is sent unless the mouse says its firmware is `LIVE`,
//! the owner's changed copy that applies a color without saving it. A mouse with the original firmware is left alone.
use crate::lights::{PcLight, OFF_BOARD};
use crate::log;
use crate::player::{lock, App};
use hidapi::{HidApi, HidDevice};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const LIGHT: &str = "pc-mouse";
const ID: (u16, u16) = (0x258A, 0x0036);
/// the version text of the firmware that doesn't save
const LIVE: &[u8] = b"VL03";
/// settings come back as this many bytes; the report that carries them is 520 long
const SETTINGS: usize = 131;
const GAP: Duration = Duration::from_millis(33);

/// Lights it can color one by one, through its "constant" effect
pub const LEDS: usize = 6;

/// The settings as the mouse sends them, with a steady color for each of its lights in place of its own effect
pub fn with_colors(base: &[u8], colors: &[[u8; 3]; LEDS]) -> Vec<u8> {
    let mut s = vec![0; 520];
    s[..base.len()].copy_from_slice(base);
    s[3] = 0x7B; // length of the settings
    s[0x35] = 6; // "constant": six colors of its own
    s[0x55] = s[0x55] & 0x0F | 0x40; // its brightness, which is 0 as the mouse comes
    for (i, c) in colors.iter().enumerate() {
        s[0x56 + 3 * i..0x59 + 3 * i].copy_from_slice(&[c[0], c[2], c[1]]); // kept as red, blue, green
    }
    s
}

const RATES: [u64; 4] = [125, 250, 500, 1000];
/// DPI steps the mouse has room for
const STEPS: usize = 6;
/// the sensor whose DPI numbers are known here (PMW3360: a step is `dpi / 100 - 1`)
const SENSOR: u8 = 6;

/// Whether these are settings the owner can choose: `dpi` (the steps), `rate`, `lod` (mm), `debounce` (ms)
pub fn fits(v: &Value) -> bool {
    let dpi = |d: &Value| d.as_u64().is_some_and(|d| (100..=12000).contains(&d) && d % 100 == 0);
    v.as_object().is_some_and(|m| m.iter().all(|(k, v)| match k.as_str() {
        "dpi" => v.as_array().is_some_and(|a| (1..=STEPS).contains(&a.len()) && a.iter().all(dpi)),
        "rate" => v.as_u64().is_some_and(|r| RATES.contains(&r)),
        "lod" => v == 2 || v == 3,
        "debounce" => v.as_u64().is_some_and(|d| (4..=16).contains(&d) && d % 2 == 0),
        _ => false,
    }))
}

/// The mouse's settings with the owner's choices laid over them. Which step is in use stays the mouse's own: its button picks it.
pub fn with_settings(base: &[u8], chosen: &Value) -> Vec<u8> {
    let mut s = base.to_vec();
    if let Some(at) = chosen["rate"].as_u64().and_then(|r| RATES.iter().position(|x| *x == r)) {
        s[0x0A] = s[0x0A] & 0xF0 | (at as u8 + 1);
    }
    // not while the mouse counts sideways and up-down apart, or with a sensor whose numbers aren't known
    if let Some(steps) = chosen["dpi"].as_array().filter(|a| (1..=STEPS).contains(&a.len()) && s[9] == SENSOR && s[0x0A] & 0x80 == 0) {
        let n = steps.len() as u8;
        s[0x0B] = (s[0x0B] >> 4).clamp(1, n) << 4 | n;
        s[0x0C] = 0xFF << n;
        for (i, d) in steps.iter().enumerate() {
            s[0x0D + i] = (d.as_u64().unwrap_or(800) / 100).clamp(1, 120) as u8 - 1;
        }
    }
    if let Some(mm) = chosen["lod"].as_u64().filter(|_| s[0x81] != 0xFF) {
        s[0x81] = mm as u8 - 1;
    }
    s
}

/// What the page shows of the settings
pub fn told(s: &[u8], debounce: u8) -> Value {
    let n = (s[0x0B] & 0x0F).min(STEPS as u8) as usize;
    let dpi: Vec<u64> = (0..n).map(|i| (s[0x0D + i] as u64 + 1) * 100).collect();
    json!({"dpi": if s[9] == SENSOR && s[0x0A] & 0x80 == 0 { json!(dpi) } else { Value::Null }, "active": s[0x0B] >> 4,
           "rate": RATES.get((s[0x0A] & 0x0F).wrapping_sub(1) as usize), "lod": (s[0x81] != 0xFF).then(|| s[0x81] + 1), "debounce": debounce as u64 * 2})
}

/// The newer Model O Eternal. It saves every change in its own memory, so it is never driven live: it is written to
/// only when the owner presses Save, with three colors of its own (it lights three of the six) from front to back.
const ETERNAL: (u16, u16) = (0x3794, 0xA000);

/// Is one plugged in? Nothing is asked of the mouse.
pub fn eternal_here() -> bool {
    HidApi::new().is_ok_and(|api| api.device_list().filter(|d| (d.vendor_id(), d.product_id()) == ETERNAL && d.interface_number() == 0).count() == 1)
}

/// Read the Eternal's three colors, or save `new` ones first. None when it isn't there or isn't the mouse we know.
pub fn eternal(new: Option<[[u8; 3]; 3]>) -> Option<[[u8; 3]; 3]> {
    let api = HidApi::new().ok()?;
    let ours = |d: &&hidapi::DeviceInfo| (d.vendor_id(), d.product_id()) == ETERNAL;
    if api.device_list().filter(ours).filter(|d| d.interface_number() == 0).count() != 1 {
        return None;
    }
    let part = |page: u16| api.device_list().filter(ours).find(|d| d.interface_number() == 1 && d.usage_page() == page)?.open_device(&api).ok();
    let (cmd, cfg) = (part(0xFF00)?, part(0xFF01)?);
    let read = || {
        let mut b = [4u8; 520];
        cmd.send_feature_report(&[5, 0x11, 0, 0, 0, 0]).ok()?;
        let n = cfg.get_feature_report(&mut b).ok()?;
        (n == SETTINGS && b[1] == 0x11 && b[9] == 0x18).then_some(b) // 0x18: its sensor, as a check that this is its layout
    };
    let mut now = read()?;
    if let Some(c) = new {
        cfg.send_feature_report(&with_colors(&now[..SETTINGS], &[c[0], c[1], c[2], c[2], c[2], c[2]])).ok()?;
        std::thread::sleep(Duration::from_millis(300));
        now = read()?;
    }
    let got = std::array::from_fn(|i| [now[0x56 + 3 * i], now[0x58 + 3 * i], now[0x57 + 3 * i]]);
    (new.is_none_or(|c| c == got && now[0x35] == 6)).then_some(got)
}

/// (commands, settings): Windows shows them as two devices
fn open(api: &HidApi) -> Option<(HidDevice, HidDevice)> {
    let ours = |d: &&hidapi::DeviceInfo| (d.vendor_id(), d.product_id()) == ID;
    // two such mice: which is the changed one can't be told before asking, so neither is asked
    if api.device_list().filter(ours).filter(|d| d.interface_number() == 0).count() != 1 {
        return None;
    }
    let parts: Vec<HidDevice> = api.device_list().filter(ours).filter(|d| d.interface_number() == 1 && d.usage_page() == 0xFF00).filter_map(|d| d.open_device(api).ok()).collect();
    let version = |h: &HidDevice| {
        let mut b = [5u8; 6];
        h.send_feature_report(&[5, 1, 0, 0, 0, 0]).ok()?;
        h.get_feature_report(&mut b).ok().map(|_| b)
    };
    let at = parts.iter().position(|h| version(h).is_some())?;
    if version(&parts[at])?[2..] != *LIVE {
        return None;
    }
    let mut parts = parts;
    let cmd = parts.remove(at);
    cmd.send_feature_report(&[5, 0x11, 0, 0, 0, 0]).ok()?;
    let cfg = parts.into_iter().find(|h| h.get_feature_report(&mut [4u8; 520]).is_ok())?;
    Some((cmd, cfg))
}

fn drive(app: &App, cmd: &HidDevice, cfg: &HidDevice) -> hidapi::HidResult<()> {
    // what the mouse has saved: asked again a few times a second, as its own DPI button changes it
    let saved = || -> hidapi::HidResult<Option<[u8; 520]>> {
        let mut b = [4u8; 520];
        cmd.send_feature_report(&[5, 0x11, 0, 0, 0, 0])?;
        let n = cfg.get_feature_report(&mut b)?;
        Ok((n >= SETTINGS && b[1] == 0x11).then_some(b))
    };
    let Some(mut base) = saved()? else { return Ok(()) }; // not the settings we know: nothing is written
    let mut debounce = {
        let mut b = [5u8; 6];
        cmd.send_feature_report(&[5, 0x1A, 0, 0, 0, 0])?;
        cmd.get_feature_report(&mut b)?;
        b[2]
    };
    let light = PcLight { id: LIGHT.into(), name: "Mouse".into(), device: OFF_BOARD, zone: 0, grid: None, leds: LEDS, header: false };
    {
        let mut store = lock(&app.store);
        for layout in ["layout", "drawn_layout"] {
            if store.data[layout].is_object() {
                crate::desk::refit(&light, &mut store.data[layout]);
            }
        }
        let _ = store.save();
    }
    {
        let mut st = lock(&app.state);
        st.mouse = true;
        if !st.lights.iter().any(|l| l.id == LIGHT) {
            st.lights.push(light);
        }
    }
    log::note("mouse", "Connected.");
    let (mut sent, mut sent_at): (Option<[[u8; 3]; LEDS]>, _) = (None, Instant::now());
    let (mut shaped, mut looked): (Vec<u8>, Option<Instant>) = (vec![], None);
    while !crate::govee::QUIT.load(std::sync::atomic::Ordering::Relaxed) {
        if looked.is_none_or(|t| t.elapsed() > Duration::from_millis(250)) {
            base = saved()?.unwrap_or(base);
            let chosen = lock(&app.store).data["settings"]["mouse"].clone();
            if let Some(d) = chosen["debounce"].as_u64().map(|d| (d / 2) as u8).filter(|d| *d != debounce) {
                cmd.send_feature_report(&[5, 0x1A, d, 0, 0, 0])?; // the one setting the mouse keeps by itself
                debounce = d;
            }
            let now = with_settings(&base[..SETTINGS], &chosen);
            if now != shaped {
                (shaped, sent) = (now, None); // sent with the next color, at once
                lock(&app.state).mouse_set = told(&shaped, debounce);
            }
            looked = Some(Instant::now());
        }
        let (light, now) = {
            let st = lock(&app.state);
            (st.lights.iter().find(|l| l.id == LIGHT).cloned(), st.now.get(LIGHT).cloned().unwrap_or_default())
        };
        // a picture made for another number of lights is stretched over these
        let color = light.map(|l| app.wired(&l, &now)).filter(|c| !c.is_empty()).map(|c| std::array::from_fn(|i| c[i * c.len() / LEDS]));
        // the same color again every two seconds: that is also how a pulled plug is noticed
        let wait = if color == sent { Duration::from_secs(2) } else { GAP };
        if let Some(c) = color.filter(|_| sent.is_none() || sent_at.elapsed() >= wait) {
            cfg.send_feature_report(&with_colors(&shaped, &c))?;
            (sent, sent_at) = (color, Instant::now());
        }
        std::thread::sleep(Duration::from_millis(4));
    }
    // its own look again, with the owner's settings (not saved either: the firmware never saves)
    let mut own = [0u8; 520];
    own[..SETTINGS].copy_from_slice(&shaped);
    own[3] = 0x7B;
    cfg.send_feature_report(&own)?;
    Ok(())
}

pub fn run(app: Arc<App>) {
    std::thread::spawn(move || {
        let Ok(mut api) = HidApi::new() else { return };
        while !crate::govee::QUIT.load(std::sync::atomic::Ordering::Relaxed) {
            let _ = api.refresh_devices();
            if let Some((cmd, cfg)) = open(&api) {
                if drive(&app, &cmd, &cfg).is_err() {
                    log::note("mouse", "It stopped answering.");
                }
                let mut st = lock(&app.state);
                (st.mouse, st.mouse_set) = (false, Value::Null);
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_color_changes_only_the_light_bytes() {
        let base: Vec<u8> = (0..SETTINGS as u8).collect();
        let s = with_colors(&base, &std::array::from_fn(|i| [i as u8 * 3 + 1, i as u8 * 3 + 2, i as u8 * 3 + 3]));
        assert_eq!((s.len(), s[0x35], s[0x55], &s[0x56..0x5C]), (520, 6, 0x45, &[1, 3, 2, 4, 6, 5][..]));
        let same = |i: &usize| *i != 3 && *i != 0x35 && !(0x55..0x68).contains(i);
        assert!((0..SETTINGS).filter(same).all(|i| s[i] == base[i]) && s[SETTINGS..].iter().all(|b| *b == 0));
    }

    #[test]
    fn the_owners_settings_lie_over_the_mouses_own() {
        let mut base = vec![0u8; SETTINGS];
        (base[9], base[0x0A], base[0x0B], base[0x0C], base[0x81]) = (SENSOR, 0x04, 0x44, 0xF0, 1);
        base[0x0D..0x13].copy_from_slice(&[3, 9, 0x0F, 0x1F, 0x31, 0x63]);
        assert_eq!(told(&base, 4), json!({"dpi": [400, 1000, 1600, 3200], "active": 4, "rate": 1000, "lod": 2, "debounce": 8}));
        assert_eq!(with_settings(&base, &Value::Null), base);
        let s = with_settings(&base, &json!({"dpi": [800, 12000], "rate": 500, "lod": 3}));
        // the step in use was the fourth: now the last there is
        assert_eq!(told(&s, 4), json!({"dpi": [800, 12000], "active": 2, "rate": 500, "lod": 3, "debounce": 8}));
        assert_eq!((s[0x0C], s[0x0D], s[0x0E]), (0xFC, 7, 119));
        // another sensor: its DPI numbers are left alone
        base[9] = 2;
        assert_eq!(with_settings(&base, &json!({"dpi": [800]}))[0x0B..0x13], base[0x0B..0x13]);
        assert!(fits(&json!({"dpi": [400, 800], "rate": 125, "lod": 2, "debounce": 16})));
        for bad in [json!({"dpi": []}), json!({"dpi": [450]}), json!({"dpi": vec![100; 7]}), json!({"rate": 300}), json!({"lod": 1}), json!({"debounce": 5}), json!({"x": 1}), json!(3)] {
            assert!(!fits(&bad), "{bad}");
        }
    }
}
