# Showstopper on the PC

A tray app that runs this PC's lights: shows made here, house shows that include the PC, screen-following
(immersive mode) and music lights. `/setup` is a photo of the desk with the lights on it, `/pc` the modes,
`/devices` an editor for each device's single lights, and `/find` blinks lights to see where they are. It serves the same screens as the house (`web/`) from 127.0.0.1:8377.

## Build

    npm ci && npx vite build --outDir ../pc/web-dist --emptyOutDir     # in the repo's top folder
    cd pc && cargo build --release

Run `showstopper-pc.exe` (`--hidden`: tray only; `--headless`: no tray or window, for testing).
OpenRGB must be running with its SDK server on. Data is in `%APPDATA%\Showstopper`.

## What must stay true

- Only color commands. A device is painted only while in a "Direct" mode that doesn't save (`src/orgb.rs`), so a
  mouse whose every mode saves is left alone. The one exception is the owner pressing "Save to the mouse".
- Govee: only the monitor strip (`MODELS` in `src/govee.rs`) is driven. Other Govee lights belong to the house.
- Only this app's own pages can use its server (`web::allowed`).
