// Ball labelling page: step through a video frame by frame and click the ball.
import { seek, detectFps } from './video.js';
import { VIS, EVENTS, predict, toCsv, fromCsv, toJson, fromJson, stats, nextUnlabelled } from './lib/labels.js';

const $ = (s) => document.querySelector(s);
const video = $('#video'), canvas = $('#canvas'), loupe = $('#loupe');

const st = {
  file: null, url: null, W: 0, H: 0,
  fps: 30, frames: 0,
  frame: 0, // frame the user is on
  shown: -1, // frame actually on screen (clicks only count when they match)
  labels: new Map(), // frame → {v, x, y}
  events: new Map(), // frame → Set('hit' | 'wall' | 'floor')
  vis: 1, // visibility the next click uses
  auto: true,
  zoom: 1, ox: 0, oy: 0, // view: image top-left in canvas css px; scale = fitScale * zoom
  mouse: null, // {x, y} in image px
  undo: [],
};

// ───────────── storage ─────────────

const storeKey = () => `swinglab.balls:${st.file.name}:${st.file.size}`;
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(storeKey(), JSON.stringify({
        fps: st.fps,
        labels: [...st.labels].map(([f, l]) => [f, l.v, l.x ?? 0, l.y ?? 0]),
        events: [...st.events].map(([f, s]) => [f, [...s]]),
      }));
      $('#saved').textContent = `Saved in this browser · ${new Date().toLocaleTimeString()}. Export a CSV now and then as a backup.`;
    } catch (e) {
      $('#saved').textContent = `Couldn't save in the browser (${e.name}) — export a CSV to keep your work.`;
    }
  }, 300);
}

function restore() {
  try {
    const d = JSON.parse(localStorage.getItem(storeKey()));
    if (!d) return false;
    st.labels = new Map(d.labels.map(([f, v, x, y]) => [f, v === 0 ? { v: 0 } : { v, x, y }]));
    st.events = new Map(d.events.map(([f, s]) => [f, new Set(s)]));
    if (d.fps) st.fps = d.fps;
    return true;
  } catch { return false; }
}

// ───────────── loading ─────────────

async function load(file) {
  if (st.url) URL.revokeObjectURL(st.url);
  Object.assign(st, { file, url: URL.createObjectURL(file), frame: 0, shown: -1, labels: new Map(), events: new Map(), undo: [] });
  const ok = await new Promise((res) => {
    video.onloadeddata = () => res(video.videoWidth > 0);
    video.onerror = () => res(false);
    video.src = st.url;
  });
  if (!ok) { alertBox("This browser can't decode this video. Export it as H.264 MP4 and try again."); return; }
  st.W = video.videoWidth; st.H = video.videoHeight;
  $('#drop').hidden = true;
  for (const id of ['#view', '#bar', '#timeline', '#side']) $(id).hidden = false;
  $('#name').textContent = file.name;
  const restored = restore();
  if (!restored) {
    $('#fps-note').textContent = 'measuring…';
    const fps = await detectFps(video);
    st.fps = fps || 30;
    $('#fps-note').textContent = fps ? 'detected — check it matches the camera' : 'couldn’t detect — please enter it';
  } else {
    $('#fps-note').textContent = `restored ${st.labels.size} labels from last time`;
  }
  setFps(st.fps);
  fitView();
  await goTo(st.labels.size ? Math.max(...st.labels.keys()) : 0);
}

function setFps(fps) {
  st.fps = fps;
  st.frames = Math.max(1, Math.floor(video.duration * fps + 1e-6));
  $('#fps').value = String(fps);
  $('#scrub').max = String(st.frames - 1);
}

function alertBox(text) {
  $('#drop').hidden = false;
  $('#drop').querySelector('.hint').textContent = text;
}

// ───────────── navigation ─────────────

let seeking = false, want = null;
async function goTo(f) {
  st.frame = Math.max(0, Math.min(st.frames - 1, f));
  want = st.frame;
  panel();
  if (seeking) return;
  seeking = true;
  while (want != null) {
    const g = want;
    want = null;
    await seek(video, (g + 0.5) / st.fps); // middle of the frame, so rounding never lands on a neighbour
    st.shown = g;
  }
  seeking = false;
  draw();
}

const scale = () => Math.min(canvas.clientWidth / st.W, canvas.clientHeight / st.H) * st.zoom;
function fitView() {
  st.zoom = 1;
  const s = scale();
  st.ox = (canvas.clientWidth - st.W * s) / 2;
  st.oy = (canvas.clientHeight - st.H * s) / 2;
  draw();
}
const toImage = (mx, my) => ({ x: (mx - st.ox) / scale(), y: (my - st.oy) / scale() });
const toScreen = (x, y) => ({ x: st.ox + x * scale(), y: st.oy + y * scale() });

// ───────────── labelling ─────────────

function remember() {
  st.undo.push({ f: st.frame, label: st.labels.get(st.frame), ev: st.events.get(st.frame) && new Set(st.events.get(st.frame)) });
  if (st.undo.length > 500) st.undo.shift();
}

function setLabel(label, advance = st.auto) {
  if (st.shown !== st.frame) return; // the picture hasn't caught up yet — ignore
  remember();
  if (label) st.labels.set(st.frame, label); else st.labels.delete(st.frame);
  save();
  if (advance && st.frame < st.frames - 1) goTo(st.frame + 1); else { panel(); draw(); }
}

function toggleEvent(kind) {
  remember();
  const s = st.events.get(st.frame) ?? new Set();
  if (s.has(kind)) s.delete(kind); else s.add(kind);
  if (s.size) st.events.set(st.frame, s); else st.events.delete(st.frame);
  save(); panel(); draw();
}

function setVis(v) {
  st.vis = v;
  const l = st.labels.get(st.frame);
  if (l && l.v > 0) setLabel({ ...l, v }, false); else panel();
}

function undo() {
  const u = st.undo.pop();
  if (!u) return;
  if (u.label) st.labels.set(u.f, u.label); else st.labels.delete(u.f);
  if (u.ev?.size) st.events.set(u.f, u.ev); else st.events.delete(u.f);
  save();
  goTo(u.f);
}

// ───────────── drawing ─────────────

function draw() {
  if (!st.W) return;
  const dpr = devicePixelRatio || 1, cw = canvas.clientWidth, ch = canvas.clientHeight;
  if (canvas.width !== Math.round(cw * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
  const s = scale();
  ctx.imageSmoothingEnabled = st.zoom < 3;
  ctx.drawImage(video, st.ox, st.oy, st.W * s, st.H * s);

  // trail of the previous frames
  ctx.lineWidth = 1.5;
  let prev = null;
  for (let k = 8; k >= 1; k--) {
    const l = st.labels.get(st.frame - k);
    if (!l || l.v === 0) { prev = null; continue; }
    const p = toScreen(l.x, l.y), a = 1 - k / 9;
    ctx.strokeStyle = `rgba(250,204,21,${a})`;
    if (prev) { ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(p.x, p.y); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, 7); ctx.stroke();
    prev = p;
  }
  const cur = st.labels.get(st.frame);
  if (!cur) {
    const g = predict(st.labels, st.frame);
    if (g) {
      const p = toScreen(g.x, g.y);
      ctx.setLineDash([4, 4]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, 11, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    }
  } else if (cur.v > 0) {
    const p = toScreen(cur.x, cur.y);
    ctx.strokeStyle = VIS[cur.v].color; ctx.lineWidth = 2.5;
    if (cur.v === 3) ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(p.x - 16, p.y); ctx.lineTo(p.x - 12, p.y); ctx.moveTo(p.x + 12, p.y); ctx.lineTo(p.x + 16, p.y);
    ctx.moveTo(p.x, p.y - 16); ctx.lineTo(p.x, p.y - 12); ctx.moveTo(p.x, p.y + 12); ctx.lineTo(p.x, p.y + 16); ctx.stroke();
  }
  // banner: frame state
  const tag = cur ? (cur.v === 0 ? 'NO BALL' : VIS[cur.v].name.toUpperCase()) : 'NOT LABELLED';
  ctx.font = '700 14px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(15,23,42,.8)'; ctx.fillRect(10, 10, ctx.measureText(tag).width + 18, 26);
  ctx.fillStyle = cur ? VIS[cur.v].color : '#94a3b8'; ctx.fillText(tag, 19, 28);
  const ev = st.events.get(st.frame);
  if (ev?.size) {
    const t = [...ev].map((k) => EVENTS[k].name).join(' · ');
    ctx.fillStyle = 'rgba(15,23,42,.8)'; ctx.fillRect(10, 40, ctx.measureText(t).width + 18, 26);
    ctx.fillStyle = '#facc15'; ctx.fillText(t, 19, 58);
  }
  drawLoupe();
  drawTimeline();
}

function drawLoupe() {
  const ctx = loupe.getContext('2d'), Z = 6, size = loupe.width / Z;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, loupe.width, loupe.height);
  const c = st.mouse ?? (st.labels.get(st.frame)?.v ? st.labels.get(st.frame) : predict(st.labels, st.frame)) ?? { x: st.W / 2, y: st.H / 2 };
  ctx.drawImage(video, c.x - size / 2, c.y - size / 2, size, size, 0, 0, loupe.width, loupe.height);
  const cur = st.labels.get(st.frame);
  if (cur?.v > 0) {
    ctx.strokeStyle = VIS[cur.v].color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc((cur.x - c.x) * Z + loupe.width / 2, (cur.y - c.y) * Z + loupe.height / 2, 12, 0, 7); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(loupe.width / 2, 0); ctx.lineTo(loupe.width / 2, loupe.height);
  ctx.moveTo(0, loupe.height / 2); ctx.lineTo(loupe.width, loupe.height / 2); ctx.stroke();
}

function drawTimeline() {
  const tl = $('#timeline'), dpr = devicePixelRatio || 1, w = tl.clientWidth, h = tl.clientHeight;
  if (tl.width !== Math.round(w * dpr)) { tl.width = Math.round(w * dpr); tl.height = Math.round(h * dpr); }
  const ctx = tl.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#1e293b'; ctx.fillRect(0, 0, w, h);
  const per = w / st.frames;
  for (const [f, l] of st.labels) {
    ctx.fillStyle = l.v === 0 ? '#475569' : '#22c55e';
    ctx.fillRect(f * per, 3, Math.max(1, per), h - 6);
  }
  ctx.fillStyle = '#facc15';
  for (const f of st.events.keys()) ctx.fillRect(f * per, 0, Math.max(1, per), 3);
  ctx.fillStyle = '#f8fafc'; ctx.fillRect(st.frame * per - 1, 0, 2, h);
}

function panel() {
  if (!st.file) return;
  const f = st.frame, cur = st.labels.get(f);
  $('#scrub').value = String(f);
  $('#where').textContent = `Frame ${f.toLocaleString()} / ${(st.frames - 1).toLocaleString()} · ${(f / st.fps).toFixed(2)} s`;
  $('#current').innerHTML = cur
    ? `<b style="color:${VIS[cur.v].color}">${cur.v === 0 ? 'No ball' : `Ball — ${VIS[cur.v].name.toLowerCase()}`}</b>${cur.v ? ` at (${cur.x.toFixed(0)}, ${cur.y.toFixed(0)}) px` : ''}`
    : '<b>Not labelled yet</b> — click the ball, or press N if there isn’t one.';
  $('#vis').innerHTML = [1, 2, 3].map((v) => `<button class="chip ${st.vis === v ? 'active' : ''}" data-vis="${v}"><span class="dot" style="background:${VIS[v].color}"></span>${VIS[v].name} (${v})</button>`).join('');
  const ev = st.events.get(f) ?? new Set();
  $('#events').innerHTML = Object.entries(EVENTS).map(([k, e]) => `<button class="chip ${ev.has(k) ? 'active' : ''}" data-event="${k}">${e.name} (${e.key})</button>`).join('');
  $('#accept').disabled = !predict(st.labels, f);
  const s = stats(st.labels, st.events, st.frames);
  $('#stats').innerHTML = `
    <div class="tile"><b>${s.labelled.toLocaleString()}</b><span>frames labelled</span></div>
    <div class="tile"><b>${s.ball.toLocaleString()}</b><span>with ball</span></div>
    <div class="tile"><b>${s.events}</b><span>events</span></div>
    <div class="tile"><b>${(s.pct * 100).toFixed(1)}%</b><span>of the video</span></div>`;
  $('#undo').disabled = !st.undo.length;
  draw();
}

// ───────────── export / import ─────────────

const base = () => st.file.name.replace(/\.[^.]+$/, '');
function download(text, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importFile(file) {
  const text = await file.text();
  try {
    if (file.name.toLowerCase().endsWith('.json')) {
      const d = fromJson(text);
      for (const [f, l] of d.labels) st.labels.set(f, l);
      for (const [f, s] of d.events) st.events.set(f, s);
      if (d.fps && d.fps !== st.fps) setFps(d.fps);
    } else {
      for (const [f, l] of fromCsv(text)) st.labels.set(f, l);
    }
    st.undo = [];
    save(); panel();
    $('#saved').textContent = `Imported ${file.name}.`;
  } catch (e) {
    $('#saved').textContent = `Couldn't read ${file.name}: ${e.message}`;
  }
}

// ───────────── events ─────────────

for (const id of ['#file', '#file-touch']) $(id).onchange = (e) => { if (e.target.files[0]) load(e.target.files[0]); };
const drop = $('#drop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]); };
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

let pan = null;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (e.button === 2 || e.button === 1 || e.altKey) { pan = { x: e.clientX, y: e.clientY, ox: st.ox, oy: st.oy }; canvas.setPointerCapture(e.pointerId); return; }
  if (e.button !== 0 || !st.W) return;
  const p = toImage(e.offsetX, e.offsetY);
  if (p.x < 0 || p.y < 0 || p.x > st.W || p.y > st.H) return;
  setLabel({ v: st.vis, x: p.x, y: p.y });
});
canvas.addEventListener('pointermove', (e) => {
  if (pan) { st.ox = pan.ox + e.clientX - pan.x; st.oy = pan.oy + e.clientY - pan.y; draw(); return; }
  st.mouse = toImage(e.offsetX, e.offsetY);
  drawLoupe();
});
canvas.addEventListener('pointerup', () => { pan = null; });
canvas.addEventListener('pointerleave', () => { st.mouse = null; drawLoupe(); });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const before = toImage(e.offsetX, e.offsetY);
  st.zoom = Math.max(1, Math.min(16, st.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
  const s = scale();
  st.ox = e.offsetX - before.x * s; st.oy = e.offsetY - before.y * s;
  draw();
}, { passive: false });
window.addEventListener('resize', () => draw());

$('#prev').onclick = () => goTo(st.frame - 1);
$('#next').onclick = () => goTo(st.frame + 1);
$('#scrub').oninput = (e) => goTo(Number(e.target.value));
$('#fit').onclick = fitView;
$('#timeline').onclick = (e) => goTo(Math.floor((e.offsetX / e.target.clientWidth) * st.frames));
$('#fps').onchange = (e) => {
  const v = Number(e.target.value);
  if (v > 0) { setFps(v); $('#fps-note').textContent = 'set by hand'; save(); goTo(Math.min(st.frame, st.frames - 1)); }
};
$('#none').onclick = () => setLabel({ v: 0 });
$('#accept').onclick = () => { const g = predict(st.labels, st.frame); if (g) setLabel({ v: st.vis, ...g }); };
$('#clear').onclick = () => setLabel(null, false);
$('#auto').onchange = (e) => { st.auto = e.target.checked; };
$('#jump').onclick = () => { const g = nextUnlabelled(st.labels, st.frame, st.frames); if (g >= 0) goTo(g); };
$('#undo').onclick = undo;
$('#csv').onclick = () => download(toCsv(st.labels), `${base()}_ball.csv`, 'text/csv');
$('#json').onclick = () => download(toJson({ name: st.file.name, width: st.W, height: st.H, fps: st.fps, frames: st.frames, labels: st.labels, events: st.events }), `${base()}_ball.json`, 'application/json');
$('#import').onchange = (e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; };
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-vis],[data-event]');
  if (!b) return;
  if (b.dataset.vis) setVis(Number(b.dataset.vis));
  if (b.dataset.event) toggleEvent(b.dataset.event);
});

document.addEventListener('keydown', (e) => {
  if (!st.file || e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  const k = e.key.toLowerCase(), step = e.shiftKey ? 10 : 1;
  const handled = () => e.preventDefault();
  if (k === 'arrowright' || k === 'd') { handled(); goTo(st.frame + step); }
  else if (k === 'arrowleft' || k === 'a') { handled(); goTo(st.frame - step); }
  else if (k === 'n' || k === '0') { handled(); setLabel({ v: 0 }); }
  else if (k === 'enter') { handled(); $('#accept').click(); }
  else if (k === '1' || k === '2' || k === '3') { handled(); setVis(Number(k)); }
  else if (k === 'h') { handled(); toggleEvent('hit'); }
  else if (k === 'w') { handled(); toggleEvent('wall'); }
  else if (k === 'f') { handled(); toggleEvent('floor'); }
  else if (k === 'j') { handled(); $('#jump').click(); }
  else if (k === 'r') { handled(); fitView(); }
  else if (k === 'delete' || k === 'backspace') { handled(); setLabel(null, false); }
  else if (k === 'z' && (e.ctrlKey || e.metaKey)) { handled(); undo(); }
});

window.__labeller = st; // for tests
