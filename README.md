# Isotherm

**By Veer Sahni**

A mobile-first, live-weather world-map guessing game. You get a real temperature drawn from
live readings around the globe, you have 45 seconds to pin a place on a flat world map, then a
shader heatmap reveals where that temperature actually is.

Built with React, TypeScript, Vite and Three.js. No backend, no accounts, no API key.

## Run it

Requires Node 20+ (developed on Node 24).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production bundle in dist/
npm run preview    # serve the production build on http://localhost:4173
```

## Deploy

The GitHub repo is connected to **Cloudflare Workers Builds** (service `isotherm`): every push
to `main` builds and deploys automatically to <https://isotherm.veersahni2014.workers.dev>, and
the commit gets a "Workers Builds: isotherm" check. There is no manual deploy step and no
separate CI workflow to maintain. After pushing a change, confirm that check went green and the
new bundle is live.

## How to play

- **Name** — enter a name on the landing screen before starting. It is remembered on this
  device (max 18 characters) and used to greet you in the run summary.
- **Goal** — place your pin where you think the target temperature is. Every region reporting
  that temperature counts; there is no secret source.
- **Timer** — 45 seconds per round. It pauses while the tab is hidden and stops as soon as you
  lock in. When it reaches zero, your current pin is submitted (or an empty guess scores zero).
- **Round scoring** — up to 1,000 base points per round, from temperature alone. The pin's
  interpolated, rounded reading is compared with the target:
  `1000 × max(0, 1 − gap ÷ 25)`. An exact match scores 1,000, one degree off scores 960, and
  the score reaches zero at 25 °C away. Where the pin sits relative to matching ground does
  not affect the score; the reveal map still marks the closest sampled place reporting the
  target as feedback.
- **Grades and the run multiplier** — every round gets a letter grade from its base score.
  At the end of the run, the average base score picks the run's grade, and that grade's
  multiplier is applied **once** to the whole run total (it is never applied per round):

  | Grade | Base score | Multiplier |
  | --- | --- | --- |
  | S+ | 950–1,000 | ×2.00 |
  | S | 850–949 | ×1.75 |
  | A | 750–849 | ×1.50 |
  | B | 650–749 | ×1.30 |
  | C | 550–649 | ×1.15 |
  | D | 450–549 | ×1.00 |
  | E | 300–449 | ×0.85 |
  | F | 0–299 | ×0.70 |

  The HUD shows the base points banked and the current pace grade next to it (e.g. `A ×1.5`).
  The maximum settled run is 10,000 (five perfect rounds × 2).
- **Five-round runs** — a run lasts 5 rounds. After the fifth result the run summary opens
  automatically and settles the total: `base total × grade multiplier`. You can press
  **End run** early: the multiplier still applies to the rounds played (including the sub-1×
  penalty), but only completed five-round runs earn a letter grade and **best grade** credit.
  Your best run, best round, best grade and total runs live in `localStorage` (stats v2; the
  old streak-era v1 records are cleared on first load).

### Live players

The landing screen and in-game top bar show how many players are online right now. There is no
backend: each open tab sends a small heartbeat every 10 seconds over WebSocket to the public
EMQX MQTT broker (`wss://broker.emqx.io:8084/mqtt`, topic `isotherm/presence/v1/online`), and
counts distinct peers heard from in the last 32 seconds (plus itself). The badge is hidden if
the broker cannot be reached, and no personal data is sent — only a random per-tab id.

Map controls: drag to pan, pinch or scroll to zoom, tap to place a pin, drag the pin to
fine-tune (it floats above your finger on touch screens). Keyboard: `Enter` locks in or moves
to the next round when focus is not on a control.

## Live weather

- Data comes straight from the browser to [Open-Meteo](https://open-meteo.com/) (no API key):
  450 points on a 12° grid (30 longitudes × 15 latitudes), fetched in 5 batches of 100
  coordinates with a small concurrency cap and retries.
- Open-Meteo's free tier counts one API call per location, limited to 600 calls/minute,
  5,000/hour and 10,000/day per IP, so one snapshot costs 450 calls. Batches are sized to
  stay inside that budget (even with one retried batch). On a 429 rate-limit response the
  client stops dispatching the remaining batches, surfaces when the quota reopens, and does
  not retry on the short backoff schedule.
- The snapshot is frozen for the whole run and cached in `localStorage` for 30 minutes. If a
  refresh fails, the game falls back to the cached snapshot and tells you it is doing so.
- Targets are whole-degree integers that actually occur in the snapshot (within −50…50 °C),
  avoiding the previous three targets whenever possible.
- Heatmap texture is baked in the browser from the same bilinear field used for scoring.

Weather data by Open-Meteo (CC BY 4.0). Map outlines from Natural Earth via `world-atlas`.

## Tests

```bash
npm test                             # Vitest unit tests (grid maths, projection/framing, scoring, grades + run settlement, targets, weather, names, MQTT + presence)
npx playwright install chromium      # once, if Chromium is not already available
npm run test:e2e                     # Playwright: desktop + Pixel 7, weather + presence mocked
```

The E2E suite mocks the Open-Meteo endpoint with a deterministic synthetic planet and the
presence broker with an in-memory MQTT server, so tests are hermetic. It covers a full round
(pin → lock in → heatmap → next round → end run → menu), name entry (required, remembered in
`localStorage`), grade chips and the settled run multiplier (including incomplete early-ended
runs earning no letter grade and legacy v1 records being cleared), the live-player count in
both placements and its hidden state when the broker fails, the five-round cap and summary,
timer auto-submit, the weather error/retry path, rate-limit handling, and the stale-cache
fallback. The full-round test also checks that the pin's reading is taken at the latitude
under the tapped pixel and that the reveal camera keeps the pin, nearest match and their
labels clear of the result sheet.

Visual QA screenshots at several viewports (desktop, two phones, short landscape, tablet) can be
generated with:

```powershell
# PowerShell
$env:QA = '1'; npx playwright test e2e/visual.spec.ts --project=desktop
# bash
QA=1 npx playwright test e2e/visual.spec.ts --project=desktop
```

Screenshots go to `qa-shots/` unless `QA_OUT` is set.

## Project layout

```
src/
  App.tsx                  game phases, timer, run + stats state
  components/              Landing, HUD, ResultSheet, SummaryModal, MapCanvas, icons
  game/                    scoring, grades + run settlement, target selection, storage, player names, run limits, types
  weather/                 grid maths, Open-Meteo batching client
  net/                     tiny MQTT 3.1.1 codec + presence client (live player count)
  hooks/usePresence.ts     React hook wiring presence to visibility/online events
  map/                     Three.js scene, base map texture, heatmap texture + shaders
  data/places.ts           overlay labels
  styles.css               design tokens and mobile-first layout
tests/                     Vitest unit tests
e2e/                       Playwright specs + mocked weather and presence broker
```
