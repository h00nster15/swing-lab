// Canvas drawing: skeleton overlay, swing chart, top-down court map, rally timeline.
import { BONES, L, pt } from './lib/pose.js';
import { COURT, T_POINT, applyH } from './lib/court.js';

/** Sizes a canvas's backing store to its CSS size × devicePixelRatio; returns a ctx in CSS px. */
export function fit(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

export function drawPose(ctx, p, w, h, color, { width = 3, faint = false, labels = null, tag = null } = {}) {
  ctx.save();
  ctx.globalAlpha = faint ? 0.45 : 1;
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.shadowColor = 'rgba(0,0,0,.6)';
  ctx.shadowBlur = 3;
  for (const [a, b] of BONES) {
    const A = pt(p, a, w, h), B = pt(p, b, w, h);
    if (A.v < 0.3 || B.v < 0.3) continue;
    ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    const A = pt(p, i, w, h);
    if (A.v < 0.3) continue;
    ctx.beginPath(); ctx.arc(A.x, A.y, faint ? 2 : width * 0.9, 0, 7); ctx.fill();
  }
  ctx.shadowBlur = 0;
  if (tag) {
    const n = pt(p, L.nose, w, h);
    label(ctx, n.x, n.y - 22, tag, color);
  }
  if (labels) for (const l of labels) {
    const A = pt(p, l.at, w, h);
    if (A.v >= 0.3) label(ctx, A.x + 10, A.y - 10, l.text, 'rgba(15,23,42,.85)', '#fff');
  }
  ctx.restore();
}

function label(ctx, x, y, text, bg, fg = '#0b1220') {
  ctx.font = '600 12px system-ui, sans-serif';
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = bg;
  ctx.beginPath(); ctx.roundRect(x - 4, y - 13, tw + 8, 18, 5); ctx.fill();
  ctx.fillStyle = fg;
  ctx.fillText(text, x, y);
}

/** Court floor lines projected into the video (Hinv maps court metres → normalised image). */
export function drawCourtLines(ctx, Hinv, w, h) {
  const segs = [
    [[0, 0], [COURT.width, 0]], [[0, 0], [0, COURT.length]], [[COURT.width, 0], [COURT.width, COURT.length]],
    [[0, COURT.shortLine], [COURT.width, COURT.shortLine]], [[T_POINT.x, COURT.shortLine], [T_POINT.x, COURT.length]],
    [[COURT.box, COURT.shortLine], [COURT.box, COURT.shortLine + COURT.box], [0, COURT.shortLine + COURT.box]],
    [[COURT.width - COURT.box, COURT.shortLine], [COURT.width - COURT.box, COURT.shortLine + COURT.box], [COURT.width, COURT.shortLine + COURT.box]],
  ];
  ctx.save();
  ctx.strokeStyle = 'rgba(250,204,21,.85)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  for (const s of segs) {
    ctx.beginPath();
    // subdivide so the projected lines stay straight-looking even near the camera
    for (let k = 0; k < s.length - 1; k++) for (let j = 0; j <= 20; j++) {
      const u = j / 20, x = s[k][0] + (s[k + 1][0] - s[k][0]) * u, y = s[k][1] + (s[k + 1][1] - s[k][1]) * u;
      const q = applyH(Hinv, x, y);
      if (k === 0 && j === 0) ctx.moveTo(q.x * w, q.y * h); else ctx.lineTo(q.x * w, q.y * h);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawCalPoints(ctx, pts, w, h) {
  ctx.save();
  pts.forEach((p, i) => {
    ctx.strokeStyle = '#facc15'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x * w, p.y * h, 8, 0, 7); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(p.x * w - 12, p.y * h); ctx.lineTo(p.x * w + 12, p.y * h);
    ctx.moveTo(p.x * w, p.y * h - 12); ctx.lineTo(p.x * w, p.y * h + 12); ctx.stroke();
    label(ctx, p.x * w + 10, p.y * h - 10, String(i + 1), '#facc15');
  });
  ctx.restore();
}

/**
 * Line chart. series: [{values, color, label, axis:'left'|'right'}]; x from times within [t0, t1].
 * Left axis auto-scales; right axis is fixed 40–180° (joint angles).
 */
export function drawChart(canvas, { times, series, t0, t1, markers = [], playhead }) {
  const { ctx, w, h } = fit(canvas);
  const pad = { l: 34, r: 34, t: 10, b: 22 };
  const X = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (w - pad.l - pad.r);
  let lmax = 1;
  series.filter((s) => s.axis !== 'right').forEach((s) => s.values.forEach((v, i) => {
    if (v != null && times[i] >= t0 && times[i] <= t1) lmax = Math.max(lmax, v);
  }));
  const YL = (v) => h - pad.b - (v / lmax) * (h - pad.t - pad.b);
  const YR = (v) => h - pad.b - ((v - 40) / 140) * (h - pad.t - pad.b);
  ctx.font = '11px system-ui, sans-serif';
  ctx.strokeStyle = 'rgba(148,163,184,.18)'; ctx.fillStyle = '#94a3b8';
  for (let k = 0; k <= 4; k++) {
    const y = pad.t + (k / 4) * (h - pad.t - pad.b);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText((lmax * (1 - k / 4)).toFixed(0), pad.l - 4, y + 4);
    ctx.textAlign = 'left'; ctx.fillText(`${(180 - 140 * k / 4).toFixed(0)}°`, w - pad.r + 4, y + 4);
  }
  markers.forEach((m, k) => {
    const x = X(m.t);
    ctx.strokeStyle = m.color; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = m.color; ctx.textAlign = 'center';
    ctx.fillText(m.label, x, k % 2 ? pad.t + 10 : h - 6); // alternate bottom / top so close markers don't collide
  });
  for (const s of series) {
    const Y = s.axis === 'right' ? YR : YL;
    ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.beginPath();
    let pen = false;
    s.values.forEach((v, i) => {
      if (times[i] < t0 || times[i] > t1 || v == null || !Number.isFinite(v)) { pen = false; return; }
      if (pen) ctx.lineTo(X(times[i]), Y(v)); else ctx.moveTo(X(times[i]), Y(v));
      pen = true;
    });
    ctx.stroke();
  }
  if (playhead != null && playhead >= t0 && playhead <= t1) {
    ctx.strokeStyle = '#f8fafc'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(X(playhead), pad.t); ctx.lineTo(X(playhead), h - pad.b); ctx.stroke();
  }
  return { tAt: (x) => t0 + ((x - pad.l) / (w - pad.l - pad.r)) * (t1 - t0) };
}

/** Top-down court, front wall at the top. players: [{color, path, heat?, live?}] */
export function drawCourtMap(canvas, { players, mode, heat }) {
  const { ctx, w, h } = fit(canvas);
  const s = Math.min((w - 20) / COURT.width, (h - 20) / COURT.length);
  const ox = (w - COURT.width * s) / 2, oy = (h - COURT.length * s) / 2;
  const P = (x, y) => [ox + x * s, oy + y * s];
  ctx.fillStyle = '#e8d3a9'; ctx.fillRect(ox, oy, COURT.width * s, COURT.length * s);
  if (mode === 'heat' && heat) {
    const max = Math.max(1e-6, ...heat.heat);
    for (let r = 0; r < heat.rows; r++) for (let c = 0; c < heat.cols; c++) {
      const v = heat.heat[r * heat.cols + c] / max;
      if (v <= 0.02) continue;
      ctx.fillStyle = `rgba(220,38,38,${Math.min(0.9, 0.15 + v * 0.8)})`;
      const [x, y] = P(c * heat.cell, r * heat.cell);
      ctx.fillRect(x, y, heat.cell * s + 0.5, heat.cell * s + 0.5);
    }
  }
  ctx.strokeStyle = '#b91c1c'; ctx.lineWidth = 2;
  const line = (a, b) => { ctx.beginPath(); ctx.moveTo(...P(...a)); ctx.lineTo(...P(...b)); ctx.stroke(); };
  ctx.strokeRect(ox, oy, COURT.width * s, COURT.length * s);
  line([0, COURT.shortLine], [COURT.width, COURT.shortLine]);
  line([T_POINT.x, COURT.shortLine], [T_POINT.x, COURT.length]);
  line([COURT.box, COURT.shortLine], [COURT.box, COURT.shortLine + COURT.box]);
  line([0, COURT.shortLine + COURT.box], [COURT.box, COURT.shortLine + COURT.box]);
  line([COURT.width - COURT.box, COURT.shortLine], [COURT.width - COURT.box, COURT.shortLine + COURT.box]);
  line([COURT.width - COURT.box, COURT.shortLine + COURT.box], [COURT.width, COURT.shortLine + COURT.box]);
  ctx.fillStyle = '#1e293b'; ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('FRONT WALL', w / 2, oy - 4 > 8 ? oy - 4 : oy + 12);
  ctx.strokeStyle = 'rgba(30,41,59,.5)'; ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.arc(...P(T_POINT.x, T_POINT.y), 1.25 * s, 0, 7); ctx.stroke(); ctx.setLineDash([]);
  for (const pl of players) {
    if (mode === 'trails') {
      ctx.strokeStyle = pl.color; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.5; ctx.beginPath();
      let pen = false;
      for (const c of pl.path) {
        if (!c) { pen = false; continue; }
        if (pen) ctx.lineTo(...P(c.x, c.y)); else ctx.moveTo(...P(c.x, c.y));
        pen = true;
      }
      ctx.stroke(); ctx.globalAlpha = 1;
    }
    if (pl.recent?.length) {
      ctx.strokeStyle = pl.color; ctx.lineWidth = 3; ctx.beginPath();
      pl.recent.forEach((c, k) => (k ? ctx.lineTo(...P(c.x, c.y)) : ctx.moveTo(...P(c.x, c.y))));
      ctx.stroke();
    }
    if (pl.live) {
      ctx.fillStyle = pl.color; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(...P(pl.live.x, pl.live.y), 7, 0, 7); ctx.fill(); ctx.stroke();
    }
  }
}

/** Whole-video strip: rally blocks, hit ticks, playhead. */
export function drawTimeline(canvas, { duration, rallies, hits, playhead, selected }) {
  const { ctx, w, h } = fit(canvas);
  const X = (t) => (t / (duration || 1)) * w;
  ctx.fillStyle = '#1e293b'; ctx.fillRect(0, 0, w, h);
  rallies.forEach((r, i) => {
    ctx.fillStyle = i === selected ? '#22c55e' : 'rgba(34,197,94,.55)';
    ctx.fillRect(X(r.start), 6, Math.max(2, X(r.end) - X(r.start)), h - 12);
  });
  ctx.fillStyle = '#f8fafc';
  for (const hit of hits) ctx.fillRect(X(hit.t), h - 6, 1, 6);
  if (playhead != null) { ctx.fillStyle = '#facc15'; ctx.fillRect(X(playhead) - 1, 0, 2, h); }
}

/**
 * The model swing (see lib/ideal.js), side-on: front wall on the right (left when flipped).
 * u = position along the keys (0 ready, 1 prep, 2 contact, 3 follow, 4 ready).
 */
export function drawIdeal(canvas, pose, { flip = false, synced = false, u = 0 } = {}) {
  const { ctx, w, h } = fit(canvas);
  // Scene: about 2.5 m wide, 2.4 m tall
  const s = Math.min(w / 2.5, (h - 62) / 2.3); // leave room for the label and bar on top
  const ox = flip ? w / 2 + 0.3 * s : w / 2 - 0.3 * s, oy = h - 12;
  const P = ([x, y]) => [ox + (flip ? -x : x) * s, oy - y * s];
  ctx.save();
  // Floor and front wall (with the tin)
  ctx.strokeStyle = '#22304d'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, oy); ctx.lineTo(w, oy); ctx.stroke();
  const wx = P([1.42, 0])[0];
  ctx.strokeStyle = '#334155'; ctx.beginPath(); ctx.moveTo(wx, oy); ctx.lineTo(wx, 0); ctx.stroke();
  ctx.fillStyle = 'rgba(239,68,68,.55)'; ctx.fillRect(flip ? wx - 6 : wx, oy - 0.48 * s, 6, 0.48 * s);
  // Shoulder-height guide while preparing (the wrist should be above it)
  if (pose.phase === 'prep') {
    const ys = P(pose.neck)[1];
    ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(250,204,21,.5)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, ys); ctx.lineTo(w, ys); ctx.stroke(); ctx.setLineDash([]);
  }
  const line = (pts, color, width) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.map(P).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  };
  const far = '#475569', near = '#e2e8f0', arm = '#38bdf8';
  // Far side first: back leg and free arm
  line([pose.hip, pose.kneeB, pose.ankleB, pose.toeB], far, 6);
  line([pose.neck, pose.elbowB, pose.wristB], far, 5);
  // Body, front leg, head
  line([pose.hip, pose.neck], near, 8);
  line([pose.hip, pose.kneeF, pose.ankleF, pose.toeF], near, 7);
  const [hx, hy] = P(pose.head);
  ctx.fillStyle = near; ctx.beginPath(); ctx.arc(hx, hy, 0.11 * s, 0, Math.PI * 2); ctx.fill();
  // Racket: handle + strung head
  const [rx, ry] = P(pose.wrist), [tx, ty] = P(pose.tip);
  const ang = Math.atan2(ty - ry, tx - rx), len = Math.hypot(tx - rx, ty - ry);
  ctx.save(); ctx.translate(rx, ry); ctx.rotate(ang);
  ctx.strokeStyle = '#facc15'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len * 0.55, 0); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(len * 0.78, 0, len * 0.22, len * 0.14, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  // Racket arm on top
  line([pose.neck, pose.elbow, pose.wrist], arm, 6);
  // The ball, around contact
  if (Math.abs(u - 2) < 0.25) {
    const r = Math.atan2(pose.tip[1] - pose.wrist[1], pose.tip[0] - pose.wrist[0]);
    const b = P([pose.wrist[0] + Math.cos(r) * 0.52 + 0.04, pose.wrist[1] + Math.sin(r) * 0.52]);
    ctx.fillStyle = '#f8fafc'; ctx.beginPath(); ctx.arc(b[0], b[1], 5, 0, Math.PI * 2); ctx.fill();
  }
  // Phase label, in-step tag, and a bar showing where in the swing we are
  const names = ['READY', 'PREPARATION', 'CONTACT', 'FOLLOW-THROUGH', 'READY'];
  const k = Math.round(u), label = names[k];
  ctx.font = '700 13px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(15,23,42,.85)'; ctx.fillRect(8, 8, ctx.measureText(label).width + 14, 22);
  ctx.fillStyle = k === 2 ? '#facc15' : '#a78bfa'; ctx.fillText(label, 15, 24);
  ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = synced ? '#22c55e' : '#94a3b8';
  const tag = synced ? '● in step with the video' : '○ playing on its own';
  ctx.fillText(tag, w - ctx.measureText(tag).width - 10, 22);
  const bx = 10, bw = w - 20, by = 40;
  ctx.fillStyle = '#1e293b'; ctx.fillRect(bx, by, bw, 3);
  ctx.fillStyle = '#38bdf8'; ctx.fillRect(bx, by, (bw * u) / 4, 3);
  for (let j = 1; j <= 3; j++) { ctx.fillStyle = j === 2 ? '#facc15' : '#a78bfa'; ctx.fillRect(bx + (bw * j) / 4 - 1, by - 3, 3, 9); }
  ctx.restore();
}
