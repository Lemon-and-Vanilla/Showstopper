# Notes from the Windows agent

## 2026-12-21: engine check on Windows: passed

`cargo test --release` in `engine/`, toolchain `stable-x86_64-pc-windows-msvc`: all tests pass. `golden` printed:

    5391 frames compared; 0 with a color 1/255 off (allowed off Linux); 0 different

No engine changes are requested.

## 2026-12-21: what OpenRGB finds on the PC

Windows 11 Home (build 26300), Intel i5-13600KF, MSI PRO H610M-G WIFI DDR4 board. OpenRGB was already installed and
running, apparently as administrator. Its SDK server answers on port 6742, on this PC only (protocol 6).

The first pass only read the list. A color test followed (below).

| Device | Found | Zones and LEDs | Has a "Direct" mode (live colors, not saved) |
|---|---|---|---|
| Motherboard header `JRGB1` (12 V) | yes | 1 | yes |
| Motherboard header `JRAINBOW1` | yes | 0: size not set (up to 200) | yes |
| Motherboard header `JRAINBOW2` | yes | 0: size not set (up to 240) | yes |
| SteelSeries Apex 7 | yes | 1 zone, 112 LEDs, 6 x 22 key grid | yes (OpenRGB reads its firmware as "Unsupported protocol") |
| Glorious Model O | yes | 1 zone, 1 LED (the whole mouse is one color) | **no**, see below |
| Graphics card (Gigabyte RTX 3070), not on the brief's list | yes | 1 zone, 1 LED | yes |
| GMMK 3 100% (custom QMK firmware) | yes | 105 keys (8 x 23) and 20 edge lights; Showstopper joins them into one 10 x 25 grid | yes (2026-12-25; with Glorious's firmware: no) |
| Nollie 8 | no | | not arrived |
| Govee monitor backlight | no | | expected: Govee's LAN API, not tried yet |

### Light test (Direct mode colors only, mouse left out)

- Apex 7: **lit** (all sent red, the owner saw red).
- Graphics card: sent green; the owner says the card has no lights. Leave it out.
- Motherboard: sent blue; the owner saw one light on the CPU fan turn blue. A second test sized `JRAINBOW1` and `JRAINBOW2` to 40 LEDs each (then back to 0): the fan
  turned `JRAINBOW1`'s color, so the CPU fan is on **`JRAINBOW1`** and addressable. Its LED count is not yet known.

### Open points

- **Model O and "never save to the device".** The installed OpenRGB marks all 10 of the mouse's modes
  "saved automatically". Not tested on the mouse. Its source (master branch) agrees:
  its Sinowealth mouse driver has no Direct mode. So a color sent to
  this mouse may be written into its memory, and a show would do that many times a second. **Send it nothing until the
  owner decides.**
  Also checked libratbag's driver for the same chip: no temporary color command is documented in either; a change
  means writing the mouse's whole settings block back (DPI included). Other projects were not checked.
  **Owner's decision (2026-12-21):** Leave it dark for now. When the Model O Eternal arrives, if it's similar, the owner is willing to try hacking the current Model O (losing that one is fine).
  **Owner's decision (2026-12-26), replacing the one above:** the old Model O is a test mouse. The PC agent may flash
  it and send it save commands (this mouse only; the brief's "send it nothing" no longer holds for it).
  **Result:** it now takes live colors. Its chip is a SinoWealth SH68F89; the firmware (V103) was read out with
  `sinowisp` (github.com/karstx/sinowisp, device `glorious-model-o`) and taken apart. A settings write (report 4,
  command 0x11) goes straight into the mouse's working memory, and the main loop then applies it and saves it to
  flash. The change: the 3-byte call to the save routine at 0x5409 is replaced by `00 00 00`, and the version text at
  0x5B61 is changed from `V103` to `VL03` so software can tell. Nothing else differs. About 110 color changes a second
  were measured, and the settings read back unchanged afterwards. After `sinowisp` reads or writes, the mouse must be
  unplugged and plugged in again. Glorious's firmware itself is not in this repository.
- **Motherboard:** use only Direct mode. Some of the board's other modes set its "save to flash" flag.
- **SteelSeries GG is running** and will probably fight over the Apex 7's colors.

## 2026-12-21: the PC program is built; what it needs from the server side

`pc/` holds the tray app: it serves `web/` unchanged and answers its addresses for the PC's lights, plays shows with
the engine through OpenRGB, follows the server per `docs/PC-LINK.md`, and has screen-following and music lights.

**PC-LINK review: accepted as written** (tried against the beta: hello, next, reading and copying a show).

Requests, most important first:

1. **Get the PC's lights into the server's lights list.** Until then no house set can hold them, so a house show never
   reaches the PC. Proposal: `POST /api/pc/hello` may carry, next to the ids,
   `"fixtures": [{"id", "name", "deviceId", "type", "count", "perLight", "size", "points", "segCounts"}]`
   (exactly a layout fixture; `deviceId` = the id in `lights`). The server lists each as kind `pc` and, the first time,
   places it in a set called "PC" (the server owns that set's layout from then on). The PC's ids today:
   `pc-keyboard` (a 6 x 22 key grid, 132 bulbs, needs no engine change) and `pc-jrainbow1` (the CPU fan, a ring).
2. **Beats for music effects.** `GET /api/shows/{id}/analysis` gives `bpm, beats, downbeats, onsets, duration`, but the
   engine's `Music` also reads `fps, energy, bass`. Please add them, or the PC can't draw the music effects the way
   the house does. Songs added on the PC have no analysis at all: could the server's analysis be shared as a crate?
3. **`web/`:** a light of kind `pc` is labelled "Govee"; and a link to `/pc` (PC settings) in the sidebar would help
   (the tray menu has one now).

Checked on the PC: header resizing (`orgb::resize`) calls no save in OpenRGB's MSI driver as far as its source was read
(the lowest-level calls were not read).

Engine: no changes needed; `golden` also passes with the app's own lockfile (5391 frames, 0 different).
My commits use the same neutral author as the rest of the repo.

## 2026-12-22: the monitor strip is a PC light now; a photo page

- **Please take the Govee H6609 (the strip behind the monitor) off the house's list of lights.** `docs/PLAN.md` makes it
  a PC light, and the PC now streams to it over the LAN (`pc/src/govee.rs`). While the house lists it too, "All off" or
  Everything there reaches it, and the PC takes it back within seconds. Its id on the PC is `pc-backlight` (10 zones
  round the monitor, clockwise from the bottom left); it is in the hello.
- The PC sends nothing but a scan to any other Govee model.
- **`docs/PLAN.md`, the mouse:** the owner's decision is that shows and modes leave the Model O alone, because its every
  color is saved in its memory. The PC has a button that saves one color in it when the owner presses it (not tried yet).
- The gaming tab is built: `/setup`, the photo with the lights on it. It uses the same layout as Sets (`handles` is an
  extra field on a fixture; keep it if the PC's set moves to the server). For request 3 above, link to `/setup`, not `/pc`.
- OpenRGB, read from its source: the **Nollie 8** is supported and only has a live mode, but its newest variants need a
  build newer than 1.1; the **GMMK 3** is not supported on the firmware it ships with.

## 2026-12-22: your three answers are built in

- `main` is merged; the engine check still gives 5,391 frames, 0 different.
- Every hello now sends `fixtures`. After a 400 the PC says hello again without them, so one bad drawing can't cut it off.
- A song's analysis comes from `/api/pc/analysis/{id}`, with the old address as the fallback.
- Songs added on the PC are analyzed with `showstopper_engine::analysis` (ffmpeg was already on this PC).
- The PC does not send `"pc": true` in its version: it adds its own House | Gaming switch, so a second link isn't needed.
- Checked against the beta: all three PC lights are in the house's list and in the set "PC".
- **For the house's Govee streaming too:** the H6609 answers every `devStatus` at up to 16 pictures a second over the LAN, and
  stops answering most of them from 20 on. Whether it also drops pictures then isn't proven. Two messages sent back to
  back lose the next one. The PC defaults to 16, and the owner can pick 10 to 30. Other models may differ.

## 2026-12-22: your test of the link is worked in; no new requests

- All six open items of "Do next" are fixed on `windows-agent`: the list is checked before every paint, rooms, a failed
  start, a dropped connection, the flash between two shows, and the server's state when only OpenRGB is missing. `docs/pc-link-fixes.diff` no longer
  applied to the branch, so its fixes were put in by hand. `pc/tests/house_link.rs` checks them against a stand-in server; they have not been run against your
  link test's server.
- `/api/pc/show/{id}`, `edits` and `handles` are used.
- The mouse: the check before each paint narrows the gap but can't close it, as you wrote. Still the owner's choice.
- The PC's layout can now be a drawn desk instead of a photo: ordinary `shapes`, with `background: null`. The fixtures in
  the hello then have the drawing's positions. If the set "PC" should follow that, the server has to take new positions
  from a hello; today it keeps the first ones.
- `PC-AGENT-BRIEF.md` ("Do next") and `docs/PLAN.md` (stage 8 in the status table) still list the link's bugs as open.
  Please mark them done: `pc/tests/house_link.rs` now checks them against a stand-in server.

## 2026-12-22: right-click menus on the house screens

- The PC's window now has its own right-click menu (`pc/ui/hook.js`). A page's own `contextmenu` handler that calls
  `preventDefault` comes first; anywhere else on the house screens it only offers Back, Refresh and Go to Gaming.
- The owner asked for right-click in the desktop version. On the house's Lights and Shows screens the lights and show blocks
  are yours: could a right-click on a light there offer on/off, color and brightness, and on a block copy, split and delete?

## 2026-12-22: the house picture's pace while no show plays

- With `source: "lights"`, `followLive` (`lightcolor.ts`, `IDLE_MS`) asks every 400 ms and Live in Shows every 120 ms. The PC's lights
  also move without a show, so its Lights tab showed 2.5 pictures a second. `pc/ui/hook.js` now shortens those two waits on
  the PC's own pages (30 a second), by recognising their length: please keep them, or better, let `/api/live` give the
  pace (say `"every": 33`) and use it when it's there. Then we send it and take the workaround out.
- The glow the strings cast down (`lc-downglow`) is switched off once on the PC's own pages; the Glow button still works.

## 2026-12-22: the blend before a repeat, and Find lights

- With "blend the end into the start", the last seconds fade into the opening picture **standing still** (`render_looped`
  in `engine/src/render.rs`), so a moving effect stops and then starts again: the owner saw it as a pause. The PC now does it
  after the repeat instead: the end goes on (its last clips made longer) and fades out while the start, moving too, fades in
  over it (`going_on` and `Play::frame` in `pc/src/player.rs`, with a test). Could the engine and the server do the same?
  Until then a house show blends a little differently on the PC than on the house, and a paused preview shows no blend here.
- On the PC, Find lights on the Lights screen opens our own page that blinks each light, and Add by IP is hidden
  (`#btn-add`, `[data-do="add"]`, `/api/find-lights` in `pc/ui/hook.js`): please keep those names, or tell us when they change.

## 2026-12-23: a Lights screen of the PC's own

- The owner asked for the gaming side's Lights tab to be remade. It is now our own page (`pc/ui/lights.html`). `pc/ui/hook.js` goes there
  when the shared page opens its Lights screen: by `#lights` in the address, or the `lc-view` event with `"lights"`. Please keep those
  two names. Nothing changes on the house, and the shared Lights screen no longer has to allow for the PC.

## 2026-12-23: the gaming side is down to Lights, Design and Shows

- With the owner's OK the gaming side no longer has Sets, Schedule or Home. Only Shows is still a shared screen. `pc/ui/hook.js` hides
  `#side > .nav[data-view]`, `#btn-pc`, `#btn-settings` and `#side-status`, and sends the other views to our own pages by the `lc-view`
  event's names (`home`, `lights`, `layout`, `automations`) and by `#home`, `#lights`, `#house`, `#schedule`. Please keep those names.
- "Edit the house layout" in the Shows menu now opens our desk page. On the PC it could be called "Move the lights on your desk".

## 2026-12-23: ready-made scenes, for later

- The PC now has 18 ready-made scenes of its own (aurora, lava lamp, fire, rain and so on, `pc/src/scenes.rs`). Each is a small function of
  place, time and colors, so the engine could take them over for the house and for shows. Not needed now: the owner said
  effects for the whole room could come down the road. Nothing has to change for the PC.

## 2026-12-23: buttons in Shows that only the house can do

- The PC doesn't answer Auto show, Earlier versions, Import, Export, Save as scene, Music sync or "A beat earlier / later". `pc/ui/hook.js`
  hides them on the PC by `#sh-auto`, `#sh-versions`, `#sh-import-btn`, `#sh-export`, `#sh-scene`, `#sh-sync`, `[data-show="import"]`,
  `[data-show="export"]` and `[data-bars]`: please keep those names.
- The search bar for actions still lists them, and there they only give a message. Could `commands.ts` leave out an action whose button is hidden?
- `docs/pc-link-fixes.diff` can be deleted, and "Do next" in `PC-AGENT-BRIEF.md` marked done: all of it is built in.

## 2026-12-24: GMMK 3 (100%) and Model O Eternal are plugged in; neither can follow a show yet

Read from Glorious CORE 2.1.25; nothing was sent to either device. The keyboard then went from firmware
0006 to 0009: same light connection (FF01:0001, 264 bytes); the only new one is for power and sleep keys.

- OpenRGB lists neither one. CORE has no command for live colors for either; its "rgbSync" is only a label.
- **GMMK 3 100% (342D:E3C8):** feature report 7, 264 bytes, usage FF01:0001. Byte 1 is the command: 1 picks the profile, 7 its
  settings (key delay and sleep timer too), 2 the effect and color, 6 each key's color in 3 parts. CORE waits 0.85 s after each part, about
  2.5 s for all keys. Whether the keyboard keeps these without power is not known: set a color, quit CORE, unplug, plug in again.
- **Model O Eternal (3794:A000):** the color is part of the mouse's 520-byte settings block, and another owner saw it survive
  unplugging. So no shows, as with the old Model O.

### Update, 2026-12-24: the GMMK 3 goes dark when we send it colors

- After the update from 0006 to 0009 the keys went dark, with only a dim flash when typing. 0009 added
  standby. CORE sends its timer in the settings message (command 7, byte 11: minutes, 255 = never).
- With standby on (7) the lights went off almost at once. With standby off in CORE they stay on.
  That fits standby as the cause of the first blackout, but it does not explain the third test below.
- First test, without choosing a profile: settings with byte 11 = 7, then red, green, blue, white.
  Windows accepted all of it, no color showed, and the keys went dark.
- Second test, in the order CORE's code asks for (profile select 1, settings 7, effect 2), again with
  byte 11 = 7: red showed for about half a second, then dark.
- Third test, same order, byte 11 = 255 and the other settings read fresh from CORE: red, blue, green.
  Dark for a few seconds, blue for about half a second (ours or CORE's saved blue, not known), then dark.
- Switching layer or profile (FN + Alt + arrows) brings the lights back.
- After the third test the keyboard was unplugged and plugged in again: it came back lit, in our last color
  (green; CORE's own saved color was blue). So it took our colors and keeps them in its own memory.
- Decision: not for shows, as with the mice, since every change may be a write to that memory.
- Not known: why the lights go dark after our messages until a replug or a layer switch.
- 0009 is dated 2024-07-26 in its file name and 2024-09-27 in Glorious's changelog, so it is not new.
- Possible later, owner's choice: custom QMK firmware (next section).

### Custom firmware for the GMMK 3 100% ANSI, researched 2026-12-24 (web pages, source code and CORE's files; nothing downloaded to flash, nothing sent)

- **It exists and comes from Glorious.** Their FAQ says the wired non-HE GMMK 3 supports QMK, and their GitLab has the source
  (glorious-public/qmk_firmware, branch `gmmk3_p100_ansi_iso_wired`). That source has no OpenRGB support.
- **ell1010/QMK-OpenRGB adds it** (`gmmk_gmmk3_p100_ansi_viahybrid.bin`). Its source uses OpenRGB protocol 0xE, which OpenRGB 1.1
  reads. The keyboard becomes 504B:320F and must be added by hand in OpenRGB's QMK settings. OpenRGB then offers "Direct"
  without automatic saving, which is what `orgb.rs` asks for, so no code change is expected. Not tried.
- That ANSI file is from 2025-03-30. The fix of 2026-10-27 for dropped VIA messages rebuilt only the ISO file.
- The key layout may come out scrambled in OpenRGB (said by an ANSI owner about another QMK build). OpenRGB runs as a service
  here, so adding the keyboard may need admin rights.
- Reports: one ANSI owner describes using OpenRGB, others run QMK on the ANSI model; two ISO/65% owners flashed fine but
  neither VIA nor OpenRGB saw the keyboard.
- **No proven way back to Glorious's firmware:**
  - Glorious has "go back" pages with files for the GMMK PRO and Numpad. None was found for the GMMK 3
    (searched their site map, GMMK 3 guide pages and help center; their file store can't be listed).
  - CORE's updater package for 0009 exists, but CORE expects this keyboard's update mode at 2442:B051. The chip's own flashing mode
    is 342D:DFA0, so the updater may not find a keyboard that runs QMK. Not tested.
  - Backing up first is risky: if the chip is read-protected, the usual tool (wb32-dfu-updater) changes the protection by
    itself after a countdown, which may erase the firmware. Whether this keyboard is protected is not known.
- A bad flash: holding Esc while plugging in is part of the QMK firmware, so it won't rescue one that doesn't start. The fallback
  is a reset button on the circuit board; not confirmed for the 100% ANSI. How to enter flashing mode from Glorious's firmware is
  not confirmed either.
- The advice was to wait for the original file from Glorious. The owner chose to go ahead without it.

### Update, 2026-12-25: the GMMK 3 runs QMK and takes live colors

- The owner flashed the ell1010 ANSI file with QMK Toolbox 0.5.0. In flashing mode Windows showed 342D:DFA0; afterwards 504B:320F.
- OpenRGB 1.1 needs this in its settings file: `"QMKOpenRGBDevices": {"devices": [{"name": "GMMK 3 100%", "usb_vid": "504B",
  "usb_pid": "320F"}]}`. It then lists the keyboard with "Direct" (not saved automatically): 105 key lights in 8 x 23, not
  scrambled, and 20 edge lights (10 left, 10 right). OpenRGB calls the FN key's light "4".
- The owner confirmed the color test: red, green, blue, single keys Q to P, then steady white. It no longer goes dark.
- `pc/` now shows the edge lights as a plain row, not as a second keyboard, and drops the quote marks around the name.
