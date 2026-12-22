# Showstopper on the PC

A tray app that runs this PC's lights: shows made here, house shows that include the PC, screen-following
(immersive mode) and music lights. `/setup` is the desk, drawn or as a photo, with the lights on it; `/pc` the modes
and the looks saved for the whole desk; `/devices` the editor for each device's colors, effects, music and typing light;
`/find` blinks lights to see where they are. It serves the same screens as the house (`web/`) from 127.0.0.1:8377.

## Build

    npm ci && npx vite build --outDir ../pc/web-dist --emptyOutDir     # in the repo's top folder
    cd pc && cargo build --release

Run `showstopper-pc.exe` (`--hidden`: tray only; `--headless`: no tray or window, for testing).
OpenRGB must be running with its SDK server on. Data is in `%APPDATA%\Showstopper`.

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
