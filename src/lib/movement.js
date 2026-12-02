// Player movement on the court floor: positions, distance, speed, time on the T, heat map.
import { floorPoint, smooth } from './pose.js';
import { applyH, COURT, T_POINT } from './court.js';

const T_RADIUS = 1.25; // metres — "on the T"
const MAX_SPEED = 9; // m/s — anything faster between samples is a tracking glitch

/** Court positions (metres) per sample for one track; null where unseen or off court. */
export function courtPath(times, poses, H) {
  const raw = poses.map((p) => {
    if (!p) return null;
    const f = floorPoint(p);
    if (f.v < 0.2) return null;
    const c = applyH(H, f.x, f.y);
    const m = 0.6;
    if (c.x < -m || c.x > COURT.width + m || c.y < -m || c.y > COURT.length + m) return null;
    return c;
  });
  // Median-of-3 then moving average, per axis, to steady the footwork jitter
  const med = raw.map((c, i) => {
    const n = [raw[i - 1], c, raw[i + 1]].filter(Boolean);
    if (!c || n.length < 3) return c;
    const mx = n.map((q) => q.x).sort((a, b) => a - b)[1];
    const my = n.map((q) => q.y).sort((a, b) => a - b)[1];
    return { x: mx, y: my };
  });
  const xs = smooth(med.map((c) => c?.x ?? null), 2), ys = smooth(med.map((c) => c?.y ?? null), 2);
  return med.map((c, i) => (c ? { x: clamp(xs[i], 0, COURT.width), y: clamp(ys[i], 0, COURT.length) } : null));
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function movementStats(times, path, { cell = 0.4 } = {}) {
  let distance = 0, seen = 0, onT = 0, tDist = 0, front = 0, left = 0, moving = 0, movingDist = 0;
  const speeds = [];
  const cols = Math.ceil(COURT.width / cell), rows = Math.ceil(COURT.length / cell);
  const heat = new Float32Array(cols * rows);
  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    if (!c) continue;
    const dtNext = i + 1 < times.length ? times[i + 1] - times[i] : 0;
    seen += dtNext;
    const dT = Math.hypot(c.x - T_POINT.x, c.y - T_POINT.y);
    tDist += dT * dtNext;
    if (dT <= T_RADIUS) onT += dtNext;
    if (c.y < COURT.shortLine) front += dtNext;
    if (c.x < COURT.width / 2) left += dtNext;
    heat[Math.min(rows - 1, Math.floor(c.y / cell)) * cols + Math.min(cols - 1, Math.floor(c.x / cell))] += dtNext;
    const n = path[i + 1];
    if (n && dtNext > 0 && dtNext <= 0.5) {
      const d = Math.hypot(n.x - c.x, n.y - c.y), v = d / dtNext;
      if (v <= MAX_SPEED) {
        distance += d;
        speeds.push(v);
        if (v > 0.5) { moving += dtNext; movingDist += d; }
      }
    }
  }
  const sorted = speeds.slice().sort((a, b) => a - b);
  return {
    seconds: seen,
    distance,
    avgSpeed: moving ? movingDist / moving : 0,
    topSpeed: sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.97)] : 0, // 97th pct ignores glitches
    tPct: seen ? onT / seen : 0,
    avgFromT: seen ? tDist / seen : 0,
    frontPct: seen ? front / seen : 0,
    leftPct: seen ? left / seen : 0,
    heat, cols, rows, cell,
  };
}
