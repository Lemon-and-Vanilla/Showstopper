# Showstopper rebuild plan

Written 2026-12-20 with the owner. It's in plain words on purpose. When something changes, update this file. It's the plan
both agents follow: this one, on the server, and the Windows agent, on the gaming PC.

## 1. The goal

One Showstopper that runs the house lights **and** the gaming PC lights. It has the same engine everywhere and is built
for every feature from the start, not patched on. The rebuild runs next to today's Showstopper as a **beta**. Today's
version keeps running the house until the beta is ready to replace it.

## 2. What the owner decided

**The beta**
- It runs on its own port (**:8081**). Today's version stays on :8080 until the switch-over, when the beta takes :8080.
- It takes over **set by set**. Working on the PC set in the beta doesn't stop the front porch show.
- When the beta takes a set, today's version pauses that set and shows a notice: *"The beta is in control of this set."*
  A **"Give control back"** button in the beta returns it.
- Today's version keeps running the **schedule** until the switch-over.
- **Everything carries over exactly:** shows, scenes, schedule rules, sets, layouts, favorite colors and music.
- The **Home Assistant** link keeps working: the sidebar page and controls, and later the iPad dashboard.

**The PC program**
- It starts with Windows and sits in the system tray, on all the time.
- The PC set's shows run **on the PC itself**, so they work away from home with no server.
- The house tabs need the server. Without Tailscale they show *"No connection to the server,"* and once connected
  everything appears as in the browser. **House shows can't be edited offline.**
- Showstopper is in full control of the PC lights at all times; there's no "leave alone while gaming."
- In a house show, the PC joins **only if its set is picked** for that show.
- **Immersive mode** is a switch. The lights follow the **main screen only**. Turning it on while a show plays asks
  first: *"This will stop the show."* Playing a show while it's on asks: *"This will turn off immersive mode."*
- **Music-reactive:** the PC lights react to music playing on the PC. The house lights don't.
- **Gaming tab:** a photo of the setup becomes a drawn layout. The lights are placed on it, and clicking one opens its
  settings.
- The **keyboard is one light**, but effects run across its keys (a ripple goes key by key), the way a chase runs along a
  string. The same goes for fan rings and strips.
- The **Govee monitor backlight is a PC light**: it moves to the PC set and travels with the PC.
- **Fan speed is not part of Showstopper.** It may become a separate PC-management project.

**For everyone**
- **Simple and Advanced modes.** Phones and tablets start in Simple. Simple has on/off, brightness, pick a scene, play
  or stop a show, and the schedule on/off. Everyone in the house gets full control, with Simple as their starting point.
- **A fresh look is welcome.** It must work on a phone, an iPad and a PC.
- **A report after each stage**, in plain words.
- The name stays **Showstopper**.
- Not for sale. The desktop version is on GitHub, in public (section 7), so personal data and keys stay out of the code.

## 3. How it fits together

```
  Server (home server, 24/7)                     Gaming PC (travels: home <-> away  )
  ┌──────────────────────────────┐             ┌──────────────────────────────┐
  │ Showstopper server           │  Tailscale  │ Showstopper PC program       │
  │  engine (Rust)               │◄───────────►│  engine (Rust, same code)    │
  │  house drivers: WLED, Govee, │             │  tray app (Tauri)            │
  │   Tuya                       │             │  PC set runs here            │
  │  schedule, scenes, playlists │             │  OpenRGB link → Nollie hub   │
  │  web screens on :8080        │             │   (fans, strips), Apex 7,    │
  └──────────────▲───────────────┘             │   Model O, GMMK 3            │
                 │                             │  Govee monitor backlight     │
   phone, iPad, browser, Home Assistant        │  immersive + music-reactive  │
                                               └──────────────────────────────┘
```

**One idea covers everything:** every device is *one light with its bulbs placed somewhere*. A WLED string's bulbs are
along a line, a keyboard's keys are in a grid, a fan's are in a ring. Effects travel across the bulbs wherever they
are. That's how the house works today, and it's why the PC fits in without special cases.

## 4. Languages, and why

| Piece | Language | Why |
|---|---|---|
| The engine (the colors for every bulb at every moment) | **Rust** | As fast as C++, but much harder to crash. Light while gaming. Written once and used on both machines, so a show looks the same everywhere. |
| The server (drivers, schedule, scenes, API) | **Rust** | One language for all of Showstopper. Python retires at the switch-over. |
| The screens | **TypeScript** (web), as today | They work well. The same screens show in a browser and inside the PC program. |
| The PC program's shell | **Tauri** | Turns the screens into a small, fast Windows program with a tray icon. |

Today the engine is in Python (`show.py`, 28 effects). It's the only thing that works out colors, and even the editor's
preview asks the server for them. The rebuild keeps that rule: there's one engine, and the screens only show what it
works out.

## 5. The stages

Each stage ends with a short report to the owner. Nothing goes to the live version (:8080) or the real lights without
the owner's OK. **Server** means this agent, **PC** means the Windows agent, and **Owner** means a check in person.

| # | Stage | Who | Done when |
|---|---|---|---|
| 0 | **This plan** | Owner | The owner has read it and said go. |
| 1 | **The handoff switch in today's version.** A set can be paused for the beta, with the notice, and given back. | Server; deploy with the owner's OK | A set can be taken and given back on the live version, and the other sets keep playing. Tested on a sealed copy first. |
| 2 | **Engine in Rust.** The show format, timing, all 28 effects, repeat and the blend before a repeat, music timing. | Server | It gives exactly the same colors as today's engine for every effect and every saved show. `tools/fxbench.py --compare` proves it. |
| 3 | **Beta server on :8081**, working on a **copy** of the data, showing today's screens. It has "Take this set" and "Give control back." | Server | The beta opens on :8081, the editor's preview works, and no real light changes unless a set has been taken. |
| 4 | **House drivers in Rust:** WLED, Govee (LAN and cloud), Tuya. All the safety rules come along (below). | Server, then Owner | A color, a scene and a show work on each kind of light, checked **outside with the owner before the owner leaves home**. |
| 5 | **The rest of the house:** schedule, scenes, playlists, song analysis, sets and layouts, favorite colors, and the API Home Assistant uses. | Server | The beta does everything today's version does, tested side by side. |
| 6 | **The PC program** (can start once stage 2 is done). Tray app, starts with Windows, the engine on the PC, the PC set, the gaming tab with the photo layout. | PC | The PC set's shows play on the PC with the server off. |
| 7 | **The PC devices:** the Nollie hub (6 fans, 1–2 strips), Apex 7, Model O (later the Model O Eternal), GMMK 3, and the Govee monitor backlight. | PC, then Owner | Each one lights up from a show, and a ripple runs across the keyboard's keys. |
| 8 | **PC and server together over Tailscale.** The house tabs show offline or online, and a house show can include the PC set when it's picked. | Server and PC | At home: a house show with the PC set picked lights the PC too. With Tailscale off, the house tabs say "No connection to the server." |
| 9 | **Immersive mode and music-reactive.** The main screen only, the two pop-ups, music on the PC. | PC | The lights follow the main screen with no lag you can see, and music on the PC moves the PC lights. |
| 10 | **Fresh look and Simple mode.** For phone, iPad and PC; phones and tablets start in Simple. | Server (shared screens) | The owner likes it on all three. |
| 11 | **Switch-over.** The beta takes :8080 (so Home Assistant needs no change) and runs the schedule, and the old version retires. | Server; with the owner's OK | A full night of the schedule runs on the new version, with the old one kept ready to switch back to. |

**Where it stands (2026-12-22, night):**

| Stage | State |
|---|---|
| 0–4 | Done. The owner accepted stage 4 without an outdoor check of the Tuya lights and the cloud-only Govee lights. |
| 5 | Done on the beta, tested side by side with today's version. A whole night of the schedule was rehearsed on both, on pretend lights, with the same result. |
| 6 | First version built by the Windows agent (branch `windows-agent`). The owner hasn't signed it off yet. |
| 7 | Keyboard and CPU fan light up. The mouse stays dark (owner's decision). The Nollie, GMMK 3, Model O Eternal and monitor backlight are still to come. |
| 8 | The server's side is done and the PC connects. A test of the link found 7 bugs in the PC program, one fixed since; the list is in the Windows agent's brief. Left: those, then the check at home. |
| 9 | First version built with stage 6. Not checked by the owner yet. |
| 10 | The Simple page is on the beta, and the Lights tab in the same look as a sample. Waiting for the owner to try both. |
| 11 | Not started. Today's version (:8080) still runs the house. The new one can't light the whole house for real yet: that is the biggest piece left. Steps for the switch are ready. |

**Rough calendar**. Stages run in parallel where they can:
- **Week 1 (Dec 21–27):** stages 0, 1, 2.
- **Week 2 (Dec 28–Jan 3):** stages 3 and 4. The PC side starts stage 6, and stage 7 begins when the Nollie arrives.
- **Week 3 (Jan 4–10):** stage 5 and stage 8. The real-light checks for stage 4 happen this week, **at home**.
- **Week 4 (Jan 11–17):** stages 9 and 10.
- **Stage 11** happens when the owner is happy. It doesn't have to be before the owner leaves home, since the old version keeps running
  the house.

What **has to** be done before leaving: stages 6–7 (the PC works on its own) and the stage 4 checks outside, because the
house lights can only be checked in person.

## 5a. How the beta borrows a set (the stage 1 contract)
> **Changed in stage 4 (2026-12-20):** the beta now borrows over a private socket instead of these web calls
> (`lender.py`, armed by `beta/lend.sh`; see `beta/REBUILD-STAGE-4.md`). The rules below still hold: today's version
> is in charge, sends nothing to a lent set, and a loan ends on its own. The web routes stay on :8080 for now, unused.
- **Today's version (:8080) is in charge.** The beta **borrows** a set from it, and the loan runs out on its own.
- **Server to server.** The beta's *server* makes these calls, not its pages: :8080 refuses changes from another site's
  pages.
  - `POST /api/handoff/take {"set": "<set id>", "minutes": 30}` borrows the set, or renews the loan if it already has it.
  - `POST /api/handoff/give-back {"set": "<set id>"}`, or `{"all": true}`, hands it back.
  - `GET /api/handoff` lists what's borrowed, with each loan's end time.
- **The loan ends 30 minutes after the last renew**, and :8080 enforces that itself. The beta renews while it's being
  used. If a renew fails (:8080 restarted, or the loan ran out), the beta must stop driving those lights at once.
  Loans live only in memory, so a restart or deploy of :8080 hands every set back.
- **While a set is borrowed, :8080 sends nothing to its lights.** That covers show frames, hand-backs and their
  repeats, by-hand commands, scenes, schedule rules, Tuya tests and state reads. A Tuya light's connection is closed so
  the beta can connect. A show covering several sets keeps playing on the sets that aren't borrowed. Schedule rules skip
  borrowed lights quietly, with one line in the activity log, and don't count it as a failure.
- **The loan covers the lights placed on the set when it was lent.** Moving a light on the layout during the loan
  changes nothing until the set is given back.
- **At give-back,** a show still playing picks the lights up again, and a scene that was up is painted again. Otherwise
  the lights stay as the beta left them, so **before giving a set back, the beta puts its lights back the way it found
  them**, and it keeps the house rules (the Snowman Light never goes bright white). A Tuya light lent mid-show is put
  back the way it was before that show by the next show here that uses it.
- **Every page of :8080** shows a bar: *"The beta is in control of <set>."* Its **Take it back now** button ends the
  loan from :8080's side.

## 6. Rules that carry over
- **The Snowman Light (.69)** never goes bright white unless set by hand. Error and fallback paths draw black.
- **Tuya:** no unattended "on" at night. A light that refuses a show is retried, and a light that's off at the wall
  switch is "not answering," not an error.
- **Never print or show** Tuya local keys or the Govee key. The owner types keys in themself.
- **No tests against the live app on :8080**, because it drives the real lights. Use the sealed copy, and the beta's
  copy of the data.
- **Deploys only with the owner's OK**, and note what's playing first.
- The light drivers stay as separate pieces, so a new brand is one new piece.

## 7. Working with the Windows agent
- **Code:** the desktop version lives in a **public GitHub repo** the owner made (2026-12-21): the engine, this plan,
  the PC link and the PC program. The server's own code stays on the server. `tools/export-desktop.sh` copies the
  server's parts over with personal details taken out, and refuses if any are left. Uploads happen only when the
  owner says so.
- **Who changes what:** the Windows agent owns `pc/` and `PC-REQUESTS.md`, on its branch `windows-agent`. The server
  agent owns everything else: the engine, the show format, the screens (`web/`), the docs and the tools. Its updates go
  to `main` and overwrite those files. If the PC needs a change there, it's asked for in `PC-REQUESTS.md`, not made on
  the side, so the two never conflict.

## 8. Assumptions (all confirmed by the owner, 2026-12-20)
- **"Music on the PC":** assumed to mean music apps (Spotify, YouTube Music...), not game sound. Windows can listen to
  just chosen apps.
- **Giving control back:** the button, plus giving control back on its own after 30 minutes with nothing happening in
  the beta, so a set never stays paused by mistake.
- **Device support:** the Apex 7 and Model O are widely supported by OpenRGB. The **GMMK 3** and **Model O Eternal**
  are newer, so their support isn't known yet. If OpenRGB can't drive one: first check OpenRGB's newest test build. If
  it still isn't there, the Windows agent records what the maker's own app sends to the device, and writes a driver for
  it **in Showstopper's PC program**, not in a private copy of OpenRGB, so there's no copy to keep up to date. It sends
  only color commands, never firmware or "save to the device" commands. It can be offered to OpenRGB afterward.
- **Immersive mode and movies:** Netflix and similar apps block screen capture, so the lights may go dark during them.
  Games and YouTube are fine.
- **The Nollie** has no built-in colors. The fans are dark until the PC program (or OpenRGB) is running.

## 9. Risks
- **The rewrite misses a hard-won fix** (Tuya quirks, retries, white handling). Defense: stage 2's exact color match,
  stage 5's side-by-side test, and the house rules in section 6 written into tests.
- **Two versions on the same lights.** Defense: the set-by-set handoff (stage 1) comes before the beta can drive anything.
- **Real-light checks need the owner at home.** Defense: they're on the calendar for week 3, before the owner leaves home.
