import { analyzeVideo, autoFps, decodeAudio, seek, detectRackets } from './engine.js';
import { detectFps } from './video.js';
import { nearestIndex, bbox, L, pt } from './lib/pose.js';
import { buildTracks, TRACK_NAMES, TRACK_COLORS } from './lib/tracker.js';
import { swingFeatures, detectSwings, runChecks, METRICS, swingPath, setPhase, resetPhases, addSwing, PHASE_KEYS, PHASE_NAMES } from './lib/swing.js';
import { IDEAL, poseAt, loopU, syncedU } from './lib/ideal.js';
import { racketAngle, racketFromHand, racketAtContact, describeAngle } from './lib/racket.js';
import { mapTime, phaseAnchors } from './lib/compare.js';
import { sessionSnapshot, defaultName, describe, fileKey } from './lib/session.js';
import { listSessions, saveSession, openSession, deleteSession, storageNote } from './sessions.js';
import { homography, CAL_POINTS } from './lib/court.js';
import { courtPath, movementStats } from './lib/movement.js';
import { detectHits, activity, findRallies } from './lib/rallies.js';
import { fit, drawPose, drawCourtLines, drawCalPoints, drawChart, drawCourtMap, drawTimeline, drawIdeal } from './draw.js';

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
  onVideo: localStorage.getItem('swinglab.onVideo') !== 'off', // racket & swing numbers drawn on the video
  // One pair (player video + optional reference) per camera angle; the panel shows the selected one.
  pairs: {},
  angle: 'left',
  view: 'one', // 'one' = the selected angle with its reference, 'all' = every angle in step
  base: null, // the angle the others line up to (the first one loaded)
  hold: false, // true while the report is being drawn (stops the in-step logic moving videos)
  session: null, // { id, name } of the saved session on screen
  showSessions: false,
  clips: {
    get main() { return S.pairs[S.angle].main; },
    get ref() { return S.pairs[S.angle].ref; },
  },
  loopSwing: false,
  idealShot: localStorage.getItem('swinglab.idealShot') || 'forehand',
  idealFlip: localStorage.getItem('swinglab.idealFlip') === '1',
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

// ───────────────────────────── angles and clips ─────────────────────────────

const ANGLES = [
  { key: 'left', label: 'Left side' },
  { key: 'right', label: 'Right side' },
  { key: 'behind', label: 'Behind' },
];
const P = () => S.pairs[S.angle];
const pairOf = (c) => S.pairs[c.angle];
const allPairs = () => ANGLES.map((a) => S.pairs[a.key]);
const allClips = () => allPairs().flatMap((p) => [p.main, p.ref]);
const clipById = (id) => allClips().find((c) => c.id === id);
const showAll = () => S.view === 'all' && S.tab === 'swing';

function setupPair({ key, label }) {
  const p = { angle: key, label, showRef: false, sync: true, align: 'contact', anchor: null, link: { align: 'contact', anchor: null } };
  // align/anchor: how the reference lines up with this angle's video ('contact' | 'tempo' | 'manual', anchor { m, r })
  // link: how this angle lines up with the base angle (anchor { b, a })
  S.pairs[key] = p;
  p.main = setupClip(key, 'main');
  p.ref = setupClip(key, 'ref');
}

/** The player video the play bar controls; every other visible video follows it. */
function master() { return showAll() && S.base && S.pairs[S.base].main.url ? S.pairs[S.base].main : S.clips.main; }

function visibleClips() {
  if (S.tab !== 'swing') return [S.clips.main];
  return (showAll() ? allPairs() : [P()]).flatMap((p) => (p.showRef ? [p.main, p.ref] : [p.main]));
}

function setupClip(angle, key) {
  const el = $('#clip-tpl').content.firstElementChild.cloneNode(true);
  el.id = `clip-${angle}-${key}`;
  if (key === 'ref') el.classList.add('ref');
  $('#stages').append(el);
  const label = ANGLES.find((a) => a.key === angle).label.toLowerCase();
  $('.drop-what', el).textContent = key === 'main' ? `Drop the ${label} video here` : 'Drop a coach / pro video';
  $('.pick-what', el).textContent = key === 'main' ? 'Choose a video' : 'Choose a coach / pro video';
  $('.hint', el).innerHTML = key === 'main'
    ? 'Swing: whole body in frame, 60 fps+ if you can.<br />Movement &amp; rallies: a fixed camera high behind the back wall.'
    : `Filmed from the same angle (${label}), or an earlier video of the same player. It plays side by side, in step.`;
  if (key === 'ref') $('.rec', el).remove();
  const c = { key, angle, id: `${angle}.${key}`, el, video: $('video', el), canvas: $('canvas', el), drop: $('.drop', el), stage: $('.stage', el), bar: $('.analyze', el) };
  c.heightCm = Number(localStorage.getItem(`swinglab.height.${key}`)) || 170;
  c.racketCache = {};
  c.racketEdit = {};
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
  const playIcon = (icon) => () => { $('.ctl-play', el).textContent = icon; if (c === master()) $('#play').textContent = icon; };
  c.video.addEventListener('play', playIcon('⏸'));
  c.video.addEventListener('pause', playIcon('▶'));
  // Its own controls: shown when it follows another video (stepping it re-lines it up there) or plays on its own
  const step = () => 1 / (c.videoFps || c.fps || 30);
  $('.ctl-play', el).onclick = () => {
    const v = following(c) ? master().video : c.video;
    if (v.paused) v.play(); else v.pause();
  };
  $('.ctl-back', el).onclick = () => { nudge(c, c.video.currentTime - step()); render(); };
  $('.ctl-fwd', el).onclick = () => { nudge(c, c.video.currentTime + step()); render(); };
  $('.ctl-scrub', el).oninput = (e) => nudge(c, Number(e.target.value));
  $('.ctl-scrub', el).onchange = () => render();
  $('.clip-head', el).addEventListener('click', (e) => {
    if (e.target.closest('button') || !showAll() || S.angle === angle) return;
    S.angle = angle; render(); // in All angles, clicking a video's title shows its analysis in the panel
  });
  $('.add-ref-top', el).onclick = () => { pairOf(c).showRef = true; S.tab = 'swing'; if (!showAll()) S.angle = angle; render(); };
  $('.close-clip', el).onclick = () => removeClip(c);
  return c;
}

function removeClip(c) {
  const p = pairOf(c);
  c.video.pause();
  resetClip(c);
  if (c.key === 'ref') p.showRef = false;
  else if (S.base === c.angle) {
    S.base = allPairs().find((q) => q.main.url)?.angle ?? null;
    for (const q of allPairs()) q.link = { align: 'contact', anchor: null }; // they lined up to the old base
  }
  render();
}

function status(c, text) { $('.status', c.el).textContent = text; }

function resetClip(c) {
  c.abort?.abort();
  c.busy = false; c.analyzing = false;
  $('.run', c.el).hidden = false; $('.cancel', c.el).hidden = true; $('.progress', c.el).hidden = true;
  $('.run', c.el).textContent = 'Analyse';
  c.racketCache = {}; c.racketEdit = {};
  for (const k of ['file', 'times', 'frames', 'tracks', 'feats', 'swings', 'sel', 'swingIdx', 'fps', 'videoFps', 'audio', 'hits', 'hitsDb', 'act', 'rallyRes', 'paths', 'mstats', 'players', 'H', 'Hinv', 'phaseMsg']) delete c[k];
  if (c.url) URL.revokeObjectURL(c.url);
  c.url = null;
  c.video.removeAttribute('src');
  c.video.load();
  c.drop.hidden = false; c.stage.hidden = true; c.bar.hidden = true;
  $('.clip-name', c.el).textContent = '';
  status(c, '');
  const p = pairOf(c);
  if (c.key === 'ref') { p.anchor = null; if (p.align === 'manual') p.align = 'contact'; }
  else p.link = { align: p.link.align === 'manual' ? 'contact' : p.link.align, anchor: null };
}

/** Loads a video into a clip; `saved` (from a saved session) restores its analysis instead of redoing it. */
async function loadFile(c, file, saved) {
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
  $('.ctl-scrub', c.el).max = String(c.video.duration);
  if (c.key === 'main') {
    if (!S.base || !S.pairs[S.base].main.url) S.base = c.angle;
    restoreCalibration(c);
    c.audioP = decodeAudio(file).then((a) => { if (c.file === file) { c.audio = a; computeRallies(c); render(); } });
  }
  if (saved?.times) restoreAnalysis(c, saved); else runAnalysis(c);
  render();
}

function restoreAnalysis(c, s) {
  Object.assign(c, { times: s.times, frames: s.frames, fps: s.fps });
  if (s.heightCm) c.heightCm = s.heightCm;
  c.racketEdit = s.racketEdit || {};
  c.racketCache = s.racketCache || {};
  c.tracks = buildTracks(c.times, c.frames);
  c.sel = c.tracks[s.sel] ? s.sel : defaultTrack(c);
  computeSwing(c);
  if (s.swings) { c.swings = s.swings; c.swingIdx = Math.min(s.swingIdx ?? 0, s.swings.length - 1); }
  if (c.key === 'main') {
    if (s.calPts) setCalibration(c, s.calPts);
    computeMovement(c); computeRallies(c);
  }
  $('.run', c.el).textContent = 'Analyse again';
  status(c, `${c.times.length} frames at ${c.fps}/s · ${c.tracks.length} ${c.tracks.length === 1 ? 'person' : 'people'} · from your saved session`);
}

// One analysis at a time: several pose models at once would be slow and can run a phone out of memory.
let analysisQueue = Promise.resolve();

function runAnalysis(c) {
  if (c.busy || !c.file) return;
  const ac = new AbortController();
  c.busy = true;
  c.abort = ac;
  $('.run', c.el).hidden = true; $('.cancel', c.el).hidden = false;
  status(c, 'Waiting for the other videos to finish…');
  waiting++;
  keepAwake();
  analysisQueue = analysisQueue.then(() => analyse(c, ac)).finally(() => { waiting--; keepAwake(); });
}

// Keep the phone's screen on while anything is being analysed (a locked phone freezes the page).
let waiting = 0, wakeLock = null;
async function keepAwake() {
  const want = waiting > 0 && !document.hidden;
  if (want && !wakeLock && navigator.wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* not allowed (e.g. low battery) — analysis still pauses and resumes */ }
  } else if (!want && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}
document.addEventListener('visibilitychange', keepAwake); // the lock is dropped in the background; take it again

async function analyse(c, ac) {
  if (c.abort !== ac) return; // replaced by another file meanwhile
  if (ac.signal.aborted) {
    c.busy = false;
    $('.run', c.el).hidden = false; $('.cancel', c.el).hidden = true;
    status(c, 'Cancelled.');
    return;
  }
  const run = $('.run', c.el), cancel = $('.cancel', c.el), prog = $('.progress', c.el);
  prog.hidden = false;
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
      fps, model, numPoses: 2, signal: ac.signal,
      onPause: (paused) => { if (paused) status(c, 'Paused while Swing Lab is in the background — it carries on when you come back.'); },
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
    if (c.abort === ac) status(c, e.name === 'AbortError' ? 'Cancelled.' : `Analysis failed: ${e.message}`);
    if (e.name !== 'AbortError') console.error(e);
  }
  if (c.abort !== ac) return; // a new file replaced this one; it owns the controls now
  c.busy = false; c.analyzing = false;
  run.hidden = false; cancel.hidden = true; prog.hidden = true;
  run.textContent = 'Analyse again';
  render();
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
    if (!always && S.onVideo) drawDirectionArrow(ctx, c, sw, path, sx, sy);
    ctx.restore();
  }
  if (!always && S.onVideo) drawNumbersCard(ctx, c, sw, w);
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

/** Arrow along the hand's travel at contact, labelled with the swing direction. */
function drawDirectionArrow(ctx, c, sw, path, sx, sy) {
  const f = c.feats[sw.contact];
  const k = path.points.findIndex((p) => p.i >= sw.contact);
  if (!f || k < 0 || !Number.isFinite(path.direction)) return;
  const a = path.points[Math.max(0, k - 1)], b = path.points[Math.min(path.points.length - 1, k + 1)];
  const dx = (b.x - a.x) * sx, dy = (b.y - a.y) * sy, len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len, uy = dy / len, x = f.wrist.x * sx, y = f.wrist.y * sy, L = 46;
  const tx = x + ux * L, ty = y + uy * L;
  ctx.strokeStyle = '#22d3ee'; ctx.fillStyle = '#22d3ee'; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(tx, ty);
  ctx.lineTo(tx - ux * 10 - uy * 6, ty - uy * 10 + ux * 6); ctx.lineTo(tx - ux * 10 + uy * 6, ty - uy * 10 - ux * 6);
  ctx.closePath(); ctx.fill();
  const d = path.direction, txt = `${Math.abs(d).toFixed(0)}° ${d >= 0 ? 'down' : 'up'}`;
  ctx.font = '700 12px system-ui, sans-serif';
  const tw = ctx.measureText(txt).width, lx = tx + (ux >= 0 ? 6 : -tw - 18), ly = ty + (uy >= 0 ? 18 : -6);
  ctx.fillStyle = 'rgba(15,23,42,.85)'; ctx.beginPath(); ctx.roundRect(lx, ly - 14, tw + 12, 19, 5); ctx.fill();
  ctx.fillStyle = '#22d3ee'; ctx.fillText(txt, lx + 6, ly);
}

/** Box in the top-right corner of the video with this swing's racket & swing path numbers. */
function drawNumbersCard(ctx, c, sw, w) {
  const rows = swingNumbers(c, sw).filter((r) => r.value !== '–');
  if (!rows.length) return;
  const small = w < 480, fs = small ? 11 : 13, lh = fs + (small ? 5 : 7), pad = small ? 6 : 9;
  ctx.save();
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  const lw = Math.max(...rows.map((r) => ctx.measureText(r.short).width));
  ctx.font = `700 ${fs}px system-ui, sans-serif`;
  const vw = Math.max(...rows.map((r) => ctx.measureText(r.value).width));
  const bw = lw + vw + pad * 3, bh = rows.length * lh + pad * 2 - (lh - fs) + 2;
  const x = w - bw - 10, y = 10;
  ctx.fillStyle = 'rgba(15,23,42,.82)'; ctx.beginPath(); ctx.roundRect(x, y, bw, bh, 8); ctx.fill();
  rows.forEach((r, k) => {
    const ty = y + pad + fs + k * lh - 1;
    ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.fillStyle = '#cbd5e1'; ctx.textAlign = 'left';
    ctx.fillText(r.short, x + pad, ty);
    ctx.font = `700 ${fs}px system-ui, sans-serif`; ctx.textAlign = 'right';
    ctx.fillStyle = k === 0 ? '#facc15' : r.short === 'Swing direction' ? '#22d3ee' : '#f8fafc';
    ctx.fillText(r.value, x + bw - pad, ty);
  });
  ctx.restore();
}

function drawPanels() {
  const m = S.clips.main;
  const t = m.video.currentTime;
  if (S.tab === 'swing') {
    for (const tb of $$('table.phases')) {
      const c = clipById(tb.dataset.clip), sw0 = c?.swings?.[c.swingIdx];
      if (!sw0 || !c.times) continue;
      const i = nearestIndex(c.times, c.video.currentTime);
      $$('tr', tb).forEach((tr, k) => tr.classList.toggle('here', i === sw0[PHASE_KEYS[k]]));
    }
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
  const m = master();
  const vis = visibleClips();
  for (const c of vis) drawOverlay(c);
  if (m.url) {
    const scrub = $('#scrub');
    scrub.max = String(m.video.duration || 1);
    if (document.activeElement !== scrub) scrub.value = String(m.video.currentTime);
    $('#time').textContent = `${fmtT(m.video.currentTime)} / ${fmtT(m.video.duration || 0)}`;
  }
  for (const c of vis) {
    if (!c.url || c === m) continue;
    const s = $('.ctl-scrub', c.el);
    if (document.activeElement !== s) s.value = String(c.video.currentTime);
    $('.ctl-time', c.el).textContent = fmtT(c.video.currentTime);
  }
  drawPanels();
}

/** Looping a swing, skipping breaks between rallies, and keeping the other videos in step. */
function steer() {
  const m = master(), v = m.video;
  if (!m.url || m.analyzing || S.hold) return;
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
  if (S.tab !== 'swing') return;
  for (const p of showAll() ? allPairs() : [P()]) {
    if (!p.main.url) continue;
    // Where this angle's video should be: the master itself, mapped from it, or (not linked) wherever it is
    let at = p.main === m ? { t: v.currentTime, rate: 1 } : angleLinked(p) ? mapTime(angleAnchors(p), v.currentTime) : null;
    let leader = v;
    if (at && p.main !== m) follow(p.main, at, v);
    if (!at) { at = { t: p.main.video.currentTime, rate: 1 }; leader = p.main.video; }
    if (!refLinked(p)) continue;
    const r = mapTime(refAnchors(p), at.t);
    if (r) follow(p.ref, { t: r.t, rate: r.rate * at.rate }, leader);
  }
}

/** Keeps clip c at map.t (playing at map.rate × the leader's speed while the leader plays). */
function follow(c, map, leader) {
  if (!c.url || c.analyzing) return;
  const vid = c.video, dur = vid.duration;
  const target = Math.max(0, Math.min(dur, map.t));
  const outside = map.t < 0 || map.t > dur - 0.05; // not started yet / already finished: hold its frame
  if (leader.paused || outside) {
    if (!vid.paused) vid.pause();
    if (Math.abs(vid.currentTime - target) > 0.002 && !vid.seeking) vid.currentTime = target;
  } else {
    vid.playbackRate = Math.max(0.0625, Math.min(16, leader.playbackRate * map.rate));
    if (vid.paused) vid.play().catch(() => {});
    if (Math.abs(vid.currentTime - target) > 0.08 && !vid.seeking) vid.currentTime = target;
  }
}

const refLinked = (p = P()) => p.showRef && p.sync && S.tab === 'swing' && !!p.ref.url && !!p.main.url;
/** This angle follows the base angle (only in All angles, where several are on screen). */
const angleLinked = (p) => showAll() && !!S.base && p.angle !== S.base && !!p.main.url && !!S.pairs[S.base].main.url;
/** True when clip c is being moved by another video right now. */
function following(c) {
  const p = pairOf(c);
  if (c === master()) return false;
  return c.key === 'ref' ? refLinked(p) : angleLinked(p) && angleAnchors(p).length > 0;
}

/** [time in x, time in y] pairs of the same moment, from the selected swing of each. */
function swingAnchors(x, y, mode) {
  const xs = x.swings?.[x.swingIdx], ys = y.swings?.[y.swingIdx];
  if (!xs || !ys) return [];
  if (mode === 'tempo') return phaseAnchors(x.times, xs, y.times, ys);
  return [[x.times[xs.contact], y.times[ys.contact]]];
}

/** Pairs of [player time, reference time] that should be on screen together. */
function refAnchors(p = P()) {
  if (p.align === 'manual') return p.anchor ? [[p.anchor.m, p.anchor.r]] : [];
  return swingAnchors(p.main, p.ref, p.align);
}

/** Pairs of [base angle time, this angle's time] of the same moment. */
function angleAnchors(p) {
  if (p.link.align === 'manual') return p.link.anchor ? [[p.link.anchor.b, p.link.anchor.a]] : [];
  return swingAnchors(S.pairs[S.base].main, p.main, p.link.align);
}

/**
 * Moves a clip by hand. If it was following another video, it is re-linked so that the frames now
 * on screen stay together from here on.
 */
function nudge(c, t) {
  const p = pairOf(c), m = master();
  t = Math.max(0, Math.min(c.video.duration, t));
  if (c.key === 'ref' && refLinked(p)) {
    m.video.pause();
    p.align = 'manual';
    p.anchor = { m: p.main.video.currentTime, r: t };
  } else if (c.key === 'main' && c !== m && angleLinked(p)) {
    m.video.pause();
    p.link = { align: 'manual', anchor: { b: m.video.currentTime, a: t } };
  }
  c.video.pause();
  c.video.currentTime = t;
}

/** Shows time t of clip c, moving the master instead when c follows it. */
function showAt(c, t) {
  const m = master();
  m.video.pause();
  if (c.key === 'main' && c !== m && angleLinked(pairOf(c))) {
    const back = mapTime(angleAnchors(pairOf(c)).map(([b, a]) => [a, b]), t);
    if (back) { m.video.currentTime = Math.max(0, back.t); return; }
  }
  c.video.pause();
  c.video.currentTime = t;
}

let lastKey = '';
function tick() {
  steer();
  const key = `${S.tab}|${visibleClips().map((c) => c.video.currentTime).join(',')}|${S.dirty}|${innerWidth}`;
  if (key !== lastKey) { lastKey = key; drawAll(); }
  drawIdealPanel(performance.now());
  requestAnimationFrame(tick);
}

// ───────────────────────────── panels ─────────────────────────────

function layoutStages() {
  const vis = new Set(visibleClips()), all = showAll(), m = master();
  allPairs().forEach((p, k) => {
    for (const c of [p.main, p.ref]) {
      const ref = c.key === 'ref';
      c.el.hidden = !vis.has(c);
      c.el.style.gridColumn = all ? String(k + 1) : ref ? '2' : '1';
      c.el.style.gridRow = all && ref ? '2' : '1';
      c.el.classList.toggle('active', all && p === P());
      $('.clip-title', c.el).textContent = ref ? `Reference · ${p.label}` : p.label;
      $('.add-ref-top', c.el).hidden = ref || !c.url || p.showRef || S.tab !== 'swing';
      $('.add-ref-top', c.el).textContent = all ? '＋ Reference' : '＋ Compare with a reference';
      $('.close-clip', c.el).hidden = !ref && !c.url;
      $('.ctl', c.el).hidden = !c.url || c === m || !vis.has(c);
    }
  });
  const st = $('#stages');
  st.classList.toggle('two', !all && S.tab === 'swing' && P().showRef);
  st.classList.toggle('all', all);
  st.style.gridTemplateColumns = all ? `repeat(${ANGLES.length}, minmax(0, 1fr))` : '';
  $('#transport').hidden = !m.url;
}

function renderAngleBar() {
  const all = showAll();
  let html = ANGLES.map(({ key, label }) => {
    const p = S.pairs[key];
    const extra = p.main.url ? (p.showRef && p.ref.url ? ' <small>+ reference</small>' : '') : ' <small>empty</small>';
    return `<button class="chip ${S.angle === key ? 'active' : ''}" data-angle="${key}">${p.main.url ? '● ' : ''}${label}${extra}</button>`;
  }).join('');
  if (S.tab === 'swing') {
    html += `<span class="sep"></span><button class="chip ${all ? '' : 'active'}" data-view="one">One angle</button><button class="chip ${all ? 'active' : ''}" data-view="all" title="Every angle in step, each with its reference underneath">All angles</button>`;
  }
  $('#angle-bar').innerHTML = html;
}

function render() {
  $$('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === S.tab)));
  $$('.tab-body').forEach((b) => { b.hidden = b.dataset.body !== S.tab; });
  layoutStages();
  renderAngleBar();
  if (S.tab === 'swing') { for (const c of visibleClips()) if (c.swings?.length && !c.busy) ensureRacket(c); renderSwing(); }
  if (S.tab === 'movement') renderMovement();
  if (S.tab === 'rallies') renderRallies();
  for (const p of allPairs()) renderRefPick(p.ref);
  renderSessions();
  invalidate();
}

function personChips(c, selected) {
  return `<div class="chips">${c.tracks.map((tr) => `<button class="chip ${tr.id === selected ? 'active' : ''}" data-track="${tr.id}" data-clip="${c.id}"><span class="dot" style="background:${color(tr.id)}"></span>${name(tr.id)} <small>· in ${pct(tr.coverage)} of frames</small></button>`).join('')}</div>`;
}

function swingChips(c) {
  return `<div class="chips">${c.swings.map((s, k) => `<button class="chip ${k === c.swingIdx ? 'active' : ''}" data-swing="${k}" data-clip="${c.id}">Swing ${k + 1} · ${fmtT(c.times[s.contact])}</button>`).join('')}</div>`;
}

const TIPS = `<h3>Filming tips</h3><ul class="note">
<li>Side-on (from the side wall / glass) or straight from the front — whole body in frame, feet included.</li>
<li>Phone in landscape, held still or on a tripod. 60 fps or slow-motion if your phone has it.</li>
<li>Good light; avoid filming into windows.</li></ul>`;

/**
 * The three key moments: where they are, who chose them, and buttons to choose them yourself.
 * Used for the player's video (in the panel) and for the reference (under its video).
 */
function phasePicker(c, sw, { ref = false } = {}) {
  const picked = sw.picked || {};
  const i = c.times?.length ? nearestIndex(c.times, c.video.currentTime) : -1;
  const d = `data-clip="${c.id}"`;
  const rows = PHASE_KEYS.map((k) => `<tr class="${i === sw[k] ? 'here' : ''}">
      <td><button class="linkish" ${d} data-jump="${k}" title="Show this moment">${PHASE_NAMES[k]}</button></td>
      <td class="mono">${fmtT(c.times[sw[k]])}</td>
      <td><span class="who ${picked[k] ? 'you' : 'auto'}">${picked[k] ? 'set by you' : 'auto'}</span></td>
      <td><button ${d} data-set-phase="${k}" title="Make the frame on screen the ${PHASE_NAMES[k].toLowerCase()}">Set to this frame</button></td></tr>`).join('');
  const anyPicked = PHASE_KEYS.some((k) => picked[k]);
  const how = ref
    ? 'Step the reference to the frame you want with its own ⏮ ⏭ (or Shift + ← →), then press <b>Set to this frame</b>. Keys: <b>Shift + P</b> · <b>Shift + C</b> · <b>Shift + F</b>.'
    : 'To choose one yourself, step the video to the frame you want (⏮ ⏭ or ← →), then press <b>Set to this frame</b>. Keys: <b>P</b> preparation · <b>C</b> contact · <b>F</b> follow-through.';
  return `<h3>${ref ? 'Reference: ' : ''}Preparation · Contact · Follow-through</h3>
    <p class="note">${ref ? '' : 'Found automatically. '}${how}</p>
    <table class="phases" ${d}>${rows}</table>${phaseMsgHtml(c)}
    <div class="row">
      ${ref ? '' : `<button id="loop" class="${S.loopSwing ? 'active' : ''}">⟲ Loop this swing</button>`}
      ${anyPicked && sw.auto ? `<button ${d} data-phase-act="reset" title="Go back to the moments the app found">↺ Back to automatic</button>` : ''}
      <button ${d} data-phase-act="add" title="For a swing the app missed: move the video to its contact, then press this">＋ New swing here</button>
      <button ${d} data-phase-act="del" title="Remove this swing (e.g. not a real shot)">✕ Delete swing</button>
    </div>`;
}

function phaseMsgHtml(c) {
  const msg = c.phaseMsg;
  return msg ? `<p class="phase-msg ${msg.error ? 'err' : ''}">${esc(msg.text)}</p>` : '';
}

/** The animated model swing. `synced`: it follows the video through the selected swing. */
function idealSection(synced) {
  const shot = S.idealShot;
  return `<h3>Ideal swing</h3>
    <div class="row chips">${Object.entries(IDEAL).map(([k, v]) => `<button class="chip ${k === shot ? 'active' : ''}" data-shot="${k}">${v.name}</button>`).join('')}
      <button class="chip" id="ideal-flip" title="Face the other way, to match your video">⇄ Flip</button></div>
    <canvas id="ideal" class="ideal"></canvas>
    <p class="note" id="ideal-cue"></p>
    <p class="note">${synced ? 'Moves in step with the video through this swing: preparation, contact and follow-through line up with the moments above. Outside the swing it plays on its own.' : 'A model drive, side-on, front wall on the right. Once a swing is found it moves in step with your video.'} Model positions, not a measurement.</p>`;
}

/** Draws the model swing every frame (it keeps moving even while the video is paused outside the swing). */
function drawIdealPanel(now) {
  const cv = $('#ideal');
  if (!cv || S.tab !== 'swing' || !cv.clientWidth) return;
  const m = S.clips.main, sw = m.swings?.[m.swingIdx];
  let u = null;
  if (sw && m.times) u = syncedU(m.video.currentTime, { prep: m.times[sw.prep], contact: m.times[sw.contact], follow: m.times[sw.follow] });
  const synced = u != null;
  if (!synced) u = loopU(now / 1000);
  const pose = poseAt(S.idealShot, u);
  drawIdeal(cv, pose, { flip: S.idealFlip, lefty: S.hand === 'left', synced, u });
  const cue = $('#ideal-cue');
  const text = `${PHASE_NAMES[pose.phase] || 'Ready'} — ${IDEAL[S.idealShot].cues[pose.phase]}`;
  if (cue && cue.textContent !== text) cue.textContent = text;
}

function renderSwing() {
  const m = S.clips.main, body = $('[data-body=swing]');
  const cmp = (m.file ? compareSection() : '') + angleSection();
  if (!m.tracks) {
    body.innerHTML = `<h2>Swing analysis</h2><p class="empty">${m.file ? (m.busy ? 'Tracking the body in every frame…' : 'Press Analyse.') : 'Load a video of a player hitting — a lesson, a feed or a solo drill. Swing Lab finds each swing, its key moments, and checks the basics.'}</p>${idealSection(false)}${cmp}${TIPS}`;
    return;
  }
  if (!m.tracks.length) {
    body.innerHTML = `<h2>Swing analysis</h2><p class="empty">No one was found in this video. The whole body needs to be visible and reasonably large in the frame.</p>${cmp}${TIPS}`;
    return;
  }
  const sw = m.swings[m.swingIdx];
  const r = S.clips.ref, rsw = P().showRef && r.swings?.[r.swingIdx];
  let html = '<h2>Swing analysis</h2>';
  if (m.tracks.length > 1) html += `<h3>Player</h3>${personChips(m, m.sel)}<p class="note">Or click a person on the video.</p>`;
  html += `<h3>Swings found: ${m.swings.length}</h3>`;
  if (!sw) {
    html += '<p class="empty">No clear swing found for this player. The hitting arm must be visible; try Detail 60 and the Accurate model, or pick the other player.</p>';
    html += `<div class="row"><button data-clip="${m.id}" data-phase-act="add" title="Move the video to the moment the racket hits the ball, then press this">＋ Add a swing — contact at this frame</button></div>${phaseMsgHtml(m)}`;
    html += idealSection(false);
  } else {
    html += swingChips(m);
    html += phasePicker(m, sw);
    const checks = runChecks(m.feats, sw);
    html += `<h3>Checks</h3><ul class="checks">${checks.map((ck) => `<li><span class="badge ${ck.grade}">${{ good: '✓', ok: '~', work: '!', na: '?' }[ck.grade]}</span>
      <div class="t">${ck.title}<span>${ck.v != null && Number.isFinite(ck.v) ? ck.fmt(ck.v) : 'not visible'}</span></div>
      <div class="tip">${ck.grade === 'na' ? 'Couldn’t see enough of the body at that moment.' : ck.tip[ck.grade]}</div></li>`).join('')}</ul>
      <p class="note">Starter guidelines from body angles in 2D video — a prompt for the coach, not a verdict.</p>`;
    const at = (c, s, k) => { const f = c.feats[s[k]]; return f; };
    html += racketSection(m, sw, rsw ? r : null, rsw);
    html += `<h3>Numbers at each moment</h3><table class="metrics"><thead><tr><th></th><th>Prep</th><th>Contact</th><th>Follow</th>${rsw ? '<th>Ref contact</th>' : ''}</tr></thead><tbody>
      ${METRICS.map((mt) => {
        const cell = (f) => (f && Number.isFinite(f[mt.key]) ? mt.fmt(f[mt.key]) : '–');
        return `<tr><td>${mt.label}</td><td>${cell(at(m, sw, 'prep'))}</td><td>${cell(at(m, sw, 'contact'))}</td><td>${cell(at(m, sw, 'follow'))}</td>${rsw ? `<td class="ref">${cell(at(r, rsw, 'contact'))}</td>` : ''}</tr>`;
      }).join('')}</tbody></table>`;
    html += idealSection(true);
    html += `<h3>Through the swing</h3><canvas id="swing-chart" class="chart"></canvas>
      <div class="legend"><span><i style="background:#38bdf8"></i>Wrist speed (left axis)</span><span><i style="background:#a3e635"></i>Front knee °</span><span><i style="background:#f472b6"></i>Elbow °</span></div>`;
  }
  html += compareSection() + angleSection();
  if (sw) html += `<div class="row"><button id="report" class="primary">Save report image</button></div><p class="note">A PNG of the three key moments, checks and numbers — easy to send to a student or parent.</p>`;
  body.innerHTML = html;
}

const ALIGN = [
  ['contact', 'At contact'],
  ['tempo', 'Whole swing (match speed)'],
  ['manual', 'By hand'],
];

function compareSection() {
  const p = P();
  let html = `<h3>Compare with a reference · ${p.label.toLowerCase()}</h3>`;
  if (!p.showRef) {
    return html + `<button id="add-ref">＋ Add a reference video</button>
      <p class="note">A coach or pro hitting the same shot from the same angle, or an earlier video of this player. It plays next to this one, in step.</p>`;
  }
  const r = S.clips.ref;
  if (!r.url) return html + '<p class="note">Load the reference video next to the main one.</p>';
  html += `<label class="row"><input type="checkbox" id="sync" ${p.sync ? 'checked' : ''}/> Play the reference in step with this video</label>`;
  if (!p.sync) return html + '<p class="note">Not linked: the reference has its own play button and slider.</p>';
  html += `<p class="note">Line them up at:</p><div class="chips" style="margin-top:4px">${ALIGN.map(([k, l]) => `<button class="chip ${p.align === k ? 'active' : ''}" data-align="${k}">${l}</button>`).join('')}</div>`;
  return html + `<p class="note">${alignNote()}</p>`;
}

function alignNote() {
  const p = P(), m = p.main, r = p.ref;
  if (p.align === 'manual') {
    return p.anchor
      ? `Linked by hand: ${fmtT(p.anchor.m)} here = ${fmtT(p.anchor.r)} in the reference. To change it, pause, step the reference with its own ⏮ ⏭ (or Shift+← →) or slider until both show the same moment.`
      : 'Pause both on the same moment (e.g. racket fully back), then click By hand.';
  }
  if (!refAnchors().length) {
    if (m.busy || r.busy) return 'Waiting for both videos to be analysed…';
    return 'Needs a swing found in both videos. Otherwise: step the reference with its own ⏮ ⏭ or slider until both show the same moment — that links them there.';
  }
  if (p.align === 'contact') return 'Both reach contact at the same moment. Step the reference with its own ⏮ ⏭ to fine-tune.';
  const ms = m.swings[m.swingIdx], rs = r.swings[r.swingIdx];
  const md = m.times[ms.follow] - m.times[ms.prep], rd = r.times[rs.follow] - r.times[rs.prep];
  const how = rd < md * 0.95 ? 'slowed down to match' : rd > md * 1.05 ? 'sped up to match' : 'about the same speed';
  return `Preparation, contact and follow-through all happen together. Swing time: this one ${md.toFixed(2)} s, reference ${rd.toFixed(2)} s — the reference is ${how}.`;
}

function angleSection() {
  const p = P(), loaded = allPairs().filter((q) => q.main.url);
  let html = '<h3>Camera angles</h3>';
  if (loaded.length < 2) {
    return html + `<p class="note">Filmed the player from other sides too? Pick <b>Left side</b>, <b>Right side</b> or <b>Behind</b> above the video and load each one — each can have its own reference from the same angle. Then <b>All angles</b> plays them all together, in step.</p>`;
  }
  const base = S.pairs[S.base];
  if (!p.main.url) return html + `<p class="note">Load the ${p.label.toLowerCase()} video above.</p>`;
  if (p === base) {
    return html + `<p class="note">${p.label} is the main angle: the other angles line up to it.${showAll() ? ' The play bar controls it; the others follow.' : ' Press <b>All angles</b> above the video to watch every angle in step.'}</p>`;
  }
  html += `<p class="note">Line up ${p.label.toLowerCase()} with ${base.label.toLowerCase()}:</p><div class="chips" style="margin-top:4px">${ALIGN.map(([k, l]) => `<button class="chip ${p.link.align === k ? 'active' : ''}" data-link="${k}">${l}</button>`).join('')}</div>`;
  return html + `<p class="note">${linkNote(p, base)}</p>`;
}

function linkNote(p, base) {
  const tip = showAll() ? 'use this angle’s own ⏮ ⏭ or slider under its video' : 'open <b>All angles</b> and use this angle’s own ⏮ ⏭ or slider';
  if (p.link.align === 'manual') {
    return p.link.anchor
      ? `Linked by hand: ${fmtT(p.link.anchor.b)} in ${base.label.toLowerCase()} = ${fmtT(p.link.anchor.a)} here. To change it, ${tip} until both show the same moment.`
      : `To line up by hand, ${tip} until both show the same moment.`;
  }
  if (!angleAnchors(p).length) {
    if (p.main.busy || base.main.busy) return 'Waiting for both videos to be analysed…';
    return `Needs a swing found in both videos. Otherwise ${tip} until both show the same moment — that links them there.`;
  }
  if (p.link.align === 'contact') return `Both reach contact at the same moment — exact when the cameras filmed the same swing. To fine-tune, ${tip}.`;
  return 'Preparation, contact and follow-through all happen together — for angles filmed at different times, with a slightly different swing speed.';
}

function swingNumbers(c, sw) {
  const rk = currentRacket(c), path = swingPath(c.times, c.feats, sw, { heightCm: c.heightCm });
  const pending = c.racketCache[swingKey(c)]?.pending;
  const f = (v, fn) => (v != null && Number.isFinite(v) ? fn(v) : '–');
  const dir = path?.direction;
  return [
    { label: 'Racket angle at contact', short: 'Racket at contact', value: rk ? fmtAngle(rk.angle) : pending ? 'finding…' : '–', sub: rk ? describeAngle(rk.angle) : '' },
    { label: 'Horizontal travel', short: 'Horizontal travel', value: f(path?.horizontal, (v) => `${v.toFixed(0)} cm`), sub: 'racket hand vs body, prep → follow-through' },
    { label: 'Vertical travel', short: 'Vertical travel', value: f(path?.vertical, (v) => `${v.toFixed(0)} cm`), sub: 'racket hand vs body, highest → lowest' },
    { label: 'Hand drop to contact', short: 'Hand drop', value: f(path?.drop, (v) => `${Math.abs(v).toFixed(0)} cm ${v >= 0 ? 'down' : 'up'}`), sub: 'from preparation' },
    { label: 'Swing direction at contact', short: 'Swing direction', value: f(dir, (v) => `${Math.abs(v).toFixed(0)}° ${v >= 0 ? 'down' : 'up'}`),
      sub: Number.isFinite(dir) ? (dir > 8 ? 'high-to-low (cut / slice)' : dir < -8 ? 'low-to-high (lift)' : 'level') : '' },
    { label: 'Body travel during swing', short: 'Body travel', value: f(path?.bodyTravel, (v) => `${v.toFixed(0)} cm`), sub: 'hips, prep → follow-through' },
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
    <div class="row"><label><input id="on-video" type="checkbox" ${S.onVideo ? 'checked' : ''}/> Show these numbers on the video</label></div>
    <div class="row"><label>Player height <input id="height" type="number" min="90" max="230" step="1" value="${m.heightCm}" style="width:70px"/> cm</label><span class="note" style="margin:0">sets the cm scale</span></div>`;
}

function renderRefPick(r) {
  const box = $('.ref-pick', r.el);
  if (!r.tracks) { box.innerHTML = ''; return; }
  let html = '';
  if (r.tracks.length > 1) html += personChips(r, r.sel);
  const rsw = r.swings[r.swingIdx];
  html += rsw ? `<div style="margin-top:6px">${swingChips(r)}</div>${phasePicker(r, rsw, { ref: true })}`
    : `<p class="note">No clear swing found in the reference.</p><div class="row"><button data-clip="${r.id}" data-phase-act="add" title="Move the reference to the moment the racket hits the ball, then press this">＋ Add a swing — contact at this frame</button></div>${phaseMsgHtml(r)}`;
  html += `<div class="row"><label>Player height <input data-height="${r.id}" type="number" min="90" max="230" value="${r.heightCm}" style="width:70px"/> cm</label></div>`;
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

// ───────────────────────────── saved sessions ─────────────────────────────

const LABELS = Object.fromEntries(ANGLES.map((a) => [a.key, a.label]));
const hasVideos = () => allClips().some((c) => c.file);
let sessionMsg = '', nameDraft = null;

async function renderSessions() {
  const box = $('#sessions');
  box.hidden = !S.showSessions;
  $('#sessions-btn').classList.toggle('active', S.showSessions);
  if (!S.showSessions) return;
  const [list, note] = await Promise.all([listSessions().catch(() => []), storageNote()]);
  const fmtDate = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let html = `<div class="head"><b>Saved sessions</b><span class="note" style="margin:0">Videos, analyses and comparisons, kept in this browser on this device — nothing is uploaded.</span><button class="x" id="sessions-close" title="Close">✕</button></div>`;
  if (hasVideos()) {
    const name = nameDraft ?? S.session?.name ?? defaultName(sessionSnapshot(S), LABELS);
    html += `<div class="row"><input type="text" id="session-name" value="${esc(name)}" aria-label="Session name" />
      <button class="primary" id="session-save">${S.session ? 'Save changes' : 'Save'}</button>
      ${S.session ? '<button id="session-save-new">Save as new</button>' : ''}
      <button id="session-new" title="Close all videos and start again">New session</button></div>`;
  }
  html += list.length
    ? `<ul class="session-list">${list.map((m) => `<li class="${m.id === S.session?.id ? 'current' : ''}"><div class="what"><b>${esc(m.name)}</b><small>${esc(m.summary || '')} · ${fmtDate(m.updated)}</small></div>
        <button data-open="${m.id}">Open</button><button data-del="${m.id}" title="Delete this saved session">Delete</button></li>`).join('')}</ul>`
    : '<p class="note">Nothing saved yet. Load your videos, line them up, then press Save.</p>';
  html += `<p class="note">${note}<span id="session-msg"> ${sessionMsg}</span></p>`;
  box.innerHTML = html;
}

async function saveCurrent(asNew) {
  if (allClips().some((c) => c.busy)) { sessionMsg = 'Wait for the analysis to finish, then save.'; renderSessions(); return; }
  const snapshot = sessionSnapshot(S);
  const files = new Map(allClips().filter((c) => c.file).map((c) => [fileKey(c.file), c.file]));
  const name = ($('#session-name')?.value || '').trim() || defaultName(snapshot, LABELS);
  sessionMsg = 'Saving…'; renderSessions();
  try {
    const meta = await saveSession({ id: asNew ? null : S.session?.id, name, summary: describe(snapshot, LABELS), snapshot, files });
    S.session = { id: meta.id, name: meta.name };
    nameDraft = null;
    sessionMsg = '✓ Saved.';
  } catch (e) {
    console.error(e);
    sessionMsg = `Couldn't save: ${e.message}`;
  }
  renderSessions();
}

async function openSaved(id) {
  if (hasVideos() && !confirm('Open this saved session? The videos on screen now will be closed (save them first if you want to keep them).')) return;
  const { meta, snapshot, files } = await openSession(id);
  clearAll();
  const jobs = [];
  for (const [k, sp] of Object.entries(snapshot.pairs)) {
    const p = S.pairs[k];
    if (!p) continue;
    for (const role of ['main', 'ref']) {
      const s = sp[role], f = s && files.get(s.fileKey);
      if (f) jobs.push(loadFile(p[role], f, s));
    }
  }
  await Promise.all(jobs);
  for (const [k, sp] of Object.entries(snapshot.pairs)) {
    const p = S.pairs[k];
    if (p) Object.assign(p, { showRef: sp.showRef && !!p.ref.file, sync: sp.sync, align: sp.align, anchor: sp.anchor, link: sp.link });
  }
  if (snapshot.base && S.pairs[snapshot.base]?.main.url) S.base = snapshot.base;
  S.angle = S.pairs[snapshot.angle] ? snapshot.angle : 'left';
  S.view = snapshot.view || 'one';
  S.tab = 'swing';
  S.session = { id: meta.id, name: meta.name };
  S.showSessions = false;
  nameDraft = null; sessionMsg = '';
  render();
  const sw = master().swings?.[master().swingIdx];
  if (sw) jumpToSwing(master());
}

function clearAll() {
  pauseAll();
  for (const c of allClips()) resetClip(c);
  for (const p of allPairs()) Object.assign(p, { showRef: false, sync: true, align: 'contact', anchor: null, link: { align: 'contact', anchor: null } });
  S.base = null; S.view = 'one'; S.angle = 'left'; S.session = null;
}

// ───────────────────────────── events ─────────────────────────────

function wire() {
  for (const a of ANGLES) setupPair(a);
  $('#hand').value = S.hand;
  $('#hand').onchange = (e) => {
    S.hand = e.target.value;
    localStorage.setItem('swinglab.hand', S.hand);
    for (const c of allClips()) { c.racketCache = {}; c.racketEdit = {}; if (c.tracks) computeSwing(c); }
    render();
  };
  $$('.tabs button').forEach((b) => { b.onclick = () => { S.tab = b.dataset.tab; S.cal = null; pauseAll(); render(); }; });

  // The play bar drives the master video; the others follow it
  const m = () => master();
  const step = () => 1 / (m().videoFps || m().fps || 30);
  $('#play').onclick = () => { const v = m().video; if (v.paused) v.play(); else v.pause(); };
  $('#back').onclick = () => { const v = m().video; v.pause(); v.currentTime = Math.max(0, v.currentTime - step()); };
  $('#fwd').onclick = () => { const v = m().video; v.pause(); v.currentTime = Math.min(v.duration, v.currentTime + step()); };
  $('#speed').onchange = (e) => { for (const c of allClips()) c.video.playbackRate = Number(e.target.value); };
  $('#scrub').oninput = (e) => { m().video.currentTime = Number(e.target.value); };
  document.addEventListener('keydown', (e) => {
    if (!m().url || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
    const r = S.clips.ref;
    if (e.shiftKey && P().showRef && r.url && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); $(e.key === 'ArrowLeft' ? '.ctl-back' : '.ctl-fwd', r.el).click(); return;
    }
    if (e.key === ' ') { e.preventDefault(); $('#play').click(); }
    const ph = { p: 'prep', c: 'contact', f: 'follow' }[e.key.toLowerCase()];
    if (ph && S.tab === 'swing' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const c = e.shiftKey ? (P().showRef && r.url ? r : null) : S.clips.main;
      if (c?.swings?.[c.swingIdx]) { e.preventDefault(); pickPhase(c, ph); }
    }
    if (e.key === 'ArrowLeft') { e.preventDefault(); $('#back').click(); }
    if (e.key === 'ArrowRight') { e.preventDefault(); $('#fwd').click(); }
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, tr[data-rally], canvas.chart, canvas.timeline');
    if (!t) return;
    const c = clipById(t.dataset.clip) || S.clips.main;
    if (t.dataset.open) { openSaved(t.dataset.open); return; }
    if (t.dataset.del) {
      const name = t.closest('li')?.querySelector('b')?.textContent;
      if (confirm(`Delete "${name}"? Its videos and analysis are removed from this device (the original video files on your phone or computer are not touched).`)) {
        deleteSession(t.dataset.del).then(() => { if (S.session?.id === t.dataset.del) S.session = null; sessionMsg = 'Deleted.'; renderSessions(); });
      }
      return;
    }
    if (t.dataset.angle) { pauseAll(); S.angle = t.dataset.angle; S.cal = null; render(); return; }
    if (t.dataset.view) { pauseAll(); S.view = t.dataset.view; render(); return; }
    if (t.dataset.track != null) { c.sel = Number(t.dataset.track); computeSwing(c); jumpToSwing(c); render(); return; }
    if (t.dataset.swing != null) {
      const k = Number(t.dataset.swing);
      c.swingIdx = k;
      c.phaseMsg = null;
      // Same swing number on the other angles (right for cameras filming the same moment)
      if (c.key === 'main') for (const p of allPairs()) if (p.main !== c && p.main.swings?.length > k) p.main.swingIdx = k;
      jumpToSwing(c); render(); return;
    }
    if (t.dataset.jump) { const sw = c.swings[c.swingIdx]; showAt(c, c.times[sw[t.dataset.jump]]); return; }
    if (t.dataset.setPhase) { pickPhase(c, t.dataset.setPhase); return; }
    if (t.dataset.phaseAct) { phaseAction(c, t.dataset.phaseAct); return; }
    if (t.dataset.shot) { S.idealShot = t.dataset.shot; localStorage.setItem('swinglab.idealShot', S.idealShot); render(); return; }
    if (t.dataset.align) {
      const p = P();
      p.align = t.dataset.align;
      if (p.align === 'manual') { master().video.pause(); p.anchor = { m: p.main.video.currentTime, r: p.ref.video.currentTime }; }
      render(); return;
    }
    if (t.dataset.link) {
      const p = P(), b = S.pairs[S.base].main;
      p.link = { align: t.dataset.link, anchor: null };
      if (p.link.align === 'manual') { pauseAll(); p.link.anchor = { b: b.video.currentTime, a: p.main.video.currentTime }; }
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
    if (t.matches('canvas.chart') && t._chart) { showAt(c, Math.max(0, t._chart.tAt(e.offsetX))); return; }
    if (t.matches('canvas.timeline')) { c.video.currentTime = (e.offsetX / t.clientWidth) * c.video.duration; return; }
    switch (t.id) {
      case 'loop': S.loopSwing = !S.loopSwing; if (S.loopSwing) { jumpToSwing(c); master().video.play(); } render(); break;
      case 'ideal-flip': S.idealFlip = !S.idealFlip; localStorage.setItem('swinglab.idealFlip', S.idealFlip ? '1' : '0'); break;
      case 'add-ref': P().showRef = true; S.tab = 'swing'; render(); break;
      case 'report':
        t.disabled = true; S.hold = true; pauseAll();
        saveReport().finally(() => { t.disabled = false; S.hold = false; });
        break;
      case 'cal-start': S.cal = { pts: [] }; c.video.pause(); render(); break;
      case 'cal-last': setCalibration(c, savedCalibration(c)); render(); break;
      case 'cal-undo': S.cal.pts.pop(); render(); break;
      case 'cal-cancel': S.cal = null; render(); break;
      case 'csv': exportCsv(); break;
      case 'sessions-btn': S.showSessions = !S.showSessions; sessionMsg = ''; renderSessions(); break;
      case 'sessions-close': S.showSessions = false; renderSessions(); break;
      case 'session-save': saveCurrent(false); break;
      case 'session-save-new': saveCurrent(true); break;
      case 'session-new':
        if (confirm('Close all videos and start a new session? Anything not saved is lost.')) { clearAll(); nameDraft = null; sessionMsg = ''; render(); }
        break;
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'sync') { P().sync = e.target.checked; if (!P().sync) S.clips.ref.video.pause(); render(); }
    if (e.target.id === 'height' || e.target.dataset.height) {
      const c = e.target.id === 'height' ? S.clips.main : clipById(e.target.dataset.height), v = Number(e.target.value);
      if (c && v >= 90 && v <= 230) { c.heightCm = v; localStorage.setItem(`swinglab.height.${c.key}`, String(v)); render(); }
    }
    if (e.target.id === 'only-rallies') { S.onlyRallies = e.target.checked; }
    if (e.target.id === 'on-video') { S.onVideo = e.target.checked; localStorage.setItem('swinglab.onVideo', S.onVideo ? 'on' : 'off'); render(); }
  });
  let tune;
  document.addEventListener('input', (e) => {
    if (e.target.id === 'session-name') { nameDraft = e.target.value; return; }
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

function pauseAll() { for (const c of allClips()) if (!c.analyzing) c.video.pause(); }

/** Makes the frame on screen this swing's preparation / contact / follow-through. */
/** Back to automatic / add a swing at this frame / delete the swing, for clip c. */
function phaseAction(c, act) {
  if (!c.times) return;
  if (act === 'reset') {
    c.swings[c.swingIdx] = resetPhases(c.swings[c.swingIdx]);
    c.phaseMsg = { text: 'Back to the moments the app found.' };
  } else if (act === 'add') {
    c.video.pause();
    const res = addSwing(c.times, c.feats, c.swings || [], nearestIndex(c.times, c.video.currentTime));
    if (res.error) c.phaseMsg = { text: res.error, error: true };
    else { c.swings = res.swings; c.swingIdx = res.index; c.phaseMsg = { text: `Swing ${res.index + 1} added with its contact here. Set its preparation and follow-through if needed.` }; }
  } else if (act === 'del') {
    if (!confirm(`Delete swing ${c.swingIdx + 1}${c.key === 'ref' ? ' of the reference' : ''}?`)) return;
    c.swings.splice(c.swingIdx, 1);
    c.swingIdx = Math.min(c.swingIdx, c.swings.length - 1);
    c.phaseMsg = null;
  }
  render();
}

function pickPhase(c, key) {
  const sw = c.swings?.[c.swingIdx];
  if (!sw || !c.times) return;
  c.video.pause();
  const i = nearestIndex(c.times, c.video.currentTime);
  const prev = c.swings[c.swingIdx - 1], next = c.swings[c.swingIdx + 1];
  const res = setPhase(c.times, c.feats, sw, key, i, { prevContact: prev ? prev.contact : -1, nextContact: next ? next.contact : Infinity });
  if (res.error) c.phaseMsg = { text: res.error, error: true };
  else {
    c.swings[c.swingIdx] = res.swing;
    c.phaseMsg = { text: `${PHASE_NAMES[key]} set to ${fmtT(c.times[i])}.${key === 'contact' ? ' Moments you didn’t set were found again around it.' : ''}` };
  }
  render();
}

function jumpToSwing(c) {
  const sw = c.swings?.[c.swingIdx];
  if (!sw) return;
  showAt(c, Math.max(0, c.times[sw.prep] - 0.2));
}

wire();
render();
requestAnimationFrame(tick);
window.__swinglab = S; // for tests / debugging
