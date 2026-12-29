// Download manager. A song is fetched in 256 KB pieces, and each piece is saved in the same
// IndexedDB transaction as the progress count. Whatever stops it (network lost, app closed,
// battery out), it goes on from the last saved piece.
import {mayDownload, streamURL, downloadKbps, isPremium, onNetworkChange} from './net.js';

const PIECE = 256 * 1024;

const open = new Promise((ok, no) => {
  const r = indexedDB.open('ethiostream', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('songs', {keyPath: 'id'}); // {id, track, kbps, size, etag, got, state, error, at}
    r.result.createObjectStore('pieces');                 // key [id, n] → Blob
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
open.catch(() => {}); // storage blocked: each call below reports it

const wrap = req => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });

async function tx(mode, fn) {
  const t = (await open).transaction(['songs', 'pieces'], mode);
  const end = new Promise((ok, no) => { t.oncomplete = ok; t.onabort = t.onerror = () => no(t.error); });
  end.catch(() => {}); // awaited below; this only avoids an "unhandled" report if fn throws
  const out = await fn(t.objectStore('songs'), t.objectStore('pieces'));
  await end;
  return out;
}

const pieceRange = id => IDBKeyRange.bound([id], [id, []]);
const changed = () => dispatchEvent(new Event('downloads'));

// Small in-memory copy of the list, so drawing a screen never waits on the database.
export const songs = new Map();
export const ready = tx('readonly', s => wrap(s.getAll()))
  .then(all => { all.forEach(s => songs.set(s.id, s)); changed(); }, () => {});

export async function add(track) {
  const old = songs.get(track.id);
  if (old && old.state !== 'failed') return;
  // Asks the browser not to clear our storage when the phone runs low.
  navigator.storage?.persist?.();
  const kbps = downloadKbps();
  // A failed download of the same file keeps its pieces.
  const song = old?.kbps === kbps ? {...old, state: 'waiting', error: null}
    : {id: track.id, track, kbps, size: track.sizes[kbps], etag: null, got: 0, state: 'waiting', at: Date.now()};
  await tx('readwrite', async (s, p) => {
    if (song.got === 0) p.delete(pieceRange(track.id));
    s.put(song);
  });
  songs.set(track.id, song);
  changed();
  run();
}

export async function remove(id) {
  songs.delete(id);
  if (current?.id === id) current.abort.abort();
  await tx('readwrite', async (s, p) => { s.delete(id); p.delete(pieceRange(id)); });
  changed();
}

export async function removeAll() {
  songs.clear();
  current?.abort.abort();
  await tx('readwrite', async (s, p) => { s.clear(); p.clear(); });
  changed();
}

// A premium-quality file plays only while premium lasts; a 64 kbps one always plays.
export const playable = id => {
  const s = songs.get(id);
  return s?.state === 'done' && (s.kbps === 64 || isPremium());
};

// The Blob only points at the pieces on disk: the song is not loaded into memory.
export async function file(id) {
  const parts = await tx('readonly', (_, p) => wrap(p.getAll(pieceRange(id))));
  return new Blob(parts, {type: 'audio/mp4'});
}

// ---- the worker loop: one song at a time ----

let current = null, running = false, timer = 0, wait = 0;

export async function run() {
  clearTimeout(timer);
  if (running) return;
  running = true;
  try {
    await ready;
    // The lock stops two open tabs from fetching the same song.
    if (navigator.locks) await navigator.locks.request('es-downloads', {ifAvailable: true}, l => l && loop());
    else await loop();
  } finally { running = false; }
}

async function loop() {
  for (;;) {
    const song = [...songs.values()].filter(s => s.state === 'waiting').sort((a, b) => a.at - b.at)[0];
    if (!song || !mayDownload()) return;
    try {
      await fetchSong(song);
      wait = 0;
    } catch (e) {
      if (songs.get(song.id) !== song) continue; // removed by the user
      if (e.fatal || e.name === 'QuotaExceededError') {
        await update(song, {state: 'failed', error: e.fatal || 'no_space'});
        continue;
      }
      // Network trouble: try again in 5, 10, 20 … 60 seconds, or at once on reconnect.
      wait = Math.min(wait ? wait * 2 : 5000, 60000);
      timer = setTimeout(run, wait);
      return;
    } finally { current = null; }
  }
}

async function fetchSong(song) {
  let restarts = 0;
  while (song.got < song.size) {
    if (!mayDownload()) return; // stays 'waiting'; a network change calls run()
    const abort = new AbortController();
    current = {id: song.id, abort};
    const end = Math.min(song.got + PIECE, song.size) - 1;
    const headers = {Range: `bytes=${song.got}-${end}`};
    if (song.etag) headers['If-Range'] = song.etag;
    const res = await fetch(streamURL(song.id, song.kbps),
      // no-store: otherwise the browser keeps a second copy on a phone with little space.
      {headers, cache: 'no-store', signal: AbortSignal.any ? AbortSignal.any([abort.signal, AbortSignal.timeout(90000)]) : abort.signal});
    if (res.status === 403) throw Object.assign(new Error(), {fatal: 'premium_required'});
    if (res.status === 404) throw Object.assign(new Error(), {fatal: 'no_track'});
    if (res.status === 200 || res.status === 416) { // the file on the server changed: start over
      abort.abort();
      // A server or proxy that ignores Range would restart for ever and burn data.
      if (++restarts > 2) throw Object.assign(new Error(), {fatal: 'server_error'});
      const size = Number(res.status === 200 ? res.headers.get('Content-Length')
        : res.headers.get('Content-Range').split('/')[1]);
      if (!size) throw new Error('no size');
      await tx('readwrite', async (s, p) => {
        p.delete(pieceRange(song.id));
        s.put(Object.assign(song, {got: 0, size, etag: null}));
      });
      continue;
    }
    if (res.status !== 206) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    if (blob.size !== end - song.got + 1) throw new Error('short piece');
    await update(song, {got: end + 1, etag: strong(res.headers.get('ETag')), state: end + 1 === song.size ? 'done' : 'waiting'},
      p => p.put(blob, [song.id, song.got / PIECE]));
  }
}

// If-Range works only with strong ETags; a weak one (W/…) always means "start over".
const strong = e => e && !e.startsWith('W/') ? e : null;

async function update(song, patch, also) {
  const next = {...song, ...patch};
  await tx('readwrite', async (s, p) => {
    // The user may have tapped delete while this piece was on its way.
    if (songs.get(song.id) !== song) return;
    also?.(p);
    s.put(next);
  });
  if (songs.get(song.id) !== song) throw new Error('removed');
  Object.assign(song, patch);
  changed();
}

onNetworkChange(() => {
  wait = 0;
  if (!mayDownload()) current?.abort.abort(); // left Wi-Fi: stop spending data now
  else run();
});
