//! The engine draws what today's show.py draws, on this computer: the colors in golden.json were drawn by show.py
//! (tools/golden_fixture.py, made-up layouts and shows only). Here the engine draws the same frames and they're compared.
//!
//! On Linux the two use the same math library, so every color must match exactly. Elsewhere (Windows) sin, cos and
//! pow can differ in the last bit, which can move a color by 1 out of 255 now and then: that's allowed (nobody can see
//! it) and counted. Anything more, or a frame one side can't draw and the other can, fails.
use serde_json::Value;
use showstopper_engine::{fade_weight, render, render_looped, show_lights, Frame, Geometry, Music};
use std::collections::HashMap;

fn hex(px: &[[u8; 3]]) -> String {
    px.iter().flatten().map(|b| format!("{b:02x}")).collect()
}

fn draw(show: &Value, geom: &Geometry, times: &[f64], span: Option<(f64, f64)>, music: Option<&Music>) -> Vec<Result<Frame, String>> {
    let mut opening: Option<(f64, Frame)> = None;
    times.iter().map(|&t| {
        match fade_weight(show, t, span).map_err(|e| e.0)? {
            w if w <= 0.0 => render(show, geom, t, music, None).map_err(|e| e.0),
            _ => {
                let s0 = span.unwrap().0;
                if opening.as_ref().map(|o| o.0) != Some(s0) {
                    opening = Some((s0, render(show, geom, s0, music, None).map_err(|e| e.0)?));
                }
                render_looped(show, geom, t, music, span, opening.as_ref().map(|o| &o.1)).map_err(|e| e.0)
            }
        }
    }).collect()
}

#[test]
fn the_engine_draws_what_today_s_version_draws() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden.json")).expect("tests/golden.json");
    let all: Value = serde_json::from_str(&text).unwrap();
    let exact = cfg!(all(target_os = "linux", target_env = "gnu"));
    let (mut frames, mut off_by_one, mut bad) = (0usize, 0usize, Vec::<String>::new());
    for job in all["jobs"].as_array().unwrap() {
        let layout = &job["layout"];
        let groups: Vec<Value> = job["groups"].as_array().cloned().unwrap_or_default();
        let rooms: Option<HashMap<String, Value>> = job["rooms"].as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect());
        let shows = job["shows"].as_array().unwrap();
        for case in job["cases"].as_array().unwrap() {
            let show = &shows[case["show"].as_u64().unwrap() as usize];
            let times: Vec<f64> = case["times"].as_array().unwrap().iter().map(|t| t.as_f64().unwrap()).collect();
            let span = case["span"].as_array().map(|a| (a[0].as_f64().unwrap(), a[1].as_f64().unwrap()));
            let want = case["want"].as_array().unwrap();
            let geom = if case["geom"] == "player" {
                show_lights(show, layout, &groups, rooms.as_ref()).and_then(|ids| Geometry::new(layout, &groups, None, Some(&ids)))
            } else {
                Geometry::new(layout, &groups, None, None)
            };
            let music = case["music"].as_str().filter(|k| !job["music"][*k].is_null()).map(|k| Music::new(&job["music"][k]));
            let got: Vec<Result<Frame, String>> = match (geom, music.transpose()) {
                (Ok(g), Ok(m)) => draw(show, &g, &times, span, m.as_ref()),
                (Err(e), _) | (_, Err(e)) => times.iter().map(|_| Err(e.0.clone())).collect(),
            };
            let at = |t: f64| format!("{} show {} ({}) t={t}", job["name"], case["show"], show["name"].as_str().unwrap_or(""));
            for ((t, w), g) in times.iter().zip(want).zip(&got) {
                frames += 1;
                match (w.get("err").is_some(), g) {
                    (true, Err(_)) => {}
                    (true, Ok(_)) => bad.push(format!("{}: show.py can't draw it, the engine can", at(*t))),
                    (false, Err(e)) => bad.push(format!("{}: the engine can't draw it ({e}), show.py can", at(*t))),
                    (false, Ok(f)) => {
                        let wpx = w["px"].as_object().unwrap();
                        let mut white: Vec<&String> = f.white.iter().collect();
                        white.sort();
                        let wwhite: Vec<&str> = w["white"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
                        if white.iter().map(|s| s.as_str()).collect::<Vec<_>>() != wwhite || wpx.len() != f.px.len() {
                            bad.push(format!("{}: different lights or white lights", at(*t)));
                            continue;
                        }
                        let mut one = false;
                        for (id, hx) in wpx {
                            let (a, b) = (hex(f.px.get(id).map(|v| v.as_slice()).unwrap_or(&[])), hx.as_str().unwrap());
                            if a == b {
                                continue;
                            }
                            let close = a.len() == b.len() && (0..a.len()).step_by(2).all(|i| {
                                (u8::from_str_radix(&a[i..i + 2], 16).unwrap() as i16 - u8::from_str_radix(&b[i..i + 2], 16).unwrap() as i16).abs() <= 1
                            });
                            if close && !exact {
                                one = true;
                            } else {
                                bad.push(format!("{}: light {id} differs", at(*t)));
                            }
                        }
                        off_by_one += one as usize;
                    }
                }
            }
        }
    }
    println!("{frames} frames compared; {off_by_one} with a color 1/255 off (allowed off Linux); {} different", bad.len());
    assert!(frames > 5000, "golden.json looks cut short ({frames} frames)");
    assert!(bad.is_empty(), "{} frames differ from show.py, the first ones:\n{}", bad.len(), bad[..bad.len().min(10)].join("\n"));
}
