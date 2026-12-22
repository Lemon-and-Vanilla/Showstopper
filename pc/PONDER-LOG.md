# Ponder log

One line per area: when it was last gone over, how, and what is still open. Newest run first.

## 2026-12-22 (every file in `src/`, `ui/`, `examples/`, `tests/` and the build files read in full; first speed pass)

| Area | How | Still open |
|---|---|---|
| `orgb.rs`, `player.rs` | read twice, run against a pretend OpenRGB (`tests/openrgb.rs`) | A color picture already on its way in the instant OpenRGB's list shifts can't be held back. Another program switching the board out of Direct is noticed after up to 2 s. Two devices with headers of the same name are switched off together. Only the first keyboard gets the typing light. |
| `lights.rs` | read | Keyboards are named by their order in OpenRGB's list, so a second one listed first would take over the first one's settings. A strip on a fan plug is drawn as a ring; at most 120 lights on a plug. |
| `house.rs` | read, run against a pretend house (`tests/house_link.rs`) | Not run against the real server. Two PCs would use the same name. |
| `govee.rs` | read, run against a pretend strip | Pictures (not commands) go to the old address for up to about 12 s if another light gets it. |
| `follow.rs` | read | A screen turned on its side gives colors on the wrong sides; needs such a screen to test. |
| `effects.rs`, `music.rs` | read | `music::playing` only checked for speed, not with real sound. |
| `store.rs`, `looks.rs`, `desk.rs`, `log.rs` | read, 153 damaged settings files, all started | An old Sets tab in a browser can write over the other desk view (needs the server's `web/`). |
| `web.rs` | read, 55,000 malformed requests, no crash | Six stalled local requests would hold up the pages. |
| `ui/` | read, clicked through in the test copy | |
| `install.ps1` | read, run with stand-ins in a test folder | Not run for real. |
| Speed | `examples/bench.rs`, results in `bench/results.md` | Start-up of the installed program and its window. |

Ruled out: other programs reading typed keys from `/api/live` (any program of the same user can ask Windows for the keys
itself); the pretend copy fails on an impossible backlight size in its settings, the program doesn't.
