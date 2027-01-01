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
  old streak-era v1 records are cleared on first load). Only completed five-round runs with a
  positive score enter the live leaderboard.

### Live players

The landing screen and in-game top bar show how many players are online right now. There is no
backend: each open tab sends a small heartbeat every 10 seconds over WebSocket to the public
EMQX MQTT broker (`wss://broker.emqx.io:8084/mqtt`, topic `isotherm/presence/v1/online`), and
counts distinct peers heard from in the last 32 seconds (plus itself). The badge is hidden if
the broker cannot be reached, and no personal data is sent — only a random per-tab id.

### Live leaderboard

The landing screen, in-game top bar and run summary all feed into a live leaderboard for the
**best full five-round run** (the settled `base total × grade multiplier`, up to 10,000):

- **Identity is the name only.** One row per name, matched case-insensitively after whitespace
  and unicode normalisation; the highest score for that name wins. There are no accounts, so
  two players using the same name share a row, and renaming starts a new row (the old one stays
  until it rolls off).
- **Three boards.** Today resets at 00:00 UTC, This week resets Monday 00:00 UTC, and All-time
  keeps the best retained score. A run counts toward the UTC day/week in which it finishes.
  Ties share a rank using standard competition ranking (1, 2, 2, 4).
- **Where it appears.** A compact top-three preview with Today / This week / All-time pills sits
  below the Start button on the landing screen. In game, the live dot pill in the top bar shows
  the player count and today's saved rank (or `—` when unranked) and opens the full board.
  Completing a full run adds your Today rank, gap to the next place and All-time rank to the
  summary. The full-screen overlay shows a top-three podium and the top 50, pinning your own
  row below the list when you are outside the top 50. Opening the overlay during a guessing
  round pauses the 45-second timer and ignores the `Enter` shortcut until it closes.
- **How it travels.** Still no backend: the browser connects to the same public EMQX broker
  (`wss://broker.emqx.io:8084/mqtt`) with a second MQTT WebSocket. Each period keeps one
  **retained** message per name under `isotherm/leaderboard/v1/score/{a|d|w}/...` with a compact
  JSON payload (`v`, `n`, `s`, `r`, `t`). Clients subscribe to `a/+`, today's `d/{date}/+`,
  this week's `w/{monday}/+` and a non-retained sync topic; on subscribe they receive the current
  retained values immediately, keep only the highest valid score per name (1–10,000, exactly 5
  rounds), and publish improvements. At UTC midnight/Monday the client unsubscribes from the
  expired topics and clears those boards.
- **How it stays reliable.**
  - **Self-healing retained data.** On every (re)connect the client keeps its last-seen rows on
    screen, waits about 1.2 seconds for the broker's retained batch and peer sync replies, then
    publishes retained copies of only the entries that connection has not confirmed at an equal
    or higher score (top 50 per board plus your own). A returning visitor with a cache therefore
    rebuilds rows the broker lost, and a cached score beats a lower value the broker still has.
    Confirmed rows are never overwritten with lower values.
  - **Offline submissions and anti-entropy.** Runs finished offline stay queued in memory and
    `localStorage`, appear immediately in the UI, and are published after reconnect. Sync
    requests are randomised, coalesced and rate-limited once per 15 seconds; every live client
    also asks peers to re-announce every 2 minutes and whenever the full overlay opens. The
    last-seen cache is flushed when the page hides or unloads.
  - **Dead-link detection and recovery.** A 12-second CONNECT/SUBSCRIBE watchdog and an 8-second
    ping-reply watchdog close half-dead sockets and reconnect with jittered backoff (1–15s), so
    the badge cannot sit on “Live” over a silent link. While offline the overlay keeps the last
    seen board and offers **Retry now** to skip the backoff.
- **Best-effort by design.** There is no server authority and no database: scores and names
  are client-supplied, so anyone can publish a fake score or use another name, and the public
  broker may drop retained messages at any time. A brand-new device cannot rebuild a wiped board
  if no cached or online player has those rows yet. The board is labelled simply “Live” and makes
  no promise of permanence. Only the display name, score and completion timestamp are published
  — no device ids, locations or other personal data.

Map controls: drag to pan, pinch or scroll to zoom, tap to place a pin, drag the pin to
fine-tune (it floats above your finger on touch screens). Keyboard: `Enter` locks in or moves
to the next round when focus is not on a control.

### Sound effects

Every cue is synthesized in the browser with the Web Audio API — no audio files to download and
no network requests:

- a short rising phrase when a run starts;
- a score-aware chime when a guess is locked in (brighter for 850+, softer for lower scores, a
  low bump for an empty guess);
- one soft beep for each of the final five seconds;
- a grade-dependent fanfare for completed runs on the summary, or a gentler two-note phrase for
  an early end. Zero-round runs stay silent.

Sound is on by default. Toggle it with the speaker button on the landing screen or in the
leaderboard overlay header, or press `M` anywhere outside a text field. The choice is saved as
`isotherm.sound.v1` in `localStorage`. The `AudioContext` is created lazily inside the first
click or key press to respect browser autoplay rules, and every audio failure is swallowed so
sound can never block the game.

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
  refresh fails, the game keeps playing on that device's last recorded snapshot and says so.
  If Open-Meteo rate-limits a first-time visitor who has no cached snapshot yet, the game falls
  back to a bundled snapshot of real recorded readings for all 450 places (Open-Meteo
  Historical Forecast API, 2026-12-31 12:00 UTC, `src/data/fallbackSnapshot.json`), shows its
  recorded timestamp, and still lets the player start. The bundled fallback is not written to
  the live cache; other failures with no cache still show the retryable weather error.
- Targets are whole-degree integers that actually occur in the snapshot (within −50…50 °C),
  avoiding the previous three targets whenever possible.
- Heatmap texture is baked in the browser from the same bilinear field used for scoring.

Weather data by Open-Meteo (CC BY 4.0). Map outlines from Natural Earth via `world-atlas`.

## Tests

```bash
npm test                             # Vitest unit tests (grid maths, projection/framing, scoring, grades, targets, weather, names, MQTT, presence, leaderboard rules + client)
npx playwright install chromium      # once, if Chromium is not already available
npm run test:e2e                     # Playwright: desktop + Pixel 7, weather + MQTT mocked
```

The E2E suite mocks the Open-Meteo endpoint with a deterministic synthetic planet and the
broker with an in-memory MQTT server (QoS 0, wildcards, retained messages, unsubscribe and
presence), so tests are hermetic. It covers a full round (pin → lock in → heatmap → next round
→ end run → menu), name entry (required, remembered in `localStorage`), grade chips and the
settled run multiplier (including incomplete early-ended runs earning no letter grade and
legacy v1 records being cleared), the live-player count in both placements and its hidden
state when the broker fails, the five-round cap and summary, timer auto-submit, the weather
error/retry path, rate-limit handling, the stale-cache fallback, and playing a first round on
the bundled last-recorded readings when a rate limit hits a cold visitor with no cache. The full-round test also
checks that the pin's reading is taken at the latitude under the tapped pixel and that the
reveal camera keeps the pin, nearest match and their labels clear of the result sheet.

Leaderboard E2E coverage adds a shared two-context mock broker to verify the landing preview,
top-three podium with ties, tab keyboard navigation, focus trap/restore, the top-50 cap with a
pinned own row, a full five-round run publishing retained scores to another tab in real time,
early-ended runs posting nothing, the overlay pausing the timer, and recovering from a broker
outage with the last-seen board and **Retry now**. Unit tests cover cache re-seeding, never
overwriting higher confirmed scores, handshake and ping/pong watchdogs, periodic sync, cache
flush and the sound cue design. Sound E2E tests count real `OscillatorNode` starts to verify
start, round and summary cues, plus mute toggling, the `M` shortcut and preference persistence.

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
  App.tsx                  game phases, timer, run + stats state, leaderboard wiring
  components/              Landing, HUD, ResultSheet, SummaryModal, MapCanvas, Leaderboard* overlays, SoundToggle, icons
  audio/                   Web Audio sound cue design + engine
  game/                    scoring, grades + run settlement, target selection, storage, player names, run limits, types
  leaderboard/             UTC periods, topic protocol + validation, ranking, local cache
  weather/                 grid maths, Open-Meteo batching client, bundled rate-limit fallback
  net/                     tiny MQTT 3.1.1 codec, presence client, reliable leaderboard client
  hooks/                   usePresence, useLeaderboard, useSound, useNow
  map/                     Three.js scene, base map texture, heatmap texture + shaders
  data/places.ts           overlay labels
  data/fallbackSnapshot.json  real recorded readings for rate-limited cold starts
  styles.css               design tokens and mobile-first layout
tests/                     Vitest unit tests
e2e/                       Playwright specs + mocked weather and shared in-memory MQTT broker
```
