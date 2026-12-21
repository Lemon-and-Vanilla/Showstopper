//! For checking the engine against show.py: reads one job (JSON) on stdin and writes every frame to stdout.
//!
//!   engine-cli frames   < job.json > frames.bin    the frames of each case (see tools/engine_check.py for the layout)
//!   engine-cli geom     < job.json > geom.json     where every bulb is, as exact float bits
//!
//! job: {"layout", "groups", "rooms", "music": {key: analysis}, "shows": [...],
//!       "cases": [{"show": i, "geom": "full"|"player", "music": key|null, "times": [...], "span": [a, b]|null,
//!                  "raw": bool, "runs": 1..3}]}
use serde_json::{json, Map, Value};
use showstopper_engine::{fade_weight, render, render_looped, show_lights, Frame, Geometry, Music, Raw};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::time::Instant;

fn put_str(o: &mut Vec<u8>, s: &str) {
    o.extend((s.len() as u16).to_le_bytes());
    o.extend(s.as_bytes());
}

fn put_err(o: &mut Vec<u8>, m: &str) {
    o.push(1);
    o.extend((m.len() as u32).to_le_bytes());
    o.extend(m.as_bytes());
}

fn put_frame(o: &mut Vec<u8>, f: &Frame, raw: Option<&Raw>) {
    o.push(0);
    o.extend((f.ids.len() as u32).to_le_bytes());
    for id in &f.ids {
        put_str(o, id);
        let px = &f.px[id];
        o.extend((px.len() as u32).to_le_bytes());
        for p in px {
            o.extend(p);
        }
    }
    match raw {
        None => o.push(0),
        Some(r) => {
            o.push(1);
            o.extend((r.len() as u32).to_le_bytes());
            for (id, px, k) in r {
                put_str(o, id);
                o.extend(k.to_bits().to_le_bytes());
                o.extend((px.len() as u32).to_le_bytes());
                for c in px {
                    for v in c {
                        o.extend(v.to_bits().to_le_bytes());
                    }
                }
            }
        }
    }
    let mut w: Vec<&String> = f.white.iter().collect();
    w.sort();
    o.extend((w.len() as u32).to_le_bytes());
    for id in w {
        put_str(o, id);
    }
}

fn groups_of(job: &Value) -> Vec<Value> {
    job.get("groups").and_then(|g| g.as_array()).cloned().unwrap_or_default()
}

fn rooms_of(job: &Value) -> Option<HashMap<String, Value>> {
    job.get("rooms").and_then(|r| r.as_object()).map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
}

fn bits(x: f64) -> Value {
    json!(x.to_bits())
}

fn area_json(a: &showstopper_engine::geom::Area) -> Value {
    json!({
        "id": a.id, "n": a.n, "seed": a.seed as i64, "k": a.k as i64,
        "u": a.u.iter().map(|x| bits(*x)).collect::<Vec<_>>(),
        "local": a.local.iter().map(|p| json!([bits(p.0), bits(p.1)])).collect::<Vec<_>>(),
        "global": a.global.iter().map(|p| json!([bits(p.0), bits(p.1)])).collect::<Vec<_>>(),
        "ang": a.ang.iter().map(|x| x.map(bits)).collect::<Vec<_>>(),
        "wh": [bits(a.wh.0), bits(a.wh.1)], "gap": bits(a.gap), "dark": a.dark,
        "spans": a.spans.iter().map(|s| json!([s.0, s.1, s.2])).collect::<Vec<_>>(),
        "fid": a.fid, "idx": a.idx,
    })
}

fn geom_json(g: &Geometry) -> Value {
    let info: Map<String, Value> = g.info.iter().map(|(k, a)| (k.clone(), area_json(a))).collect();
    json!({
        "fixtures": g.fids, "info": info, "whole": g.whole.as_ref().map(area_json),
        "groups": g.groups.iter().map(area_json).collect::<Vec<_>>(),
        "parts": g.parts.iter().map(area_json).collect::<Vec<_>>(),
    })
}

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s).expect("stdin");
    let job: Value = serde_json::from_str(&s).expect("job JSON");
    let layout = job.get("layout").cloned().unwrap_or(Value::Null);
    let groups = groups_of(&job);
    let rooms = rooms_of(&job);
    let shows = job.get("shows").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());

    if mode == "previews" {
        serde_json::to_writer(&mut out, showstopper_engine::effect_previews()).unwrap();
        return;
    }
    if mode == "area" {
        // each case: {"show": i, "track": "..."}: where the track's bulbs are, on the show's own lights (as the editor asks)
        let mut res = vec![];
        for case in job.get("cases").and_then(|c| c.as_array()).cloned().unwrap_or_default() {
            let sh = &shows[case["show"].as_u64().unwrap() as usize];
            let track = case["track"].as_str().unwrap_or("");
            res.push(
                match show_lights(sh, &layout, &groups, rooms.as_ref())
                    .and_then(|ids| Geometry::new(&layout, &groups, None, Some(&ids)))
                    .and_then(|g| showstopper_engine::area_of(&g, track, &layout))
                {
                    Ok(v) => v,
                    Err(e) => json!({"error": e.0}),
                },
            );
        }
        serde_json::to_writer(&mut out, &res).unwrap();
        return;
    }
    if mode == "geom" {
        // the full layout, then each show's own (the lights it takes over), and those lights
        let mut res = vec![];
        res.push(match Geometry::new(&layout, &groups, None, None) {
            Ok(g) => geom_json(&g),
            Err(e) => json!({"error": e.0}),
        });
        for sh in &shows {
            res.push(match show_lights(sh, &layout, &groups, rooms.as_ref()) {
                Err(e) => json!({"error": e.0}),
                Ok(ids) => {
                    let mut l: Vec<&String> = ids.iter().collect();
                    l.sort();
                    match Geometry::new(&layout, &groups, None, Some(&ids)) {
                        Ok(g) => json!({"lights": l, "geom": geom_json(&g)}),
                        Err(e) => json!({"lights": l, "error": e.0}),
                    }
                }
            });
        }
        serde_json::to_writer(&mut out, &res).unwrap();
        return;
    }

    let musics: HashMap<String, Result<Music, String>> = job
        .get("music")
        .and_then(|m| m.as_object())
        .map(|o| o.iter().map(|(k, v)| (k.clone(), Music::new(v).map_err(|e| e.0))).collect())
        .unwrap_or_default();
    let empty = vec![];
    for case in job.get("cases").and_then(|c| c.as_array()).unwrap_or(&empty) {
        let show = &shows[case["show"].as_u64().unwrap() as usize];
        let times: Vec<f64> = case["times"].as_array().unwrap().iter().map(|t| t.as_f64().unwrap()).collect();
        let want_raw = case.get("raw").and_then(|r| r.as_bool()).unwrap_or(false);
        let runs = case.get("runs").and_then(|r| r.as_u64()).unwrap_or(1).max(1);
        let span = case.get("span").and_then(|s| s.as_array()).map(|a| (a[0].as_f64().unwrap(), a[1].as_f64().unwrap()));
        let mut o: Vec<u8> = vec![b'C'];
        o.extend((times.len() as u32).to_le_bytes());
        let geom = if case["geom"] == "player" {
            show_lights(show, &layout, &groups, rooms.as_ref()).and_then(|ids| Geometry::new(&layout, &groups, None, Some(&ids)))
        } else {
            Geometry::new(&layout, &groups, None, None)
        };
        let music = match case.get("music").and_then(|m| m.as_str()) {
            None => Ok(None),
            Some(k) => match musics.get(k) {
                Some(Ok(m)) => Ok(Some(m)),
                Some(Err(e)) => Err(e.clone()),
                None => Ok(None),
            },
        };
        let (geom, music) = match (geom, music) {
            (Ok(g), Ok(m)) => (g, m),
            (Err(e), _) => {
                put_err(&mut o, &e.0);
                out.write_all(&o).unwrap();
                continue;
            }
            (_, Err(e)) => {
                put_err(&mut o, &e);
                out.write_all(&o).unwrap();
                continue;
            }
        };
        o.push(0);
        let mut run_ms: Vec<f64> = vec![];
        let mut frame_ms: Vec<f64> = vec![];
        let mut body: Vec<u8> = vec![];
        for run in 0..runs {
            body.clear();
            let mut opening: Option<(f64, Frame)> = None;
            let t_run = Instant::now();
            for &t in &times {
                let t0 = Instant::now();
                let mut raw: Raw = vec![];
                // as the player draws it: the blend into the opening only in the seconds before a repeat
                let got = match fade_weight(show, t, span) {
                    Err(e) => Err(e),
                    Ok(w) if w <= 0.0 => render(show, &geom, t, music, if want_raw { Some(&mut raw) } else { None }),
                    Ok(_) => {
                        let s0 = span.unwrap().0;
                        if opening.as_ref().map(|o| o.0) != Some(s0) {
                            match render(show, &geom, s0, music, None) {
                                Ok(f) => opening = Some((s0, f)),
                                Err(e) => {
                                    put_err(&mut body, &e.0);
                                    frame_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
                                    continue;
                                }
                            }
                        }
                        render_looped(show, &geom, t, music, span, opening.as_ref().map(|o| &o.1))
                    }
                };
                frame_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
                match got {
                    Ok(f) => put_frame(&mut body, &f, if want_raw && !raw.is_empty() { Some(&raw) } else { None }),
                    Err(e) => put_err(&mut body, &e.0),
                }
            }
            run_ms.push(t_run.elapsed().as_secs_f64() * 1000.0 / times.len().max(1) as f64);
            let _ = run;
        }
        o.extend(&body);
        o.extend((run_ms.len() as u32).to_le_bytes());
        for m in &run_ms {
            o.extend(m.to_le_bytes());
        }
        o.extend((frame_ms.len() as u32).to_le_bytes());
        for m in &frame_ms {
            o.extend(m.to_le_bytes());
        }
        out.write_all(&o).unwrap();
    }
    let _ = HashSet::<u8>::new();
}
