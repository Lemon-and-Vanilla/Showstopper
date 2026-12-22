# The screens (`web/`)

The same screens the house server shows on :8080: plain TypeScript, built with Vite, no framework. They're the server
agent's; `web/`, `package.json`, `package-lock.json`, `tsconfig.json` and `vite.config.ts` are replaced on every update.
PC-only screens (the gaming tab) go in `pc/`. If one needs a hook in `web/`, ask in `PC-REQUESTS.md`.

## Build

Needs Node 22.

    npm ci
    npm run build      # type check, then web/ -> static/

`npm run dev` serves them on port 5173 and passes `/api` and `/media` to `127.0.0.1:8080` (see `vite.config.ts`).

## How they talk

The screens hold no lights, layout, shows or photos. Everything comes from whatever serves the page, through `api()` in
`web/src/app.ts`: relative addresses (`/api/...`, `/media/...`), JSON both ways, and `{"error": "plain words"}` with a
4xx or 5xx status when something fails. So the PC program has to answer these addresses itself for the PC's set, from
the same origin as the page.

The shapes the screens expect are in `web/src/types.ts` and `web/src/globals.d.ts`. The effects list is
`engine/src/effects.json`.

`GET /api/version` with `"pc": true` in it shows a "My setup" link to `/setup` in the sidebar. A light of kind `pc` is
labelled "PC".

The addresses they use (`{}` is an id; list made by `tools/export-desktop.sh` from the code):

- `/api/alerts`
- `/api/audio`
- `/api/audio/sync-test`
- `/api/automations`
- `/api/automations/{}`
- `/api/automations/{}/run`
- `/api/backups`
- `/api/backups/{}/download`
- `/api/backups/{}/restore-show`
- `/api/backups/{}/shows`
- `/api/beta/give-back`
- `/api/beta/refresh`
- `/api/beta/take`
- `/api/client-log`
- `/api/colors`
- `/api/control`
- `/api/devices`
- `/api/devices/{}`
- `/api/devices/{}/control`
- `/api/devices/{}/ignore`
- `/api/devices/{}/meta`
- `/api/devices/{}/state`
- `/api/effects`
- `/api/effects/previews`
- `/api/find-lights`
- `/api/groups`
- `/api/handoff/give-back`
- `/api/health`
- `/api/health/check`
- `/api/ignored`
- `/api/ignored/{}`
- `/api/layout`
- `/api/layout/background`
- `/api/live`
- `/api/location`
- `/api/player`
- `/api/player/frame`
- `/api/player/play`
- `/api/player/render`
- `/api/player/seek`
- `/api/player/stop`
- `/api/playlists`
- `/api/playlists/next`
- `/api/playlists/stop`
- `/api/playlists/{}`
- `/api/playlists/{}/play`
- `/api/presets`
- `/api/presets/{}`
- `/api/scenes`
- `/api/scenes/from-show`
- `/api/scenes/held`
- `/api/scenes/try`
- `/api/scenes/try/stop`
- `/api/scenes/{}`
- `/api/scenes/{}/apply`
- `/api/scenes/{}/off`
- `/api/settings`
- `/api/shows`
- `/api/shows/area`
- `/api/shows/import`
- `/api/shows/{}`
- `/api/shows/{}/analysis`
- `/api/shows/{}/analyze`
- `/api/shows/{}/audio`
- `/api/shows/{}/autoshow`
- `/api/shows/{}/bars`
- `/api/shows/{}/export`
- `/api/shows/{}/versions`
- `/api/shows/{}/versions/{}/restore`
- `/api/states`
- `/api/stats`
- `/api/version`
- `/media/<file>`
- `/media/sync-test-60.wav`
