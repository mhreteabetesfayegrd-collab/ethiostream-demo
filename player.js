// One <audio> element, a queue, and lock-screen controls. The browser keeps it playing with
// the screen off, because it is a normal media element with a Media Session.
import {streamKbps, streamURL, isPremium, api, onNetworkChange} from './net.js';
import * as dl from './downloads.js';

export const audio = new Audio();
audio.preload = 'auto';

export const state = {track: null, source: '', problem: ''};
let queue = [], pos = 0, blobURL = '', kbps = 64, retries = 0, timer = 0, stall = 0, turn = 0;
const changed = () => dispatchEvent(new Event('player'));

export function play(list, index) {
  queue = list; pos = index;
  load(0);
}

// load starts the current song at a time. force64 is set when 320 proved too slow.
async function load(at, force64) {
  const my = ++turn; // a later tap wins over this one if the database answers slowly
  clearTimeout(timer); clearTimeout(stall);
  const t = queue[pos];
  if (state.track !== t) retries = 0;
  Object.assign(state, {track: t, problem: ''});
  let url = '', local = '';
  if (dl.playable(t.id)) { // a downloaded song never touches the network
    try { url = local = URL.createObjectURL(await dl.file(t.id)); } catch { /* stream it instead */ }
  }
  if (my !== turn) { if (local) URL.revokeObjectURL(local); return; }
  if (!url) {
    kbps = force64 ? 64 : streamKbps();
    url = streamURL(t.id, kbps);
  }
  state.source = local ? 'Playing from this phone, no data used' : `Streaming at ${kbps} kbps`;
  audio.src = url;
  if (blobURL) URL.revokeObjectURL(blobURL);
  blobURL = local;
  if (at) audio.currentTime = at;
  meta(t);
  changed();
  try { await audio.play(); } catch { /* 'error' handles faults; a blocked autoplay shows Play */ }
}

export function toggle() {
  if (!state.track) return;
  if (state.problem) { retries = 0; load(audio.currentTime || 0); }
  else if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}
export const hasNext = () => pos < queue.length - 1;
export function next() { if (hasNext()) { pos++; load(0); } }
export function prev() {
  if (audio.currentTime > 3 || pos === 0) audio.currentTime = 0;
  else { pos--; load(0); }
}
export function seek(s) { audio.currentTime = s; }
export function stop() {
  turn++; clearTimeout(timer); clearTimeout(stall);
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (blobURL) URL.revokeObjectURL(blobURL);
  blobURL = ''; queue = []; state.track = null; state.problem = '';
  changed();
}

audio.addEventListener('ended', () => { if (hasNext()) next(); else changed(); });
for (const e of ['play', 'pause', 'playing', 'durationchange']) audio.addEventListener(e, changed);
audio.addEventListener('playing', () => { retries = 0; clearTimeout(stall); });

// Adaptive part: if a 320 stream runs dry for 6 seconds, go on at 64 from the same second.
audio.addEventListener('waiting', () => {
  clearTimeout(stall);
  if (kbps === 320 && !blobURL) stall = setTimeout(() => load(audio.currentTime, true), 6000);
});

audio.addEventListener('error', async () => {
  if (!state.track || !audio.getAttribute('src')) return;
  const my = turn, at = audio.currentTime || 0;
  if (navigator.onLine && retries++ < 5) {
    // Maybe premium or the login ended: /me updates both, then load() picks the right file.
    if (kbps === 320 && retries === 1 && isPremium()) await api('GET', '/me').then(m => dispatchEvent(new CustomEvent('me', {detail: m})), () => {});
    if (my !== turn) return;
    timer = setTimeout(() => load(at, retries > 1), 1000 * retries);
    state.source = 'Connection lost. Trying again…';
  } else {
    state.problem = navigator.onLine ? 'This song will not play. Tap play to try again.' : 'Waiting for network. The song goes on by itself.';
    state.source = state.problem;
  }
  changed();
});
onNetworkChange(() => {
  if (navigator.onLine && state.problem) { retries = 0; load(audio.currentTime || 0); }
});

// ---- lock screen and headset buttons ----

function meta(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title_am || t.title, artist: t.artist_am || t.artist, album: 'EthioStream',
    artwork: [{src: 'icon-192.png', sizes: '192x192', type: 'image/png'}],
  });
}
if ('mediaSession' in navigator) {
  const on = {play: toggle, pause: toggle, nexttrack: next, previoustrack: prev, seekto: e => seek(e.seekTime)};
  for (const [k, f] of Object.entries(on)) try { navigator.mediaSession.setActionHandler(k, f); } catch { /* not in this browser */ }
}
