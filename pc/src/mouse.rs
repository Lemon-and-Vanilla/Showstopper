//! The old wired Glorious Model O, straight over USB (no OpenRGB). Its own firmware saves every color to the mouse's
//! memory, which wears out. So the rule that matters: nothing is sent unless the mouse says its firmware is `LIVE`,
//! the owner's changed copy that applies a color without saving it. A mouse with the original firmware is left alone.
use crate::lights::{PcLight, OFF_BOARD};
use crate::log;
use crate::player::{lock, App};
use hidapi::{HidApi, HidDevice};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const LIGHT: &str = "pc-mouse";
const ID: (u16, u16) = (0x258A, 0x0036);
/// the version text of the firmware that doesn't save
const LIVE: &[u8] = b"VL03";
/// settings come back as this many bytes; the report that carries them is 520 long
const SETTINGS: usize = 131;
const GAP: Duration = Duration::from_millis(33);

/// The settings as the mouse sends them, with one steady color at full brightness in place of its own effect
pub fn with_color(base: &[u8], c: [u8; 3]) -> Vec<u8> {
    let mut s = vec![0; 520];
    s[..base.len()].copy_from_slice(base);
    s[3] = 0x7B; // length of the settings
    s[0x35] = 2; // "single color"
    s[0x38] = s[0x38] & 0x0F | 0x40;
    (s[0x39], s[0x3A], s[0x3B]) = (c[0], c[2], c[1]); // kept as red, blue, green
    s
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
    let mut base = [4u8; 520];
    cmd.send_feature_report(&[5, 0x11, 0, 0, 0, 0])?;
    let n = cfg.get_feature_report(&mut base)?;
    if n < SETTINGS || base[1] != 0x11 {
        return Ok(()); // not the settings we know: nothing is written
    }
    {
        let mut st = lock(&app.state);
        st.mouse = true;
        if !st.lights.iter().any(|l| l.id == LIGHT) {
            st.lights.push(PcLight { id: LIGHT.into(), name: "Mouse".into(), device: OFF_BOARD, zone: 0, grid: None, leds: 1, header: false });
        }
    }
    log::note("mouse", "Connected.");
    let (mut sent, mut sent_at) = (None, Instant::now());
    while !crate::govee::QUIT.load(std::sync::atomic::Ordering::Relaxed) {
        let (light, now) = {
            let st = lock(&app.state);
            (st.lights.iter().find(|l| l.id == LIGHT).cloned(), st.now.get(LIGHT).cloned().unwrap_or_default())
        };
        let color = light.and_then(|l| app.wired(&l, &now).first().copied());
        // the same color again every two seconds: that is also how a pulled plug is noticed
        let wait = if color == sent { Duration::from_secs(2) } else { GAP };
        if let Some(c) = color.filter(|_| sent.is_none() || sent_at.elapsed() >= wait) {
            cfg.send_feature_report(&with_color(&base[..SETTINGS], c))?;
            (sent, sent_at) = (color, Instant::now());
        }
        std::thread::sleep(Duration::from_millis(4));
    }
    // its own look again (not saved either: the firmware never saves)
    let mut own = base;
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
                lock(&app.state).mouse = false;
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
        let s = with_color(&base, [1, 2, 3]);
        assert_eq!((s.len(), s[0x35], s[0x38], &s[0x39..0x3C]), (520, 2, 0x48, &[1, 3, 2][..]));
        let same = |i: &usize| ![3, 0x35, 0x38, 0x39, 0x3A, 0x3B].contains(i);
        assert!((0..SETTINGS).filter(same).all(|i| s[i] == base[i]) && s[SETTINGS..].iter().all(|b| *b == 0));
    }
}
