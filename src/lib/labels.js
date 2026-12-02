// Ball labels for training a ball-tracking model (TrackNet format).
// Visibility: 0 = no ball in view, 1 = clear, 2 = blurred / hard to see, 3 = hidden (position guessed).
// Coordinates are pixels of the original video frame.

export const VIS = {
  0: { name: 'No ball', key: 'N', color: '#64748b' },
  1: { name: 'Clear', key: '1', color: '#22c55e' },
  2: { name: 'Blurred', key: '2', color: '#f59e0b' },
  3: { name: 'Hidden (guessed)', key: '3', color: '#c084fc' },
};

export const EVENTS = {
  hit: { name: 'Racket hit', key: 'H', color: '#facc15' },
  wall: { name: 'Wall hit', key: 'W', color: '#38bdf8' },
  floor: { name: 'Floor bounce', key: 'F', color: '#fb923c' },
};

/** Where the ball probably is in frame f, from the labels just before it (constant velocity). */
export function predict(labels, f) {
  const a = labels.get(f - 1);
  if (!a || a.v === 0) return null;
  const b = labels.get(f - 2);
  if (!b || b.v === 0) return { x: a.x, y: a.y };
  return { x: 2 * a.x - b.x, y: 2 * a.y - b.y };
}

/** TrackNet CSV: Frame,Visibility,X,Y — only labelled frames, in frame order. */
export function toCsv(labels) {
  const rows = [...labels.entries()].sort((a, b) => a[0] - b[0])
    .map(([f, l]) => (l.v === 0 ? `${f},0,0,0` : `${f},${l.v},${l.x.toFixed(1)},${l.y.toFixed(1)}`));
  return ['Frame,Visibility,X,Y', ...rows].join('\n') + '\n';
}

export function fromCsv(text) {
  const labels = new Map();
  const lines = text.trim().split(/\r?\n/);
  const head = lines[0].toLowerCase().split(',').map((s) => s.trim());
  const col = (n) => head.indexOf(n);
  const [cf, cv, cx, cy] = [col('frame'), col('visibility'), col('x'), col('y')];
  if (cf < 0 || cv < 0 || cx < 0 || cy < 0) throw new Error('Expected columns Frame,Visibility,X,Y');
  for (const line of lines.slice(1)) {
    const c = line.split(',');
    const f = Number(c[cf]), v = Number(c[cv]);
    if (!Number.isInteger(f) || ![0, 1, 2, 3].includes(v)) continue;
    labels.set(f, v === 0 ? { v: 0 } : { v, x: Number(c[cx]), y: Number(c[cy]) });
  }
  return labels;
}

export function toJson({ name, width, height, fps, frames, labels, events }) {
  const all = new Set([...labels.keys(), ...events.keys()]);
  return JSON.stringify({
    format: 'swing-lab-ball-labels/1',
    video: { name, width, height, fps, frames },
    visibility: { 0: 'no ball', 1: 'clear', 2: 'blurred', 3: 'hidden (guessed)' },
    labels: [...all].sort((a, b) => a - b).map((f) => {
      const l = labels.get(f), ev = events.get(f);
      return {
        frame: f,
        ...(l ? { visibility: l.v, ...(l.v ? { x: +l.x.toFixed(1), y: +l.y.toFixed(1) } : {}) } : {}),
        ...(ev?.size ? { events: [...ev] } : {}),
      };
    }),
  }, null, 1);
}

export function fromJson(text) {
  const d = JSON.parse(text);
  const labels = new Map(), events = new Map();
  for (const r of d.labels || []) {
    if (r.visibility != null) labels.set(r.frame, r.visibility === 0 ? { v: 0 } : { v: r.visibility, x: r.x, y: r.y });
    if (r.events?.length) events.set(r.frame, new Set(r.events));
  }
  return { labels, events, fps: d.video?.fps };
}

export function stats(labels, events, frames) {
  let ball = 0, none = 0;
  for (const l of labels.values()) (l.v === 0 ? none++ : ball++);
  let ev = 0;
  for (const s of events.values()) ev += s.size;
  return { labelled: labels.size, ball, none, events: ev, pct: frames ? labels.size / frames : 0 };
}

/** First unlabelled frame after f (wrapping), or -1 when every frame is labelled. */
export function nextUnlabelled(labels, f, frames) {
  for (let k = 1; k <= frames; k++) {
    const g = (f + k) % frames;
    if (!labels.has(g)) return g;
  }
  return -1;
}
