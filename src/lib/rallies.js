// Rally detection without tracking the ball:
//  1. Ball hits from the audio — sharp clicks well above the background (racket and front-wall hits).
//  2. Player activity from the video — how fast the tracked players move.
// A rally is a run of hits with short gaps, backed up (or, with no usable audio, replaced) by
// a stretch of high activity.
import { center, bbox, smooth, percentile } from './pose.js';

/** Sharp transient onsets in a mono signal. Returns [{t, db}] — db = loudness over background. */
export function detectHits(samples, sr, { ratioDb = 10, minSpacing = 0.18 } = {}) {
  const hop = Math.max(1, Math.round(sr * 0.005));
  const n = Math.floor((samples.length - 1) / hop);
  const E = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    const a = k * hop + 1, b = Math.min(samples.length, a + 2 * hop);
    for (let i = a; i < b; i++) { const d = samples[i] - samples[i - 1]; s += d * d; } // high-pass: first difference
    E[k] = s / (b - a) + 1e-12;
  }
  // Background = mean energy over the preceding 0.4 s, skipping the last 30 ms
  const pre = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) pre[k + 1] = pre[k] + E[k];
  const back = Math.round(0.4 / 0.005), skip = Math.round(0.03 / 0.005), around = Math.round(0.1 / 0.005);
  const floor = percentile(Array.from(E.filter((_, i) => i % 7 === 0)), 0.5) * 4;
  const ratio = 10 ** (ratioDb / 10);
  const hits = [];
  for (let k = back; k < n; k++) {
    const bg = (pre[k - skip] - pre[k - back]) / (back - skip);
    if (E[k] < ratio * bg || E[k] < floor) continue;
    let isMax = true;
    for (let j = Math.max(0, k - around); j < Math.min(n, k + around); j++) if (E[j] > E[k]) { isMax = false; break; }
    if (!isMax) continue;
    const t = (k * hop) / sr;
    const last = hits[hits.length - 1];
    if (last && t - last.t < minSpacing) continue;
    hits.push({ t, db: 10 * Math.log10(E[k] / Math.max(bg, 1e-12)) });
  }
  return hits;
}

/** How hard everyone in view is moving, per sample (sum of hip-centre speeds in body heights / s). */
export function activity(times, tracks) {
  const raw = times.map((_, i) => {
    if (i === 0) return null;
    const dt = times[i] - times[i - 1];
    if (!(dt > 0)) return null;
    let s = 0, any = false;
    for (const tr of tracks) {
      const a = tr.poses[i - 1], b = tr.poses[i];
      if (!a || !b) continue;
      const ca = center(a), cb = center(b), bb = bbox(b);
      const hgt = Math.max(0.05, bb.y1 - bb.y0);
      s += Math.min(6, Math.hypot(cb.x - ca.x, cb.y - ca.y) / hgt / dt);
      any = true;
    }
    return any ? s : null;
  });
  const per = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 0.1;
  return smooth(raw, Math.max(1, Math.round(0.5 / Math.max(per, 1e-3))));
}

/**
 * @param {{hits?:{t:number}[], times?:number[], act?:(number|null)[], duration:number}} input
 * @returns {{rallies:{start:number,end:number,hits:number,source:string}[], summary:object}}
 */
export function findRallies({ hits = [], times = [], act = [], duration }, { maxGap = 2.5, minHits = 3, minLength = 2.5 } = {}) {
  const segs = [];
  const useAudio = hits.length >= 5;
  if (useAudio) {
    let run = [];
    const flush = () => {
      if (run.length >= minHits) segs.push({ start: run[0].t - 0.5, end: run[run.length - 1].t + 0.8, source: 'audio' });
      run = [];
    };
    for (const h of hits) {
      if (run.length && h.t - run[run.length - 1].t > maxGap) flush();
      run.push(h);
    }
    flush();
  }
  // Movement: above an adaptive threshold for at least 3 s
  const vals = act.filter((v) => v != null);
  if (vals.length > 10) {
    const lo = percentile(vals, 0.3), hi = percentile(vals, 0.9);
    const thr = Math.max(0.35, lo + 0.5 * (hi - lo));
    let s = null;
    for (let i = 0; i <= times.length; i++) {
      const on = i < times.length && act[i] != null && act[i] >= thr;
      if (on && s == null) s = times[i];
      if (!on && s != null) {
        const e = times[Math.min(i, times.length - 1)];
        if (e - s >= 3) {
          // With audio, movement only extends/joins hit runs; it stands alone without audio.
          if (!useAudio) segs.push({ start: s, end: e, source: 'movement' });
          else for (const g of segs) if (g.source !== 'movement' && s < g.end && e > g.start) { g.start = Math.min(g.start, s); g.end = Math.max(g.end, e); }
        }
        s = null;
      }
    }
  }
  segs.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const g of segs) {
    const last = merged[merged.length - 1];
    if (last && g.start - last.end < 1.5) last.end = Math.max(last.end, g.end);
    else merged.push({ ...g });
  }
  const rallies = merged
    .map((g) => ({ ...g, start: Math.max(0, g.start), end: Math.min(duration, g.end) }))
    .filter((g) => g.end - g.start >= minLength)
    .map((g) => ({ ...g, hits: hits.filter((h) => h.t >= g.start && h.t <= g.end).length }));
  const lengths = rallies.map((r) => r.end - r.start);
  const total = lengths.reduce((a, b) => a + b, 0);
  return {
    rallies,
    summary: {
      count: rallies.length,
      avg: rallies.length ? total / rallies.length : 0,
      longest: Math.max(0, ...lengths),
      inPlayPct: duration ? total / duration : 0,
      usedAudio: useAudio,
    },
  };
}
