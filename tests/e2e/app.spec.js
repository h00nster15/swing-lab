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
  await page.locator('#clip-left-main .desk input[type=file]').setInputFiles(fx(file));
  await expect(page.locator('#clip-left-main .status')).toContainText('tracked', { timeout: 200_000 });
  return errors;
}

test('swing: finds the player, the swing and the checks; saves a report', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  const panel = page.locator('[data-body=swing]');
  await expect(panel).toContainText('Swings found');
  const found = Number((await panel.locator('h3', { hasText: 'Swings found' }).textContent()).match(/\d+/)[0]);
  console.log('swings found:', found, '|', await page.locator('#clip-left-main .status').textContent());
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
  await expect(page.locator('[data-body=swing]').getByRole('button', { name: /Add a reference video/ })).toBeVisible();
  await page.getByRole('button', { name: /Compare with a reference/ }).click();
  await expect(page.getByRole('button', { name: /Compare with a reference/ })).toBeHidden();
  await page.locator('#clip-left-ref .desk input[type=file]').setInputFiles(fx('lesson.mp4'));
  await expect(page.locator('#clip-left-ref .status')).toContainText('tracked', { timeout: 200_000 });
  await expect(page.locator('[data-body=swing] th', { hasText: 'Ref contact' })).toBeVisible();
  const panel = page.locator('[data-body=swing]');
  const times = () => page.evaluate(() => [window.__swinglab.clips.main.video.currentTime, window.__swinglab.clips.ref.video.currentTime]);
  await panel.getByRole('button', { name: 'Contact', exact: true }).click();
  await page.waitForTimeout(800);
  let t = await times();
  expect(Math.abs(t[0] - t[1])).toBeLessThan(0.05); // same video → same time when lined up at contact
  await shot(page, 'compare');

  // Matching swing speed: same video, so still in step
  await panel.getByRole('button', { name: 'Whole swing (match speed)' }).click();
  await expect(panel).toContainText('Swing time');
  await page.waitForTimeout(500);
  t = await times();
  expect(Math.abs(t[0] - t[1])).toBeLessThan(0.05);

  // Nudging the reference by hand re-links it with that offset, and the offset holds when the main video moves
  for (let k = 0; k < 5; k++) await page.locator('#clip-left-ref .ctl-fwd').click();
  await expect(panel.getByRole('button', { name: 'By hand' })).toHaveClass(/active/);
  await page.waitForTimeout(400);
  const t1 = await times();
  const off = t1[1] - t1[0];
  expect(off).toBeCloseTo(5 / 24, 2); // 5 real frames of the 24 fps fixture
  await page.locator('#fwd').click(); await page.locator('#fwd').click();
  await page.waitForTimeout(800);
  const t2 = await times();
  expect(t2[0]).toBeGreaterThan(t1[0]);
  expect(Math.abs(t2[1] - t2[0] - off)).toBeLessThan(0.02);

  // Unlinked: the reference plays on its own
  await panel.locator('#sync').uncheck();
  await page.locator('#clip-left-ref .ctl-play').click();
  await page.waitForTimeout(600);
  const t3 = await times();
  expect(t3[1]).toBeGreaterThan(t2[1] + 0.2);
  expect(t3[0]).toBeCloseTo(t2[0], 3);
  await shot(page, 'compare-manual');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.locator('#clip-left-ref .ctl').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join('test-results', 'compare-phone.png') });
  expect(errors).toEqual([]);
});

test('camera angles: each angle with its own reference, all angles in step', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4'); // left side
  await page.locator('#angle-bar [data-angle=right]').click();
  await expect(page.locator('#clip-left-main')).toBeHidden();
  await page.locator('#clip-right-main .desk input[type=file]').setInputFiles(fx('lesson.mp4'));
  await page.locator('#clip-right-main .add-ref-top').click();
  await page.locator('#clip-right-ref .desk input[type=file]').setInputFiles(fx('lesson.mp4'));
  await expect(page.locator('#clip-right-main .status')).toContainText('tracked', { timeout: 200_000 });
  await expect(page.locator('#clip-right-ref .status')).toContainText('tracked', { timeout: 200_000 });

  await page.locator('#angle-bar [data-view=all]').click();
  for (const id of ['left-main', 'right-main', 'right-ref', 'behind-main']) await expect(page.locator(`#clip-${id}`)).toBeVisible();
  await expect(page.locator('#clip-left-ref')).toBeHidden();
  const panel = page.locator('[data-body=swing]');
  await expect(panel).toContainText('Line up right side with left side');
  const times = () => page.evaluate(() => ['left', 'right'].flatMap((a) => [window.__swinglab.pairs[a].main, window.__swinglab.pairs[a].ref]).map((c) => c.video.currentTime));

  // Jumping to contact on the right side moves the play bar's video (left), and right + its reference follow
  await panel.locator('[data-jump=contact]').click();
  await page.waitForTimeout(800);
  let [l, , r, rr] = await times();
  expect(Math.abs(l - r)).toBeLessThan(0.05);
  expect(Math.abs(r - rr)).toBeLessThan(0.05);

  // Stepping the right side by hand re-links it with that offset
  for (let k = 0; k < 3; k++) await page.locator('#clip-right-main .ctl-fwd').click();
  await expect(panel.locator('[data-link=manual]')).toHaveClass(/active/);
  await page.waitForTimeout(400);
  [l, , r] = await times();
  expect(r - l).toBeCloseTo(3 / 24, 2);
  await page.locator('#fwd').click(); await page.locator('#fwd').click();
  await page.waitForTimeout(800);
  const [l2, , r2, rr2] = await times();
  expect(l2).toBeGreaterThan(l);
  expect(r2 - l2).toBeCloseTo(3 / 24, 2);
  expect(Math.abs(rr2 - r2)).toBeLessThan(0.05); // the right reference still follows the right side

  // Playing moves every angle together
  await page.locator('#play').click();
  await page.waitForTimeout(700);
  await page.locator('#play').click();
  await page.waitForTimeout(500);
  const [l3, , r3] = await times();
  expect(l3).toBeGreaterThan(l2 + 0.2);
  expect(Math.abs(r3 - l3 - 3 / 24)).toBeLessThan(0.05);
  await shot(page, 'angles-all');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join('test-results', 'angles-phone.png') });
  expect(errors).toEqual([]);
});

const setHidden = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

test('phone: analysis pauses in the background and carries on from the same frame', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.locator('#clip-left-main .desk input[type=file]').setInputFiles(fx('lesson.mp4'));
  const st = page.locator('#clip-left-main .status');
  await expect(st).toContainText('Tracking bodies', { timeout: 60_000 });
  await page.waitForTimeout(1500);
  await setHidden(page, true);
  await expect(st).toContainText('Paused', { timeout: 10_000 });
  const bar = page.locator('#clip-left-main .progress div');
  const w1 = await bar.evaluate((el) => el.style.width);
  await page.waitForTimeout(2000);
  expect(await bar.evaluate((el) => el.style.width)).toBe(w1); // nothing happens while away
  await setHidden(page, false);
  await expect(st).toContainText('tracked', { timeout: 200_000 });
  const times = await page.evaluate(() => window.__swinglab.clips.main.times);
  expect(times.length).toBe(243); // same frames as an uninterrupted run: none skipped or doubled
  for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeCloseTo(1 / 60, 6);
  expect(errors).toEqual([]);
});

test('saved sessions: save, reopen after a reload without re-analysing, delete', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /Compare with a reference/ }).click();
  await page.locator('#clip-left-ref .desk input[type=file]').setInputFiles(fx('lesson.mp4'));
  await expect(page.locator('#clip-left-ref .status')).toContainText('tracked', { timeout: 200_000 });
  for (let k = 0; k < 3; k++) await page.locator('#clip-left-ref .ctl-fwd').click(); // line up by hand
  await page.waitForTimeout(400);

  await page.locator('#sessions-btn').click();
  await page.locator('#session-name').fill('Test session');
  await page.locator('#session-save').click();
  await expect(page.locator('#sessions')).toContainText('Saved.');
  await expect(page.locator('.session-list')).toContainText('Test session');
  await expect(page.locator('.session-list')).toContainText('Left side + reference');

  await page.reload();
  await page.locator('#sessions-btn').click();
  await page.locator('.session-list li', { hasText: 'Test session' }).getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('#clip-left-main .status')).toContainText('from your saved session');
  await expect(page.locator('#clip-left-ref .status')).toContainText('from your saved session');
  await expect(page.locator('#clip-left-ref')).toBeVisible();
  const p = await page.evaluate(() => { const p = window.__swinglab.pairs.left; return { align: p.align, anchor: p.anchor, n: p.main.times.length }; });
  expect(p.align).toBe('manual');
  expect(p.anchor.r - p.anchor.m).toBeCloseTo(3 / 24, 2);
  expect(p.n).toBe(243);
  await page.locator('#fwd').click();
  await page.waitForTimeout(800);
  const [m, r] = await page.evaluate(() => [window.__swinglab.clips.main.video.currentTime, window.__swinglab.clips.ref.video.currentTime]);
  expect(r - m).toBeCloseTo(3 / 24, 2); // the hand line-up came back too
  await shot(page, 'session-reopened');

  await page.locator('#sessions-btn').click();
  await page.locator('.session-list li', { hasText: 'Test session' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('#sessions')).toContainText('Nothing saved yet');
  expect(errors).toEqual([]);
});

test('movement: calibrate and get court stats', async ({ page }) => {
  const errors = await load(page, 'lesson.mp4');
  await page.getByRole('tab', { name: 'Movement' }).click();
  await page.getByRole('button', { name: 'Calibrate court' }).click();
  const box = await page.locator('#clip-left-main canvas.overlay').boundingBox();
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
  // Numbers drawn on the video: turning them off changes the picture, and the choice is remembered
  const pixels = () => page.locator('#clip-left-main canvas.overlay').evaluate((cv) => cv.toDataURL());
  const withNumbers = await pixels();
  await panel.getByLabel('Show these numbers on the video').uncheck();
  await page.waitForTimeout(300);
  expect(await pixels()).not.toEqual(withNumbers);
  expect(await page.evaluate(() => localStorage.getItem('swinglab.onVideo'))).toBe('off');
  await panel.getByLabel('Show these numbers on the video').check();
  await page.evaluate(() => window.scrollTo(0, 0)); // the checkbox scrolled the video away; the drag needs it on screen
  await page.waitForTimeout(300);
  // Drag the racket head to straight above the handle → about +90°
  const rk = await page.evaluate(() => {
    const c = window.__swinglab.clips.main;
    const key = `${c.sel}:${c.swings[c.swingIdx].contact}`;
    return c.racketCache[key];
  });
  expect(rk && !rk.none).toBeTruthy();
  const box = await page.locator('#clip-left-main canvas.overlay').boundingBox();
  await page.mouse.move(box.x + rk.head.x * box.width, box.y + rk.head.y * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + rk.handle.x * box.width, box.y + (rk.handle.y - 0.3) * box.height, { steps: 5 });
  await page.mouse.up();
  await expect(panel).toContainText('Racket line set by hand.');
  await expect(table.locator('tbody tr').first()).toContainText('+90°');
  expect(errors).toEqual([]);
});
