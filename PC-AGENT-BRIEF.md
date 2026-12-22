# Brief for the Windows agent (the Showstopper PC program)

You build the **PC program**: a small Windows tray app that lights the owner's gaming PC (fans, strips, keyboard,
mouse, monitor backlight) with Showstopper's shows, on its own, and joins house shows when the server asks. Another
agent works on the home server (the house lights, the beta on :8081, the shared engine). Read this first, then the
files it points to.

## Read first

- `docs/PLAN.md`: the whole plan. Your stages are **6, 7, 9** and the PC half of **8**. Section 2 holds the owner's
  decisions, section 7 how the two agents work together, section 8 the confirmed assumptions (OpenRGB, our own driver
  if OpenRGB lacks a device).
- `docs/PC-LINK.md`: how the PC and the server talk (stage 8). The server side is built on the beta;
  `tools/pc_client.py` is a working stand-in for your side of it.
- `docs/SCREENS.md`: the web screens (`web/`), how to build them and what they ask the server for.
- `engine/`: the Rust engine (`showstopper-engine`). It turns a show into colors, bit for bit like the server.

## Rules

- **The engine and the show format belong to the server agent.** Use `engine/` as a library (a path or git
  dependency); if you need a change, ask for it (through the owner, or a note in `PC-REQUESTS.md`), don't change it in
  your copy. Keep the engine building on Windows (checked from the server on 2026-12-21 with
  `--target x86_64-pc-windows-gnu`); tell us if it doesn't with the MSVC toolchain.
- **Yours to edit:** `pc/` and `PC-REQUESTS.md`. `engine/`, `web/`, `docs/`, `tools/`, this brief and the web build files
  are copied from the server and overwritten on every update. Pull before you push; never force-push.
- **Never send firmware or "save to device" commands** to any device. Color commands only.
- Ask the owner before installing system software beyond the toolchain, and before anything that touches the BIOS.
- No keys, passwords or personal details in the repo: it is public.
- The owner keeps notes in an **Obsidian vault** on the PC. Ask where it is, and put a copy of each plain-words report
  there (a Showstopper folder, plain Markdown) as well as in the repo.
- Plain words to the owner. Product questions to them, code questions decided yourself.
- Commit to your own branch, `windows-agent`; the owner decides what is merged into `main`.

## Where it stands (2026-12-22, night)

**Done on the PC:**
- The engine check passed: 5,391 frames, 0 different. Run it again (`cargo test --release` in `engine/`) whenever
  `engine/` changes, and stop and report if a frame differs.
- The OpenRGB report. What it found is in `PC-REQUESTS.md`.
- The first PC program, on the branch `windows-agent`. It connects to the beta as "Gaming PC".

**All your requests are done** on the server side: described in `docs/PC-LINK.md` and `docs/SCREENS.md`. `handles` is
kept, the sidebar link goes to `/setup`, and the monitor strip is the PC's (the owner takes it off the house's list).

## Do next: what a test of the link found (2026-12-22)

Your branch (as it was at 0266145) was run against a test server with simulated lights and a pretend OpenRGB. **The link works:** a
house show with the PC set plays in time and in the right colors, survives restarts of either side, and never
drifted in 4 minutes. These need fixing, worst first. `docs/pc-link-fixes.diff` has a fix for those marked *(diff)*,
made to fit your latest commit (335ffa0: `git apply docs/pc-link-fixes.diff`). Your 13 unit tests outside the Windows-only
files pass with it on Linux; it wasn't built on Windows. Item 3 you have already done.

1. **A color packet can reach the mouse, which saves every color.** OpenRGB addresses a device by its number in the list.
   When the list shifts during a show, the mouse can take the motherboard's old number (`orgb.rs` `paint`, `player.rs`
   paints with the list from the last look). With the "list changed" message 5 to 50 ms late, 2 to 17 packets landed on it.
   - *(diff)* Ask `list_changed()` right before every `paint`. It helps only when the message comes at once.
   - The packets carry only the number, so this can't be closed in our code alone. Ask the owner to switch the mouse
     off in OpenRGB's own device list. The "save one color" button then stops working: that's their choice.
   - Until that's settled, treat it as the most important item. Not known: how often the real list shifts.
2. **A show limited to rooms plays wrong or not at all.** `player.rs` passes `None` for the rooms. Build light id → room
   from `GET /api/devices` (empty becomes "Other") and hand it to `show_lights`. *(diff)*
3. ~~Music effects without the loudness~~: done in be80460. Copy shows again that were copied before it.
4. **One failed request as a show starts leaves the PC out for 25 s.** When `joined()` fails, don't keep the answer as
   `state`: wait a second and ask again. *(diff)*
5. **One dropped connection drops the show for 3 s.** On a failed `next`, say hello again at once and let the show run
   on its own clock meanwhile. *(diff)*
6. **The idle color flashes between two shows of a list.** Hold the last picture until the server answers. *(diff)*
7. **"No connection to the server" shows when it's only OpenRGB that isn't running.** Ask `/api/version` in that case.

New on the server, and worth using:
- `GET /api/pc/show/{id}` gives the show as it's playing, unsaved edits and "Test this light" included. Without it
  those play wrong or not at all on the PC. Fetch again when `show_id`, `rev` **or `edits`** changes.
- A light in `fixtures` that isn't right no longer refuses the hello: it's named in `skipped`.
- The shared screens now keep two devices from replacing each other's house: `GET /api/layout` has a `rev`, and its `PUT`
  sends it back as `base` (409 with `"conflict": true` if the house moved on). Your server works without it; add it if the
  PC's own layout will be edited from more than one screen. The PC's lights joining counts as a change.

And from before:
- **Merge `main` into your branch.** You may send `handles` in `fixtures` too: the house keeps them.
- Your House / Gaming switch does the job of the sidebar link, so there's **no need to send `"pc": true`**. (An earlier
  version of this brief asked for it.)

Not covered by the test: real OpenRGB, Windows itself, the monitor strip, screen and sound capture, and the PC
sleeping during a show.

**Decided by the owner:** the Glorious Model O stays dark (it has no color command that doesn't save to the mouse).
Send it nothing. When the Model O Eternal arrives they may try more with the old one.

**Waiting on hardware:** the Nollie 8 hub, the GMMK 3 and the Model O Eternal.
**Waiting on the owner:** a photo of the setup for the gaming tab, and whether SteelSeries GG gets in the way.

## The tray app (stage 6)

Tauri, starting with Windows, in the system tray, always on. It plays the PC set's shows with the engine, with the
server off (it must work away from home). It reuses the server's web screens where it can. When the server is reachable
over Tailscale, the house tabs work as in the browser; when not, they say "No connection to the server." Details and
the "done when" for each stage are in `docs/PLAN.md` section 5.
