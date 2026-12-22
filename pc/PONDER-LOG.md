# Ponder log

One line per area: when it was last gone over, how, and what is still open. Newest run first.

## 2026-12-22 (every file in `src/`, `ui/`, `examples/`, `tests/` and the build files read in full; first speed pass)

| Area | How | Still open |
|---|---|---|
| `orgb.rs`, `player.rs` | read twice, run against a pretend OpenRGB (`tests/openrgb.rs`) | A color picture already on its way in the instant OpenRGB's list shifts can't be held back: about 1.4 in 100 shifts while something moves (27 in 1,961 with fast shifts; 30 in 2,085 and 4 in 285 with one every 9 s, though short stretches went up to 4 in 100; all timed ones within 0.7 ms; `bench soak <minutes> <ms between turns>` counts them). One check for all devices together didn't lower it. Another program switching the board out of Direct is noticed after up to 2 s. Only the first keyboard gets the typing light. |
| `lights.rs` | read twice | Two hubs of one name are told apart by their order only. A strip on a fan plug is drawn as a ring; at most 120 lights on a plug. |
| `house.rs` | read, run against a pretend house (`tests/house_link.rs`) | Not run against the real server. Two PCs would use the same name. |
| `govee.rs` | read, run against a pretend strip | Pictures (not commands) go to the old address for up to about 12 s if another light gets it. With a second H6609 in the house, whichever answers first is used. |
| `follow.rs` | read twice | A screen turned on its side gives colors on the wrong sides; needs such a screen to test. |
| `effects.rs`, `music.rs` | read twice | `music::playing` only checked for speed, not with real sound. |
| `store.rs`, `looks.rs`, `desk.rs`, `log.rs` | read twice, about 440 damaged settings files, all started (one stopped the pretend copy, now fixed) | Replaced songs and photos are never taken out of `media`. An old Sets tab in a browser can write over the other desk view (needs the server's `web/`). |
| `web.rs` | read, about 190,000 malformed requests, no crash | Six stalled local requests would hold up the pages. |
| `ui/` | read twice against the server's answers, clicked through in the test copy | No automatic tests. |
| `install.ps1` | read, run with stand-ins in a test folder | Not run for real. |
| Speed | `examples/bench.rs`, results in `bench/results.md` | Start-up of the installed program and its window. |

Ruled out: a saved look with no mode not stopping a show (the show plays over it, on purpose); other programs reading typed keys from `/api/live` (any program of the same user can ask Windows for the keys
itself); an impossible backlight size in the settings (the program ignores it).
