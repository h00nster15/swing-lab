import { analyzeVideo, autoFps, decodeAudio, seek, detectRackets } from './engine.js';
import { detectFps } from './video.js';
import { nearestIndex, bbox, L, pt } from './lib/pose.js';
import { buildTracks, TRACK_NAMES, TRACK_COLORS } from './lib/tracker.js';
import { swingFeatures, detectSwings, swingPhases, runChecks, METRICS, swingPath } from './lib/swing.js';
import { racketAngle, racketFromHand, racketAtContact, describeAngle } from './lib/racket.js';
import { mapTime, phaseAnchors } from './lib/compare.js';
import { homography, CAL_POINTS } from './lib/court.js';
import { courtPath, movementStats } from './lib/movement.js';
import { detectHits, activity, findRallies } from './lib/rallies.js';
import { fit, drawPose, drawCourtLines, drawCalPoints, drawChart, drawCourtMap, drawTimeline } from './draw.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const color = (id) => TRACK_COLORS[id % TRACK_COLORS.length];
const name = (id) => `Player ${TRACK_NAMES[id] ?? id + 1}`;
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const pct = (v) => `${Math.round(v * 100)}%`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const S = {
  tab: 'swing',
  hand: localStorage.getItem('swinglab.hand') || 'right',
  clips: {},
  showRef: false,
  sync: true,
  align: 'contact', // how the reference is lined up: 'contact' | 'tempo' | 'manual'
  anchor: null, // { m, r }: main and reference times picked by hand ('manual')
  loopSwing: false,
  cal: null, // { pts: [] } while the user is clicking calibration points
  courtMode: 'heat',
  heatTrack: 0,
  ratioDb: 10,
  maxGap: 2.5,
  onlyRallies: false,
  selRally: -1,
  dirty: 0,
};
const invalidate = () => { S.dirty++; };
/** Phone or tablet: a finger is the main pointer. */
const TOUCH = matchMedia('(pointer: coarse)').matches;

// ───────────────────────────── clips (main video + optional reference) ─────────────────────────────

function setupClip(key) {
  const el = $(`#clip-${key}`);
  const c = { key, el, video: $('video', el), canvas: $('canvas', el), drop: $('.drop', el), stage: $('.stage', el), bar: $('.analyze', el) };
  c.heightCm = Number(localStorage.getItem(`swinglab.height.${key}`)) || 170;
  c.racketCache = {};
  c.racketEdit = {};
  S.clips[key] = c;
  for (const input of $$('input[type=file]', el)) {
    input.onchange = () => { if (input.files[0]) loadFile(c, input.files[0]); input.value = ''; };
  }
  // Phones: the light pose model is several times faster and uses far less memory
  if (TOUCH) for (const sel of $$('select.model', el)) sel.value = 'lite';
  c.drop.ondragover = (e) => { e.preventDefault(); c.drop.classList.add('over'); };
  c.drop.ondragleave = () => c.drop.classList.remove('over');
  c.drop.ondrop = (e) => {
    e.preventDefault(); c.drop.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) loadFile(c, f);
  };
  $('.run', el).onclick = () => runAnalysis(c);
  $('.cancel', el).onclick = () => c.abort?.abort();
  c.canvas.onclick = (e) => onStageClick(c, e);
  c.canvas.addEventListener('pointerdown', (e) => {
    const end = racketEndAt(c, e);
    if (!end) return;
    c.drag = end;
    c.canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  c.canvas.addEventListener('pointermove', (e) => {
    if (c.drag) {
      const cur = currentRacket(c), at = stagePoint(c, e);
      const ed = { handle: { ...cur.handle }, head: { ...cur.head } };
      ed[c.drag] = at;
      c.racketEdit[swingKey(c)] = ed;
      invalidate();
      return;
    }
    c.canvas.style.cursor = racketEndAt(c, e) ? 'grab' : 'crosshair';
  });
  const endDrag = () => { if (c.drag) { c.drag = null; c.justDragged = true; render(); } };
  c.canvas.addEventListener('pointerup', endDrag);
  c.canvas.addEventListener('pointercancel', endDrag);
  c.video.addEventListener('seeked', invalidate);
  const playBtn = c.key === 'main' ? '#play' : '#r-play';
  c.video.addEventListener('play', () => { $(playBtn).textContent = '⏸'; });
  c.video.addEventListener('pause', () => { $(playBtn).textContent = '▶'; });
  return c;
}

function status(c, text) { $('.status', c.el).textContent = text; }

function resetClip(c) {
  c.abort?.abort();
  c.racketCache = {}; c.racketEdit = {};
  for (const k of ['file', 'times', 'frames', 'tracks', 'feats', 'swings', 'sel', 'swingIdx', 'fps', 'videoFps', 'audio', 'hits', 'hitsDb', 'act', 'rallyRes', 'paths', 'mstats', 'players', 'H', 'Hinv']) delete c[k];
  if (c.url) URL.revokeObjectURL(c.url);
  c.url = null;
  c.video.removeAttribute('src');
  c.video.load();
  c.drop.hidden = false; c.stage.hidden = true; c.bar.hidden = true;
  $('.clip-name', c.el).textContent = '';
  status(c, '');
  if (c.key === 'ref') { $('#ref-transport').hidden = true; S.anchor = null; if (S.align === 'manual') S.align = 'contact'; }
}

async function loadFile(c, file) {
  resetClip(c);
  c.file = file;
  c.url = URL.createObjectURL(file);
  $('.clip-name', c.el).textContent = file.name;
  c.drop.hidden = true; c.stage.hidden = false; c.bar.hidden = false;
  const ok = await new Promise((resolve) => {
    const done = (v) => { c.video.onloadeddata = c.video.onerror = null; resolve(v); };
    c.video.onloadeddata = () => done(c.video.videoWidth > 0);
    c.video.onerror = () => done(false);
    c.video.src = c.url;
  });
  if (!ok) {
    status(c, "This browser can't decode this video. Convert it to an H.264 MP4 (most phone \"Most compatible\" settings do this) and try again.");
    $('.run', c.el).disabled = true;
    return;
  }
  $('.run', c.el).disabled = false;
  c.w = c.video.videoWidth; c.h = c.video.videoHeight;
  c.stage.style.aspectRatio = `${c.w} / ${c.h}`;
  // Keep a portrait phone video from filling more than ~2/3 of the screen height
  c.stage.style.width = `min(100%, calc(66vh * ${(c.w / c.h).toFixed(4)}))`;
  // The video's own frame rate, so ⏮ ⏭ move exactly one frame (analysis may sample faster or slower)
  c.videoFps = await detectFps(c.video);
  if (c.file !== file) return;
  await seek(c.video, 0);
  if (c.key === 'main') {
    $('#transport').hidden = false;
    $('#scrub').max = String(c.video.duration);
    restoreCalibration(c);
    c.audioP = decodeAudio(file).then((a) => { if (c.file === file) { c.audio = a; computeRallies(c); render(); } });
  } else {
    $('#ref-transport').hidden = false;
    $('#r-scrub').max = String(c.video.duration);
  }
  render();
  runAnalysis(c);
}

async function runAnalysis(c) {
  if (c.busy || !c.file) return;
  c.busy = true;
  c.abort = new AbortController();
  const run = $('.run', c.el), cancel = $('.cancel', c.el), prog = $('.progress', c.el);
  run.hidden = true; cancel.hidden = false; prog.hidden = false;
  const sel = $('.fps', c.el).value;
  const fps = sel === 'auto' ? autoFps(c.video.duration) : Number(sel);
  const model = $('.model', c.el).value;
  c.video.pause();
  c.analyzing = true;
  status(c, 'Loading the pose model…');
  render();
  const start = performance.now();
  try {
    const { times, frames } = await analyzeVideo(c.video, {
      fps, model, numPoses: 2, signal: c.abort.signal,
      onFrame: (p, _times, fr) => {
        prog.firstElementChild.style.width = pct(p);
        const el = (performance.now() - start) / 1000, left = p > 0.02 ? el / p - el : NaN;
        status(c, `Tracking bodies… ${pct(p)}${Number.isFinite(left) ? ` · about ${Math.ceil(left)} s left` : ''}`);
        const { ctx, w, h } = fit(c.canvas);
        fr[fr.length - 1].forEach((pose, k) => drawPose(ctx, pose, w, h, color(k), { width: 2 }));
      },
    });
    Object.assign(c, { times, frames, fps });
    c.tracks = buildTracks(times, frames);
    c.sel = defaultTrack(c);
    computeSwing(c);
    if (c.key === 'main') { computeMovement(c); computeRallies(c); }
    const secs = ((performance.now() - start) / 1000).toFixed(0);
    status(c, `${times.length} frames at ${fps}/s · ${c.tracks.length} ${c.tracks.length === 1 ? 'person' : 'people'} tracked · ${secs} s`);
    const sw = c.swings?.[c.swingIdx];
    await seek(c.video, sw ? times[sw.prep] : 0);
  } catch (e) {
    status(c, e.name === 'AbortError' ? 'Cancelled.' : `Analysis failed: ${e.message}`);
    if (e.name !== 'AbortError') console.error(e);
  } finally {
    c.busy = false; c.analyzing = false;
    run.hidden = false; cancel.hidden = true; prog.hidden = true;
    run.textContent = 'Analyse again';
    render();
  }
}

/** The person to analyse first: the one seen most and largest in frame (usually the player nearest the camera). */
function defaultTrack(c) {
  let best = 0, score = -1;
  for (const tr of c.tracks) {
    let hs = 0, n = 0;
    tr.poses.forEach((p) => { if (p) { const b = bbox(p); hs += b.y1 - b.y0; n++; } });
    const s = tr.coverage * (n ? hs / n : 0);
    if (s > score) { score = s; best = tr.id; }
  }
  return best;
}

const players = (c) => (c.tracks || []).filter((t) => t.coverage >= 0.15).slice(0, 4);

// ───────────────────────────── analysis glue ─────────────────────────────

function computeSwing(c) {
  const tr = c.tracks?.[c.sel];
  if (!tr) { c.feats = null; c.swings = []; return; }
  c.feats = swingFeatures(c.times, tr.poses, { w: c.w, h: c.h, hand: S.hand });
  c.swings = detectSwings(c.times, c.feats);
  c.swingIdx = c.swings.length ? 0 : -1;
}

function computeMovement(c) {
  if (!c.H || !c.tracks) { c.paths = null; return; }
  // Keep people who are actually on the court floor (drops a referee or spectators behind the glass)
  const minSeconds = Math.max(1, 0.05 * c.video.duration);
  const all = players(c).map((tr) => {
    const path = courtPath(c.times, tr.poses, c.H);
    return { tr, path, stats: movementStats(c.times, path) };
  }).filter((p) => p.stats.seconds >= minSeconds);
  c.players = all.map((p) => p.tr);
  c.paths = all.map((p) => p.path);
  c.mstats = all.map((p) => p.stats);
  if (S.heatTrack >= c.players.length) S.heatTrack = 0;
}

function computeRallies(c) {
  if (c.key !== 'main' || !c.file) return;
  const samples = c.audio?.samples;
  if (samples && c.hitsDb !== S.ratioDb) { c.hits = detectHits(samples, c.audio.sr, { ratioDb: S.ratioDb }); c.hitsDb = S.ratioDb; }
  if (!samples) c.hits = [];
  c.act = c.tracks ? activity(c.times, players(c)) : [];
  c.rallyRes = findRallies({ hits: c.hits, times: c.times || [], act: c.act, duration: c.video.duration }, { maxGap: S.maxGap });
  if (S.selRally >= c.rallyRes.rallies.length) S.selRally = -1;
}

// ───────────────────────────── calibration ─────────────────────────────

const CAL_KEY = 'swinglab.calibration';

function restoreCalibration(c) {
  c.H = c.Hinv = null;
}

function setCalibration(c, pts) {
  c.calPts = pts;
  c.H = homography(pts, CAL_POINTS);
  c.Hinv = homography(CAL_POINTS, pts);
  if (!c.H) { alertNote('Those points are in a line — try again.'); c.calPts = null; return; }
  localStorage.setItem(CAL_KEY, JSON.stringify({ pts, w: c.w, h: c.h }));
  computeMovement(c);
}

function savedCalibration(c) {
  try {
    const s = JSON.parse(localStorage.getItem(CAL_KEY));
    return s && s.w === c.w && s.h === c.h ? s.pts : null;
  } catch { return null; }
}

function alertNote(text) {
  const n = $('#cal-note');
  if (n) n.textContent = text;
}

function onStageClick(c, e) {
  if (c.justDragged) { c.justDragged = false; return; }
  const r = c.canvas.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (S.cal && c.key === 'main' && S.tab === 'movement') {
    S.cal.pts.push({ x, y });
    if (S.cal.pts.length === 4) { setCalibration(c, S.cal.pts); S.cal = null; }
    render();
    return;
  }
  if (!c.tracks?.length) return;
  const i = nearestIndex(c.times, c.video.currentTime);
  let best = null, bestD = Infinity;
  for (const tr of c.tracks) {
    const p = tr.poses[i];
    if (!p) continue;
    const b = bbox(p);
    const dx = Math.max(b.x0 - x, 0, x - b.x1), dy = Math.max(b.y0 - y, 0, y - b.y1);
    const d = Math.hypot(dx, dy);
    if (d < bestD) { bestD = d; best = tr; }
  }
  if (best && bestD < 0.1) {
    if (S.tab === 'movement') S.heatTrack = Math.max(0, (c.players || []).indexOf(best));
    else { c.sel = best.id; computeSwing(c); }
    render();
  }
}

// ───────────────────────────── per-frame drawing ─────────────────────────────

function drawOverlay(c) {
  if (c.analyzing || !c.url) return;
  const { ctx, w, h } = fit(c.canvas);
  if (c.key === 'main' && S.tab === 'movement') {
    if (c.Hinv) drawCourtLines(ctx, c.Hinv, w, h);
    if (S.cal) drawCalPoints(ctx, S.cal.pts, w, h);
  }
  // Swiping on the video scrolls the page, except while there is something to drag on it
  c.canvas.style.touchAction = racketVisible(c) ? 'none' : 'pan-y pinch-zoom';
  if (!c.times?.length) return;
  const i = nearestIndex(c.times, c.video.currentTime);
  if (Math.abs(c.times[i] - c.video.currentTime) > 1.5 / c.fps) return;
  const swingMode = S.tab === 'swing';
  for (const tr of c.tracks) {
    const p = tr.poses[i];
    if (!p) continue;
    const isSel = tr.id === c.sel;
    let labels = null;
    const f = c.feats?.[i];
    if (swingMode && isSel && f) {
      labels = [
        { at: S.hand === 'right' ? L.rElbow : L.lElbow, text: `${f.elbow.toFixed(0)}°` },
        { at: f.kneeL < f.kneeR ? L.lKnee : L.rKnee, text: `${f.frontKnee.toFixed(0)}°` },
      ];
    }
    drawPose(ctx, p, w, h, color(tr.id), {
      width: swingMode ? (isSel ? 3.5 : 2) : 3,
      faint: swingMode && !isSel,
      labels,
      tag: c.tracks.length > 1 ? TRACK_NAMES[tr.id] : null,
    });
  }
  const sw = swingMode && c.swings?.[c.swingIdx];
  if (sw) drawSwingExtras(ctx, c, sw, w, h, i);
  if (sw) {
    const phase = i === sw.prep ? 'PREPARATION' : i === sw.contact ? 'CONTACT' : i === sw.follow ? 'FOLLOW-THROUGH' : null;
    if (phase) {
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(15,23,42,.8)';
      ctx.fillRect(10, 10, ctx.measureText(phase).width + 16, 26);
      ctx.fillStyle = '#facc15';
      ctx.fillText(phase, 18, 28);
    }
  }
}

// ───────────────────────────── racket + swing path ─────────────────────────────

const swingKey = (c) => { const sw = c.swings?.[c.swingIdx]; return sw ? `${c.sel}:${sw.contact}` : null; };

/** Finds the racket around contact once per swing (async; re-renders when done). */
async function ensureRacket(c) {
  const key = swingKey(c);
  if (!key || c.racketCache[key] || !c.url) return;
  const sw = c.swings[c.swingIdx], pose = c.tracks[c.sel].poses;
  c.racketCache[key] = { pending: true };
  const idx = [];
  for (let o = -3; o <= 3; o++) if (c.times[sw.contact + o] != null) idx.push(sw.contact + o);
  const wr = S.hand === 'right' ? L.rWrist : L.lWrist;
  let result = null;
  try {
    const dets = await detectRackets(c.url, idx.map((i) => c.times[i]));
    const best = racketAtContact(idx.map((i, k) => ({ offset: i - sw.contact, dets: dets[k], wrist: pose[i] ? pt(pose[i], wr) : null })), c.w, c.h);
    if (best) result = { handle: best.handle, head: best.head, source: 'detected' };
  } catch (e) {
    console.error('racket detection failed', e);
  }
  if (!result && pose[sw.contact]) {
    const est = racketFromHand(pose[sw.contact], S.hand, c.w, c.h);
    if (est) result = { ...est, source: 'hand' };
  }
  if (c.racketCache[key]?.pending) c.racketCache[key] = result || { none: true };
  render();
}

/** The racket at contact for the current swing: the coach's correction, else detected/estimated. */
function currentRacket(c) {
  const key = swingKey(c);
  if (!key) return null;
  const ed = c.racketEdit[key];
  const r = ed ? { ...ed, source: 'edited' } : c.racketCache[key];
  if (!r || r.pending || r.none) return null;
  return { ...r, angle: racketAngle(r.handle, r.head, c.w, c.h) };
}

function racketVisible(c) {
  const sw = S.tab === 'swing' && c.swings?.[c.swingIdx];
  if (!sw || !c.times) return false;
  return Math.abs(nearestIndex(c.times, c.video.currentTime) - sw.contact) <= 2 || !!c.drag;
}

function stagePoint(c, e) {
  const r = c.canvas.getBoundingClientRect();
  return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
}

function racketEndAt(c, e) {
  if (!racketVisible(c)) return null;
  const rk = currentRacket(c);
  if (!rk) return null;
  const r = c.canvas.getBoundingClientRect(), p = stagePoint(c, e);
  const d = (q) => Math.hypot((q.x - p.x) * r.width, (q.y - p.y) * r.height);
  const reach = e.pointerType === 'touch' ? 30 : 14; // a fingertip needs a bigger target
  if (d(rk.head) < reach) return 'head';
  if (d(rk.handle) < reach) return 'handle';
  return null;
}

const fmtAngle = (a) => `${a > 0 ? '+' : ''}${a.toFixed(0)}°`;

/** Hand path through the swing, and the racket line at contact. */
function drawSwingExtras(ctx, c, sw, w, h, i, { always = false } = {}) {
  const t = c.times[i];
  if (!always && (t < c.times[sw.prep] - 0.5 || t > c.times[sw.follow] + 0.5)) return;
  const path = swingPath(c.times, c.feats, sw, { heightCm: c.heightCm });
  const sx = w / c.w, sy = h / c.h;
  if (path) {
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 2;
    ctx.beginPath();
    path.points.forEach((p, k) => (k ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
    ctx.stroke();
    const done = path.points.filter((p) => always || p.i <= i);
    if (done.length > 1) {
      ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 3;
      ctx.beginPath();
      done.forEach((p, k) => (k ? ctx.lineTo(p.x * sx, p.y * sy) : ctx.moveTo(p.x * sx, p.y * sy)));
      ctx.stroke();
    }
    for (const [k, col] of [['prep', '#a78bfa'], ['contact', '#facc15'], ['follow', '#a78bfa']]) {
      const f = c.feats[sw[k]];
      if (!f) continue;
      ctx.fillStyle = col; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(f.wrist.x * sx, f.wrist.y * sy, 5, 0, 7); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }
  const rk = currentRacket(c);
  if (rk && (always || racketVisible(c))) {
    const a = { x: rk.handle.x * w, y: rk.handle.y * h }, b = { x: rk.head.x * w, y: rk.head.y * h };
    ctx.save();
    ctx.strokeStyle = '#facc15'; ctx.lineWidth = 3; ctx.setLineDash(rk.source === 'hand' ? [7, 5] : []);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.setLineDash([3, 4]); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(250,204,21,.7)';
    const dir = Math.sign(b.x - a.x) || 1;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x + dir * Math.hypot(b.x - a.x, b.y - a.y), a.y); ctx.stroke(); // floor reference
    ctx.setLineDash([]);
    for (const q of [a, b]) { ctx.fillStyle = '#facc15'; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q.x, q.y, 6, 0, 7); ctx.fill(); ctx.stroke(); }
    const txt = `Racket ${fmtAngle(rk.angle)}`;
    ctx.font = '700 13px system-ui, sans-serif';
    const tw = ctx.measureText(txt).width;
    ctx.fillStyle = 'rgba(15,23,42,.85)'; ctx.beginPath(); ctx.roundRect(b.x + 8, b.y - 22, tw + 12, 22, 5); ctx.fill();
    ctx.fillStyle = '#facc15'; ctx.fillText(txt, b.x + 14, b.y - 6);
    ctx.restore();
  }
}

function drawPanels() {
  const m = S.clips.main;
  const t = m.video.currentTime;
  if (S.tab === 'swing') {
    const cv = $('#swing-chart');
    if (cv && m.feats) {
      const sw = m.swings[m.swingIdx];
      const t0 = sw ? Math.max(0, m.times[sw.prep] - 0.6) : 0;
      const t1 = sw ? Math.min(m.video.duration, m.times[sw.follow] + 0.6) : m.video.duration;
      const markers = sw ? [
        { t: m.times[sw.prep], label: 'prep', color: '#a78bfa' },
        { t: m.times[sw.contact], label: 'contact', color: '#facc15' },
        { t: m.times[sw.follow], label: 'follow', color: '#a78bfa' },
      ] : [];
      cv._chart = drawChart(cv, {
        times: m.times, t0, t1, markers, playhead: t,
        series: [
          { values: m.feats.map((f) => f?.speed ?? null), color: '#38bdf8' },
          { values: m.feats.map((f) => f?.frontKnee ?? null), color: '#a3e635', axis: 'right' },
          { values: m.feats.map((f) => f?.elbow ?? null), color: '#f472b6', axis: 'right' },
        ],
      });
    }
  } else if (S.tab === 'movement') {
    const cv = $('#court-map');
    if (cv) {
      const i = m.times ? nearestIndex(m.times, t) : -1;
      const list = (m.paths || []).map((path, k) => {
        const recent = [];
        if (i >= 0) for (let j = i; j >= 0 && m.times[i] - m.times[j] <= 1.5; j--) if (path[j]) recent.unshift(path[j]);
        return { color: color(m.players[k].id), path, live: i >= 0 ? path[i] : null, recent };
      });
      drawCourtMap(cv, { players: list, mode: S.courtMode, heat: m.mstats?.[S.heatTrack] });
    }
  } else if (S.tab === 'rallies') {
    const cv = $('#rally-timeline');
    if (cv && m.rallyRes) drawTimeline(cv, { duration: m.video.duration, rallies: m.rallyRes.rallies, hits: m.hits || [], playhead: t, selected: S.selRally });
  }
}

function drawAll() {
  const m = S.clips.main;
  drawOverlay(m);
  if (S.showRef) drawOverlay(S.clips.ref);
  if (m.url) {
    const scrub = $('#scrub');
    if (document.activeElement !== scrub) scrub.value = String(m.video.currentTime);
    $('#time').textContent = `${fmtT(m.video.currentTime)} / ${fmtT(m.video.duration || 0)}`;
  }
  const r = S.clips.ref;
  if (S.showRef && r.url) {
    const rs = $('#r-scrub');
    if (document.activeElement !== rs) rs.value = String(r.video.currentTime);
    $('#r-time').textContent = fmtT(r.video.currentTime);
  }
  drawPanels();
}

/** Looping a swing, skipping breaks between rallies, and keeping the reference in step. */
function steer() {
  const m = S.clips.main, v = m.video;
  if (!m.url || m.analyzing) return;
  if (!v.paused) {
    const sw = m.swings?.[m.swingIdx];
    if (S.tab === 'swing' && S.loopSwing && sw) {
      const a = Math.max(0, m.times[sw.prep] - 0.3), b = m.times[sw.follow] + 0.3;
      if (v.currentTime > b || v.currentTime < a - 0.5) v.currentTime = a;
    }
    if (S.tab === 'rallies' && S.onlyRallies && m.rallyRes?.rallies.length) {
      const t = v.currentTime, rs = m.rallyRes.rallies;
      if (!rs.some((r) => t >= r.start && t <= r.end)) {
        const next = rs.find((r) => r.start > t);
        if (next) v.currentTime = next.start; else v.pause();
      }
    }
  }
  const r = S.clips.ref;
  if (!refLinked() || r.analyzing) return;
  const map = mapTime(refAnchors(), v.currentTime);
  if (!map) return;
  const dur = r.video.duration;
  const target = Math.max(0, Math.min(dur, map.t));
  const outside = map.t < 0 || map.t > dur - 0.05; // reference hasn't started yet / has finished: hold its frame
  if (v.paused || outside) {
    if (!r.video.paused) r.video.pause();
    if (Math.abs(r.video.currentTime - target) > 0.002 && !r.video.seeking) r.video.currentTime = target;
  } else {
    r.video.playbackRate = Math.max(0.0625, Math.min(16, v.playbackRate * map.rate));
    if (r.video.paused) r.video.play().catch(() => {});
    if (Math.abs(r.video.currentTime - target) > 0.08 && !r.video.seeking) r.video.currentTime = target;
  }
}

const refLinked = () => S.showRef && S.sync && S.tab === 'swing' && !!S.clips.ref.url;

/** Pairs of [main time, reference time] that should be on screen together. */
function refAnchors() {
  const m = S.clips.main, r = S.clips.ref;
  if (S.align === 'manual') return S.anchor ? [[S.anchor.m, S.anchor.r]] : [];
  const ms = m.swings?.[m.swingIdx], rs = r.swings?.[r.swingIdx];
  if (!ms || !rs) return [];
  if (S.align === 'tempo') return phaseAnchors(m.times, ms, r.times, rs);
  return [[m.times[ms.contact], r.times[rs.contact]]];
}

/** Moves the reference by hand. While linked this re-links it at the frames now on screen. */
function moveRef(t) {
  const m = S.clips.main, r = S.clips.ref;
  t = Math.max(0, Math.min(r.video.duration, t));
  if (refLinked()) {
    m.video.pause();
    S.align = 'manual';
    S.anchor = { m: m.video.currentTime, r: t };
  }
  r.video.pause();
  r.video.currentTime = t;
}

let lastKey = '';
function tick() {
  steer();
  const m = S.clips.main, r = S.clips.ref;
  const key = `${S.tab}|${m.video.currentTime}|${r.video.currentTime}|${S.dirty}|${innerWidth}`;
  if (key !== lastKey) { lastKey = key; drawAll(); }
  requestAnimationFrame(tick);
}

// ───────────────────────────── panels ─────────────────────────────

function render() {
  $$('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === S.tab)));
  $$('.tab-body').forEach((b) => { b.hidden = b.dataset.body !== S.tab; });
  const refOn = S.showRef && S.tab === 'swing';
  $('#clip-ref').hidden = !refOn;
  $('#stages').classList.toggle('two', refOn);
  $('#add-ref-top').hidden = !S.clips.main.url || S.showRef;
  if (S.tab === 'swing') { for (const c of [S.clips.main, S.showRef && S.clips.ref]) if (c?.swings?.length && !c.busy) ensureRacket(c); renderSwing(); }
  if (S.tab === 'movement') renderMovement();
  if (S.tab === 'rallies') renderRallies();
  renderRefPick();
  invalidate();
}

function personChips(c, selected) {
  return `<div class="chips">${c.tracks.map((tr) => `<button class="chip ${tr.id === selected ? 'active' : ''}" data-track="${tr.id}" data-clip="${c.key}"><span class="dot" style="background:${color(tr.id)}"></span>${name(tr.id)} <small>· in ${pct(tr.coverage)} of frames</small></button>`).join('')}</div>`;
}

function swingChips(c) {
  return `<div class="chips">${c.swings.map((s, k) => `<button class="chip ${k === c.swingIdx ? 'active' : ''}" data-swing="${k}" data-clip="${c.key}">Swing ${k + 1} · ${fmtT(c.times[s.contact])}</button>`).join('')}</div>`;
}

const TIPS = `<h3>Filming tips</h3><ul class="note">
<li>Side-on (from the side wall / glass) or straight from the front — whole body in frame, feet included.</li>
<li>Phone in landscape, held still or on a tripod. 60 fps or slow-motion if your phone has it.</li>
<li>Good light; avoid filming into windows.</li></ul>`;

function renderSwing() {
  const m = S.clips.main, body = $('[data-body=swing]');
  const cmp = m.file ? compareSection() : '';
  if (!m.tracks) {
    body.innerHTML = `<h2>Swing analysis</h2><p class="empty">${m.file ? (m.busy ? 'Tracking the body in every frame…' : 'Press Analyse.') : 'Load a video of a player hitting — a lesson, a feed or a solo drill. Swing Lab finds each swing, its key moments, and checks the basics.'}</p>${cmp}${TIPS}`;
    return;
  }
  if (!m.tracks.length) {
    body.innerHTML = `<h2>Swing analysis</h2><p class="empty">No one was found in this video. The whole body needs to be visible and reasonably large in the frame.</p>${cmp}${TIPS}`;
    return;
  }
  const sw = m.swings[m.swingIdx];
  const r = S.clips.ref, rsw = S.showRef && r.swings?.[r.swingIdx];
  let html = '<h2>Swing analysis</h2>';
  if (m.tracks.length > 1) html += `<h3>Player</h3>${personChips(m, m.sel)}<p class="note">Or click a person on the video.</p>`;
  html += `<h3>Swings found: ${m.swings.length}</h3>`;
  if (!sw) {
    html += '<p class="empty">No clear swing found for this player. The hitting arm must be visible; try Detail 60 and the Accurate model, or pick the other player.</p>';
  } else {
    html += swingChips(m);
    html += `<div class="row">
      <button data-jump="prep">Preparation</button><button data-jump="contact">Contact</button><button data-jump="follow">Follow-through</button>
    </div><div class="row">
      <button id="loop" class="${S.loopSwing ? 'active' : ''}">⟲ Loop this swing</button>
      <button id="set-contact" title="Move the contact moment to the frame on screen">Set contact to this frame</button>
    </div>`;
    const checks = runChecks(m.feats, sw);
    html += `<h3>Checks</h3><ul class="checks">${checks.map((ck) => `<li><span class="badge ${ck.grade}">${{ good: '✓', ok: '~', work: '!', na: '?' }[ck.grade]}</span>
      <div class="t">${ck.title}<span>${ck.v != null && Number.isFinite(ck.v) ? ck.fmt(ck.v) : 'not visible'}</span></div>
      <div class="tip">${ck.grade === 'na' ? 'Couldn’t see enough of the body at that moment.' : ck.tip[ck.grade]}</div></li>`).join('')}</ul>
      <p class="note">Starter guidelines from body angles in 2D video — a prompt for the coach, not a verdict.</p>`;
    const at = (c, s, k) => { const f = c.feats[s[k]]; return f; };
    html += racketSection(m, sw, rsw ? r : null, rsw);
    html += `<h3>Key moments</h3><table class="metrics"><thead><tr><th></th><th>Prep</th><th>Contact</th><th>Follow</th>${rsw ? '<th>Ref contact</th>' : ''}</tr></thead><tbody>
      ${METRICS.map((mt) => {
        const cell = (f) => (f && Number.isFinite(f[mt.key]) ? mt.fmt(f[mt.key]) : '–');
        return `<tr><td>${mt.label}</td><td>${cell(at(m, sw, 'prep'))}</td><td>${cell(at(m, sw, 'contact'))}</td><td>${cell(at(m, sw, 'follow'))}</td>${rsw ? `<td class="ref">${cell(at(r, rsw, 'contact'))}</td>` : ''}</tr>`;
      }).join('')}</tbody></table>`;
    html += `<h3>Through the swing</h3><canvas id="swing-chart" class="chart"></canvas>
      <div class="legend"><span><i style="background:#38bdf8"></i>Wrist speed (left axis)</span><span><i style="background:#a3e635"></i>Front knee °</span><span><i style="background:#f472b6"></i>Elbow °</span></div>`;
  }
  html += compareSection();
  if (sw) html += `<div class="row"><button id="report" class="primary">Save report image</button></div><p class="note">A PNG of the three key moments, checks and numbers — easy to send to a student or parent.</p>`;
  body.innerHTML = html;
}

const ALIGN = [
  ['contact', 'At contact'],
  ['tempo', 'Whole swing (match speed)'],
  ['manual', 'By hand'],
];

function compareSection() {
  let html = '<h3>Compare side by side</h3>';
  if (!S.showRef) {
    return html + `<button id="add-ref">＋ Add a reference video</button>
      <p class="note">A coach or pro hitting the same shot, or an earlier video of this player. It plays next to this one, in step.</p>`;
  }
  const r = S.clips.ref;
  if (!r.url) return html + '<p class="note">Load the reference video next to the main one.</p>';
  html += `<label class="row"><input type="checkbox" id="sync" ${S.sync ? 'checked' : ''}/> Play the reference in step with this video</label>`;
  if (!S.sync) return html + '<p class="note">Not linked: the reference has its own play button and slider.</p>';
  html += `<p class="note">Line them up at:</p><div class="chips" style="margin-top:4px">${ALIGN.map(([k, l]) => `<button class="chip ${S.align === k ? 'active' : ''}" data-align="${k}">${l}</button>`).join('')}</div>`;
  return html + `<p class="note">${alignNote()}</p>`;
}

function alignNote() {
  const m = S.clips.main, r = S.clips.ref;
  if (S.align === 'manual') {
    return S.anchor
      ? `Linked by hand: ${fmtT(S.anchor.m)} here = ${fmtT(S.anchor.r)} in the reference. To change it, pause, step the reference with its own ⏮ ⏭ (or Shift+← →) or slider until both show the same moment.`
      : 'Pause both on the same moment (e.g. racket fully back), then click By hand.';
  }
  if (!refAnchors().length) {
    if (m.busy || r.busy) return 'Waiting for both videos to be analysed…';
    return 'Needs a swing found in both videos. Otherwise: step the reference with its own ⏮ ⏭ or slider until both show the same moment — that links them there.';
  }
  if (S.align === 'contact') return 'Both reach contact at the same moment. Step the reference with its own ⏮ ⏭ to fine-tune.';
  const ms = m.swings[m.swingIdx], rs = r.swings[r.swingIdx];
  const md = m.times[ms.follow] - m.times[ms.prep], rd = r.times[rs.follow] - r.times[rs.prep];
  const how = rd < md * 0.95 ? 'slowed down to match' : rd > md * 1.05 ? 'sped up to match' : 'about the same speed';
  return `Preparation, contact and follow-through all happen together. Swing time: this one ${md.toFixed(2)} s, reference ${rd.toFixed(2)} s — the reference is ${how}.`;
}

function swingNumbers(c, sw) {
  const rk = currentRacket(c), path = swingPath(c.times, c.feats, sw, { heightCm: c.heightCm });
  const pending = c.racketCache[swingKey(c)]?.pending;
  const f = (v, fn) => (v != null && Number.isFinite(v) ? fn(v) : '–');
  const dir = path?.direction;
  return [
    { label: 'Racket angle at contact', value: rk ? fmtAngle(rk.angle) : pending ? 'finding…' : '–', sub: rk ? describeAngle(rk.angle) : '' },
    { label: 'Horizontal travel', value: f(path?.horizontal, (v) => `${v.toFixed(0)} cm`), sub: 'racket hand vs body, prep → follow-through' },
    { label: 'Vertical travel', value: f(path?.vertical, (v) => `${v.toFixed(0)} cm`), sub: 'racket hand vs body, highest → lowest' },
    { label: 'Hand drop to contact', value: f(path?.drop, (v) => `${Math.abs(v).toFixed(0)} cm ${v >= 0 ? 'down' : 'up'}`), sub: 'from preparation' },
    { label: 'Swing direction at contact', value: f(dir, (v) => `${Math.abs(v).toFixed(0)}° ${v >= 0 ? 'down' : 'up'}`),
      sub: Number.isFinite(dir) ? (dir > 8 ? 'high-to-low (cut / slice)' : dir < -8 ? 'low-to-high (lift)' : 'level') : '' },
    { label: 'Body travel during swing', value: f(path?.bodyTravel, (v) => `${v.toFixed(0)} cm`), sub: 'hips, prep → follow-through' },
  ];
}

function racketSection(m, sw, r, rsw) {
  const mine = swingNumbers(m, sw), ref = r ? swingNumbers(r, rsw) : null;
  const rk = currentRacket(m);
  const src = !rk ? (m.racketCache[swingKey(m)]?.pending ? 'Looking for the racket around contact…' : 'Racket not found.')
    : rk.source === 'detected' ? 'Racket found automatically.'
    : rk.source === 'edited' ? 'Racket line set by hand.'
    : 'Racket too blurred to detect at contact — rough estimate from the hand (dashed line). Please correct it.';
  return `<h3>Racket &amp; swing path</h3>
    <table class="metrics"><thead><tr><th></th><th>This swing</th>${ref ? '<th>Ref</th>' : ''}</tr></thead><tbody>
    ${mine.map((row, k) => `<tr><td>${row.label}${row.sub ? `<br><small>${row.sub}</small>` : ''}</td><td>${row.value}</td>${ref ? `<td class="ref">${ref[k].value}</td>` : ''}</tr>`).join('')}
    </tbody></table>
    <p class="note">${src} 0° = racket parallel to the floor, + = head above the hand, − = head below. To correct: go to <b>Contact</b> and drag the yellow ends onto the racket. Measured in the picture, so film side-on with the camera level.</p>
    <div class="row"><label>Player height <input id="height" type="number" min="90" max="230" step="1" value="${m.heightCm}" style="width:70px"/> cm</label><span class="note" style="margin:0">sets the cm scale</span></div>`;
}

function renderRefPick() {
  const r = S.clips.ref, box = $('.ref-pick', r.el);
  if (!r.tracks) { box.innerHTML = ''; return; }
  let html = '';
  if (r.tracks.length > 1) html += personChips(r, r.sel);
  html += r.swings.length ? `<div style="margin-top:6px">${swingChips(r)}</div>` : '<p class="note">No clear swing found in the reference.</p>';
  html += `<div class="row"><label>Player height <input data-height="ref" type="number" min="90" max="230" value="${r.heightCm}" style="width:70px"/> cm</label></div>`;
  box.innerHTML = html;
}

function renderMovement() {
  const m = S.clips.main, body = $('[data-body=movement]');
  if (!m.file) {
    body.innerHTML = `<h2>Player movement</h2><p class="empty">Load a match or drill filmed from a fixed camera behind the back wall. After marking 4 floor points once, Swing Lab maps both players onto the court: distance, speed, time on the T and heat maps.</p>`;
    return;
  }
  let html = '<h2>Player movement</h2>';
  if (S.cal) {
    const n = S.cal.pts.length;
    html += `<div class="cal"><b>Click these floor points on the video, in order:</b><ol>${CAL_POINTS.map((p, k) => `<li class="${k < n ? 'done' : k === n ? 'now' : ''}">${p.label}</li>`).join('')}</ol>
      <p class="note" id="cal-note">Pause on a clear frame first. Click exactly where the lines meet the floor.</p>
      <div class="row"><button id="cal-undo" ${n ? '' : 'disabled'}>Undo</button><button id="cal-cancel">Cancel</button></div></div>`;
  } else if (!m.H) {
    const last = savedCalibration(m);
    html += `<p>To measure on the court, mark 4 floor points once for this camera position.</p>
      <div class="row"><button class="primary" id="cal-start">Calibrate court</button>${last ? '<button id="cal-last">Use last calibration</button>' : ''}</div>
      <p class="note" id="cal-note"></p>`;
  } else {
    html += '<div class="row"><span>✓ Court calibrated — yellow lines should sit on the court lines.</span><button id="cal-start">Redo</button></div>';
  }
  if (!m.tracks) {
    html += `<p class="empty">${m.busy ? 'Tracking players…' : 'Analyse the video to track players.'}</p>`;
  } else if (!players(m).length) {
    html += '<p class="empty">No player was tracked for long enough.</p>';
  } else if (m.H && m.mstats) {
    html += `<h3>Court map</h3><div class="row" style="margin:0 0 6px">
        <button class="chip ${S.courtMode === 'heat' ? 'active' : ''}" data-mode="heat">Heat map</button>
        <button class="chip ${S.courtMode === 'trails' ? 'active' : ''}" data-mode="trails">Trails</button>
        ${S.courtMode === 'heat' ? m.players.map((tr, k) => `<button class="chip ${k === S.heatTrack ? 'active' : ''}" data-heat="${k}"><span class="dot" style="background:${color(tr.id)}"></span>${name(tr.id)}</button>`).join('') : ''}
      </div><canvas id="court-map" class="court"></canvas>`;
    const rows = [
      ['Time tracked', (s) => fmtT(s.seconds)],
      ['Distance', (s) => `${s.distance.toFixed(0)} m`],
      ['Avg speed when moving', (s) => `${s.avgSpeed.toFixed(1)} m/s`],
      ['Top speed', (s) => `${s.topSpeed.toFixed(1)} m/s`],
      ['On the T (within 1.25 m)', (s) => pct(s.tPct)],
      ['Avg distance from T', (s) => `${s.avgFromT.toFixed(1)} m`],
      ['Front court', (s) => pct(s.frontPct)],
      ['Left side', (s) => pct(s.leftPct)],
    ];
    html += `<h3>Numbers</h3><table class="metrics"><thead><tr><th></th>${m.players.map((tr) => `<th style="color:${color(tr.id)}">${name(tr.id)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(([lab, f]) => `<tr><td>${lab}</td>${m.mstats.map((s) => `<td>${f(s)}</td>`).join('')}</tr>`).join('')}</tbody></table>
      <p class="note">Players are followed by body position. If they pass very close, their colours can swap — check the trails. Distances assume the 4 clicks were accurate.</p>`;
  } else {
    html += `<p class="note">Tracked: ${players(m).map((tr) => `<b style="color:${color(tr.id)}">${name(tr.id)}</b>`).join(', ')}. Calibrate the court to see their movement on the floor.</p>`;
  }
  body.innerHTML = html;
}

function renderRallies() {
  const m = S.clips.main, body = $('[data-body=rallies]');
  if (!m.file) {
    body.innerHTML = `<h2>Rally detection</h2><p class="empty">Load a match. Swing Lab listens for ball hits in the sound and watches how hard the players move, then splits the match into rallies so you can skip the breaks.</p>`;
    return;
  }
  const res = m.rallyRes;
  const audioLine = !m.audio ? 'Listening to the audio…' : m.audio.samples ? `${(m.hits || []).length} ball sounds heard` : `${m.audio.reason} — using movement only`;
  const moveLine = m.tracks ? 'player movement included' : m.busy ? 'tracking players…' : 'analyse the video to add player movement';
  let html = `<h2>Rally detection</h2><p class="note">🔊 ${audioLine} · 🏃 ${moveLine}</p>`;
  if (res) {
    const s = res.summary;
    html += `<div class="tiles" style="margin-top:10px">
      <div class="tile"><b>${s.count}</b><span>rallies</span></div>
      <div class="tile"><b>${s.avg.toFixed(1)}s</b><span>average length</span></div>
      <div class="tile"><b>${s.longest.toFixed(1)}s</b><span>longest</span></div>
      <div class="tile"><b>${pct(s.inPlayPct)}</b><span>ball in play</span></div></div>
      <h3>Timeline</h3><canvas id="rally-timeline" class="timeline"></canvas>
      <div class="row"><label><input type="checkbox" id="only-rallies" ${S.onlyRallies ? 'checked' : ''}/> Play rallies only (skip breaks)</label></div>
      <h3>Tuning</h3>
      <div class="row"><label>Hit sensitivity <input type="range" class="slider" id="ratio" min="6" max="18" step="1" value="${24 - S.ratioDb}"/></label></div>
      <div class="row"><label>Longest gap inside a rally <input type="range" class="slider" id="gap" min="1.5" max="4" step="0.25" value="${S.maxGap}"/> <span class="mono">${S.maxGap.toFixed(2)} s</span></label></div>`;
    html += `<h3>Rallies</h3>${res.rallies.length ? `<div class="scroll"><table class="metrics"><thead><tr><th>#</th><th>Start</th><th>Length</th><th>Hits</th></tr></thead><tbody>
      ${res.rallies.map((r, k) => `<tr class="clickable ${k === S.selRally ? 'sel' : ''}" data-rally="${k}"><td>${k + 1}</td><td>${fmtT(r.start)}</td><td>${(r.end - r.start).toFixed(1)} s</td><td>${r.hits || '–'}</td></tr>`).join('')}
      </tbody></table></div><div class="row"><button id="csv">Export list (CSV)</button></div>` : '<p class="empty">No rallies found. Try raising the hit sensitivity.</p>'}`;
  }
  html += '<p class="note">Works best with the camera’s own sound (not music over the top). Shoe squeaks can add false “hits”; a rally needs at least 3 hits close together.</p>';
  body.innerHTML = html;
}

// ───────────────────────────── report image ─────────────────────────────

async function saveReport() {
  const m = S.clips.main, sw = m.swings[m.swingIdx];
  if (!sw) return;
  const was = m.video.currentTime;
  m.video.pause();
  const tw = 460, th = Math.round(Math.min(tw * (m.h / m.w), 520)), tws = Math.round(th * (m.w / m.h));
  const checks = runChecks(m.feats, sw);
  const W = 1500, H = 90 + th + 40 + Math.max(checks.length, 5) * 46 + 40 + METRICS.length * 28 + 50;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#0b1220'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#e2e8f0'; ctx.font = '700 28px system-ui, sans-serif';
  ctx.fillText('Swing report', 40, 52);
  ctx.font = '15px system-ui, sans-serif'; ctx.fillStyle = '#94a3b8';
  ctx.fillText(`${m.file.name} · swing ${m.swingIdx + 1} at ${fmtT(m.times[sw.contact])} · ${new Date().toLocaleDateString()}`, 40, 76);
  const phases = [['prep', 'Preparation'], ['contact', 'Contact'], ['follow', 'Follow-through']];
  const pose = m.tracks[m.sel].poses;
  for (let k = 0; k < 3; k++) {
    const [key, lab] = phases[k], x = 40 + k * (tws + 20 + Math.max(0, tw - tws) / 2), y = 96;
    await seek(m.video, m.times[sw[key]]);
    ctx.drawImage(m.video, x, y, tws, th);
    if (pose[sw[key]]) { ctx.save(); ctx.beginPath(); ctx.rect(x, y, tws, th); ctx.clip(); ctx.translate(x, y); drawPose(ctx, pose[sw[key]], tws, th, color(m.sel), { width: 3 }); if (key === 'contact') drawSwingExtras(ctx, m, sw, tws, th, sw.contact, { always: true }); ctx.restore(); }
    ctx.fillStyle = '#facc15'; ctx.font = '600 16px system-ui, sans-serif';
    ctx.fillText(lab, x, y + th + 24);
  }
  let y = 96 + th + 60;
  { // racket + swing path, right-hand column
    let ry = y;
    ctx.fillStyle = '#94a3b8'; ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText('RACKET & SWING PATH', 760, ry - 4);
    for (const row of swingNumbers(m, sw)) {
      ry += 30;
      ctx.fillStyle = '#94a3b8'; ctx.font = '15px system-ui, sans-serif'; ctx.fillText(row.label, 760, ry);
      ctx.fillStyle = '#e2e8f0'; ctx.font = '600 15px system-ui, sans-serif'; ctx.fillText(row.value, 1010, ry);
      ctx.fillStyle = '#64748b'; ctx.font = '13px system-ui, sans-serif'; ctx.fillText(row.sub || '', 1110, ry);
    }
  }
  const badge = { good: '#22c55e', ok: '#f59e0b', work: '#ef4444', na: '#475569' };
  for (const ck of checks) {
    ctx.fillStyle = badge[ck.grade]; ctx.beginPath(); ctx.arc(52, y - 5, 10, 0, 7); ctx.fill();
    ctx.fillStyle = '#e2e8f0'; ctx.font = '600 16px system-ui, sans-serif';
    ctx.fillText(`${ck.title}${ck.v != null && Number.isFinite(ck.v) ? ` — ${ck.fmt(ck.v)}` : ''}`, 72, y);
    ctx.fillStyle = '#cbd5e1'; ctx.font = '14px system-ui, sans-serif';
    ctx.fillText(ck.grade === 'na' ? 'Not visible enough.' : ck.tip[ck.grade], 72, y + 20);
    y += 46;
  }
  y += 20;
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillStyle = '#94a3b8';
  ['', 'Prep', 'Contact', 'Follow'].forEach((h, k) => ctx.fillText(h, k ? 400 + (k - 1) * 140 : 40, y));
  for (const mt of METRICS) {
    y += 28;
    ctx.fillStyle = '#94a3b8'; ctx.fillText(mt.label, 40, y);
    ctx.fillStyle = '#e2e8f0';
    ['prep', 'contact', 'follow'].forEach((k, j) => {
      const f = m.feats[sw[k]];
      ctx.fillText(f && Number.isFinite(f[mt.key]) ? mt.fmt(f[mt.key]) : '–', 400 + j * 140, y);
    });
  }
  await seek(m.video, was);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const filename = `swing-report-${m.file.name.replace(/\.[^.]+$/, '')}-${m.swingIdx + 1}.png`;
  if (TOUCH && await share(blob, filename)) return;
  download(blob, filename);
}

/** Opens the phone's share sheet (KakaoTalk, Messages, Photos…). False if the browser can't. */
async function share(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try {
    await navigator.share({ files: [file], title: 'Swing report' });
    return true;
  } catch (e) {
    return e.name === 'AbortError'; // the user closed the sheet: don't also download
  }
}

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function exportCsv() {
  const m = S.clips.main;
  const lines = ['rally,start_s,end_s,length_s,hits', ...m.rallyRes.rallies.map((r, k) => `${k + 1},${r.start.toFixed(2)},${r.end.toFixed(2)},${(r.end - r.start).toFixed(2)},${r.hits}`)];
  download(new Blob([lines.join('\n')], { type: 'text/csv' }), `rallies-${m.file.name.replace(/\.[^.]+$/, '')}.csv`);
}

// ───────────────────────────── events ─────────────────────────────

function wire() {
  setupClip('main');
  setupClip('ref');
  $('#hand').value = S.hand;
  $('#hand').onchange = (e) => {
    S.hand = e.target.value;
    localStorage.setItem('swinglab.hand', S.hand);
    for (const c of Object.values(S.clips)) { c.racketCache = {}; c.racketEdit = {}; if (c.tracks) computeSwing(c); }
    render();
  };
  $$('.tabs button').forEach((b) => { b.onclick = () => { S.tab = b.dataset.tab; S.cal = null; render(); }; });
  $('.close-ref').onclick = () => { resetClip(S.clips.ref); S.showRef = false; render(); };

  const m = () => S.clips.main;
  const step = () => 1 / (m().videoFps || m().fps || 30);
  $('#play').onclick = () => { const v = m().video; if (v.paused) v.play(); else v.pause(); };
  $('#back').onclick = () => { const v = m().video; v.pause(); v.currentTime = Math.max(0, v.currentTime - step()); };
  $('#fwd').onclick = () => { const v = m().video; v.pause(); v.currentTime = Math.min(v.duration, v.currentTime + step()); };
  $('#speed').onchange = (e) => { m().video.playbackRate = Number(e.target.value); };
  $('#scrub').oninput = (e) => { m().video.currentTime = Number(e.target.value); };
  const ref = () => S.clips.ref;
  const rstep = () => 1 / (ref().videoFps || ref().fps || 30);
  $('#r-play').onclick = () => {
    if (refLinked()) { $('#play').click(); return; }
    const v = ref().video; if (v.paused) v.play(); else v.pause();
  };
  $('#r-back').onclick = () => moveRef(ref().video.currentTime - rstep());
  $('#r-fwd').onclick = () => moveRef(ref().video.currentTime + rstep());
  $('#r-scrub').oninput = (e) => moveRef(Number(e.target.value));
  $('#r-scrub').onchange = () => render();
  for (const id of ['#r-back', '#r-fwd']) $(id).addEventListener('click', () => render());
  document.addEventListener('keydown', (e) => {
    if (!m().url || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
    if (e.shiftKey && S.showRef && ref().url && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); $(e.key === 'ArrowLeft' ? '#r-back' : '#r-fwd').click(); return;
    }
    if (e.key === ' ') { e.preventDefault(); $('#play').click(); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); $('#back').click(); }
    if (e.key === 'ArrowRight') { e.preventDefault(); $('#fwd').click(); }
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, tr[data-rally], canvas.chart, canvas.timeline');
    if (!t) return;
    const c = S.clips[t.dataset.clip || 'main'];
    if (t.dataset.track != null) { c.sel = Number(t.dataset.track); computeSwing(c); jumpToSwing(c); render(); return; }
    if (t.dataset.swing != null) { c.swingIdx = Number(t.dataset.swing); jumpToSwing(c); render(); return; }
    if (t.dataset.jump) { const sw = c.swings[c.swingIdx]; c.video.pause(); c.video.currentTime = c.times[sw[t.dataset.jump]]; return; }
    if (t.dataset.align) {
      S.align = t.dataset.align;
      if (S.align === 'manual') { m().video.pause(); S.anchor = { m: m().video.currentTime, r: ref().video.currentTime }; }
      render(); return;
    }
    if (t.dataset.mode) { S.courtMode = t.dataset.mode; render(); return; }
    if (t.dataset.heat != null) { S.heatTrack = Number(t.dataset.heat); render(); return; }
    if (t.dataset.rally != null) {
      S.selRally = Number(t.dataset.rally);
      const r = c.rallyRes.rallies[S.selRally];
      c.video.currentTime = r.start; c.video.play();
      render(); return;
    }
    if (t.matches('canvas.chart') && t._chart) { c.video.pause(); c.video.currentTime = Math.max(0, t._chart.tAt(e.offsetX)); return; }
    if (t.matches('canvas.timeline')) { c.video.currentTime = (e.offsetX / t.clientWidth) * c.video.duration; return; }
    switch (t.id) {
      case 'loop': S.loopSwing = !S.loopSwing; if (S.loopSwing) { jumpToSwing(c); c.video.play(); } render(); break;
      case 'set-contact': {
        const i = nearestIndex(c.times, c.video.currentTime), prev = c.swings[c.swingIdx - 1];
        c.swings[c.swingIdx] = swingPhases(c.times, c.feats, i, prev ? prev.contact : -1);
        render(); break;
      }
      case 'add-ref': case 'add-ref-top': S.showRef = true; S.tab = 'swing'; render(); break;
      case 'report': t.disabled = true; saveReport().finally(() => { t.disabled = false; }); break;
      case 'cal-start': S.cal = { pts: [] }; c.video.pause(); render(); break;
      case 'cal-last': setCalibration(c, savedCalibration(c)); render(); break;
      case 'cal-undo': S.cal.pts.pop(); render(); break;
      case 'cal-cancel': S.cal = null; render(); break;
      case 'csv': exportCsv(); break;
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'sync') { S.sync = e.target.checked; if (!S.sync) S.clips.ref.video.pause(); render(); }
    if (e.target.id === 'height' || e.target.dataset.height === 'ref') {
      const c = S.clips[e.target.id === 'height' ? 'main' : 'ref'], v = Number(e.target.value);
      if (v >= 90 && v <= 230) { c.heightCm = v; localStorage.setItem(`swinglab.height.${c.key}`, String(v)); render(); }
    }
    if (e.target.id === 'only-rallies') { S.onlyRallies = e.target.checked; }
  });
  let tune;
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'ratio' && e.target.id !== 'gap') return;
    if (e.target.id === 'ratio') S.ratioDb = 24 - Number(e.target.value);
    if (e.target.id === 'gap') S.maxGap = Number(e.target.value);
    clearTimeout(tune);
    tune = setTimeout(() => {
      computeRallies(S.clips.main);
      const id = e.target.id;
      render();
      $(`#${id}`)?.focus();
    }, 150);
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
}

function jumpToSwing(c) {
  const sw = c.swings?.[c.swingIdx];
  if (!sw) return;
  c.video.pause();
  c.video.currentTime = Math.max(0, c.times[sw.prep] - 0.2);
}

wire();
render();
requestAnimationFrame(tick);
window.__swinglab = S; // for tests / debugging
