// The "ideal swing": a model player drawn side-on (front wall to the right), as key poses that the
// animation moves between. Pure data + maths so it can move into the Reps app later.
// Units are metres for a ~1.75 m player, x forward (towards the front wall), y up from the floor.
// The poses follow the swing checks: racket up early (wrist above shoulder), front knee ~120°,
// wide lunge, chest up (< 30° lean), head still from contact through the follow-through.

export const RACKET_LEN = 0.66;

// Racket: angle in degrees from the wrist (0 = pointing forward, 90 = straight up).
const READY = {
  head: [0.06, 1.62], neck: [0.03, 1.44], hip: [0, 0.94],
  elbow: [0.16, 1.18], wrist: [0.32, 1.22], racket: 62,
  elbowB: [-0.08, 1.16], wristB: [0.08, 1.02],
  kneeF: [0.16, 0.5], ankleF: [0.16, 0.06], toeF: [0.3, 0.03],
  kneeB: [-0.12, 0.5], ankleB: [-0.18, 0.06], toeB: [-0.04, 0.03],
};

const LUNGE = {
  hip: [0, 0.7],
  kneeF: [0.45, 0.52], ankleF: [0.5, 0.07], toeF: [0.68, 0.03],
  kneeB: [-0.3, 0.32], ankleB: [-0.62, 0.1], toeB: [-0.5, 0.03],
};

export const IDEAL = {
  forehand: {
    name: 'Forehand drive',
    keys: [
      { phase: 'ready', ...READY },
      {
        phase: 'prep',
        head: [0.02, 1.56], neck: [0, 1.38], hip: [-0.02, 0.86],
        elbow: [-0.24, 1.34], wrist: [-0.24, 1.58], racket: 100,
        elbowB: [0.18, 1.26], wristB: [0.4, 1.3],
        kneeF: [0.3, 0.5], ankleF: [0.4, 0.12], toeF: [0.54, 0.1],
        kneeB: [-0.2, 0.46], ankleB: [-0.34, 0.06], toeB: [-0.2, 0.03],
      },
      {
        phase: 'contact', ...LUNGE,
        head: [0.24, 1.33], neck: [0.17, 1.17],
        elbow: [0.34, 0.96], wrist: [0.55, 0.8], racket: -24,
        elbowB: [-0.12, 1.0], wristB: [-0.36, 0.98],
      },
      {
        phase: 'follow', ...LUNGE,
        head: [0.24, 1.33], neck: [0.17, 1.17],
        elbow: [0.42, 1.06], wrist: [0.38, 1.34], racket: 118,
        elbowB: [-0.14, 1.02], wristB: [-0.38, 1.04],
      },
      { phase: 'ready', ...READY },
    ],
    cues: {
      ready: 'Ready on the T — racket up in front.',
      prep: 'Racket up early: wrist above shoulder, racket head up, as you move.',
      contact: 'Lunge: front knee ~120°, wide base, chest up. Ball beside the front foot.',
      follow: 'Swing through towards the target. Head stays down and still.',
    },
  },
  backhand: {
    name: 'Backhand drive',
    keys: [
      { phase: 'ready', ...READY },
      {
        phase: 'prep',
        head: [0, 1.56], neck: [-0.02, 1.38], hip: [-0.02, 0.86],
        elbow: [0.08, 1.3], wrist: [-0.12, 1.5], racket: 112,
        elbowB: [-0.12, 1.2], wristB: [-0.04, 1.36],
        kneeF: [0.3, 0.5], ankleF: [0.4, 0.12], toeF: [0.54, 0.1],
        kneeB: [-0.2, 0.46], ankleB: [-0.34, 0.06], toeB: [-0.2, 0.03],
      },
      {
        phase: 'contact', ...LUNGE,
        head: [0.22, 1.34], neck: [0.15, 1.18],
        elbow: [0.4, 0.98], wrist: [0.62, 0.82], racket: -20,
        elbowB: [-0.1, 1.02], wristB: [-0.3, 0.92],
      },
      {
        phase: 'follow', ...LUNGE,
        head: [0.22, 1.34], neck: [0.15, 1.18],
        elbow: [0.5, 1.2], wrist: [0.6, 1.5], racket: 96,
        elbowB: [-0.14, 1.04], wristB: [-0.36, 0.98],
      },
      { phase: 'ready', ...READY },
    ],
    cues: {
      ready: 'Ready on the T — racket up in front.',
      prep: 'Turn the shoulders, racket up and back over the opposite shoulder.',
      contact: 'Lunge: front knee ~120°, wide base, chest up. Ball just in front of the front foot.',
      follow: 'Finish high towards the target. Head stays down and still.',
    },
  },
};

/** Share of a loop spent going from key k to key k+1 (prep is slow, the hit itself is quick). */
export const SEGMENTS = [0.3, 0.27, 0.13, 0.3];

const ease = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * The pose at position u along the keys (0 = ready, 1 = prep, 2 = contact, 3 = follow, 4 = ready).
 * Returns joints as [x, y] plus `tip` (racket head end) and `phase` (the nearest key's name).
 */
export function poseAt(shot, u) {
  const keys = (IDEAL[shot] || IDEAL.forehand).keys;
  const last = keys.length - 1;
  u = Math.min(last, Math.max(0, Number.isFinite(u) ? u : 0));
  const k = Math.min(last - 1, Math.floor(u)), t = ease(u - k);
  const a = keys[k], b = keys[k + 1];
  const out = {};
  for (const j of Object.keys(a)) {
    if (j === 'phase') continue;
    if (j === 'racket') {
      let d = b.racket - a.racket; // shortest way round
      d = ((d + 540) % 360) - 180;
      out.racket = a.racket + d * t;
    } else out[j] = [lerp(a[j][0], b[j][0], t), lerp(a[j][1], b[j][1], t)];
  }
  const r = (out.racket * Math.PI) / 180;
  out.tip = [out.wrist[0] + Math.cos(r) * RACKET_LEN, out.wrist[1] + Math.sin(r) * RACKET_LEN];
  out.phase = keys[Math.round(u)].phase;
  return out;
}

/** u for a free-running loop: `period` seconds from ready back to ready. */
export function loopU(seconds, period = 2.6) {
  let f = (seconds / period) % 1;
  if (f < 0) f += 1;
  let acc = 0;
  for (let k = 0; k < SEGMENTS.length; k++) {
    if (f <= acc + SEGMENTS[k]) return k + (f - acc) / SEGMENTS[k];
    acc += SEGMENTS[k];
  }
  return SEGMENTS.length;
}

/**
 * u that puts the model at the same moment as the video: the video's prep, contact and
 * follow-through times map to keys 1, 2, 3; `lead` seconds before prep and after follow-through
 * cover the ready poses. Outside that window: null (the model runs on its own).
 */
export function syncedU(t, { prep, contact, follow }, lead = 0.5) {
  const pts = [[prep - lead, 0], [prep, 1], [contact, 2], [follow, 3], [follow + lead, 4]];
  if (!(t >= pts[0][0] && t <= pts[4][0])) return null;
  for (let k = 0; k < 4; k++) {
    const [t0, u0] = pts[k], [t1, u1] = pts[k + 1];
    if (t <= t1) return t1 > t0 ? u0 + ((t - t0) / (t1 - t0)) * (u1 - u0) : u1;
  }
  return 4;
}

/** Angle at b (degrees) between a–b–c, for checking the key poses against the swing checks. */
export function jointAngle(a, b, c) {
  const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}
