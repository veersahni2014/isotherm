import { test, expect, type Page } from '@playwright/test';
import { mockOpenMeteo } from './weatherMock';
import { mockPresence } from './presenceMock';

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function waitForHome(page: Page): Promise<void> {
  const start = page.locator('.landing__start');
  await expect(start).toBeVisible();
  await expect(start).toHaveText('Start a run', { timeout: 30_000 });
}

async function soundStarts(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __soundStarts?: number }).__soundStarts ?? 0,
  );
}

async function waitForMoreSounds(page: Page, previous: number): Promise<number> {
  await page.waitForFunction(
    (count) => ((window as unknown as { __soundStarts?: number }).__soundStarts ?? 0) > count,
    previous,
  );
  return soundStarts(page);
}

test.describe('Sound effects', () => {
  test('defaults to on, mutes with the button and M, and remembers the choice', async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    await mockPresence(page, { peers: [] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page);

    const toggle = page.locator('.landing .sound-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('data-sound', 'on');
    await expect(toggle).toHaveAttribute('aria-label', 'Mute sound effects (M)');

    // Clicking mutes and persists immediately.
    await toggle.click();
    await expect(toggle).toHaveAttribute('data-sound', 'off');
    await expect(toggle).toHaveAttribute('aria-label', 'Turn sound effects on (M)');
    expect(await page.evaluate(() => window.localStorage.getItem('isotherm.sound.v1'))).toBe('off');

    // Typing "m" in a text field is just text, not the shortcut.
    const nameInput = page.locator('#player-name');
    await nameInput.focus();
    await page.keyboard.press('m');
    await expect(nameInput).toHaveValue('m');
    await expect(toggle).toHaveAttribute('data-sound', 'off');
    await nameInput.fill('');

    // The M shortcut toggles from non-text focus.
    await nameInput.blur();
    await page.keyboard.press('m');
    await expect(toggle).toHaveAttribute('data-sound', 'on');
    expect(await page.evaluate(() => window.localStorage.getItem('isotherm.sound.v1'))).toBe('on');
    await page.keyboard.press('M');
    await expect(toggle).toHaveAttribute('data-sound', 'off');

    // The preference survives a reload.
    await page.reload();
    await waitForHome(page);
    const reloaded = page.locator('.landing .sound-toggle');
    await expect(reloaded).toHaveAttribute('data-sound', 'off');
    expect(await page.evaluate(() => window.localStorage.getItem('isotherm.sound.v1'))).toBe('off');
    expect(errors).toEqual([]);
  });

  test('synthesizes cues for starting, locking in, and the run summary', async ({
    page,
  }, testInfo) => {
    const errors = collectPageErrors(page);
    const isMobile = testInfo.project.name === 'mobile';

    // Count oscillator starts without changing Web Audio behaviour.
    await page.addInitScript(() => {
      const scope = window as unknown as { __soundStarts?: number };
      scope.__soundStarts = 0;
      const proto = window.AudioContext?.prototype;
      if (!proto) return;
      const original = proto.createOscillator;
      proto.createOscillator = function patched(this: AudioContext) {
        const oscillator = original.call(this);
        const start = oscillator.start.bind(oscillator);
        oscillator.start = (...args: Parameters<OscillatorNode['start']>) => {
          scope.__soundStarts = (scope.__soundStarts ?? 0) + 1;
          return start(...args);
        };
        return oscillator;
      };
    });

    await mockPresence(page, { peers: [] });
    await mockOpenMeteo(page);
    await page.goto('/');
    await waitForHome(page);
    await page.locator('#player-name').fill('Veer');

    // Start: a short rising cue (four tones).
    await page.locator('.landing__start').click();
    await expect(page.locator('.objective')).toBeVisible();
    const afterStart = await waitForMoreSounds(page, 0);
    expect(afterStart).toBeGreaterThanOrEqual(4);

    // Lock in a pin: a round-result cue.
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('Expected a fixed viewport in tests.');
    const cx = Math.round(viewport.width * 0.42);
    const cy = Math.round(viewport.height * 0.32);
    if (isMobile) await page.touchscreen.tap(cx, cy);
    else await page.mouse.click(cx, cy);
    await expect(page.locator('.map-pin')).toHaveClass(/is-visible/);
    await page.locator('.lock-button').click();
    await expect(page.locator('.result-sheet')).toBeVisible();
    const afterRound = await waitForMoreSounds(page, afterStart);
    expect(afterRound).toBeGreaterThanOrEqual(afterStart + 2);

    // Ending early opens the summary with its softer incomplete-run cue.
    await page.locator('.end-button').click();
    await expect(page.locator('.summary')).toBeVisible();
    const afterSummary = await waitForMoreSounds(page, afterRound);
    expect(afterSummary).toBeGreaterThanOrEqual(afterRound + 2);

    expect(errors).toEqual([]);
  });
});
