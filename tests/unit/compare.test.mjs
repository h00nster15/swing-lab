import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapTime, phaseAnchors, cleanAnchors } from '../../src/lib/compare.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('mapTime: no anchors → null', () => { assert.equal(mapTime([], 1), null); });

test('mapTime: one anchor is a plain offset at normal speed', () => {
  const r = mapTime([[2, 5]], 3.5);
  near(r.t, 6.5); near(r.rate, 1);
  near(mapTime([[2, 5]], 0).t, 3);
});

test('mapTime: stretches time between anchors and runs 1:1 outside', () => {
  // main swing prep→contact 1 s, ref 0.5 s (a faster pro swing)
  const a = [[1, 10], [2, 10.5], [3, 11]];
  const mid = mapTime(a, 1.5);
  near(mid.t, 10.25); near(mid.rate, 0.5);
  near(mapTime(a, 2).t, 10.5);
  const after = mapTime(a, 4); near(after.t, 12); near(after.rate, 1);
  const before = mapTime(a, 0.5); near(before.t, 9.5); near(before.rate, 1);
});

test('cleanAnchors drops anchors that would run time backwards or are missing', () => {
  assert.deepEqual(cleanAnchors([[3, 1], [1, 2], [2, 3], [4, NaN]]), [[1, 2], [2, 3]]);
});

test('phaseAnchors pairs prep, contact and follow-through', () => {
  const times = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
  const a = phaseAnchors(times, { prep: 1, contact: 3, follow: 5 }, times, { prep: 0, contact: 1, follow: 2 });
  assert.deepEqual(a, [[0.1, 0], [0.3, 0.1], [0.5, 0.2]]);
});
