# Showstopper (desktop)

Showstopper plays light shows: on the house lights from a home server, and on a gaming PC's RGB lights (fans, strips,
keyboard, mouse, monitor backlight) from a small Windows tray program. This repo is the **desktop version**: the
shared show engine and the PC program. The server's own code lives on the server.

| Folder | What it is | Who changes it |
|---|---|---|
| `engine/` | The show engine in Rust: turns a show into the color of every bulb at every moment, exactly like the server | The server agent (ask for changes in `PC-REQUESTS.md`) |
| `web/` | The screens (TypeScript), the same ones the server shows; see `docs/SCREENS.md` | The server agent |
| `docs/PLAN.md` | The plan, in plain words: stages, decisions, rules | The server agent, with the owner |
| `docs/PC-LINK.md` | How the PC program and the server talk (house shows on the PC, online/offline) | The server agent, agreed by both |
| `tools/pc_client.py` | A stand-in PC that follows the server's shows and prints them (Python, no installs) | The server agent |
| `pc/` | The tray program (Tauri). For now on the branch `windows-agent`, not on `main` | The Windows agent |
| `PC-REQUESTS.md` | What the PC side found, and what it asks of the server side (same branch) | The Windows agent |

## Build the engine

Needs Rust (rustup). On Windows also Visual Studio Build Tools with "Desktop development with C++".

    cd engine
    cargo build --release
    cargo test

## Build the screens

Needs Node 22.

    npm ci
    npm run build

## For an agent

Start with `PC-AGENT-BRIEF.md`.
