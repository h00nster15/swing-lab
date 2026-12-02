import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const fx = (f) => join(import.meta.dirname, '..', 'fixtures', f);
test.skip(!existsSync(fx('lesson.mp4')), 'run node scripts/make-fixtures.mjs first');

test('ball labelling: fps, click, no-ball, prediction, events, export, restore', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/label.html');
  await page.locator('#file').setInputFiles(fx('lesson.mp4'));
  await expect(page.locator('#fps')).toHaveValue('24'); // the fixture is 24 fps
  await expect(page.locator('#where')).toContainText('Frame 0 /');
  const view = await page.locator('#canvas').boundingBox();
  const st = () => page.evaluate(() => ({ frame: window.__labeller.frame, shown: window.__labeller.shown, labels: [...window.__labeller.labels], events: [...window.__labeller.events].map(([f, s]) => [f, [...s]]) }));
  const waitShown = (f) => page.waitForFunction((f) => window.__labeller.shown === f, f);

  // frame 0: click a ball → frame 1
  await page.mouse.click(view.x + view.width * 0.4, view.y + view.height * 0.3);
  await waitShown(1);
  // frame 1: click a bit to the right → frame 2, where a prediction exists
  await page.mouse.click(view.x + view.width * 0.45, view.y + view.height * 0.3);
  await waitShown(2);
  await expect(page.locator('#accept')).toBeEnabled();
  await page.keyboard.press('2'); // next click / accept as "blurred"
  await page.keyboard.press('Enter');
  await waitShown(3);
  await page.keyboard.press('n'); // no ball
  await waitShown(4);
  await page.keyboard.press('ArrowLeft'); await waitShown(3);
  await page.keyboard.press('h'); // event on frame 3
  let s = await st();
  expect(s.labels.length).toBe(4);
  const [l0, l1, l2, l3] = s.labels.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  expect(l0.v).toBe(1); expect(l2.v).toBe(2); expect(l3.v).toBe(0);
  expect(Math.abs(l2.x - (2 * l1.x - l0.x))).toBeLessThan(1e-6); // accepted prediction = constant velocity
  expect(s.events).toEqual([[3, ['hit']]]);
  await page.keyboard.press('Control+z'); // undo the event
  s = await st();
  expect(s.events).toEqual([]);

  const dl = page.waitForEvent('download');
  await page.locator('#csv').click();
  const csv = readFileSync(await (await dl).path(), 'utf8');
  expect(csv.split('\n')[0]).toBe('Frame,Visibility,X,Y');
  expect(csv).toContain('\n3,0,0,0\n');
  await page.screenshot({ path: join('test-results', 'label.png') });

  // reload → labels come back from the browser
  await page.waitForTimeout(500);
  await page.reload();
  await page.locator('#file').setInputFiles(fx('lesson.mp4'));
  await expect(page.locator('#fps-note')).toContainText('restored 4 labels');
  expect(errors).toEqual([]);
});
