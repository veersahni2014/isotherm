import { test, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mockOpenMeteo } from './weatherMock';
import { mockPresence } from './presenceMock';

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

async function openGame(browser: Browser, spec: ViewportSpec): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: spec.width, height: spec.height },
    deviceScaleFactor: spec.dpr ?? 1,
    isMobile: spec.mobile,
    hasTouch: spec.mobile,
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  await mockPresence(page, { peers: ['peer-a', 'peer-b'] });
  await mockOpenMeteo(page);
  await page.goto(BASE_URL);
  await page.locator('.landing__start').waitFor({ state: 'visible' });
  await page.locator('.presence-pill').waitFor({ state: 'visible' });
  await page.locator('#player-name').fill('Veer');
  await page.waitForFunction(() => {
    const button = document.querySelector<HTMLButtonElement>('.landing__start');
    return !!button && !button.disabled && button.textContent?.includes('Start a run');
  });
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
