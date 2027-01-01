import { test, expect, type Page } from '@playwright/test';
import { formatPoints, gradeRun } from '../src/game/grade';
import { periodKeysAt } from '../src/leaderboard/periods';
import {
  encodeScorePayload,
  nameKeyFor,
  scoreTopic,
} from '../src/leaderboard/protocol';
import type { PeriodKeys, PeriodKind } from '../src/leaderboard/types';
import { MockMqttBroker } from './mqttMock';
import { mockOpenMeteo } from './weatherMock';

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

function seedScore(
  broker: MockMqttBroker,
  keys: PeriodKeys,
  period: PeriodKind,
  name: string,
  score: number,
  at = Date.now(),
): void {
  const payload = encodeScorePayload({ name, score, at });
  if (!payload) throw new Error('Test tried to seed an invalid score.');
  broker.publish(scoreTopic(period, keys, nameKeyFor(name)), payload, { retain: true });
}

async function waitForWeatherReady(page: Page): Promise<void> {
  const start = page.locator('.landing__start');
  await expect(start).toBeVisible();
  await expect(start).toHaveText('Start a run', { timeout: 30_000 });
}

/** Landing is ready, a name is entered and the leaderboard has gone live. */
async function waitForHome(page: Page, name: string): Promise<void> {
  await waitForWeatherReady(page);
  await page.locator('#player-name').fill(name);
  await expect(page.locator('.landing__start')).toBeEnabled();
  await expect(page.locator('.lb-preview')).toHaveAttribute('data-status', 'live');
}

async function tapMap(page: Page, isMobile: boolean, x: number, y: number): Promise<void> {
  if (isMobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function playFullRun(page: Page, isMobile: boolean): Promise<number[]> {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Expected a fixed viewport in tests.');
  const cx = Math.round(viewport.width * 0.42);
  const cy = Math.round(viewport.height * 0.32);
  const baseScores: number[] = [];

  for (let round = 1; round <= 5; round += 1) {
    await expect(page.locator('.score-chip__round')).toHaveText(`R${round}/5`);
    await tapMap(page, isMobile, cx, cy);
    await expect(page.locator('.map-pin')).toHaveClass(/is-visible/);
    await page.locator('.lock-button').click();

    const sheet = page.locator('.result-sheet');
    await expect(sheet).toBeVisible();
    const label = await page.locator('.result-total').getAttribute('aria-label');
    baseScores.push(Number.parseInt(label ?? '', 10));
    const next = sheet.locator('.next-button');
    if (round < 5) {
      await next.click();
      await expect(sheet).toHaveCount(0);
    } else {
      await expect(next).toContainText('See summary');
      await next.click();
    }
  }
  return baseScores;
}

test.describe('Live leaderboard', () => {
  test('shows the live top three on the landing page, then an accessible podium overlay', async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const broker = new MockMqttBroker();
    const keys = periodKeysAt(Date.now());

    seedScore(broker, keys, 'today', 'Ada', 9_600);
    seedScore(broker, keys, 'today', 'Kunal', 9_000);
    seedScore(broker, keys, 'today', 'Mira', 9_000);
    seedScore(broker, keys, 'today', 'Leo', 8_300);
    seedScore(broker, keys, 'week', 'Mira', 9_400);
    seedScore(broker, keys, 'week', 'Leo', 8_500);
    seedScore(broker, keys, 'allTime', 'Leo', 9_800);
    seedScore(broker, keys, 'allTime', 'Ada', 9_500);

    await broker.use(page, { peers: ['peer-a'] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page, 'Kunal');

    // Landing preview: top three for Today, with the typed name highlighted.
    const preview = page.locator('.lb-preview');
    await expect(preview.locator('.lb-status')).toHaveText('Live');
    await expect(preview.getByRole('tab', { name: 'Today' })).toHaveAttribute('aria-selected', 'true');
    const miniRows = preview.locator('.lb-mini-row');
    await expect(miniRows).toHaveCount(3);
    await expect(miniRows.nth(0)).toContainText('Ada');
    await expect(miniRows.nth(0)).toContainText('9,600');
    await expect(miniRows.nth(1)).toHaveClass(/is-you/);
    await expect(miniRows.nth(1)).toContainText('Kunal');
    await expect(miniRows.nth(1)).toContainText('You');
    await expect(miniRows.nth(2)).toContainText('Mira');
    await expect(miniRows.nth(2)).toContainText('9,000');
    await expect(preview.locator('.lb-preview__reset')).toContainText('Resets in');

    // Preview tabs switch boards without opening the overlay.
    await preview.getByRole('tab', { name: 'This week' }).click();
    await expect(miniRows.nth(0)).toContainText('Mira');
    await expect(miniRows.nth(0)).toContainText('9,400');
    await preview.getByRole('tab', { name: 'All-time' }).click();
    await expect(miniRows.nth(0)).toContainText('Leo');
    await expect(miniRows.nth(0)).toContainText('9,800');
    await preview.getByRole('tab', { name: 'Today' }).click();

    const previewTrigger = preview.getByRole('button', { name: 'View full leaderboard' });
    await previewTrigger.click();

    const overlay = page.locator('.lb-overlay');
    await expect(overlay).toBeVisible();
    const panel = overlay.locator('.lb-overlay__panel');
    await expect(panel).toHaveAttribute('role', 'dialog');
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    await expect(panel).toHaveAccessibleName('Leaderboard');
    await expect(panel.locator('.lb-overlay__title')).toHaveText('Leaderboard');
    await expect(panel.locator('.lb-overlay__banner')).toHaveCount(0);

    // Focus starts on the close button and stays trapped inside the dialog.
    const close = panel.getByRole('button', { name: 'Close leaderboard' });
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    expect(
      await page.evaluate(() =>
        document.querySelector('.lb-overlay__panel')?.contains(document.activeElement),
      ),
    ).toBe(true);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();

    // Today: podium with a tie for second, then the list starting at #4.
    const currentTab = panel.getByRole('tab', { name: 'Today' });
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');
    await expect(panel.locator('.lb-overlay__reset')).toContainText('Resets in');
    await expect(panel.locator('.lb-overlay__summary')).toContainText('4 players');
    const podium = panel.locator('.lb-podium__item');
    await expect(podium).toHaveCount(3);
    await expect(podium.nth(0)).toContainText('Ada');
    await expect(podium.nth(0)).toContainText('#1');
    await expect(podium.nth(0)).toContainText('9,600');
    await expect(podium.nth(1)).toContainText('Kunal');
    await expect(podium.nth(1)).toContainText('#2');
    await expect(podium.nth(1)).toContainText('You');
    await expect(podium.nth(1)).toHaveClass(/is-you/);
    await expect(podium.nth(2)).toContainText('Mira');
    await expect(podium.nth(2)).toContainText('#2');
    const todayRows = panel.locator('.lb-rows .lb-row');
    await expect(todayRows).toHaveCount(1);
    await expect(todayRows.nth(0)).toContainText('Leo');
    await expect(todayRows.nth(0)).toContainText('4');
    await expect(todayRows.nth(0)).toContainText('8,300');
    await expect(panel.locator('.lb-overlay__foot')).toHaveCount(0); // Kunal is on the podium.

    // A live update reshuffles the podium without reloading.
    broker.publish(
      scoreTopic('today', keys, nameKeyFor('Ivy')),
      encodeScorePayload({ name: 'Ivy', score: 9_300, at: Date.now() }),
    );
    await expect(panel.locator('.lb-overlay__summary')).toContainText('5 players');
    await expect(podium.nth(0)).toContainText('Ada');
    await expect(podium.nth(1)).toContainText('Ivy');
    await expect(podium.nth(1)).toContainText('9,300');
    await expect(podium.nth(2)).toContainText('Kunal');
    await expect(podium.nth(2)).toContainText('#3');
    await expect(todayRows).toHaveCount(2);
    await expect(todayRows.nth(0)).toContainText('Mira');
    await expect(todayRows.nth(1)).toContainText('Leo');

    // Tab keyboard navigation: ArrowRight moves selection and focus to This week.
    await currentTab.focus();
    await page.keyboard.press('ArrowRight');
    const weekTab = panel.getByRole('tab', { name: 'This week' });
    await expect(weekTab).toBeFocused();
    await expect(weekTab).toHaveAttribute('aria-selected', 'true');
    await expect(panel.locator('.lb-overlay__reset')).toContainText('Resets Monday 00:00 UTC');
    await expect(podium.nth(0)).toContainText('Mira');
    await expect(podium.nth(0)).toContainText('9,400');
    await expect(panel.locator('.lb-overlay__foot')).toContainText('Unranked this week');
    await expect(panel.locator('.lb-overlay__foot')).toContainText('Kunal');

    // All-time tab.
    await panel.getByRole('tab', { name: 'All-time' }).click();
    await expect(panel.locator('.lb-overlay__reset')).toHaveText(
      'No reset · best retained full run since launch',
    );
    await expect(podium.nth(0)).toContainText('Leo');
    await expect(podium.nth(0)).toContainText('9,800');
    await expect(panel.locator('.lb-overlay__foot')).toContainText('Unranked all-time');

    // Escape closes the dialog and restores focus to the trigger.
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await expect(previewTrigger).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('keeps the last seen board while the broker is down and reconnects with Retry now', async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const broker = new MockMqttBroker();
    const keys = periodKeysAt(Date.now());
    seedScore(broker, keys, 'today', 'Ada', 9_600);
    seedScore(broker, keys, 'today', 'Kunal', 9_000);
    seedScore(broker, keys, 'today', 'Mira', 9_000);

    const controller = await broker.use(page, { peers: [] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page, 'Kunal');
    await page.locator('.lb-preview').getByRole('button', { name: 'View full leaderboard' }).click();

    const overlay = page.locator('.lb-overlay');
    const panel = overlay.locator('.lb-overlay__panel');
    await expect(overlay).toBeVisible();
    const banner = panel.locator('.lb-overlay__banner');
    await expect(banner).toHaveCount(0);
    await expect(panel.locator('.lb-podium__item')).toHaveCount(3);
    await expect(panel.locator('.lb-overlay__summary')).toContainText('3 players');

    // Simulate a broker outage: sockets drop and immediate reconnects are refused.
    controller.setFail(true);
    controller.disconnect();
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Reconnecting — showing last seen standings.');
    await expect(panel.locator('.lb-status')).toHaveText('Reconnecting');
    await expect(panel.locator('.lb-podium__item')).toHaveCount(3);
    await expect(panel.locator('.lb-overlay__summary')).toContainText('3 players');

    // Recover without reloading: the banner's Retry now skips the backoff.
    controller.setFail(false);
    await banner.getByRole('button', { name: 'Retry now' }).click();
    await expect(panel.locator('.lb-overlay__banner')).toHaveCount(0);
    await expect(panel.locator('.lb-status')).toHaveText('Live');
    await expect(panel.locator('.lb-podium__item')).toHaveCount(3);
    await expect(panel.locator('.lb-podium__item.is-you')).toContainText('Kunal');
    expect(errors).toEqual([]);
  });

  test('caps the visible list at 50 and pins your own row below it', async ({ page }) => {
    const errors = collectPageErrors(page);
    const broker = new MockMqttBroker();
    const keys = periodKeysAt(Date.now());

    for (let index = 1; index <= 52; index += 1) {
      const name = `Player ${String(index).padStart(2, '0')}`;
      seedScore(broker, keys, 'today', name, 6_100 - index * 10);
    }
    seedScore(broker, keys, 'today', 'Zed', 1_000);

    await broker.use(page, { peers: [] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page, 'Zed');
    await page.locator('.lb-preview').getByRole('button', { name: 'View full leaderboard' }).click();

    const overlay = page.locator('.lb-overlay');
    const panel = overlay.locator('.lb-overlay__panel');
    await expect(overlay).toBeVisible();
    await expect(panel.locator('.lb-overlay__summary')).toContainText('53 players');
    await expect(panel.locator('.lb-podium__item')).toHaveCount(3);
    await expect(panel.locator('.lb-rows .lb-row')).toHaveCount(47);
    await expect(panel.locator('.lb-rows')).not.toContainText('Player 51');
    await expect(panel.locator('.lb-rows')).not.toContainText('Player 52');

    const pinned = panel.locator('.lb-overlay__foot .lb-row--pinned');
    await expect(pinned).toHaveCount(1);
    await expect(pinned).toContainText('53');
    await expect(pinned).toContainText('Zed');
    await expect(pinned).toContainText('You');
    await expect(pinned).toContainText('1,000');
    await expect(pinned).toHaveClass(/is-you/);
    expect(errors).toEqual([]);
  });

  test('posts a completed five-round run live to another tab but skips an early-ended run', async ({
    page,
    browser,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile';
    const errorsA = collectPageErrors(page);
    const broker = new MockMqttBroker();
    const keys = periodKeysAt(Date.now());

    await page.addInitScript(() => {
      Math.random = () => 0.42;
    });
    await broker.use(page, { peers: [] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page, 'Ada');
    const previewA = page.locator('.lb-preview');
    await expect(previewA.locator('.lb-preview__empty')).toContainText('No full runs yet today');

    // A second, isolated browser context acts as another player watching live.
    const contextB = await browser.newContext({
      viewport: page.viewportSize() ?? { width: 1280, height: 720 },
    });
    const pageB = await contextB.newPage();
    const errorsB = collectPageErrors(pageB);
    await broker.use(pageB, { peers: [] });
    await mockOpenMeteo(pageB);
    await pageB.goto('/');
    await waitForHome(pageB, 'Kunal');
    await expect(pageB.locator('.lb-preview .lb-mini-row')).toHaveCount(0);

    // Player A plays all five rounds.
    await previewA.scrollIntoViewIfNeeded();
    await page.locator('.landing__start').click();
    const baseScores = await playFullRun(page, isMobile);
    const settlement = gradeRun(baseScores.reduce((sum, value) => sum + value, 0), 5);
    expect(settlement.completed).toBe(true);
    expect(settlement.finalTotal).toBeGreaterThan(0);

    const summary = page.locator('.summary');
    await expect(summary).toBeVisible();
    const strip = summary.locator('.summary-lb');
    await expect(strip).toHaveAttribute('data-state', 'ranked');
    await expect(strip.locator('.summary-lb__rank strong')).toHaveText('#1');
    await expect(strip.locator('.summary-lb__detail')).toContainText('Top of the board today');
    await expect(strip.locator('.summary-lb__detail')).toContainText('All-time #1');
    await expect(strip.locator('.summary-lb__tag--new')).toHaveText('New best today');

    // The completed run was published retained to all three current boards.
    for (const period of ['today', 'week', 'allTime'] as const) {
      const raw = broker.getRetained(scoreTopic(period, keys, nameKeyFor('Ada')));
      expect(raw, `${period} retained entry`).toBeTruthy();
      expect(JSON.parse(raw!)).toMatchObject({
        v: 1,
        n: 'Ada',
        s: settlement.finalTotal,
        r: 5,
      });
    }

    // Player B sees the new leader live, with no reload.
    const previewB = pageB.locator('.lb-preview');
    await expect(previewB.locator('.lb-mini-row')).toHaveCount(1);
    await expect(previewB.locator('.lb-mini-row').nth(0)).toContainText('Ada');
    await expect(previewB.locator('.lb-mini-row').nth(0)).toContainText(
      formatPoints(settlement.finalTotal),
    );
    await expect(previewB.locator('.lb-mini-row').nth(0)).not.toHaveClass(/is-you/);

    // The summary's View board button opens the overlay above the summary.
    const viewBoard = summary.getByRole('button', { name: 'View board' });
    await viewBoard.click();
    const overlay = page.locator('.lb-overlay');
    await expect(overlay).toBeVisible();
    await expect(overlay.locator('.lb-podium__item.is-you')).toContainText('Ada');
    await expect(overlay.locator('.lb-podium__item.is-you')).toContainText(
      formatPoints(settlement.finalTotal),
    );
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await expect(viewBoard).toBeFocused();
    await expect(summary).toBeVisible();

    // Player B ends a run after zero rounds: a hint appears and nothing is published.
    await pageB.locator('.landing__start').click();
    await expect(pageB.locator('.objective')).toBeVisible();
    await pageB.locator('.end-button').click();
    const summaryB = pageB.locator('.summary');
    await expect(summaryB).toBeVisible();
    await expect(summaryB.locator('.summary-lb')).toHaveAttribute('data-state', 'ineligible');
    await expect(summaryB.locator('.summary-lb')).toContainText('Finish all 5 rounds');
    expect(broker.getRetained(scoreTopic('allTime', keys, nameKeyFor('Kunal')))).toBeUndefined();
    expect(broker.getRetained(scoreTopic('today', keys, nameKeyFor('Kunal')))).toBeUndefined();

    await contextB.close();
    expect(errorsA).toEqual([]);
    expect(errorsB).toEqual([]);
  });

  test('pauses the round timer while the HUD leaderboard is open and ignores Enter', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile';
    const errors = collectPageErrors(page);
    const broker = new MockMqttBroker();
    const keys = periodKeysAt(Date.now());
    seedScore(broker, keys, 'today', 'Kunal', 9_000);

    await broker.use(page, { peers: [] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page, 'Kunal');

    await page.locator('#player-name').fill('Kunal');
    await expect(page.locator('.lb-preview .lb-mini-row.is-you')).toContainText('Kunal');
    await page.locator('.landing__start').click();
    await expect(page.locator('.objective')).toBeVisible();

    // The one top-bar chip combines live presence and today's saved rank.
    const chip = page.locator('.live-rank-chip');
    await expect(chip).toBeVisible();
    await expect(chip.locator('.presence-chip__text')).toHaveText('1 live');
    await expect(chip.locator('.live-rank-chip__rank')).toHaveText('#1');

    // Place a pin so Enter would normally lock it in.
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('Expected a fixed viewport in tests.');
    await tapMap(
      page,
      isMobile,
      Math.round(viewport.width * 0.42),
      Math.round(viewport.height * 0.32),
    );
    await expect(page.locator('.map-pin')).toHaveClass(/is-visible/);
    await expect(page.locator('.lock-button')).toBeEnabled();

    const seconds = page.locator('.objective__seconds');
    const before = Number.parseInt(await seconds.innerText(), 10);

    await chip.click();
    const overlay = page.locator('.lb-overlay');
    await expect(overlay).toBeVisible();
    await expect(page.locator('.result-sheet')).toHaveCount(0);

    // Spend real time in the overlay; press Enter on the panel (not a button).
    await page.waitForTimeout(2_200);
    await page.locator('.lb-overlay__panel').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    await expect(page.locator('.result-sheet')).toHaveCount(0);
    await expect(page.locator('.objective')).toHaveCount(1);

    // Closing resumes where it stopped: the displayed second barely moves.
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    expect(Number.parseInt(await seconds.innerText(), 10)).toBe(before);
    await page.waitForTimeout(900);
    const after = Number.parseInt(await seconds.innerText(), 10);
    expect(after).toBeGreaterThanOrEqual(before - 1);
    expect(after).toBeLessThanOrEqual(before);
    await expect(page.locator('.result-sheet')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
