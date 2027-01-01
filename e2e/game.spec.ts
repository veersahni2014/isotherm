import { test, expect, type Page } from '@playwright/test';
import type { GeoPoint } from '../src/game/types';
import { scoreGuess } from '../src/game/scoring';
import { defaultView, screenToLatLon } from '../src/map/view';
import { clampPinLat } from '../src/weather/grid';
import { buildMockSnapshot, mockOpenMeteo } from './weatherMock';

const snapshot = buildMockSnapshot();
const BATCH_COUNT = 5;

/** The objective card renders negative numbers with a true minus sign. */
function readTargetText(text: string): number {
  return Number(text.replace('−', '-').trim());
}

/**
 * The geographic point under a pixel of the untouched map, using the exact
 * same view maths as the app (src/map/view.ts).
 */
function pointAt(
  viewport: { width: number; height: number },
  x: number,
  y: number,
): GeoPoint {
  const geo = screenToLatLon(defaultView(viewport.width / viewport.height), viewport, x, y);
  return { lat: clampPinLat(geo.lat), lon: geo.lon };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * After the reveal camera move settles, the pin, the nearest match and both
 * of their labels must sit inside the map area that the result sheet leaves
 * visible (the sheet is a bottom sheet or a centred card in every E2E project).
 */
async function expectRevealClearOfSheet(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const box = (selector: string): Box => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    };
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      sheet: box('.result-sheet'),
      items: {
        pin: box('.map-pin'),
        match: box('.map-match'),
        pinLabel: box('.map-pin__label'),
        matchLabel: box('.map-match__label'),
      },
    };
  });

  for (const [name, box] of Object.entries(layout.items)) {
    expect(box.top, `${name} stays below the top of the screen`).toBeGreaterThanOrEqual(0);
    expect(box.left, `${name} stays inside the left edge`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${name} stays inside the right edge`).toBeLessThanOrEqual(layout.width);
    expect(box.bottom, `${name} stays above the result sheet`).toBeLessThanOrEqual(layout.sheet.top - 2);
  }
  // And the sheet really does cover the bottom part of the viewport.
  expect(layout.sheet.bottom).toBeGreaterThan(layout.height - 60);
}

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function waitForMenuReady(page: Page): Promise<void> {
  const start = page.locator('.landing__start');
  await expect(start).toBeVisible();
  await expect(start).toHaveText('Start a run', { timeout: 30_000 });
  await expect(start).toBeEnabled();
}

test.describe('Isotherm', () => {
  test('plays a round, reveals the heatmap, advances, and ends the run', async ({
    page,
  }, testInfo) => {
    const errors = collectPageErrors(page);
    const isMobile = testInfo.project.name === 'mobile';
    // Fixed RNG so the round's target is the same on every run of this test.
    await page.addInitScript(() => {
      Math.random = () => 0.42;
    });
    const weather = await mockOpenMeteo(page);

    await page.goto('/');
    await waitForMenuReady(page);
    expect(weather.getRequestCount()).toBe(BATCH_COUNT);
    await expect(page.getByRole('heading', { name: 'ISOTHERM' })).toBeVisible();
    await expect(page.locator('.landing__live')).toContainText('Live snapshot');

    // Start a run.
    await page.locator('.landing__start').click();
    await expect(page.locator('.landing')).toHaveCount(0);
    await expect(page.locator('.objective')).toBeVisible();
    await expect(page.locator('.score-chip__round')).toHaveText('R1');
    const target = readTargetText(await page.locator('.objective__num').innerText());
    expect(Number.isInteger(target)).toBe(true);
    expect(target).toBeGreaterThanOrEqual(-50);
    expect(target).toBeLessThanOrEqual(50);

    // No pin yet: an action is required.
    const lockButton = page.locator('.lock-button');
    await expect(lockButton).toBeDisabled();
    await expect(lockButton).toHaveText('Place a pin first');

    // Place a pin away from the equator (up and to the left of centre) so the
    // test proves the pin's reading is taken at the latitude under the pixel.
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('Expected a fixed viewport in tests.');
    const cx = Math.round(viewport.width * 0.42);
    const cy = Math.round(viewport.height * 0.32);
    if (isMobile) {
      await page.touchscreen.tap(cx, cy);
    } else {
      await page.mouse.click(cx, cy);
    }
    await expect(page.locator('.map-pin')).toHaveClass(/is-visible/);
    await expect(lockButton).toBeEnabled();
    await expect(lockButton).toContainText('Lock in guess');

    // Before lock-in the pin tip sits exactly where the player tapped.
    const pinAt = await page.locator('.map-pin').evaluate((element) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return { x: matrix.m41, y: matrix.m42 };
    });
    expect(pinAt.x).toBeCloseTo(cx, 0);
    expect(pinAt.y).toBeCloseTo(cy, 0);

    // Lock in and compare against the same scoring function the game uses.
    const tapped = pointAt(viewport, cx, cy);
    const expected = scoreGuess(snapshot, target, tapped);
    expect(expected.noPin).toBe(false);
    await lockButton.click();

    const sheet = page.locator('.result-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.locator('.objective')).toHaveCount(0);
    await expect(page.locator('.result-total')).toHaveAttribute(
      'aria-label',
      `${expected.total} out of 1000 points`,
    );
    await expect(page.locator('.result-total__num')).toHaveText(String(expected.total));
    await expect(page.locator('.breakdown__row').nth(0)).toContainText(`/ 700`);
    await expect(page.locator('.breakdown__row').nth(0)).toContainText(
      String(expected.temperaturePoints),
    );
    await expect(page.locator('.breakdown__row').nth(1)).toContainText(
      String(expected.distancePoints),
    );
    await expect(page.locator('.map-pin')).toHaveClass(/is-revealed/);
    await expect(page.locator('.map-match')).toHaveClass(/is-visible/);
    await expect(page.locator('.map-connector')).toHaveClass(/is-visible/);
    await expect(page.locator('.map-pin__label')).toHaveText(
      `${expected.pinReading! < 0 ? '−' : ''}${Math.abs(expected.pinReading!)}°C`,
    );
    await expect(sheet.locator('.legend__bar')).toBeVisible();

    // The canvas should have painted by the time the reveal finishes.
    await page.waitForTimeout(1700);
    const canvasSize = await page.locator('canvas.map-canvas').evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      return { width: canvas.width, height: canvas.height };
    });
    expect(canvasSize.width).toBeGreaterThan(100);
    expect(canvasSize.height).toBeGreaterThan(100);

    // Once the reveal camera move has settled, the pin, nearest match and
    // their labels are all in the map area the result sheet leaves visible.
    await expectRevealClearOfSheet(page);

    // Next round: fresh target, cleared pin, reset controls.
    await sheet.getByRole('button', { name: 'Next round' }).click();
    await expect(page.locator('.result-sheet')).toHaveCount(0);
    await expect(page.locator('.score-chip__round')).toHaveText('R2');
    await expect(page.locator('.score-chip__score')).toContainText(
      expected.total.toLocaleString('en-US'),
    );
    await expect(page.locator('.objective')).toBeVisible();
    await expect(page.locator('.map-pin')).not.toHaveClass(/is-visible/);
    await expect(page.locator('.map-match')).not.toHaveClass(/is-visible/);
    await expect(page.locator('.lock-button')).toBeDisabled();
    const nextTarget = readTargetText(await page.locator('.objective__num').innerText());
    expect(nextTarget).not.toBe(target);

    // End the run and inspect the summary.
    await page.locator('.end-button').click();
    const summary = page.locator('.summary');
    await expect(summary).toBeVisible();
    await expect(summary).toHaveAttribute('role', 'dialog');
    await expect(page.locator('.summary__title')).toHaveText('One temperature down.');
    await expect(page.locator('.summary__total-num')).toHaveText(
      expected.total.toLocaleString('en-US'),
    );
    await expect(page.locator('.summary__cell').nth(0)).toContainText('1');
    await expect(page.locator('.summary__cell').nth(2)).toContainText(String(expected.total));
    if (expected.total > 0) {
      await expect(page.locator('.best-badge')).toBeVisible();
    } else {
      await expect(page.locator('.best-badge')).toHaveCount(0);
    }

    // Records persist to localStorage.
    const stats = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('isotherm.stats.v1') ?? 'null'),
    );
    expect(stats).toEqual({
      bestScore: expected.total,
      bestStreak: expected.total >= 700 ? 1 : 0,
      bestRound: expected.total,
      runsPlayed: 1,
    });

    // Back to the menu: best score is now shown and cached weather is reused.
    await summary.getByRole('button', { name: 'Back to menu' }).click();
    await waitForMenuReady(page);
    expect(weather.getRequestCount()).toBe(BATCH_COUNT);
    if (expected.total > 0) {
      await expect(page.locator('.stat').nth(0)).toContainText(
        expected.total.toLocaleString('en-US'),
      );
    }

    // Reloading uses the fresh cached snapshot without hitting the network.
    await page.reload();
    await waitForMenuReady(page);
    expect(weather.getRequestCount()).toBe(BATCH_COUNT);
    expect(errors).toEqual([]);
  });

  test('auto-submits an empty guess at time-up and lets the player play again', async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    // Run the countdown 40× faster so the 45-second timer expires in ~1.1s.
    await page.addInitScript(() => {
      const realNow = performance.now.bind(performance);
      performance.now = () => realNow() * 40;
    });
    await mockOpenMeteo(page);

    await page.goto('/');
    await waitForMenuReady(page);
    await page.locator('.landing__start').click();
    await expect(page.locator('.score-chip__round')).toHaveText('R1');

    // Do nothing: the timer should lock in a zero-point round on its own.
    const sheet = page.locator('.result-sheet');
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.result-total')).toHaveAttribute('aria-label', '0 out of 1000 points');
    await expect(sheet).toContainText('No pin was placed before the timer ran out.');
    await expect(page.locator('.map-pin')).not.toHaveClass(/is-visible/);
    await expect(page.locator('.map-match')).not.toHaveClass(/is-visible/);
    await expect(page.locator('.end-button')).toBeVisible();

    // A second empty round, then end the run.
    await sheet.getByRole('button', { name: 'Next round' }).click();
    await expect(page.locator('.result-sheet')).toHaveCount(0);
    await expect(page.locator('.score-chip__round')).toHaveText('R2');
    await expect(page.locator('.result-sheet')).toBeVisible({ timeout: 10_000 });
    await page.locator('.end-button').click();

    const summary = page.locator('.summary');
    await expect(summary).toBeVisible();
    await expect(page.locator('.summary__title')).toHaveText('2 temperatures down.');
    await expect(page.locator('.summary__total-num')).toHaveText('0');
    await expect(page.locator('.summary__cell').nth(0)).toContainText('2');
    await expect(page.locator('.best-badge')).toHaveCount(0);

    // Play again starts a fresh run at round 1.
    await summary.getByRole('button', { name: 'Play again' }).click();
    await expect(summary).toHaveCount(0);
    await expect(page.locator('.score-chip__round')).toHaveText('R1');
    await expect(page.locator('.objective')).toBeVisible();
    await expect(page.locator('.lock-button')).toBeDisabled();

    expect(errors).toEqual([]);
  });

  test('shows a weather error and recovers when the player retries', async ({ page }) => {
    const errors = collectPageErrors(page);
    // The first load exhausts all 5 batches (×3 attempts) and fails.
    await mockOpenMeteo(page, { shouldFail: (attempt) => attempt <= BATCH_COUNT * 3 });

    await page.goto('/');
    const start = page.locator('.landing__start');
    await expect(page.locator('.weather-note--error')).toBeVisible({ timeout: 20_000 });
    await expect(start).toBeDisabled();
    await expect(start).toHaveText('Weather unavailable');

    await page.getByRole('button', { name: 'Try again' }).click();
    await waitForMenuReady(page);
    await expect(page.locator('.weather-note--error')).toHaveCount(0);
    await expect(page.locator('.landing__live')).toContainText('Live snapshot');

    expect(errors.filter((message) => !message.includes('500'))).toEqual([]);
  });

  test('falls back to a stale cached snapshot when the refresh fails', async ({ page }) => {
    const errors = collectPageErrors(page);
    const stale = buildMockSnapshot(Date.now() - 60 * 60 * 1000);
    await page.addInitScript((value) => {
      window.localStorage.setItem('isotherm.snapshot.v1', JSON.stringify(value));
    }, stale);
    await mockOpenMeteo(page, { failStatus: 503 });

    await page.goto('/');
    const start = page.locator('.landing__start');
    await expect(page.locator('.weather-note--stale')).toBeVisible({ timeout: 20_000 });
    await expect(start).toBeEnabled();
    await expect(start).toHaveText('Start a run');

    // Starting re-attempts the refresh and still begins a run with the cache.
    await start.click();
    await expect(page.locator('.objective')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.score-chip__round')).toHaveText('R1');

    expect(errors.filter((message) => !message.includes('503'))).toEqual([]);
  });

  test('reports a rate-limited forecast without retrying every batch', async ({ page }) => {
    const errors = collectPageErrors(page);
    const weather = await mockOpenMeteo(page, { failStatus: 429 });

    await page.goto('/');
    const note = page.locator('.weather-note--error');
    await expect(note).toBeVisible({ timeout: 20_000 });
    await expect(note).toContainText('rate limit reached');
    await expect(note).toContainText('Try again after');
    await expect(page.locator('.landing__start')).toBeDisabled();
    await expect(page.locator('.landing__start')).toHaveText('Weather unavailable');

    // Only the initial worker pool went out: the remaining batches were not
    // dispatched and nothing was retried on the short backoff schedule.
    expect(weather.getRequestCount()).toBeGreaterThan(0);
    expect(weather.getRequestCount()).toBeLessThan(BATCH_COUNT);

    expect(errors.filter((message) => !message.includes('429'))).toEqual([]);
  });

  test('falls back to the cache when the live refresh is rate-limited', async ({ page }) => {
    const errors = collectPageErrors(page);
    const stale = buildMockSnapshot(Date.now() - 60 * 60 * 1000);
    await page.addInitScript((value) => {
      window.localStorage.setItem('isotherm.snapshot.v1', JSON.stringify(value));
    }, stale);
    await mockOpenMeteo(page, { failStatus: 429 });

    await page.goto('/');
    const note = page.locator('.weather-note--stale');
    const start = page.locator('.landing__start');
    await expect(note).toBeVisible({ timeout: 20_000 });
    await expect(note).toContainText('rate limit reached');
    await expect(start).toBeEnabled();
    await expect(start).toHaveText('Start a run');

    await start.click();
    await expect(page.locator('.objective')).toBeVisible({ timeout: 20_000 });

    expect(errors.filter((message) => !message.includes('429'))).toEqual([]);
  });
});
