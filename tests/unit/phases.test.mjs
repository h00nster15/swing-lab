import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setPhase, resetPhases, addSwing } from '../../src/lib/swing.js';
import { IDEAL, poseAt, loopU, syncedU, jointAngle, RACKET_LEN } from '../../src/lib/ideal.js';

// 3 s at 30 fps; wrist speed peaks at frames 30 and 60, wrist highest at 20 and 50
const times = Array.from({ length: 90 }, (_, i) => i / 30);
const feats = times.map((_, i) => ({
  speed: Math.max(0, 10 - Math.abs(i - 30)) + Math.max(0, 10 - Math.abs(i - 60)),
  wristHeight: -Math.min(Math.abs(i - 20), Math.abs(i - 50)) / 10,
}));
const sw = { prep: 20, contact: 30, follow: 37, peakSpeed: 10 };

test('set preparation / follow-through by hand; order is enforced', () => {
  const a = setPhase(times, feats, sw, 'prep', 15).swing;
  assert.deepEqual([a.prep, a.contact, a.follow], [15, 30, 37]);
  assert.deepEqual(a.picked, { prep: true });
  assert.deepEqual(a.auto, { prep: 20, contact: 30, follow: 37 });
  const b = setPhase(times, feats, a, 'follow', 44).swing;
  assert.deepEqual([b.prep, b.follow], [15, 44]);
  assert.deepEqual(b.auto, a.auto, 'keeps what the app first found');
  assert.match(setPhase(times, feats, sw, 'prep', 30).error, /before contact/);
  assert.match(setPhase(times, feats, sw, 'follow', 29).error, /after contact/);
  assert.match(setPhase(times, feats, sw, 'follow', 70, { nextContact: 60 }).error, /next swing/);
});

test('moving the contact keeps hand-picked moments that still fit', () => {
  const a = setPhase(times, feats, sw, 'prep', 12).swing;
  const b = setPhase(times, feats, a, 'contact', 33).swing;
  assert.equal(b.contact, 33);
  assert.equal(b.prep, 12, 'picked prep kept');
  assert.ok(b.follow > 33);
  assert.deepEqual(b.picked, { prep: true, contact: true });
  const c = setPhase(times, feats, a, 'contact', 10).swing; // now the picked prep would be after contact
  assert.ok(c.prep < 10 && !c.picked.prep);
  assert.match(setPhase(times, feats, sw, 'contact', 5, { prevContact: 5 }).error, /previous swing/);
});

test('reset goes back to what the app found; add a missed swing', () => {
  const a = setPhase(times, feats, setPhase(times, feats, sw, 'prep', 12).swing, 'follow', 45).swing;
  const r = resetPhases(a);
  assert.deepEqual([r.prep, r.contact, r.follow], [20, 30, 37]);
  assert.equal(r.picked, undefined);
  const added = addSwing(times, feats, [sw], 60);
  assert.equal(added.index, 1);
  assert.equal(added.swings[1].contact, 60);
  assert.ok(added.swings[1].prep > 30 && added.swings[1].prep < 60);
  const before = addSwing(times, feats, added.swings, 8);
  assert.equal(before.index, 0);
  assert.ok(before.swings[0].follow < 30, 'stops before the next swing');
  assert.match(addSwing(times, feats, [sw], 31).error, /already/);
});

test('ideal poses match the swing checks', () => {
  for (const shot of Object.keys(IDEAL)) {
    const prep = poseAt(shot, 1), contact = poseAt(shot, 2), follow = poseAt(shot, 3);
    assert.equal(prep.phase, 'prep');
    assert.ok(prep.wrist[1] > prep.neck[1], `${shot}: wrist above shoulder at prep`);
    const knee = jointAngle(contact.hip, contact.kneeF, contact.ankleF);
    assert.ok(knee >= 105 && knee <= 135, `${shot}: front knee ${knee.toFixed(0)}°`);
    const torso = Math.hypot(contact.neck[0] - contact.hip[0], contact.neck[1] - contact.hip[1]);
    assert.ok(Math.abs(contact.ankleF[0] - contact.ankleB[0]) / torso >= 1.4, `${shot}: wide base`);
    const lean = (Math.atan2(contact.neck[0] - contact.hip[0], contact.neck[1] - contact.hip[1]) * 180) / Math.PI;
    assert.ok(Math.abs(lean) <= 30, `${shot}: lean ${lean.toFixed(0)}°`);
    assert.ok(Math.abs(follow.head[1] - contact.head[1]) < 0.05, `${shot}: head stays down`);
    const len = Math.hypot(contact.tip[0] - contact.wrist[0], contact.tip[1] - contact.wrist[1]);
    assert.ok(Math.abs(len - RACKET_LEN) < 1e-9);
  }
});

test('animation timing: loop and in step with the video', () => {
  assert.equal(loopU(0), 0);
  assert.ok(Math.abs(loopU(2.6 * 0.3) - 1) < 1e-9);
  assert.ok(loopU(2.6 * 0.999) > 3.9);
  const ph = { prep: 1, contact: 1.5, follow: 1.8 };
  assert.equal(syncedU(1, ph), 1);
  assert.equal(syncedU(1.5, ph), 2);
  assert.equal(syncedU(1.8, ph), 3);
  assert.ok(Math.abs(syncedU(1.65, ph) - 2.5) < 1e-9);
  assert.equal(syncedU(0.2, ph), null);
  assert.equal(syncedU(2.5, ph), null);
});
