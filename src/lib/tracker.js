// Links the people detected in each frame into tracks ("Player A", "Player B", …).
// Nearest-neighbour on the hip centre with a constant-velocity guess, so two players who
// pass each other usually keep their identities. A person lost for up to `maxGap` seconds
// picks their old track back up.
import { center, bbox } from './pose.js';

/**
 * @param {number[]} times               sample times (s)
 * @param {Float32Array[][]} frames      detected poses per sample
 * @returns {{id:number, poses:(Float32Array|null)[], coverage:number}[]} tracks, most-seen first
 */
export function buildTracks(times, frames, { maxJump = 0.22, maxGap = 1.5 } = {}) {
  const tracks = [];
  for (let f = 0; f < frames.length; f++) {
    const t = times[f];
    const dets = frames[f].map((p) => {
      const c = center(p), b = bbox(p);
      return { p, c, h: b.y1 - b.y0 };
    });
    const live = tracks.filter((tr) => t - tr.lastT <= maxGap);
    // All (track, detection) pairs by distance to the track's predicted position.
    const pairs = [];
    for (const tr of live) {
      const dt = t - tr.lastT;
      const px = tr.c.x + tr.vx * Math.min(dt, 0.3), py = tr.c.y + tr.vy * Math.min(dt, 0.3);
      dets.forEach((d, di) => {
        const sizeDiff = Math.abs(d.h - tr.h) / Math.max(d.h, tr.h, 1e-3);
        const cost = Math.hypot(d.c.x - px, d.c.y - py) + 0.1 * sizeDiff;
        if (cost <= maxJump * (1 + Math.min(dt, 1))) pairs.push({ tr, di, cost });
      });
    }
    pairs.sort((a, b) => a.cost - b.cost);
    const usedT = new Set(), usedD = new Set();
    for (const { tr, di, cost } of pairs) {
      if (usedT.has(tr) || usedD.has(di)) continue;
      usedT.add(tr); usedD.add(di);
      update(tr, dets[di], f, t, cost);
    }
    dets.forEach((d, di) => {
      if (usedD.has(di)) return;
      const tr = { id: tracks.length, poses: [], c: d.c, vx: 0, vy: 0, h: d.h, lastT: t, n: 0 };
      tracks.push(tr);
      update(tr, d, f, t, 0);
    });
  }
  const full = tracks.map((tr) => {
    const poses = new Array(frames.length).fill(null);
    tr.poses.forEach(([f, p]) => { poses[f] = p; });
    return { poses, n: tr.n };
  });
  return mergeFragments(times, full)
    .map((tr) => ({ poses: tr.poses, coverage: tr.n / Math.max(1, frames.length) }))
    .filter((tr) => tr.coverage >= 0.05)
    .sort((a, b) => b.coverage - a.coverage)
    .map((tr, id) => ({ id, ...tr }));
}

/**
 * Joins pieces of one person that the frame-to-frame pass split apart (e.g. after being hidden
 * longer than maxGap): two tracks that never appear together and where one ends near where the
 * other begins become one.
 */
function mergeFragments(times, tracks, { maxGap = 4, maxDist = 0.3 } = {}) {
  const span = (tr) => {
    let a = -1, b = -1;
    tr.poses.forEach((p, i) => { if (p) { if (a < 0) a = i; b = i; } });
    return [a, b];
  };
  const list = tracks.slice().sort((x, y) => y.n - x.n);
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < list.length; i++) for (let j = 0; j < list.length; j++) {
      if (i === j) continue;
      const A = list[i], B = list[j];
      const [, aEnd] = span(A), [bStart] = span(B);
      if (aEnd < 0 || bStart <= aEnd || times[bStart] - times[aEnd] > maxGap) continue;
      if (B.poses.some((p, k) => p && A.poses[k])) continue;
      const ca = center(A.poses[aEnd]), cb = center(B.poses[bStart]);
      if (Math.hypot(ca.x - cb.x, ca.y - cb.y) > maxDist) continue;
      B.poses.forEach((p, k) => { if (p) A.poses[k] = p; });
      A.n += B.n;
      list.splice(j, 1);
      changed = true;
      break outer;
    }
  }
  return list;
}

function update(tr, d, f, t, _cost) {
  const dt = t - tr.lastT;
  if (tr.n && dt > 0) {
    const a = 0.5;
    tr.vx = a * ((d.c.x - tr.c.x) / dt) + (1 - a) * tr.vx;
    tr.vy = a * ((d.c.y - tr.c.y) / dt) + (1 - a) * tr.vy;
  }
  tr.c = d.c; tr.h = d.h; tr.lastT = t; tr.n++;
  tr.poses.push([f, d.p]);
}

export const TRACK_NAMES = ['A', 'B', 'C', 'D', 'E', 'F'];
export const TRACK_COLORS = ['#38bdf8', '#fb923c', '#a3e635', '#f472b6', '#c084fc', '#facc15'];
