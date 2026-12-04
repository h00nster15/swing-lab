// What a saved session holds: the videos' analyses and how they are lined up. Plain data (the
// video files themselves are stored separately, once each, by their file key).

/** The analysis fields of a clip worth keeping (everything else is recomputed from these). */
export const SAVED_FIELDS = ['times', 'frames', 'fps', 'sel', 'swingIdx', 'swings', 'heightCm', 'racketEdit', 'racketCache', 'calPts'];

/** Identifies a file without reading it: the same video loaded twice is stored once. */
export const fileKey = (f) => `${f.name}|${f.size}|${f.lastModified}`;

/** A clip's file reference + analysis, or null if it has no video. */
export function clipSnapshot(c) {
  if (!c?.file) return null;
  const o = { fileKey: fileKey(c.file), name: c.file.name };
  for (const k of SAVED_FIELDS) if (c[k] !== undefined && c[k] !== null) o[k] = c[k];
  if (o.racketCache) {
    // Racket searches still running aren't results
    o.racketCache = Object.fromEntries(Object.entries(o.racketCache).filter(([, v]) => v && !v.pending));
  }
  return o;
}

const PAIR_FIELDS = ['showRef', 'sync', 'align', 'anchor', 'link'];

/** Everything needed to reopen the session: every angle's videos, analyses and line-ups. */
export function sessionSnapshot({ pairs, angle, view, base }) {
  const out = { angle, view, base, pairs: {} };
  for (const [key, p] of Object.entries(pairs)) {
    const main = clipSnapshot(p.main), ref = clipSnapshot(p.ref);
    if (!main && !ref) continue;
    out.pairs[key] = { main, ref };
    for (const f of PAIR_FIELDS) out.pairs[key][f] = structuredClone(p[f]);
  }
  return out;
}

/** File keys a snapshot uses. */
export const snapshotFiles = (snap) => [...new Set(Object.values(snap.pairs).flatMap((p) => [p.main?.fileKey, p.ref?.fileKey]).filter(Boolean))];

/** Files no longer used by any of the remaining sessions (safe to delete). */
export function unusedFiles(fileKeys, remainingSessions) {
  const used = new Set(remainingSessions.flatMap((s) => s.fileKeys || []));
  return fileKeys.filter((k) => !used.has(k));
}

/** A default name: the first video's name and the date. */
export function defaultName(snap, labels, date = new Date()) {
  const first = Object.entries(snap.pairs).find(([, p]) => p.main);
  const who = first ? first[1].main.name.replace(/\.[^.]+$/, '') : 'Session';
  const angles = Object.entries(snap.pairs).filter(([, p]) => p.main).length;
  const d = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${who}${angles > 1 ? ` (${angles} angles)` : first ? ` (${labels[first[0]] || first[0]})` : ''} · ${d}`;
}

/** One line describing what's in a session, e.g. "Left side + reference · Behind". */
export function describe(snap, labels) {
  return Object.entries(snap.pairs)
    .filter(([, p]) => p.main)
    .map(([k, p]) => `${labels[k] || k}${p.ref && p.showRef ? ' + reference' : ''}`)
    .join(' · ');
}
