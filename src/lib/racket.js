// Racket position and angle. The pose model doesn't see the racket, so:
//  1. an object detector ("tennis racket" — squash rackets look the same to it) gives a box;
//     the box corner nearest the hitting wrist is the handle, the opposite corner the head.
//  2. if nothing is detected near the hand, a rough estimate from the hand's direction.
//  3. the coach can drag the line's ends to correct it.
import { L, pt, mid, dist } from './pose.js';

/** Angle to the ground in degrees: 0 = parallel to the floor, + = head above hand, − = below. */
export function racketAngle(handle, head, w, h) {
  const dx = (head.x - handle.x) * w, dy = (head.y - handle.y) * h;
  return (Math.atan2(-dy, Math.abs(dx)) * 180) / Math.PI;
}

export function describeAngle(a) {
  if (a > 60) return 'racket head up';
  if (a > 10) return 'head above the hand';
  if (a >= -10) return 'flat — parallel to the floor';
  return 'head below the hand (dropped)';
}

/** Handle/head from a detection box (normalised) and the wrist (normalised), or null if the box isn't in the hand. */
export function racketFromBox(box, wrist, w, h) {
  const corners = [
    { x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 },
    { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 },
  ];
  const d = (a, b) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);
  let k = 0;
  corners.forEach((c, i) => { if (d(c, wrist) < d(corners[k], wrist)) k = i; });
  const diag = d(corners[0], corners[2]);
  if (d(corners[k], wrist) > 0.45 * diag + 0.02 * Math.max(w, h)) return null; // not in this player's hand
  return { handle: corners[k], head: corners[(k + 2) % 4] };
}

/**
 * Rough racket from the hand: along wrist → knuckles. A squash racket (~69 cm) is about 1.35×
 * the shoulder-to-hip length, which foreshortens less than the forearm does.
 */
export function racketFromHand(p, hand, w = 1, h = 1) {
  const S = hand === 'right'
    ? { el: L.rElbow, wr: L.rWrist, ix: 20, pk: 18 }
    : { el: L.lElbow, wr: L.lWrist, ix: 19, pk: 17 };
  const wr = pt(p, S.wr), el = pt(p, S.el), kn = mid(pt(p, S.ix), pt(p, S.pk));
  const fx = wr.x - el.x, fy = wr.y - el.y, forearm = Math.hypot(fx, fy);
  let dx = kn.x - wr.x, dy = kn.y - wr.y, n = Math.hypot(dx, dy);
  if (!(n > 1e-4) || kn.v < 0.3) { dx = fx; dy = fy; n = forearm; } // no knuckles: continue the forearm
  if (!(n > 1e-4)) return null;
  // Work in pixels (so the length isn't skewed by the frame's aspect ratio), then back to 0–1
  const torso = dist(mid(pt(p, L.lShoulder, w, h), pt(p, L.rShoulder, w, h)), mid(pt(p, L.lHip, w, h), pt(p, L.rHip, w, h)));
  const ux = dx * w, uy = dy * h, un = Math.hypot(ux, uy);
  const len = 1.35 * torso;
  return { handle: { x: wr.x, y: wr.y }, head: { x: wr.x + ((ux / un) * len) / w, y: wr.y + ((uy / un) * len) / h } };
}

/**
 * Best racket at contact from detections on frames near it.
 * @param {{offset:number, dets:{x0,y0,x1,y1,score}[], wrist:{x,y}|null}[]} frames  offset = frames from contact
 */
export function racketAtContact(frames, w, h) {
  let best = null;
  for (const f of frames) {
    if (!f.wrist) continue;
    for (const b of f.dets) {
      const r = racketFromBox(b, f.wrist, w, h);
      if (!r) continue;
      const score = b.score - 0.08 * Math.abs(f.offset); // prefer the contact frame itself
      if (!best || score > best.score) best = { ...r, score, offset: f.offset };
    }
  }
  return best;
}
