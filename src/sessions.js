// Saved sessions, kept in this browser on this device (IndexedDB). Nothing is uploaded.
// Stores: 'sessions' = small list entries, 'data' = the analyses, 'files' = each video once.
import { snapshotFiles, unusedFiles } from './lib/session.js';

let dbP;
function db() {
  dbP ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('swinglab', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('sessions', { keyPath: 'id' });
      d.createObjectStore('data', { keyPath: 'id' });
      d.createObjectStore('files', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbP;
}

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('Saving was cancelled (the device may be out of space)'));
});
const ask = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

/** Saved sessions, newest first (without the heavy analysis data). */
export async function listSessions() {
  const d = await db();
  const all = await ask(d.transaction('sessions').objectStore('sessions').getAll());
  return all.sort((a, b) => b.updated - a.updated);
}

/**
 * Saves a session (a new one, or over `id`). `files` maps file key → File for every video in it.
 * Videos already stored by another session aren't stored again.
 */
export async function saveSession({ id, name, summary, snapshot, files }) {
  const d = await db();
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it when space runs low
  const keys = snapshotFiles(snapshot);
  const have = new Set(await ask(d.transaction('files').objectStore('files').getAllKeys()));
  const old = id ? await ask(d.transaction('sessions').objectStore('sessions').get(id)) : null;
  // One file per transaction: a phone can hold one video in memory more easily than all of them
  for (const k of keys) {
    if (have.has(k)) continue;
    const tx = d.transaction('files', 'readwrite');
    tx.objectStore('files').put({ key: k, file: files.get(k) });
    await done(tx);
  }
  const now = Date.now();
  const meta = { id: id || `s${now}`, name, summary, created: old?.created || now, updated: now, fileKeys: keys };
  const tx = d.transaction(['sessions', 'data'], 'readwrite');
  tx.objectStore('sessions').put(meta);
  tx.objectStore('data').put({ id: meta.id, snapshot });
  await done(tx);
  if (old) await dropFiles(unusedFiles(old.fileKeys, await listSessions()));
  return meta;
}

/** A saved session's analyses and videos: { meta, snapshot, files: Map key → File }. */
export async function openSession(id) {
  const d = await db();
  const tx = d.transaction(['sessions', 'data', 'files']);
  const meta = await ask(tx.objectStore('sessions').get(id));
  const { snapshot } = await ask(tx.objectStore('data').get(id));
  const files = new Map();
  for (const k of meta.fileKeys) {
    const rec = await ask(tx.objectStore('files').get(k));
    if (rec) files.set(k, rec.file);
  }
  return { meta, snapshot, files };
}

export async function renameSession(id, name) {
  const d = await db();
  const tx = d.transaction('sessions', 'readwrite');
  const st = tx.objectStore('sessions');
  const meta = await ask(st.get(id));
  st.put({ ...meta, name });
  await done(tx);
}

/** Deletes a session, and any video no other session uses. */
export async function deleteSession(id) {
  const d = await db();
  const meta = await ask(d.transaction('sessions').objectStore('sessions').get(id));
  const tx = d.transaction(['sessions', 'data'], 'readwrite');
  tx.objectStore('sessions').delete(id);
  tx.objectStore('data').delete(id);
  await done(tx);
  if (meta) await dropFiles(unusedFiles(meta.fileKeys, await listSessions()));
}

async function dropFiles(keys) {
  if (!keys.length) return;
  const d = await db();
  const tx = d.transaction('files', 'readwrite');
  for (const k of keys) tx.objectStore('files').delete(k);
  await done(tx);
}

/** "Using 120 MB of about 2.0 GB on this device", or '' if the browser won't say. */
export async function storageNote() {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  if (!est?.quota) return '';
  const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
  return `Using ${mb(est.usage || 0)} of about ${mb(est.quota)} on this device.`;
}
