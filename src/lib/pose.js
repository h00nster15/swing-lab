// One detected person in one frame, packed in a Float32Array (cheap to keep thousands of them):
//   [0, 132)   33 image landmarks × (x, y, z, visibility) — x, y normalised 0–1 of the frame
//   [132, 231) 33 world landmarks × (x, y, z) — metres, origin between the hips, y points down
export const POSE_SIZE = 231;
const WORLD = 132;

// MediaPipe landmark indices (the person's own left / right)
export const L = {
  nose: 0,
  lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16,
  lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28,
  lHeel: 29, rHeel: 30, lFoot: 31, rFoot: 32,
};

export const BONES = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32],
];

export function packPose(landmarks, world) {
  const p = new Float32Array(POSE_SIZE);
  for (let i = 0; i < 33; i++) {
    const a = landmarks[i];
    p[i * 4] = a.x; p[i * 4 + 1] = a.y; p[i * 4 + 2] = a.z; p[i * 4 + 3] = a.visibility ?? 1;
    const w = world?.[i];
    if (w) { p[WORLD + i * 3] = w.x; p[WORLD + i * 3 + 1] = w.y; p[WORLD + i * 3 + 2] = w.z; }
  }
  return p;
}

/** Image point in pixels (pass the frame size) — {x, y, v}. */
export function pt(p, i, w = 1, h = 1) {
  return { x: p[i * 4] * w, y: p[i * 4 + 1] * h, v: p[i * 4 + 3] };
}

/** World point [x, y, z] in metres. */
export function wpt(p, i) {
  return [p[WORLD + i * 3], p[WORLD + i * 3 + 1], p[WORLD + i * 3 + 2]];
}

export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Angle at b (degrees) between b→a and b→c, for 3-element arrays. */
export function angle3(a, b, c) {
  const u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const nu = Math.hypot(...u), nv = Math.hypot(...v);
  if (!nu || !nv) return NaN;
  const cos = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/** Hip centre in normalised image coordinates — the point a person is tracked by. */
export function center(p) {
  return mid(pt(p, L.lHip), pt(p, L.rHip));
}

/** Where the person stands: midpoint of the two heels, normalised image coordinates. */
export function floorPoint(p) {
  return mid(pt(p, L.lHeel), pt(p, L.rHeel));
}

/** Shoulder-mid to hip-mid distance in pixels — the body-size unit for speeds and widths. */
export function torsoLen(p, w, h) {
  return dist(mid(pt(p, L.lShoulder, w, h), pt(p, L.rShoulder, w, h)), mid(pt(p, L.lHip, w, h), pt(p, L.rHip, w, h)));
}

/** Bounding box of the visible landmarks, normalised. */
export function bbox(p) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (let i = 0; i < 33; i++) {
    if (p[i * 4 + 3] < 0.3) continue;
    x0 = Math.min(x0, p[i * 4]); x1 = Math.max(x1, p[i * 4]);
    y0 = Math.min(y0, p[i * 4 + 1]); y1 = Math.max(y1, p[i * 4 + 1]);
  }
  return { x0, y0, x1, y1 };
}

/** Index of the time sample nearest t (times sorted ascending). */
export function nearestIndex(times, t) {
  if (!times.length) return -1;
  let lo = 0, hi = times.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (times[m] < t) lo = m + 1; else hi = m;
  }
  if (lo > 0 && Math.abs(times[lo - 1] - t) <= Math.abs(times[lo] - t)) return lo - 1;
  return lo;
}

/** Centred moving average that skips nulls/NaN. */
export function smooth(values, radius = 1) {
  return values.map((_, i) => {
    let s = 0, n = 0;
    for (let k = i - radius; k <= i + radius; k++) {
      const v = values[k];
      if (v != null && Number.isFinite(v)) { s += v; n++; }
    }
    return n && values[i] != null && Number.isFinite(values[i]) ? s / n : null;
  });
}

export function percentile(values, q) {
  const a = values.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}
