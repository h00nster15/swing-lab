// Swing analysis for one tracked person.
// Contact ≈ the moment the hitting wrist moves fastest. Preparation = the wrist's highest point
// before that; follow-through = where the wrist has slowed to under 30 % of its peak.
import { L, pt, wpt, mid, dist, angle3, torsoLen, smooth } from './pose.js';

/** Per-frame measurements. Distances are in torso lengths so they don't depend on zoom. */
export function swingFeatures(times, poses, { w, h, hand = 'right' }) {
  const S = hand === 'right'
    ? { sh: L.rShoulder, el: L.rElbow, wr: L.rWrist }
    : { sh: L.lShoulder, el: L.lElbow, wr: L.lWrist };
  const raw = poses.map((p) => {
    if (!p) return null;
    const torso = torsoLen(p, w, h);
    if (!(torso > 1)) return null;
    const sh = pt(p, S.sh, w, h), wr = pt(p, S.wr, w, h), nose = pt(p, L.nose, w, h);
    const shMid = mid(pt(p, L.lShoulder, w, h), pt(p, L.rShoulder, w, h));
    const hipMid = mid(pt(p, L.lHip, w, h), pt(p, L.rHip, w, h));
    const kneeL = angle3(wpt(p, L.lHip), wpt(p, L.lKnee), wpt(p, L.lAnkle));
    const kneeR = angle3(wpt(p, L.rHip), wpt(p, L.rKnee), wpt(p, L.rAnkle));
    // Shoulder line vs hip line, seen from above (world x–z plane)
    const ls = wpt(p, L.lShoulder), rs = wpt(p, L.rShoulder), lh = wpt(p, L.lHip), rh = wpt(p, L.rHip);
    let sep = (Math.atan2(rs[2] - ls[2], rs[0] - ls[0]) - Math.atan2(rh[2] - lh[2], rh[0] - lh[0])) * 180 / Math.PI;
    sep = Math.abs(((sep + 540) % 360) - 180);
    return {
      torso,
      wrist: wr,
      hip: hipMid,
      noseY: nose.y,
      wristHeight: (sh.y - wr.y) / torso,
      elbow: angle3(wpt(p, S.sh), wpt(p, S.el), wpt(p, S.wr)),
      kneeL, kneeR,
      frontKnee: Math.min(kneeL, kneeR),
      trunkLean: Math.abs(Math.atan2(shMid.x - hipMid.x, hipMid.y - shMid.y) * 180 / Math.PI),
      stance: dist(pt(p, L.lAnkle, w, h), pt(p, L.rAnkle, w, h)) / torso,
      separation: sep,
      armVis: Math.min(sh.v, wr.v, pt(p, S.el).v),
    };
  });
  // Wrist speed (torso lengths / s). Positions are smoothed over ~50 ms and differenced across
  // ~50 ms, so sampling faster than the camera's frame rate (repeated frames) doesn't make spikes.
  const per = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 1 / 30;
  const r = Math.max(1, Math.round(0.025 / per));
  const wx = smooth(raw.map((f) => f?.wrist.x ?? null), r), wy = smooth(raw.map((f) => f?.wrist.y ?? null), r);
  const speed = raw.map((f, i) => {
    if (!f) return null;
    let a = i - r, b = i + r;
    while (a < i && wx[a] == null) a++;
    while (b > i && wx[b] == null) b--;
    if (a === b) return null;
    const dt = times[b] - times[a];
    if (!(dt > 0) || dt > 0.25) return null;
    return Math.hypot(wx[b] - wx[a], wy[b] - wy[a]) / dt / f.torso;
  });
  const sSpeed = smooth(speed, r);
  // Joint angles from 3D landmarks jitter frame to frame; steady them over the same window
  const sm = {};
  for (const k of ['elbow', 'kneeL', 'kneeR', 'trunkLean', 'separation']) sm[k] = smooth(raw.map((f) => f?.[k] ?? null), r);
  return raw.map((f, i) => {
    if (!f) return null;
    const out = { ...f, speed: sSpeed[i] };
    for (const k in sm) if (sm[k][i] != null) out[k] = sm[k][i];
    out.frontKnee = Math.min(out.kneeL, out.kneeR);
    return out;
  });
}

/** Finds the swings: wrist-speed peaks at least `minGap` s apart. */
export function detectSwings(times, feats, { minGap = 0.7, minSpeed = 2.5 } = {}) {
  const sp = feats.map((f) => f?.speed ?? 0);
  const top = Math.max(0, ...sp);
  const thr = Math.max(minSpeed, top * 0.35);
  const peaks = [];
  for (let i = 0; i < sp.length; i++) {
    if (sp[i] < thr) continue;
    if (sp[i] < (sp[i - 1] ?? 0) || sp[i] < (sp[i + 1] ?? 0)) continue;
    const last = peaks[peaks.length - 1];
    if (last != null && times[i] - times[last] < minGap) {
      if (sp[i] > sp[last]) peaks[peaks.length - 1] = i;
      continue;
    }
    peaks.push(i);
  }
  return peaks.map((c, k) => swingPhases(times, feats, c, k ? peaks[k - 1] : -1));
}

/** Preparation / contact / follow-through frame indices around a contact frame. */
export function swingPhases(times, feats, contact, prevContact = -1) {
  const tc = times[contact];
  const peak = feats[contact]?.speed ?? 0;
  let prep = contact, best = -Infinity;
  for (let i = contact - 1; i > prevContact && i >= 0 && tc - times[i] <= 1.2; i--) {
    const f = feats[i];
    if (f && tc - times[i] >= 0.08 && f.wristHeight > best) { best = f.wristHeight; prep = i; }
  }
  let follow = contact;
  for (let i = contact + 1; i < feats.length && times[i] - tc <= 0.8; i++) {
    follow = i;
    if (feats[i] && (feats[i].speed ?? 0) < peak * 0.3) break;
  }
  return { prep, contact, follow, peakSpeed: peak };
}

/**
 * The hand's path through a swing (prep → follow-through) and how far it travels, measured
 * relative to the body (hip centre) so the player's own lunge or step isn't counted as swing.
 * The path is placed where the body is at contact. bodyTravel = how far the hips moved.
 * Centimetres come from the player's height: shoulder-to-hip is about 30 % of standing height.
 */
export function swingPath(times, feats, ph, { heightCm = 170 } = {}) {
  const points = [];
  const fc = feats[ph.contact];
  if (!fc) return null;
  const hc = fc.hip ?? { x: 0, y: 0 };
  for (let i = ph.prep; i <= ph.follow; i++) {
    const f = feats[i];
    if (!f) continue;
    const h = f.hip ?? { x: 0, y: 0 };
    points.push({ i, x: f.wrist.x - h.x + hc.x, y: f.wrist.y - h.y + hc.y });
  }
  if (points.length < 2) return null;
  smoothPath(points, times, fc.torso);
  const cmPerPx = (0.3 * heightCm) / fc.torso;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  // Direction of the hand at contact, over a few frames either side (+ = moving down, high-to-low)
  const k = points.findIndex((p) => p.i >= ph.contact);
  let lo = Math.max(0, k - 1), hi = Math.min(points.length - 1, k + 1);
  while (lo > 0 && times[ph.contact] - times[points[lo].i] < 0.04) lo--;
  while (hi < points.length - 1 && times[points[hi].i] - times[ph.contact] < 0.04) hi++;
  const a = points[lo], b = points[hi];
  const dir = a === b ? NaN : (Math.atan2(b.y - a.y, Math.abs(b.x - a.x)) * 180) / Math.PI;
  const fp = feats[ph.prep], ff = feats[ph.follow];
  const pc = points.find((p) => p.i === ph.contact), pp = points.find((p) => p.i === ph.prep);
  return {
    points,
    horizontal: (Math.max(...xs) - Math.min(...xs)) * cmPerPx,
    vertical: (Math.max(...ys) - Math.min(...ys)) * cmPerPx,
    drop: pc && pp ? (pc.y - pp.y) * cmPerPx : NaN,
    bodyTravel: fp?.hip && ff?.hip ? Math.hypot(ff.hip.x - fp.hip.x, ff.hip.y - fp.hip.y) * cmPerPx : NaN,
    direction: dir,
    cmPerPx,
  };
}

/**
 * In place: drops single-frame glitches (the wrist point jumping more than 1.5 torso lengths
 * and straight back), then a median-of-3 and a ~60 ms moving average, so jitter doesn't
 * inflate the travel distances.
 */
function smoothPath(points, times, torso) {
  for (let k = 1; k < points.length - 1; k++) {
    const a = points[k - 1], b = points[k], c = points[k + 1];
    const jump = Math.hypot(b.x - a.x, b.y - a.y), back = Math.hypot(c.x - b.x, c.y - b.y), skip = Math.hypot(c.x - a.x, c.y - a.y);
    if (jump > 1.5 * torso && back > 1.5 * torso && skip < 0.5 * Math.min(jump, back)) { b.x = (a.x + c.x) / 2; b.y = (a.y + c.y) / 2; }
  }
  const med = (k, key) => {
    if (k === 0 || k === points.length - 1) return points[k][key];
    return [points[k - 1][key], points[k][key], points[k + 1][key]].sort((p, q) => p - q)[1];
  };
  const m = points.map((_, k) => ({ x: med(k, 'x'), y: med(k, 'y') }));
  const per = points.length > 1 ? (times[points[points.length - 1].i] - times[points[0].i]) / (points.length - 1) : 1 / 30;
  const r = Math.max(1, Math.round(0.03 / Math.max(per, 1e-3)));
  points.forEach((p, k) => {
    let sx = 0, sy = 0, n = 0;
    const rk = Math.min(r, k, points.length - 1 - k); // symmetric window, so the ends aren't pulled inward
    for (let j = k - rk; j <= k + rk; j++) { sx += m[j].x; sy += m[j].y; n++; }
    p.x = sx / n; p.y = sy / n;
  });
}

// Starter thresholds — coaches can argue with these; they are meant as prompts, not verdicts.
export const CHECKS = [
  {
    key: 'prep', title: 'Racket preparation', phase: 'prep',
    value: (f) => f.wristHeight, unit: '', fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} torso`,
    grade: (v) => (v >= 0 ? 'good' : v >= -0.4 ? 'ok' : 'work'),
    tip: { good: 'Racket up early — wrist at or above shoulder height.', ok: 'Prep is a little low. Get the racket up as you move.', work: 'Racket prep is low. Lift the racket (wrist above shoulder) before the swing.' },
  },
  {
    key: 'knee', title: 'Getting down', phase: 'contact',
    value: (f) => f.frontKnee, fmt: (v) => `${v.toFixed(0)}° front knee`,
    grade: (v) => (v <= 135 ? 'good' : v <= 155 ? 'ok' : 'work'),
    tip: { good: 'Good knee bend at contact.', ok: 'Some bend — get a bit lower to the ball.', work: 'Standing too tall at contact. Bend the front knee and get down to the ball.' },
  },
  {
    key: 'base', title: 'Base / lunge', phase: 'contact',
    value: (f) => f.stance, fmt: (v) => `${v.toFixed(2)} torso`,
    grade: (v) => (v >= 1.4 ? 'good' : v >= 1.0 ? 'ok' : 'work'),
    tip: { good: 'Wide, stable base at contact.', ok: 'Base is a little narrow. Lunge into the shot.', work: 'Feet too close together at contact. Step / lunge into the ball.' },
  },
  {
    key: 'stay', title: 'Staying down', phase: 'follow',
    value: (f, ph, feats) => (feats[ph.contact].noseY - f.noseY) / feats[ph.contact].torso,
    fmt: (v) => `head ${v >= 0 ? 'rose' : 'dropped'} ${Math.abs(v).toFixed(2)} torso`,
    grade: (v) => (v <= 0.08 ? 'good' : v <= 0.18 ? 'ok' : 'work'),
    tip: { good: 'Head stays down through the shot.', ok: 'Head comes up a little early.', work: 'Coming up out of the shot. Hold the finish and keep the head still.' },
  },
  {
    key: 'lean', title: 'Balance', phase: 'contact',
    value: (f) => f.trunkLean, fmt: (v) => `${v.toFixed(0)}° trunk lean`,
    grade: (v) => (v <= 30 ? 'good' : v <= 45 ? 'ok' : 'work'),
    tip: { good: 'Upright, balanced chest at contact.', ok: 'Leaning a bit — keep the chest up.', work: 'Leaning heavily. Bend the knees rather than the back.' },
  },
];

export function runChecks(feats, ph) {
  return CHECKS.map((c) => {
    const f = feats[ph[c.phase]];
    if (!f || !feats[ph.contact]) return { ...c, v: null, grade: 'na' };
    const v = c.value(f, ph, feats);
    return { ...c, v, grade: Number.isFinite(v) ? c.grade(v) : 'na' };
  });
}

export const METRICS = [
  { key: 'wristHeight', label: 'Wrist height (vs shoulder)', fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}` },
  { key: 'elbow', label: 'Elbow angle', fmt: (v) => `${v.toFixed(0)}°` },
  { key: 'frontKnee', label: 'Front knee angle', fmt: (v) => `${v.toFixed(0)}°` },
  { key: 'trunkLean', label: 'Trunk lean', fmt: (v) => `${v.toFixed(0)}°` },
  { key: 'stance', label: 'Stance width (torso)', fmt: (v) => v.toFixed(2) },
  { key: 'separation', label: 'Shoulder–hip turn', fmt: (v) => `${v.toFixed(0)}°` },
  { key: 'speed', label: 'Wrist speed (torso/s)', fmt: (v) => v.toFixed(1) },
];

// ───────────── Choosing the key moments by hand ─────────────

export const PHASE_KEYS = ['prep', 'contact', 'follow'];
export const PHASE_NAMES = { prep: 'Preparation', contact: 'Contact', follow: 'Follow-through' };

/**
 * Sets one key moment of a swing to frame i. Returns { swing } or { error }.
 * The moments must stay in order (prep < contact < follow) and the contact must stay between the
 * neighbouring swings' contacts. Moving the contact re-finds the moments the user hasn't picked;
 * moments the user picked are kept while they are still on the right side of the new contact.
 * `swing.picked` marks the hand-picked moments; `swing.auto` keeps what the app found, for Reset.
 */
export function setPhase(times, feats, sw, key, i, { prevContact = -1, nextContact = Infinity } = {}) {
  if (!PHASE_KEYS.includes(key) || !(i >= 0 && i < times.length)) return { error: 'That frame is outside the video.' };
  const picked = { ...(sw.picked || {}) };
  const auto = sw.auto || { prep: sw.prep, contact: sw.contact, follow: sw.follow };
  if (key === 'contact') {
    if (i <= prevContact) return { error: 'Contact can’t be before the previous swing’s contact.' };
    if (i >= nextContact) return { error: 'Contact can’t be after the next swing’s contact.' };
    const fresh = swingPhases(times, feats, i, prevContact);
    const out = { ...sw, ...fresh, auto, picked: { ...picked, contact: true } };
    if (picked.prep && sw.prep < i) out.prep = sw.prep; else delete out.picked.prep;
    if (picked.follow && sw.follow > i) out.follow = sw.follow; else delete out.picked.follow;
    return { swing: out };
  }
  if (key === 'prep' && i >= sw.contact) return { error: 'Preparation has to come before contact.' };
  if (key === 'prep' && i <= prevContact) return { error: 'Preparation can’t be before the previous swing’s contact.' };
  if (key === 'follow' && i <= sw.contact) return { error: 'Follow-through has to come after contact.' };
  if (key === 'follow' && i >= nextContact) return { error: 'Follow-through can’t be after the next swing’s contact.' };
  return { swing: { ...sw, [key]: i, auto, picked: { ...picked, [key]: true } } };
}

/** The swing as the app found it, before any hand-picked moments. */
export function resetPhases(sw) {
  if (!sw.auto) return sw;
  const { auto, picked, ...rest } = sw;
  return { ...rest, ...auto };
}

/** Adds a swing with its contact at frame i (for one the app missed). Returns { swings, index } or { error }. */
export function addSwing(times, feats, swings, i, { minGap = 0.15 } = {}) {
  if (!(i >= 0 && i < times.length)) return { error: 'That frame is outside the video.' };
  if (swings.some((s) => Math.abs(times[s.contact] - times[i]) < minGap)) return { error: 'There is already a swing with its contact at this moment.' };
  const index = swings.filter((s) => s.contact < i).length;
  const prev = swings[index - 1];
  const sw = swingPhases(times, feats, i, prev ? prev.contact : -1);
  const next = swings[index];
  if (next && sw.follow >= next.contact) sw.follow = Math.max(i + 1, next.contact - 1);
  sw.picked = { contact: true };
  sw.added = true;
  return { swings: [...swings.slice(0, index), sw, ...swings.slice(index)], index };
}
