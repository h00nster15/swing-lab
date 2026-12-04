import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipSnapshot, sessionSnapshot, snapshotFiles, unusedFiles, defaultName, describe, fileKey } from '../../src/lib/session.js';

const file = (name, size = 10) => ({ name, size, lastModified: 1 });
const LABELS = { left: 'Left side', right: 'Right side', behind: 'Behind' };

test('clipSnapshot keeps the analysis and drops racket searches still running', () => {
  const c = {
    file: file('a.mp4'), times: [0, 0.1], frames: [[new Float32Array([1, 2])], []], fps: 10, sel: 1, swingIdx: 0,
    swings: [{ prep: 0, contact: 1, follow: 1 }], heightCm: 180, racketEdit: {}, racketCache: { '1:1': { source: 'hand' }, '1:5': { pending: true } },
    video: {}, tracks: [1], feats: [2],
  };
  const s = clipSnapshot(c);
  assert.equal(s.fileKey, fileKey(c.file));
  assert.deepEqual(Object.keys(s.racketCache), ['1:1']);
  assert.equal(s.heightCm, 180);
  assert.equal(s.video, undefined); // live objects and things recomputed on load are not saved
  assert.equal(s.tracks, undefined);
  assert.equal(clipSnapshot({ file: null }), null);
});

test('sessionSnapshot keeps only angles with videos, and their line-ups', () => {
  const pair = (main, ref, extra = {}) => ({ main: { file: main }, ref: { file: ref }, showRef: !!ref, sync: true, align: 'contact', anchor: null, link: { align: 'contact', anchor: null }, ...extra });
  const snap = sessionSnapshot({
    angle: 'right', view: 'all', base: 'left',
    pairs: {
      left: pair(file('a.mp4'), null),
      right: pair(file('b.mp4'), file('pro.mp4'), { align: 'manual', anchor: { m: 1, r: 2 }, link: { align: 'manual', anchor: { b: 1, a: 1.2 } } }),
      behind: pair(null, null),
    },
  });
  assert.deepEqual(Object.keys(snap.pairs), ['left', 'right']);
  assert.deepEqual(snap.pairs.right.anchor, { m: 1, r: 2 });
  assert.deepEqual(snap.pairs.right.link.anchor, { b: 1, a: 1.2 });
  assert.equal(snap.base, 'left');
  assert.deepEqual(snapshotFiles(snap).sort(), ['a.mp4|10|1', 'b.mp4|10|1', 'pro.mp4|10|1']);
  assert.equal(describe(snap, LABELS), 'Left side · Right side + reference');
  assert.equal(defaultName(snap, LABELS, new Date(2026, 11, 4)), 'a (2 angles) · 2026-12-04');
});

test('unusedFiles keeps files another session still uses', () => {
  assert.deepEqual(unusedFiles(['x', 'y', 'z'], [{ fileKeys: ['y'] }, { fileKeys: ['z', 'q'] }]), ['x']);
});
