# Showstopper on the PC

A tray app that runs this PC's lights: shows made here, house shows that include the PC, screen-following
(immersive mode) and music lights. The gaming side has three screens and Settings:

- `/lights`: every light, large and live, with its switch and brightness; what drives them (your colors, Immersive, Music) with
  what each has to set; and the saved looks.
- `/design`: one light, bulb by bulb: painting, gradients, effects and the typing light.
- `/#shows`: the same show editor as the house's (`web/`).
- `/settings`: finding the lights and how many there are (`#lights`), where they are on the desk (`#desk`), and the rest (`#more`).

Everything is served from 127.0.0.1:8377. `ui/hook.js` is on every page: the menu, the right-click menu, and the old addresses.

## Build

    npm ci                                                 # in the repo's top folder
    npx vite build --outDir ../pc/web-dist --emptyOutDir
    cd pc
    cargo build --release

Put it on this PC, starting with Windows, with `install.ps1` (`-Undo`: back to the version before; `-Remove`: take it
off, your shows are kept). For beats in songs added here, `ffmpeg` must be on the PATH. The Govee strip needs LAN
Control switched on in the Govee app.

Run `showstopper-pc.exe` (`--hidden`: tray only; `--headless`: no tray or window, for testing).
OpenRGB must be running with its SDK server on. Data is in `%APPDATA%\Showstopper`: `data.json`, the copy before it
(`data.json.bak`), one copy a day for a week (`days/`), and `log.txt`, which says what went wrong and when.

Try the screens without touching a real light (pretend keyboard, fan and backlight, its own data folder):

    cargo run --release --example pretend -- <an empty folder> 8390

The pages in `ui/` share `lights.js` (drawings of the devices, moving previews, controls) and `pc.css`, on top of the
house's `style.css`.

## What must stay true

- Keys pressed are only looked at while a typing light is on, and are never saved, logged or sent (`src/effects.rs`).
- Switching between the drawn desk and the photo loses neither (`src/desk.rs`).

- Only color commands. A device is painted only while in a "Direct" mode that doesn't save (`src/orgb.rs`), so a
  mouse whose every mode saves is left alone. The one exception is the owner pressing "Save to the mouse".
- Govee: only the monitor strip (`MODELS` in `src/govee.rs`) is driven. Other Govee lights belong to the house.
- Only this app's own pages can use its server (`web::allowed`).
