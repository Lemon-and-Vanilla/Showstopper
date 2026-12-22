# The PC program and the server (stage 8)

**Status:** built on the beta only (`beta/src/pc.rs`), not live. The Windows agent accepted it on 2026-12-21 and asked
for `fixtures` in the hello and the whole song analysis; both are in, and the PC program connects to the beta. Left: the check at home. Change
anything below by asking, the same way as for the engine (docs/PLAN.md section 7).

## What it has to do (docs/PLAN.md, stage 8)

- The house tabs show online or offline. Without Tailscale they say *"No connection to the server."*
- A house show includes the PC only when the PC set is picked for that show.

## How

**The PC always asks; the server never connects to the PC.** That way it works through the Windows firewall, from away over Tailscale, and with no address to keep up to date. Everything is plain HTTP and JSON on the server's port
(the beta's :8081 now, :8080 after the switch-over), the same API the browser uses.

**The PC plays the show itself.** Server and PC run the same engine, so the server only says *which show, and from
when*. The PC fetches the show (`GET /api/shows/{id}`) and its song's beats and loudness (`GET /api/pc/analysis/{id}`) and draws
it on its own lights.

### Online or offline

The PC asks `GET /api/version` every few seconds. If there's no answer within about 3 s, the house tabs show *"No
connection to the server."* Once it answers again, they show everything, as in the browser.

### 1. Hello

`POST /api/pc/hello` `{"name": "Gaming PC", "lights": ["<light id>", ...], "fixtures": [<layout light>, ...]}` → `{"ok": true, "server_ms": <ms>}`

- `name`: letters, digits, spaces, `-` or `_`, up to 40.
- `lights`: the ids of the PC's lights as they appear in the server's lights list (`GET /api/devices`).
- `fixtures` (may be left out): each light as the PC draws it: `{"id", "name", "deviceId", "type": "string", "count",
  "perLight", "size", "points", "segCounts", "handles"}`. `deviceId` must be one of `lights`. Ids: letters, digits,
  `-`, `_`, up to 60. `handles` (up to 100 `[x, y]` pairs) is kept as it is and used for nothing. Anything else in it is
  dropped. One that isn't drawn right, or whose light isn't in `lights` (unplugged), is left out, and the answer
  names it: `"skipped": ["<fixture id>", ...]`. The other lights still join.
  - A light the server doesn't know yet is added with kind `pc`, room "PC", and placed in the set **"PC"** (id `vpc`,
    made if it isn't there). A show includes it once the owner picks that set.
  - A light it knows is left alone: its name, place and bulb count are the house's from then on. If its bulb count
    changed on the PC, keep spreading the server's bulbs over the real ones, or have the owner remove the light on the
    house's Lights tab: the next hello adds it afresh.
  - A light the owner chose to **ignore** stays out. An id that belongs to a house light is never taken over.
- Sending the hello again is harmless, so always send `fixtures`. "Refresh the copy" on the beta drops the PC's lights;
  `next` then answers 404, and the hello that follows puts them back.
- Send it at start, and again whenever the lights change or `next` answers 404 (the server restarted).

`GET /api/pc` → `{"pcs": [{"name", "lights", "online"}]}`, where `online` means asked within the last 15 s. The house
screens can use it to show that the PC is there. In the house's lights list (`GET /api/devices`), a light of kind
`"pc"` shows `"state": {"online": true, "pc": "Gaming PC"}` while its PC is online, and `{"online": false, "pc": null}` otherwise ("PC is off", not a fault):
the server never drives a PC light itself.

The server can't change a PC light: its switches on the house's Lights tab answer "This light is on the PC. Change it
in Showstopper there."

### A song's whole analysis

`GET /api/pc/analysis/{show id}` → `{"analysis": {"bpm", "beats", "downbeats", "onsets", "duration", "fps", "energy",
"bass", ...} or null}`. It's everything `Music::new` reads. (`/api/shows/{id}/analysis` stays as it is, for the screens:
the loudness is large and they don't use it. Only the beta has the new address, so when copying from :8080 fall back
to the old one on a 404.)

For songs added on the PC, `showstopper_engine::analysis` finds the same beats as the server: `analyze(path, keep)`
needs `ffmpeg` on the PATH; `analyze_samples(full, bass, keep)` takes 16-bit mono samples at 8 kHz, `bass` being the
same song through `lowpass=f=150,lowpass=f=150`.

### The show itself

`GET /api/pc/show/{show id}` → the show **as it's playing now**: with edits that aren't saved yet, and also for the
house's "Test this light", whose show is never saved. When it isn't playing, the saved show. 404 if there is neither.
Only the beta has this address: fall back to `/api/shows/{id}`.

### 2. What to play

`POST /api/pc/next` `{"name": "Gaming PC", "state": <the last answer, or null>}`

The server waits up to 25 s, then answers with what the PC's lights should be doing now. It answers early as soon as
that differs from `state`. Send the next request as soon as an answer comes back, so the PC hears about a change within
about 0.1 s. The answer is one of these:

```json
{"do": "play", "set": "front", "show_id": "9168576e", "rev": 12, "edits": 3, "loop": false, "part": null,
 "start_ms": 1798000000000, "server_ms": 1798000010000}
{"do": "stop", "server_ms": 1798000010000}
```

- **play:** draw that show as if it started at `start_ms` on the server's clock. The position now is
  `(server now − start_ms) / 1000` seconds. `loop` and `part` (a `[from, to]` repeat, or null) are as in the editor. If
  `show_id`, `rev` or `edits` changed, fetch the show again (`edits` goes up when it's edited while it plays, saved
  or not).
- **stop:** the PC's lights go back to what the PC program does on its own.
- **Clock:** the PC works out the gap between its clock and the server's from the hello's `server_ms`, taking half the
  hello's round trip as the way back (`tools/pc_client.py` shows how). Not from a `next` answer: that one waits for a
  change, so its round trip says nothing about the clock. Say hello again every few minutes to keep it fresh. A seek or a pause moves `start_ms` (by more than 150 ms) or changes `do`, so the PC gets a new
  answer.

**When the PC joins:** only for a show playing on the house lights (not an editor preview) whose picked sets include a
set holding one of the PC's lights. That's the same rule the server already uses to give a show its lights, so "the PC
set is picked" means the same thing everywhere.

## Left out on purpose

- **No CORS:** the PC program calls the server from its Rust side (Tauri's HTTP client), not from the page. So the
  server doesn't open its API to other web pages.
- **No passwords:** the same as the browser today (LAN and Tailscale only). If the PC program ever leaves Tailscale,
  this needs revisiting.
- **The PC lights while the PC is playing its own show,** immersive mode, and music on the PC are the PC's own business
  (stage 9). The server only says play or stop.

## Tested (server side)

`pc::tests::a_house_show_reaches_the_pc_only_when_the_pc_set_is_picked`:
- `next` without a hello is refused;
- a bad name is refused;
- the PC shows online;
- a house show without the PC set gives "stop", and so does an editor preview;
- with the PC set picked it gives "play" from the right moment;
- a seek is passed on at once;
- small timing wobbles are not;
- drawn lights join once, in the PC set; a bad drawing, a house light's id and an ignored light are kept out;
- the house's lights list shows the PC's lights online.

Over real HTTP, `tools/pc_client.py` (a stand-in for the PC that prints what it's told) against the beta: it heard
"stop", then "play" of the show started on the house lights at 5 s (it worked out 5.02 s, with an 8 ms clock gap),
then "stop" when the show was stopped.
