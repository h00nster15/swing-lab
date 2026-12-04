// Lining a reference video up with the main one.
// An anchor is a pair [mainTime, refTime] of moments that should be on screen together.

/** Keeps anchors that move forward in both videos (drops ones that would make time run backwards). */
export function cleanAnchors(anchors) {
  const out = [];
  for (const a of [...anchors].filter((p) => p.every(Number.isFinite)).sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (!last || (a[0] > last[0] + 1e-6 && a[1] > last[1] + 1e-6)) out.push(a);
  }
  return out;
}

/**
 * Reference time for main time t. Between anchors time is stretched linearly; before the first
 * and after the last both videos run at the same speed. `rate` is how fast the reference must
 * play relative to the main video at t. Returns null with no anchors.
 */
export function mapTime(anchors, t) {
  const a = cleanAnchors(anchors);
  if (!a.length) return null;
  if (t <= a[0][0]) return { t: a[0][1] + (t - a[0][0]), rate: 1 };
  const last = a[a.length - 1];
  if (t >= last[0]) return { t: last[1] + (t - last[0]), rate: 1 };
  let k = 0;
  while (t > a[k + 1][0]) k++;
  const [m0, r0] = a[k], [m1, r1] = a[k + 1];
  const rate = (r1 - r0) / (m1 - m0);
  return { t: r0 + (t - m0) * rate, rate };
}

/** Anchors at preparation, contact and follow-through of two swings (so the tempo matches too). */
export function phaseAnchors(mainTimes, mainSwing, refTimes, refSwing) {
  return cleanAnchors(['prep', 'contact', 'follow'].map((k) => [mainTimes[mainSwing[k]], refTimes[refSwing[k]]]));
}
