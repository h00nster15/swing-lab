// End-to-end: real MediaPipe on real video. Needs tests/fixtures (node scripts/make-fixtures.mjs).
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const fx = (f) => join(import.meta.dirname, '..', 'fixtures', f);
test.skip(!existsSync(fx('lesson.mp4')), 'run node scripts/make-fixtures.mjs first');
const shot = (page, name) => page.screenshot({ path: join('test-results', `${name}.png`), fullPage: true });

async function load(page, file) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.locator('#clip-main .desk input[type=file]').setInputFiles(fx(file));
  await expect(page.locator('#clip-main .status')).toContainText('tracked', { timeout: 200_000 });
  return errors;
}

test('swing: finds the player, the swing and the checks; saves a report', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  const panel = page.locator('[data-body=swing]');
  await expect(panel).toContainText('Swings found');
  const found = Number((await panel.locator('h3', { hasText: 'Swings found' }).textContent()).match(/\d+/)[0]);
  console.log('swings found:', found, '|', await page.locator('#clip-main .status').textContent());
  expect(found).toBeGreaterThan(0);
  await expect(panel.locator('.checks li')).toHaveCount(5);
  await panel.getByRole('button', { name: 'Contact', exact: true }).click();
  await page.waitForTimeout(400);
  console.log((await panel.locator('.checks').innerText()).replace(/\n+/g, ' | '));
  await shot(page, 'swing');
  const dl = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Save report image' }).click();
  const d = await dl;
  await d.saveAs(join('test-results', 'report.png'));
  expect(errors).toEqual([]);
});

test('swing compare: reference plays in step', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  await page.getByRole('button', { name: /Add a reference swing/ }).click();
  await page.locator('#clip-ref .desk input[type=file]').setInputFiles(fx('lesson.mp4'));
  await expect(page.locator('#clip-ref .status')).toContainText('tracked', { timeout: 200_000 });
  await expect(page.locator('[data-body=swing] th', { hasText: 'Ref contact' })).toBeVisible();
  await page.locator('[data-body=swing]').getByRole('button', { name: 'Contact', exact: true }).click();
  await page.waitForTimeout(800);
  const t = await page.evaluate(() => [window.__swinglab.clips.main.video.currentTime, window.__swinglab.clips.ref.video.currentTime]);
  expect(Math.abs(t[0] - t[1])).toBeLessThan(0.05); // same video → same time when lined up at contact
  await shot(page, 'compare');
  expect(errors).toEqual([]);
});

test('movement: calibrate and get court stats', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  await page.getByRole('tab', { name: 'Movement' }).click();
  await page.getByRole('button', { name: 'Calibrate court' }).click();
  const box = await page.locator('#clip-main canvas.overlay').boundingBox();
  // Rough floor points of the lesson court (front corners near the far wall, short line nearer)
  for (const [x, y] of [[0.3, 0.62], [0.95, 0.62], [0.99, 0.95], [0.05, 0.95]]) { await page.mouse.click(box.x + x * box.width, box.y + y * box.height); console.log('cal', await page.evaluate(() => JSON.stringify(window.__swinglab.cal))); }
  await expect(page.locator('[data-body=movement]')).toContainText('Court calibrated');
  await expect(page.locator('[data-body=movement] table.metrics')).toContainText('Distance');
  console.log((await page.locator('[data-body=movement] table.metrics').innerText()).replace(/\n+/g, ' | '));
  await page.locator('#play').click();
  await page.waitForTimeout(1500);
  await shot(page, 'movement');
  expect(errors).toEqual([]);
});

test('rallies: finds the two rallies from the hit sounds', async ({ page }) => {
  const errors = await load(page, 'rally-synth.mp4');
  await page.getByRole('tab', { name: 'Rallies' }).click();
  const panel = page.locator('[data-body=rallies]');
  await expect(panel).toContainText('ball sounds heard');
  const truth = JSON.parse(readFileSync(fx('hits.json'), 'utf8'));
  console.log((await panel.locator('.note').first().innerText()), '| expected hits', truth.length);
  await expect(panel.locator('.tile').first()).toContainText('2');
  const rows = await panel.locator('tbody tr').allInnerTexts();
  console.log(rows);
  expect(rows.length).toBe(2);
  await panel.locator('#only-rallies').check();
  await panel.locator('tr[data-rally="0"]').click();
  await page.waitForTimeout(500);
  await shot(page, 'rallies');
  expect(errors).toEqual([]);
});

test('racket angle at contact + swing path; drag to correct', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  const panel = page.locator('[data-body=swing]');
  await expect(panel).toContainText('Racket angle at contact');
  await expect(panel).not.toContainText('finding…', { timeout: 60_000 });
  const table = panel.locator('h3:has-text("Racket") + table');
  console.log((await table.innerText()).replace(/\n+/g, ' | '));
  console.log(await panel.locator('h3:has-text("Racket") ~ p.note').first().innerText());
  await panel.getByRole('button', { name: 'Contact', exact: true }).click();
  await page.waitForTimeout(500);
  await shot(page, 'racket');
  // Drag the racket head to straight above the handle → about +90°
  const rk = await page.evaluate(() => {
    const c = window.__swinglab.clips.main;
    const key = `${c.sel}:${c.swings[c.swingIdx].contact}`;
    return c.racketCache[key];
  });
  expect(rk && !rk.none).toBeTruthy();
  const box = await page.locator('#clip-main canvas.overlay').boundingBox();
  await page.mouse.move(box.x + rk.head.x * box.width, box.y + rk.head.y * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + rk.handle.x * box.width, box.y + (rk.handle.y - 0.3) * box.height, { steps: 5 });
  await page.mouse.up();
  await expect(panel).toContainText('Racket line set by hand.');
  await expect(table.locator('tbody tr').first()).toContainText('+90°');
  expect(errors).toEqual([]);
});
