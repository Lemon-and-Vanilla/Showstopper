# The PC program and the server (stage 8) · a proposal

**Status:** proposal from the server side, 2026-12-21. Built on the beta only (`beta/src/pc.rs`), and not live. It
needs a yes from the owner or the project manager, and from the Windows agent, before either side builds on it. Change
anything below by asking, the same way as for the engine (docs/PLAN.md section 7).

## What it has to do (docs/PLAN.md, stage 8)

- The house tabs show online or offline. Without Tailscale they say *"No connection to the server."*
- A house show includes the PC only when the PC set is picked for that show.

## How

**The PC always asks; the server never connects to the PC.** That way it works through the Windows firewall, from away over Tailscale, and with no address to keep up to date. Everything is plain HTTP and JSON on the server's port
(the beta's :8081 now, :8080 after the switch-over), the same API the browser uses.

**The PC plays the show itself.** Server and PC run the same engine, so the server only says *which show, and from
when*. The PC fetches the show (`GET /api/shows/{id}`) and its song's beats (`GET /api/shows/{id}/analysis`) and draws
it on its own lights.

### Online or offline

The PC asks `GET /api/version` every few seconds. If there's no answer within about 3 s, the house tabs show *"No
connection to the server."* Once it answers again, they show everything, as in the browser.

### 1. Hello

`POST /api/pc/hello` `{"name": "Gaming PC", "lights": ["<light id>", ...]}` → `{"ok": true, "server_ms": <ms>}`

- `name`: letters, digits, spaces, `-` or `_`, up to 40.
- `lights`: the ids of the PC's lights as they appear in the server's lights list (`GET /api/devices`). How PC lights get
  into that list is for the Windows agent to propose (stage 6/7): one light per device, with its bulbs placed in the PC
  set's layout, like every other light.
- Send it at start, and again whenever the lights change or `next` answers 404 (the server restarted).

`GET /api/pc` → `{"pcs": [{"name", "lights", "online"}]}`, where `online` means asked within the last 15 s. The house
screens can use it to show that the PC is there. In the house's lights list (`GET /api/devices`), a light of kind
`"pc"` shows `"state": {"online": true, "pc": "Gaming PC"}` while its PC is online, and `{"online": false}` otherwise:
the server never drives a PC light itself.

### 2. What to play

`POST /api/pc/next` `{"name": "Gaming PC", "state": <the last answer, or null>}`

The server waits up to 25 s, then answers with what the PC's lights should be doing now. It answers early as soon as
that differs from `state`. Send the next request as soon as an answer comes back, so the PC hears about a change within
about 0.1 s. The answer is one of these:

```json
{"do": "play", "set": "front", "show_id": "9168576e", "rev": 12, "loop": false, "part": null,
 "start_ms": 1798000000000, "server_ms": 1798000010000}
{"do": "stop", "server_ms": 1798000010000}
```

- **play:** draw that show as if it started at `start_ms` on the server's clock. The position now is
  `(server now − start_ms) / 1000` seconds. `loop` and `part` (a `[from, to]` repeat, or null) are as in the editor. If
  `rev` changed, fetch the show again.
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
- the house's lights list shows the PC's lights online.

Over real HTTP, `tools/pc_client.py` (a stand-in for the PC that prints what it's told) against the beta: it heard
"stop", then "play" of the show started on the house lights at 5 s (it worked out 5.02 s, with an 8 ms clock gap),
then "stop" when the show was stopped.
