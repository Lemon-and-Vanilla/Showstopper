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
- Commit to your own branch; the owner decides what is uploaded and merged.

## First check: the engine on Windows

In `engine/`, run `cargo test --release`. The test `golden` draws about 5,400 frames of made-up shows and compares
them with the colors today's server draws. On the server every color matches exactly. On Windows the math library is
different, so a color may now and then be 1 out of 255 off; the test allows that and prints how often. Report the
line it prints ("N frames compared; ...") to the owner and in `PC-REQUESTS.md`. If it fails, stop and report: the PC
and the house would draw the same show differently.

## First job (stage 7 prep)

Install nothing beyond OpenRGB. Run OpenRGB (as administrator once, for the motherboard) and report to the owner, in
plain words: which of these it finds and can light, with how many zones and LEDs each:

- the motherboard's RGB headers
- SteelSeries Apex 7 keyboard
- Glorious Model O mouse (Model O Eternal later)
- GMMK 3 barebones keyboard
- the Nollie 8 hub (6 fans, 1-2 strips), once it's arrived
- the Govee monitor backlight (likely not through OpenRGB: Govee's LAN API, like the house's Govee lights)

Also note the Windows version, CPU and whether OpenRGB's SDK server (port 6742) runs.

## Then (stage 6): the tray app

Tauri, starting with Windows, in the system tray, always on. It plays the PC set's shows with the engine, with the
server off (it must work away from home). It reuses the server's web screens where it can. When the server is reachable
over Tailscale, the house tabs work as in the browser; when not, they say "No connection to the server." Details and
the "done when" for each stage are in `docs/PLAN.md` section 5.
