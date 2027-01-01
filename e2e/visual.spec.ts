import { test, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { periodKeysAt } from '../src/leaderboard/periods';
import { encodeScorePayload, nameKeyFor, scoreTopic } from '../src/leaderboard/protocol';
import type { PeriodKind } from '../src/leaderboard/types';
import { MockMqttBroker } from './mqttMock';
import { mockOpenMeteo } from './weatherMock';

/**
 * Visual QA helper — not part of the normal suite.
 * Run with:  QA=1 npx playwright test e2e/visual.spec.ts --project=desktop
 * Screenshots are written to QA_OUT (default: qa-shots in the repo root).
 */
test.skip(!process.env.QA, 'Visual QA only — set QA=1 to run.');

const OUT_DIR = process.env.QA_OUT ?? 'qa-shots';
const BASE_URL = process.env.QA_URL ?? 'http://127.0.0.1:4173';

interface ViewportSpec {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  dpr?: number;
}

const VIEWPORTS: ViewportSpec[] = [
  { name: 'desktop-1440x900', width: 1440, height: 900, mobile: false, dpr: 1 },
  { name: 'mobile-390x844', width: 390, height: 844, mobile: true, dpr: 2 },
  { name: 'mobile-360x640', width: 360, height: 640, mobile: true, dpr: 2 },
  { name: 'landscape-844x390', width: 844, height: 390, mobile: true, dpr: 2 },
  { name: 'tablet-820x1180', width: 820, height: 1180, mobile: true, dpr: 2 },
];

function seedLeaderboard(broker: MockMqttBroker): void {
  const keys = periodKeysAt(Date.now());
  const seed = (period: PeriodKind, name: string, score: number): void => {
    broker.publish(scoreTopic(period, keys, nameKeyFor(name)), encodeScorePayload({ name, score, at: Date.now() }), {
      retain: true,
    });
  };
  seed('today', 'Ada', 9_600);
  seed('today', 'Kunal', 9_000);
  seed('today', 'Mira', 9_000);
  seed('today', 'Leo', 8_300);
  seed('today', 'Zoe', 7_900);
  seed('today', 'Ivy', 5_400);
  seed('week', 'Mira', 9_400);
  seed('week', 'Leo', 8_500);
  seed('week', 'Theo', 7_700);
  seed('allTime', 'Leo', 9_800);
  seed('allTime', 'Ada', 9_500);
  seed('allTime', 'Theo', 9_100);
}

async function openGame(browser: Browser, spec: ViewportSpec): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: spec.width, height: spec.height },
    deviceScaleFactor: spec.dpr ?? 1,
    isMobile: spec.mobile,
    hasTouch: spec.mobile,
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  const broker = new MockMqttBroker();
  seedLeaderboard(broker);
  await broker.use(page, { peers: ['peer-a', 'peer-b'] });
  await mockOpenMeteo(page);
  await page.goto(BASE_URL);
  await page.locator('.landing__start').waitFor({ state: 'visible' });
  await page.locator('.presence-pill').waitFor({ state: 'visible' });
  await page.locator('#player-name').fill('Veer');
  await page.waitForFunction(() => {
    const button = document.querySelector<HTMLButtonElement>('.landing__start');
    return !!button && !button.disabled && button.textContent?.includes('Start a run');
  });
  await page.locator('.lb-preview[data-status="live"]').waitFor({ state: 'visible' });
  return page;
}

test('visual QA screenshots', async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(OUT_DIR, { recursive: true });

  for (const spec of VIEWPORTS) {
    const page = await openGame(browser, spec);
    const shot = async (label: string): Promise<void> => {
      await page.screenshot({ path: join(OUT_DIR, `${spec.name}--${label}.png`) });
    };

    await page.waitForTimeout(300);
    await shot('01-landing');

    // Leaderboard preview below the Start button, then the full overlay.
    await page.locator('.lb-preview').scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await shot('01b-landing-leaderboard');
    await page.locator('.lb-preview').getByRole('button', { name: 'View full leaderboard' }).click();
    await page.locator('.lb-overlay__panel').waitFor({ state: 'visible' });
    await page.waitForTimeout(400);
    await shot('01c-leaderboard-overlay');
    await page.locator('.lb-overlay').getByRole('tab', { name: 'This week' }).click();
    await page.waitForTimeout(250);
    await shot('01d-leaderboard-week');
    await page.keyboard.press('Escape');
    await page.locator('.lb-overlay').waitFor({ state: 'detached' });

    await page.locator('.landing__start').click();
    await page.locator('.objective').waitFor({ state: 'visible' });
    await page.waitForTimeout(450);
    await shot('02-round-start');

    // Place a pin at 38% / 58% of the viewport.
    const x = Math.round(spec.width * 0.38);
    const y = Math.round(spec.height * 0.58);
    if (spec.mobile) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    // The pin wrapper is a zero-size anchor, so wait for the class rather than visibility.
    await page.locator('.map-pin.is-visible').waitFor({ state: 'attached' });
    await page.waitForTimeout(450);
    await shot('03-pin-placed');

    await page.locator('.lock-button').click();
    await page.locator('.result-sheet').waitFor({ state: 'visible' });
    await page.waitForTimeout(550);
    await shot('04-reveal-sweep');
    await page.waitForTimeout(1500);
    await shot('05-reveal-settled');

    // Scroll the sheet to the bottom on small screens for a full view.
    await page.locator('.next-button').scrollIntoViewIfNeeded();
    await shot('06-result-bottom');

    await page.locator('.end-button').click();
    await page.locator('.summary').waitFor({ state: 'visible' });
    await page.waitForTimeout(500);
    await shot('07-summary');

    await page.locator('.summary').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForTimeout(150);
    await shot('08-summary-bottom');

    await page.context().close();
  }
});
