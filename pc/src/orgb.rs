//! The OpenRGB SDK link (127.0.0.1:6742), protocol 3. Color packets only.
//!
//! The one rule that matters: nothing may write to a device's own memory. So a device is painted only while it is in a
//! mode called "Direct" that OpenRGB does not mark as saved automatically (`direct_mode`), and there is no function
//! here that sends a save, profile or mode-setting packet. The only mode change is SetCustomMode, sent solely to
//! devices that have such a Direct mode.
//!
//! The one exception is `save_mouse_color`: a mouse with no such mode, when the owner presses the button for it.
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

/// Where OpenRGB answers
pub const PORT: u16 = 6742;
const AUTOMATIC_SAVE: u32 = 1 << 9;
const REQUEST_COUNT: u32 = 0;
const REQUEST_DATA: u32 = 1;
const REQUEST_VERSION: u32 = 40;
const SET_CLIENT_NAME: u32 = 50;
const LIST_UPDATED: u32 = 100;
const RESIZE_ZONE: u32 = 1000;
const UPDATE_LEDS: u32 = 1050;
const SET_CUSTOM_MODE: u32 = 1100;

pub const TYPE_BOARD: i32 = 0;
pub const TYPE_GPU: i32 = 2;
pub const TYPE_KEYBOARD: i32 = 5;
const TYPE_MOUSE: i32 = 6;

#[derive(Debug, Clone, Default)]
pub struct Zone {
    pub name: String,
    pub count: usize,
    pub min: usize,
    pub max: usize,
    /// (rows, columns, cell -> LED index within the zone, u32::MAX where there is no key)
    pub matrix: Option<(usize, usize, Vec<u32>)>,
    /// the id of the light on it, for a plug whose length we choose (`lights::keep_plugs`)
    pub plug: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Device {
    pub index: u32,
    pub kind: i32,
    pub name: String,
    /// (name, flags)
    pub modes: Vec<(String, u32)>,
    pub active: usize,
    pub zones: Vec<Zone>,
    /// each LED's name, like "Key: A"
    pub leds: Vec<String>,
    pub colors: Vec<[u8; 3]>,
}

impl Device {
    /// A "Direct" mode that doesn't save exists
    pub fn direct_mode(&self) -> Option<usize> {
        self.modes.iter().position(|(n, f)| n == "Direct" && f & AUTOMATIC_SAVE == 0)
    }
    /// A mouse whose only way to take a color is to remember it
    pub fn saving_mouse(&self) -> bool {
        self.kind == TYPE_MOUSE && self.direct_mode().is_none() && !self.colors.is_empty() && self.modes.get(self.active).is_some_and(|m| m.0 == "Custom")
    }
    pub fn paintable(&self) -> bool {
        self.direct_mode() == Some(self.active)
    }
}

pub struct Client {
    s: TcpStream,
    /// it said so since the last look; whoever has taken note may clear it
    pub changed: bool,
}

fn bad(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what.to_string())
}

struct Cursor<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> io::Result<&'a [u8]> {
        let v = self.b.get(self.at..self.at + n).ok_or_else(|| bad("short device data"))?;
        self.at += n;
        Ok(v)
    }
    fn u16(&mut self) -> io::Result<usize> {
        let v = self.take(2)?;
        Ok(u16::from_le_bytes([v[0], v[1]]) as usize)
    }
    fn u32(&mut self) -> io::Result<u32> {
        let v = self.take(4)?;
        Ok(u32::from_le_bytes([v[0], v[1], v[2], v[3]]))
    }
    fn text(&mut self) -> io::Result<String> {
        let n = self.u16()?;
        let v = self.take(n)?;
        Ok(String::from_utf8_lossy(v).trim_end_matches('\0').to_string())
    }
}

pub fn parse_device(index: u32, data: &[u8]) -> io::Result<Device> {
    let mut c = Cursor { b: data, at: 0 };
    c.u32()?; // size
    let mut d = Device { index, kind: c.u32()? as i32, name: c.text()?.trim_matches('"').to_string(), ..Default::default() }; // QMK keyboards come in quotes
    for _ in 0..5 {
        c.text()?; // vendor, description, version, serial, location (never kept)
    }
    let modes = c.u16()?;
    d.active = c.u32()? as usize;
    for _ in 0..modes {
        let name = c.text()?;
        c.u32()?; // value
        let flags = c.u32()?;
        c.take(4 * 10)?;
        let colors = c.u16()?;
        c.take(4 * colors)?;
        d.modes.push((name, flags));
    }
    for _ in 0..c.u16()? {
        let mut z = Zone { name: c.text()?, ..Default::default() };
        c.u32()?; // type
        z.min = c.u32()? as usize;
        z.max = c.u32()? as usize;
        z.count = c.u32()? as usize;
        let len = c.u16()?;
        if len > 0 {
            let (h, w) = (c.u32()? as usize, c.u32()? as usize);
            if h.checked_mul(w).map(|n| n * 4 + 8) != Some(len) {
                return Err(bad("bad key grid"));
            }
            let cells = (0..h * w).map(|_| c.u32()).collect::<io::Result<_>>()?;
            z.matrix = Some((h, w, cells));
        }
        d.zones.push(z);
    }
    for _ in 0..c.u16()? {
        d.leds.push(c.text()?);
        c.u32()?;
    }
    // QMK's Fn key has its layer's number for a name: the second "4"
    let fours: Vec<usize> = (0..d.leds.len()).filter(|i| d.kind == TYPE_KEYBOARD && d.leds[*i] == "Key: 4").collect();
    if let [_, second] = fours[..] {
        d.leds[second] = "Key: Right Fn".into();
    }
    // the lights around a keyboard's edge come as a mostly empty grid too, but are no keys: a plain row of lights
    let mut start = 0;
    for z in d.zones.iter_mut().filter(|_| d.kind == TYPE_KEYBOARD) {
        if d.leds.iter().skip(start).take(z.count).all(|l| l.starts_with("Underglow")) {
            z.matrix = None;
        }
        start += z.count;
    }
    join_edges(&mut d);
    for _ in 0..c.u16()? {
        let v = c.take(4)?;
        d.colors.push([v[0], v[1], v[2]]);
    }
    Ok(d)
}

/// The GMMK 3's twenty edge lights become part of its keys' grid, as the columns at both ends: ten down the left side, then
/// ten down the right. Its keys lie in six of the ten rows.
pub fn join_edges(d: &mut Device) {
    const ROWS: [usize; 6] = [0, 2, 4, 6, 7, 9]; // which of the ten lights each row of keys is beside
    let [keys, edge] = &d.zones[..] else { return };
    let Some((_, wide, cells)) = &keys.matrix else { return };
    if edge.name != "Underglow" || edge.count != 20 || d.leds.len() != keys.count + 20 {
        return;
    }
    let mut rows: Vec<Vec<u32>> = vec![];
    for row in cells.chunks(*wide) {
        let real: Vec<usize> = (0..row.len()).filter(|i| row[*i] != u32::MAX).collect();
        match (&real[..], rows.last_mut()) {
            // the number pad's tall keys have a row of their own: they go where the row above them has room
            ([one], Some(above)) if above[*one] == u32::MAX => above[*one] = row[*one],
            _ => rows.push(row.to_vec()),
        }
    }
    if rows.len() != ROWS.len() {
        return; // another layout: the edge stays a light of its own
    }
    let (across, count) = (wide + 2, keys.count);
    let mut all = vec![u32::MAX; 10 * across];
    for (row, at) in rows.iter().zip(ROWS) {
        all[at * across + 1..][..*wide].copy_from_slice(row);
    }
    for i in 0..10 {
        all[i * across] = (count + i) as u32;
        all[(i + 1) * across - 1] = (count + 10 + i) as u32;
        d.leds[count + i] = format!("Key: Left edge {}", i + 1);
        d.leds[count + 10 + i] = format!("Key: Right edge {}", i + 1);
    }
    let total = count + 20;
    d.zones.truncate(1);
    d.zones[0] = Zone { count: total, min: total, max: total, matrix: Some((10, across, all)), ..d.zones[0].clone() };
}

impl Client {
    pub fn connect(port: u16) -> io::Result<Client> {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let s = TcpStream::connect_timeout(&addr, Duration::from_millis(200))?;
        s.set_read_timeout(Some(Duration::from_secs(10)))?;
        s.set_write_timeout(Some(Duration::from_secs(5)))?;
        s.set_nodelay(true)?;
        let mut c = Client { s, changed: false };
        let v = c.ask(REQUEST_VERSION, 0, &3u32.to_le_bytes())?;
        if v.len() < 4 || u32::from_le_bytes([v[0], v[1], v[2], v[3]]) < 3 {
            return Err(bad("OpenRGB is too old"));
        }
        c.send(SET_CLIENT_NAME, 0, b"Showstopper\0")?;
        Ok(c)
    }

    fn send(&mut self, packet: u32, dev: u32, data: &[u8]) -> io::Result<()> {
        let mut m = Vec::with_capacity(16 + data.len());
        m.extend(b"ORGB");
        for n in [dev, packet, data.len() as u32] {
            m.extend(n.to_le_bytes());
        }
        m.extend(data);
        self.s.write_all(&m)
    }

    /// (packet id, body) of the next message
    fn receive(&mut self) -> io::Result<(u32, Vec<u8>)> {
        let mut head = [0u8; 16];
        self.s.read_exact(&mut head)?;
        if &head[..4] != b"ORGB" {
            return Err(bad("not an OpenRGB server"));
        }
        let word = |i: usize| u32::from_le_bytes([head[i], head[i + 1], head[i + 2], head[i + 3]]);
        let (packet, len) = (word(8), word(12) as usize);
        if len > 4 << 20 {
            return Err(bad("oversized answer"));
        }
        let mut body = vec![0; len];
        self.s.read_exact(&mut body)?;
        if packet == LIST_UPDATED {
            self.changed = true;
        }
        Ok((packet, body))
    }

    fn ask(&mut self, packet: u32, dev: u32, data: &[u8]) -> io::Result<Vec<u8>> {
        self.send(packet, dev, data)?;
        loop {
            let (p, body) = self.receive()?;
            if p == packet {
                return Ok(body);
            }
        }
    }

    pub fn devices(&mut self) -> io::Result<Vec<Device>> {
        self.changed = false;
        let v = self.ask(REQUEST_COUNT, 0, &[])?;
        let n = u32::from_le_bytes(v.get(..4).ok_or_else(|| bad("no count"))?.try_into().unwrap());
        let (mut all, mut odd) = (vec![], String::new());
        for i in 0..n.min(64) {
            match parse_device(i, &self.ask(REQUEST_DATA, i, &3u32.to_le_bytes())?) {
                Ok(d) => all.push(d),
                Err(e) => odd += &format!(" Number {i} in OpenRGB's list can't be used: {e}."), // the others can
            }
        }
        crate::log::note("devices", &format!("{} found.{odd}", all.len()));
        Ok(all)
    }

    /// Whether OpenRGB has said its device list changed since `devices` (also notices a closed connection)
    pub fn list_changed(&mut self) -> io::Result<bool> {
        loop {
            self.s.set_nonblocking(true)?;
            let waiting = self.s.peek(&mut [0u8; 1]);
            self.s.set_nonblocking(false)?;
            match waiting {
                Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "OpenRGB closed")),
                Ok(_) => {
                    self.receive()?;
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(self.changed),
                Err(e) => return Err(e),
            }
        }
    }

    /// Whether this device still has its number, asked just now: before an order that isn't a picture
    pub fn still(&mut self, d: &Device) -> io::Result<bool> {
        let now = self.ask(REQUEST_DATA, d.index, &3u32.to_le_bytes())?;
        Ok(!self.list_changed()? && parse_device(d.index, &now).is_ok_and(|n| n.name == d.name && n.kind == d.kind))
    }

    /// How many LEDs a header drives. In OpenRGB's MSI driver this only sets a count in memory and reads the board's
    /// mode (read from source, not traced to the bytes on the wire).
    pub fn resize(&mut self, d: &Device, zone: usize, leds: usize) -> io::Result<()> {
        let mut data = (zone as i32).to_le_bytes().to_vec();
        data.extend((leds as i32).to_le_bytes());
        self.send(RESIZE_ZONE, d.index, &data)
    }

    /// Put a device that has a non-saving Direct mode into it
    pub fn go_direct(&mut self, d: &Device) -> io::Result<()> {
        if d.direct_mode().is_some() && !d.paintable() {
            self.send(SET_CUSTOM_MODE, d.index, &[])?;
        }
        Ok(())
    }

    /// Live colors for the whole device; refuses one that isn't safely in Direct mode
    pub fn paint(&mut self, d: &Device, colors: &[[u8; 3]]) -> io::Result<()> {
        if !d.paintable() {
            return Ok(());
        }
        self.update_leds(d, colors)
    }

    /// One color, written into the mouse's own memory (which wears a little each time): only ever for a press of the button
    pub fn save_mouse_color(&mut self, d: &Device, color: [u8; 3]) -> io::Result<()> {
        if !d.saving_mouse() {
            return Ok(());
        }
        self.update_leds(d, &vec![color; d.colors.len()])
    }

    fn update_leds(&mut self, d: &Device, colors: &[[u8; 3]]) -> io::Result<()> {
        let mut data = ((6 + colors.len() * 4) as u32).to_le_bytes().to_vec();
        data.extend((colors.len() as u16).to_le_bytes());
        for c in colors {
            data.extend([c[0], c[1], c[2], 0]);
        }
        self.send(UPDATE_LEDS, d.index, &data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_non_saving_direct_mode_is_painted() {
        let dev = |modes: &[(&str, u32)], active| Device { modes: modes.iter().map(|(n, f)| (n.to_string(), *f)).collect(), active, ..Default::default() };
        assert!(dev(&[("Direct", 0), ("Static", 1 << 8)], 0).paintable());
        assert!(dev(&[("Direct", 1 << 8)], 0).paintable()); // saves only when asked to
        assert!(!dev(&[("Direct", 0), ("Static", 0)], 1).paintable());
        assert!(!dev(&[("Direct", AUTOMATIC_SAVE)], 0).paintable());
        // the Model O: every mode saves, so it is never touched
        let mouse = dev(&[("Custom", AUTOMATIC_SAVE), ("Off", AUTOMATIC_SAVE)], 0);
        assert!(mouse.direct_mode().is_none() && !mouse.paintable() && !mouse.saving_mouse());
        let mouse = Device { kind: TYPE_MOUSE, colors: vec![[0; 3]], ..mouse };
        assert!(mouse.saving_mouse() && !mouse.paintable());
        assert!(!Device { active: 1, ..mouse }.saving_mouse());
    }

    /// The GMMK 3 with QMK, as OpenRGB 1.1 lists it (fewer lights)
    #[test]
    fn a_qmk_keyboards_edge_lights_are_no_second_keyboard() {
        let text = |s: &str| [&(s.len() as u16 + 1).to_le_bytes()[..], s.as_bytes(), &[0]].concat();
        let words = |w: &[u32]| w.iter().flat_map(|n| n.to_le_bytes()).collect::<Vec<u8>>();
        let mut b = words(&[0, TYPE_KEYBOARD as u32]);
        b.extend(text("\"GMMK3 100% ANSI\""));
        (0..5).for_each(|_| b.extend(text("")));
        b.extend([1, 0, 0, 0, 0, 0]); // one mode, the active one
        b.extend(text("Direct"));
        b.extend(words(&[0; 12]));
        b.extend([0, 0, 2, 0]); // no colors of its own; two zones
        for (name, count, cells) in [("Keyboard", 2, [0, 1, u32::MAX, u32::MAX]), ("Underglow", 2, [0, u32::MAX, u32::MAX, 1])] {
            b.extend(text(name));
            b.extend(words(&[2, count, count, count]));
            b.extend(24u16.to_le_bytes());
            b.extend(words(&[2, 2]));
            b.extend(words(&cells));
        }
        b.extend([4, 0]);
        for led in ["Key: 4", "Key: 4", "Underglow: 104", "Underglow: 105"] {
            b.extend(text(led));
            b.extend([0; 4]);
        }
        b.extend([0, 0]);
        let d = parse_device(0, &b).unwrap();
        assert_eq!(d.leds[..2], ["Key: 4", "Key: Right Fn"]);
        let l = crate::lights::lights(&[d], &Default::default());
        let seen: Vec<_> = l.iter().map(|l| (l.id.as_str(), l.name.as_str(), l.grid, l.leds)).collect();
        assert_eq!(seen, [("pc-keyboard", "GMMK3 100% ANSI", Some((2, 2)), 2), ("pc-gmmk3-100-ansi", "GMMK3 100% ANSI Underglow", None, 2)]);
    }

    #[test]
    fn the_gmmk_3s_edge_lights_are_its_first_and_last_column() {
        const NO: u32 = u32::MAX;
        // seven rows of three; the third has only a tall key, that belongs beside the second
        let cells = vec![0, 1, 2, 3, 4, NO, NO, NO, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
        let zone = |name: &str, count, matrix| Zone { name: name.into(), count, min: count, max: count, matrix, plug: None };
        let mut d = Device { kind: TYPE_KEYBOARD, modes: vec![("Direct".into(), 0)], zones: vec![zone("Keyboard", 18, Some((7, 3, cells))), zone("Underglow", 20, None)],
            leds: (0..38).map(|i| format!("Key: {i}")).collect(), ..Default::default() };
        join_edges(&mut d);
        let l = &crate::lights::lights(std::slice::from_ref(&d), &Default::default())[..];
        assert_eq!((l.len(), l[0].grid, l[0].leds), (1, Some((10, 5)), 38));
        let names = crate::lights::key_names(&d, &l[0]).unwrap();
        let row = |r: usize| names[r * 5..][..5].iter().map(|n| n.as_deref().unwrap_or("")).collect::<Vec<_>>();
        assert_eq!(row(0), ["Left edge 1", "0", "1", "2", "Right edge 1"]);
        assert_eq!(row(1), ["Left edge 2", "", "", "", "Right edge 2"]);
        assert_eq!(row(2), ["Left edge 3", "3", "4", "5", "Right edge 3"]);
        assert_eq!(row(9), ["Left edge 10", "15", "16", "17", "Right edge 10"]);
        // each color lands on its own LED
        let px: Vec<[u8; 3]> = (0..50).map(|i| [i, 0, 0]).collect();
        let mut out = vec![[99; 3]; 38];
        crate::lights::place(&d, &l[0], &px, &mut out);
        assert_eq!([out[0][0], out[5][0], out[18][0], out[27][0], out[28][0], out[37][0]], [1, 13, 0, 45, 4, 49]);
    }

    #[test]
    fn a_cut_off_answer_is_an_error_not_a_crash() {
        assert!(parse_device(0, &[9, 0, 0, 0, 5]).is_err());
    }
}
