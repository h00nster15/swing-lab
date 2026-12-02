import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packPose, L, nearestIndex } from '../../src/lib/pose.js';
import { buildTracks } from '../../src/lib/tracker.js';
import { swingFeatures, detectSwings, runChecks } from '../../src/lib/swing.js';
import { homography, applyH, CAL_POINTS, T_POINT } from '../../src/lib/court.js';
import { courtPath, movementStats } from '../../src/lib/movement.js';
import { detectHits, findRallies } from '../../src/lib/rallies.js';

/** A standing stick person centred at (cx, cy) (normalised), height ~s, optional right-wrist position. */
function person(cx, cy, s = 0.4, { wrist, kneeBend = 0, heelY } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: cx, y: cy, z: 0, visibility: 0.9 }));
  const wl = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  const set = (i, x, y, wx, wy, wz = 0) => { lm[i] = { x: cx + x * s, y: cy + y * s, z: 0, visibility: 0.9 }; wl[i] = { x: wx, y: wy, z: wz }; };
  set(L.nose, 0, -0.45, 0, -0.65);
  set(L.lShoulder, -0.1, -0.3, -0.18, -0.5); set(L.rShoulder, 0.1, -0.3, 0.18, -0.5);
  set(L.lElbow, -0.15, -0.12, -0.25, -0.25); set(L.rElbow, 0.15, -0.12, 0.25, -0.25);
  set(L.lWrist, -0.17, 0.05, -0.28, 0); set(L.rWrist, 0.17, 0.05, 0.28, 0);
  set(L.lHip, -0.07, 0, -0.1, 0); set(L.rHip, 0.07, 0, 0.1, 0);
  // knee bend: push knees forward in world z
  const kz = Math.sin((kneeBend * Math.PI) / 180) * 0.45;
  set(L.lKnee, -0.08, 0.25, -0.1, 0.45, -kz); set(L.rKnee, 0.08, 0.25, 0.1, 0.45, -kz);
  set(L.lAnkle, -0.09, 0.48, -0.1, 0.9); set(L.rAnkle, 0.09, 0.48, 0.1, 0.9);
  for (const [i, x] of [[L.lHeel, -0.09], [L.rHeel, 0.09], [L.lFoot, -0.1], [L.rFoot, 0.1]]) set(i, x, 0.5, x, 0.95);
  if (heelY != null) { lm[L.lHeel].y = heelY; lm[L.rHeel].y = heelY; }
  if (wrist) lm[L.rWrist] = { x: wrist.x, y: wrist.y, z: 0, visibility: 0.9 };
  return packPose(lm, wl);
}

test('homography maps the calibration clicks onto the court', () => {
  const clicks = [{ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.3 }, { x: 0.9, y: 0.7 }, { x: 0.1, y: 0.7 }];
  const H = homography(clicks, CAL_POINTS);
  clicks.forEach((c, i) => {
    const m = applyH(H, c.x, c.y);
    assert.ok(Math.abs(m.x - CAL_POINTS[i].x) < 1e-6 && Math.abs(m.y - CAL_POINTS[i].y) < 1e-6);
  });
});

test('tracker keeps two players apart as they cross', () => {
  const times = [], frames = [];
  for (let i = 0; i < 60; i++) {
    const t = i / 10, u = i / 59;
    times.push(t);
    // A walks left→right in the back (smaller), B right→left in front (bigger); they cross mid-way
    frames.push([person(0.2 + 0.6 * u, 0.45, 0.3), person(0.8 - 0.6 * u, 0.6, 0.45)]);
  }
  const tracks = buildTracks(times, frames);
  assert.equal(tracks.length, 2);
  for (const tr of tracks) {
    const first = tr.poses[0], last = tr.poses[59];
    const sx = first[L.lHip * 4], ex = last[L.lHip * 4];
    // each track should keep moving in one direction (no swap)
    const dir = Math.sign(ex - sx);
    for (let i = 1; i < 60; i++) assert.ok(Math.sign(tr.poses[i][L.lHip * 4] - tr.poses[i - 1][L.lHip * 4]) === dir);
  }
});

test('swing detection finds the wrist-speed peak and grades the checks', () => {
  const times = [], poses = [];
  const contactT = 1.5;
  for (let i = 0; i < 90; i++) {
    const t = i / 30;
    times.push(t);
    // wrist: rises to above shoulder by 1.1 s, whips down/forward through 1.5 s, slows after
    const k = Math.max(0, Math.min(1, (t - 1.1) / 0.6));
    const ease = 0.5 - 0.5 * Math.cos(Math.PI * k);
    const wx = 0.55 + 0.25 * ease, wy = t < 1.1 ? 0.5 - 0.3 * (t / 1.1) : 0.2 + 0.35 * ease;
    poses.push(person(0.5, 0.5, 0.5, { wrist: { x: wx, y: wy }, kneeBend: t > 1.2 ? 60 : 0 }));
  }
  const feats = swingFeatures(times, poses, { w: 1280, h: 720 });
  const swings = detectSwings(times, feats);
  assert.equal(swings.length, 1);
  const sw = swings[0];
  assert.ok(Math.abs(times[sw.contact] - (1.1 + 0.3)) < 0.15, `contact at ${times[sw.contact]}`);
  assert.ok(times[sw.prep] < times[sw.contact] && times[sw.follow] > times[sw.contact]);
  const checks = runChecks(feats, sw);
  assert.equal(checks.find((c) => c.key === 'prep').grade, 'good'); // wrist above shoulder at prep
  assert.ok(contactT); // keep linter quiet about the documented constant
});

test('movement stats: distance and time on the T', () => {
  // Calibrate so normalised image coords = court metres / 10
  const clicks = CAL_POINTS.map((p) => ({ x: p.x / 10, y: p.y / 10 }));
  const H = homography(clicks, CAL_POINTS);
  const times = [], poses = [];
  // stand on the T for 5 s, then walk 3 m straight to the front at 1.5 m/s
  for (let i = 0; i <= 70; i++) {
    const t = i / 10;
    times.push(t);
    const y = t <= 5 ? T_POINT.y : T_POINT.y - 1.5 * (t - 5);
    poses.push(person(T_POINT.x / 10, y / 10 - 0.25 * 0.5, 0.5, { heelY: y / 10 }));
  }
  const path = courtPath(times, poses, H);
  const st = movementStats(times, path);
  assert.ok(Math.abs(st.distance - 3) < 0.4, `distance ${st.distance}`);
  assert.ok(st.tPct > 0.7 && st.tPct < 0.95, `T ${st.tPct}`);
  assert.ok(Math.abs(st.avgSpeed - 1.5) < 0.3, `speed ${st.avgSpeed}`);
});

test('hit detection finds clicks in noise; rallies group them', () => {
  const sr = 22050, len = 30 * sr, x = new Float32Array(len);
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < len; i++) x[i] = rnd() * 0.01;
  const truth = [];
  for (let t = 3; t <= 9.31; t += 0.9) truth.push(t);
  for (let t = 16; t <= 25.61; t += 0.8) truth.push(t);
  truth.push(12.0); // a stray single noise between rallies
  for (const t of truth) for (let k = 0; k < 800; k++) x[Math.round(t * sr) + k] += Math.exp(-k / 90) * Math.sin(k * 0.7) * 0.6;
  const hits = detectHits(x, sr);
  assert.equal(hits.length, truth.length);
  truth.sort((a, b) => a - b).forEach((t, i) => assert.ok(Math.abs(hits[i].t - t) < 0.03));
  const { rallies, summary } = findRallies({ hits, duration: 30 });
  assert.equal(rallies.length, 2);
  assert.ok(Math.abs(rallies[0].start - 2.5) < 0.1 && Math.abs(rallies[1].end - 26.4) < 0.2);
  assert.equal(rallies[0].hits, 8);
  assert.ok(summary.inPlayPct > 0.5 && summary.inPlayPct < 0.7);
});

test('nearestIndex', () => {
  assert.equal(nearestIndex([0, 0.1, 0.2, 0.3], 0.16), 2);
  assert.equal(nearestIndex([0, 0.1, 0.2, 0.3], 5), 3);
  assert.equal(nearestIndex([0, 0.1, 0.2, 0.3], -1), 0);
});

test('tracker rejoins a person who disappears for a few seconds', () => {
  const times = [], frames = [];
  for (let i = 0; i < 80; i++) {
    times.push(i / 10);
    const hidden = i >= 30 && i < 55; // gone for 2.5 s — longer than the frame-to-frame gap
    frames.push(hidden ? [person(0.3, 0.5)] : [person(0.3, 0.5), person(0.7 + (i >= 55 ? 0.05 : 0), 0.5)]);
  }
  const tracks = buildTracks(times, frames);
  assert.equal(tracks.length, 2);
});

test('racket: angle sign, box corner nearest the wrist is the handle', async () => {
  const { racketAngle, racketFromBox, racketAtContact } = await import('../../src/lib/racket.js');
  // head up-right of the hand at 45°
  assert.ok(Math.abs(racketAngle({ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.4 }, 100, 100) - 45) < 1e-9);
  // head down-left of the hand → negative, same magnitude whichever side
  assert.ok(Math.abs(racketAngle({ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.6 }, 100, 100) + 45) < 1e-9);
  const box = { x0: 0.4, y0: 0.2, x1: 0.6, y1: 0.5 };
  const r = racketFromBox(box, { x: 0.41, y: 0.49 }, 1000, 1000);
  assert.deepEqual(r.handle, { x: 0.4, y: 0.5 });
  assert.deepEqual(r.head, { x: 0.6, y: 0.2 });
  assert.equal(racketFromBox(box, { x: 0.9, y: 0.9 }, 1000, 1000), null); // someone else's racket
  const best = racketAtContact([
    { offset: -2, wrist: { x: 0.41, y: 0.49 }, dets: [{ ...box, score: 0.9 }] },
    { offset: 0, wrist: { x: 0.41, y: 0.49 }, dets: [{ ...box, score: 0.8 }] },
  ], 1000, 1000);
  assert.equal(best.offset, 0);
});

test('swing path: travel in cm from the player height', async () => {
  const { swingPath } = await import('../../src/lib/swing.js');
  const times = [0, 0.1, 0.2, 0.3, 0.4];
  // torso 100 px; player 200 cm → 0.6 cm per px. Hand moves 100 px right and 50 px down.
  // hips step 10 px right each sample (a lunge) — that part must not count as swing
  const feats = times.map((_, i) => ({ torso: 100, hip: { x: 10 * i, y: 0 }, wrist: { x: 100 + 35 * i, y: 200 + 12.5 * i } }));
  const p = swingPath(times, feats, { prep: 0, contact: 2, follow: 4 }, { heightCm: 200 });
  assert.ok(Math.abs(p.horizontal - 60) < 1e-9 && Math.abs(p.vertical - 30) < 1e-9);
  assert.ok(Math.abs(p.drop - 15) < 1e-9);
  assert.ok(p.direction > 0); // moving downward through contact
  assert.ok(Math.abs(p.bodyTravel - 24) < 1e-9); // 40 px of hip travel
});

test('ball labels: prediction, CSV and JSON round trips', async () => {
  const { predict, toCsv, fromCsv, toJson, fromJson, stats, nextUnlabelled } = await import('../../src/lib/labels.js');
  const labels = new Map([[0, { v: 1, x: 100, y: 50 }], [1, { v: 2, x: 110, y: 45 }], [2, { v: 0 }]]);
  assert.deepEqual(predict(labels, 2), { x: 120, y: 40 });
  assert.equal(predict(labels, 3), null); // previous frame has no ball
  assert.deepEqual(predict(labels, 1), { x: 100, y: 50 });
  const csv = toCsv(labels);
  assert.equal(csv, 'Frame,Visibility,X,Y\n0,1,100.0,50.0\n1,2,110.0,45.0\n2,0,0,0\n');
  assert.deepEqual([...fromCsv(csv).entries()], [...labels.entries()]);
  const events = new Map([[1, new Set(['hit'])], [5, new Set(['floor'])]]);
  const back = fromJson(toJson({ name: 'a.mp4', width: 1280, height: 720, fps: 30, frames: 10, labels, events }));
  assert.deepEqual([...back.labels.entries()], [...labels.entries()]);
  assert.deepEqual([...back.events.get(5)], ['floor']);
  assert.equal(back.fps, 30);
  assert.deepEqual(stats(labels, events, 10), { labelled: 3, ball: 2, none: 1, events: 2, pct: 0.3 });
  assert.equal(nextUnlabelled(labels, 0, 10), 3);
  assert.equal(nextUnlabelled(new Map([[0, { v: 0 }]]), 0, 1), -1);
});
