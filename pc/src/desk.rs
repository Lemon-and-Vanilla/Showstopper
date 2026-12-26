//! The drawn desk: a PC case, a monitor and a keyboard seen flat, with the lights where they are on them. It is an
//! ordinary layout of drawn shapes like the house's, so the shared screens (Shows, Lights, Sets) show it by themselves.
//! The layout on the owner's photo is kept aside, and either can be picked.
use crate::lights::{self, PcLight, Shape};
use crate::store::Store;
use serde_json::{json, Map, Value};
use std::f64::consts::PI;

const BODY: &str = "#1a2027";
const DEEP: &str = "#0d1115";
const LINE: &str = "#4a5561";
const FAINT: &str = "#2a323a";

fn shape(id: &str, points: Vec<[f64; 2]>, fill: &str, stroke: &str) -> Value {
    json!({"id": format!("desk-{id}"), "type": "poly", "points": points, "closed": true, "fill": fill, "stroke": stroke, "width": 3})
}

fn tenth(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// A box from corner to corner with its corners rounded by `r`
fn rounded(id: &str, [x0, y0, x1, y1]: [f64; 4], r: f64, fill: &str, stroke: &str) -> Value {
    let turn = |cx: f64, cy: f64, from: f64| (0..=4).map(move |k| {
        let (sin, cos) = ((from + k as f64 / 8.0) * PI).sin_cos();
        [tenth(cx + r * cos), tenth(cy + r * sin)]
    });
    let points = turn(x0 + r, y0 + r, 1.0).chain(turn(x1 - r, y0 + r, 1.5)).chain(turn(x1 - r, y1 - r, 0.0)).chain(turn(x0 + r, y1 - r, 0.5)).collect();
    shape(id, points, fill, stroke)
}

fn circle(id: &str, x: f64, y: f64, r: f64, fill: &str, stroke: &str) -> Value {
    let points = (0..32).map(|k| (k as f64 / 16.0 * PI).sin_cos()).map(|(sin, cos)| [tenth(x + r * cos), tenth(y + r * sin)]).collect();
    shape(id, points, fill, stroke)
}

/// The desk, from back to front, in a picture 1600 by 900
pub fn shapes() -> Vec<Value> {
    let mut out = vec![
        rounded("case", [90.0, 110.0, 400.0, 840.0], 18.0, BODY, LINE),
        rounded("glass", [108.0, 128.0, 382.0, 822.0], 10.0, DEEP, FAINT),
        rounded("board", [126.0, 150.0, 364.0, 560.0], 6.0, "#12181d", FAINT),
        circle("fan", 245.0, 300.0, 108.0, "#151b21", LINE),
        circle("hub", 245.0, 300.0, 26.0, BODY, FAINT),
        rounded("card", [120.0, 446.0, 372.0, 498.0], 6.0, BODY, LINE),
        rounded("power", [108.0, 730.0, 382.0, 822.0], 6.0, BODY, FAINT),
        rounded("neck", [905.0, 560.0, 975.0, 640.0], 4.0, BODY, LINE),
        rounded("foot", [820.0, 628.0, 1060.0, 646.0], 8.0, BODY, LINE),
        rounded("monitor", [528.0, 98.0, 1352.0, 572.0], 12.0, BODY, LINE),
        rounded("screen", [540.0, 110.0, 1340.0, 560.0], 4.0, DEEP, FAINT),
        rounded("keyboard", [580.0, 662.0, 1301.0, 892.0], 14.0, BODY, LINE),
        rounded("mouse", [1392.0, 706.0, 1468.0, 836.0], 36.0, BODY, LINE),
        rounded("wheel", [1425.0, 726.0, 1435.0, 756.0], 4.0, DEEP, FAINT),
    ];
    for k in 0..7 {
        // the fan's blades
        let at = |r: f64, turn: f64| { let (sin, cos) = ((k as f64 / 3.5 + turn) * PI).sin_cos(); [tenth(245.0 + r * cos), tenth(300.0 + r * sin)] };
        out.insert(5 + k, shape(&format!("blade{k}"), vec![at(26.0, 0.0), at(52.0, 0.05), at(66.0, 0.16), at(60.0, 0.24), at(26.0, 0.14)], BODY, FAINT));
    }
    out
}

/// The mouse's lights on the drawn mouse: its wheel first, then down both sides to its back
const MOUSE: [[f64; 2]; 2] = [[1430.0, 722.0], [1430.0, 826.0]];

/// Where lights of each kind go on the desk: the first place nothing is at yet
fn spot(l: &PcLight, there: &[Value]) -> Option<Vec<[f64; 2]>> {
    if l.id == crate::mouse::LIGHT {
        return Some(MOUSE.to_vec());
    }
    let ring = |x: f64, y: f64, r: f64| vec![[x - r, y - r], [x + r, y + r]];
    let line = |y: f64| vec![[500.0, y], [1380.0, y]];
    let places = match l.shape() {
        Shape::Grid(..) => vec![vec![[611.0, 693.0], [1271.0, 693.0], [611.0, 861.0], [1271.0, 861.0]]],
        Shape::Loop => vec![vec![[500.0, 70.0], [1380.0, 70.0], [500.0, 600.0], [1380.0, 600.0]]],
        Shape::Ring => vec![ring(245.0, 300.0, 84.0), ring(245.0, 614.0, 74.0), ring(1500.0, 180.0, 64.0), ring(1500.0, 360.0, 64.0), ring(1500.0, 540.0, 64.0)],
        Shape::Strip => vec![line(30.0), line(652.0), line(10.0)],
    };
    places.into_iter().find(|p| !there.iter().any(|f| (0..2).all(|i| f["handles"][0][i].as_f64().is_some_and(|v| (v - p[0][i]).abs() < 1.0))))
}

/// Whether the drawing is shown, not the photo
pub fn drawn(store: &Store) -> bool {
    store.data["desk"] == "drawn"
}

/// The layout fixture of a light that has just turned up
pub fn fixture(store: &Store, l: &PcLight, slot: usize) -> Value {
    let mut f = lights::fixture(l, slot);
    if drawn(store) {
        let none = vec![];
        if let Some(at) = spot(l, store.data["layout"]["fixtures"].as_array().unwrap_or(&none)) {
            lights::put(l, &mut f, &at);
        }
        // called what it was called on the photo
        let named = store.data["photo_layout"]["fixtures"].as_array().into_iter().flatten().find(|p| p["deviceId"] == l.id.as_str());
        if let Some(name) = named.and_then(|p| p["name"].as_str()) {
            f["name"] = json!(name);
        }
    }
    f
}

/// Make a light's place in a layout fit the number of bulbs it has now. It stays where it was put.
pub fn refit(l: &PcLight, layout: &mut Value) {
    for f in layout["fixtures"].as_array_mut().into_iter().flatten().filter(|f| f["deviceId"] == l.id.as_str()) {
        if l.id == crate::mouse::LIGHT && f["handles"] == json!([[1410.0, 771.0], [1450.0, 771.0]]) {
            lights::put(l, f, &MOUSE); // where it was drawn before its lights were known to run front to back
        }
        let had = f["count"].as_u64().unwrap_or(0) as usize; // read with the bulbs it had
        if had == lights::bulbs(l) {
            continue; // the owner may have bent it by hand on the Sets screen
        }
        let place = lights::handles(&PcLight { leds: had, ..l.clone() }, f);
        if !lights::put(l, f, &place) {
            f["count"] = json!(lights::bulbs(l)); // too bent to read: only its number of bulbs changes
            f.as_object_mut().map(|m| m.shift_remove("segCounts"));
        }
    }
}

/// Show the drawing or the photo; the other one is kept as it was
pub fn show(store: &mut Store, draw: bool, all: &[PcLight]) {
    if draw == drawn(store) {
        return;
    }
    let (from, to) = if draw { ("photo_layout", "drawn_layout") } else { ("drawn_layout", "photo_layout") };
    let before = std::mem::take(&mut store.data["layout"]);
    let on_it: Vec<String> = before["fixtures"].as_array().into_iter().flatten().filter_map(|f| Some(f["deviceId"].as_str()?.to_string())).collect();
    let mut next = store.data[to].take();
    if !next.is_object() {
        next = json!({"shapes": if draw { shapes() } else { vec![] }, "fixtures": [], "background": null, "bgOpacity": 60});
    }
    next["controllers"] = before["controllers"].clone();
    store.data[from] = before;
    // lights that were shown but aren't on this one get a place on it; one the owner took off stays off
    let has: Vec<String> = next["fixtures"].as_array().into_iter().flatten().filter_map(|f| Some(f["deviceId"].as_str()?.to_string())).collect();
    let was: Map<String, Value> = store.data["placed"].as_object().cloned().unwrap_or_default();
    let mut placed = store.data[format!("{to}_placed")].as_object().cloned()
        .unwrap_or_else(|| was.clone().into_iter().filter(|(id, _)| !on_it.contains(id)).collect());
    has.into_iter().for_each(|id| { placed.insert(id, json!(true)); });
    store.data[format!("{from}_placed")] = Value::Object(was);
    store.data["placed"] = Value::Object(placed);
    all.iter().for_each(|l| refit(l, &mut next));
    store.data["layout"] = next;
    store.data["desk"] = json!(if draw { "drawn" } else { "photo" });
    crate::web::place_new(store, all);
}

/// The first start with a drawn desk: it becomes what is shown
pub fn begin(store: &mut Store) {
    if store.data["desk"].is_null() {
        show(store, true, &[]);
        let _ = store.save();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use showstopper_engine::geom::fixture_bulbs;

    #[test]
    fn the_photo_comes_back_as_it_was_and_every_light_is_on_the_desk() {
        let kb = PcLight { id: "pc-keyboard".into(), name: "k".into(), device: 0, zone: 0, grid: Some((6, 22)), leds: 112, header: false };
        let fan = PcLight { id: "fan".into(), name: "CPU fan".into(), grid: None, leds: 8, header: true, ..kb.clone() };
        let fan2 = PcLight { id: "fan2".into(), leds: 30, ..fan.clone() };
        let back = PcLight { id: "back".into(), grid: None, leds: 20, device: lights::OFF_BOARD, ..kb.clone() };
        let gone = PcLight { id: "gone".into(), ..fan.clone() };
        let all = [kb, fan.clone(), fan2, back];
        let dir = std::env::temp_dir().join(format!("showstopper-desk-{}", crate::store::new_id()));
        let mut store = Store::open(dir.clone()).unwrap();
        store.data["layout"]["background"] = json!("/media/photo-1.jpg");
        store.data["layout"]["controllers"] = json!({});
        crate::web::place_new(&mut store, &all);
        crate::web::place_new(&mut store, std::slice::from_ref(&gone));
        store.data["layout"]["fixtures"].as_array_mut().unwrap().retain(|f| f["id"] != "gone"); // taken off by hand
        store.data["layout"]["fixtures"][1]["name"] = json!("My fan");
        let photo = store.data["layout"].clone();

        begin(&mut store);
        crate::web::place_new(&mut store, &all);
        crate::web::place_new(&mut store, std::slice::from_ref(&gone));
        let desk = store.data["layout"].clone();
        assert!(desk["background"].is_null() && desk["shapes"].as_array().unwrap().len() > 10);
        let on_it = desk["fixtures"].as_array().unwrap();
        assert_eq!(on_it.iter().map(|f| f["id"].as_str().unwrap()).collect::<Vec<_>>(), ["pc-keyboard", "fan", "fan2", "back"]);
        assert_eq!(on_it[1]["name"], "My fan");
        for (f, l) in on_it.iter().zip(&all) {
            let (at, _) = fixture_bulbs(f).unwrap();
            assert_eq!(at.len(), lights::bulbs(l));
            assert!(at.iter().all(|p| (0.0..=1600.0).contains(&p.0) && (0.0..=900.0).contains(&p.1)), "{} is off the picture", l.id);
        }
        assert_ne!(on_it[1]["handles"], on_it[2]["handles"]);

        // the fan's count changes while the drawing is shown; the photo's fan follows, in its own place
        let fewer = [PcLight { leds: 6, ..fan }];
        show(&mut store, false, &all);
        assert_eq!(store.data["layout"], photo);
        show(&mut store, true, &all);
        assert_eq!(store.data["layout"], desk);
        show(&mut store, false, &fewer);
        assert_eq!((&store.data["layout"]["fixtures"][1]["count"], &store.data["layout"]["fixtures"][1]["handles"]), (&json!(6), &photo["fixtures"][1]["handles"]));

        // a light taken off the drawing stays off it, and one that isn't found meanwhile is on the photo only once
        show(&mut store, true, &[]);
        store.data["layout"]["fixtures"].as_array_mut().unwrap().retain(|f| f["id"] != "fan2");
        let on_it = |s: &Store| s.data["layout"]["fixtures"].as_array().unwrap().iter().map(|f| f["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        show(&mut store, false, &[]);
        crate::web::place_new(&mut store, &all);
        assert_eq!(on_it(&store), ["pc-keyboard", "fan", "fan2", "back"]);
        show(&mut store, true, &all);
        assert_eq!(on_it(&store), ["pc-keyboard", "fan", "back"]);

        // one bent by hand is left alone
        store.data["layout"]["fixtures"][1]["points"] = json!([[0, 0], [90, 10], [50, 70]]);
        let bent = store.data["layout"]["fixtures"][1].clone();
        let mut layout = store.data["layout"].clone();
        refit(&all[1], &mut layout);
        assert_eq!(layout["fixtures"][1], bent);
        std::fs::remove_dir_all(dir).ok();
    }
}
