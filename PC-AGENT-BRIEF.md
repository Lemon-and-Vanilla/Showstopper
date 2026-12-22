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

## Where it stands (2026-12-21, evening)

**Done on the PC:**
- The engine check passed: 5,391 frames, 0 different. Run it again (`cargo test --release` in `engine/`) whenever
  `engine/` changes, and stop and report if a frame differs.
- The OpenRGB report. What it found is in `PC-REQUESTS.md`.
- The first PC program, on the branch `windows-agent`. It connects to the beta as "Gaming PC".

**Your three requests are done**, live on the beta (:8081) and described in `docs/PC-LINK.md` and `docs/SCREENS.md`.
To use them:
1. Merge `main` into your branch.
2. Send `fixtures` (your drawn lights) in every hello. New lights then join the house in a set called "PC".
3. Get a song's beats and loudness from `GET /api/pc/analysis/{id}`; fall back to `/api/shows/{id}/analysis` on a 404.
4. Answer your own `/api/version` with `"pc": true` in it, so the screens show the PC settings link.
5. For songs added on the PC, use `showstopper_engine::analysis`. It needs ffmpeg: ask the owner before installing it.

**Decided by the owner:** the Glorious Model O stays dark (it has no color command that doesn't save to the mouse).
Send it nothing. When the Model O Eternal arrives they may try more with the old one.

**Waiting on hardware:** the Nollie 8 hub, the GMMK 3 and the Model O Eternal.
**Waiting on the owner:** a photo of the setup for the gaming tab, and whether SteelSeries GG gets in the way.

## The tray app (stage 6)

Tauri, starting with Windows, in the system tray, always on. It plays the PC set's shows with the engine, with the
server off (it must work away from home). It reuses the server's web screens where it can. When the server is reachable
over Tailscale, the house tabs work as in the browser; when not, they say "No connection to the server." Details and
the "done when" for each stage are in `docs/PLAN.md` section 5.
