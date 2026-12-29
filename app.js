// Screens. Each draw function rebuilds only its own part from saved state.
import {api, saved, dataSaver, isPremium, onNetworkChange, mayDownload} from './net.js';
import * as dl from './downloads.js';
import * as player from './player.js';

const $ = id => document.getElementById(id);
const {audio, state} = player;

const ERRORS = {
  offline: 'No network. Check your connection and try again.',
  bad_phone: 'That is not an Ethiopian mobile number. It starts with 09 or 07.',
  wrong_code: 'Wrong code. Check the SMS and type it again.',
  test_password: 'Wrong test password. Type it again.',
  too_many_codes: 'Too many codes sent. Wait one hour, then try again.',
  too_many_tries: 'Too many wrong tries. Ask for a new code.',
  gateway_unavailable: 'The payment page did not open. Nothing was charged. Try again.',
  premium_required: 'Needs Premium',
  no_track: 'Song no longer available',
  no_space: 'Phone storage is full',
  server_error: 'Something went wrong on our side. Try again in a minute.',
};
const say = code => ERRORS[code] || ERRORS.server_error;

let toastTimer;
function toast(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

const mb = b => (b / 1e6).toFixed(1) + ' MB';
const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const title = t => t.title_am || t.title;
const artist = t => t.artist_am || t.artist;

// textContent everywhere: titles come from the catalog and are never treated as HTML.
function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
}
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name); s.append(u);
  return s;
}
function setTile(e, t) {
  e.className = e.className.replace(/ ?t\d/g, '') + ' t' + t.id % 5;
  e.textContent = [...title(t)][0];
}

// ---- song rows (Home and Library) ----

function row(t, list, i, sub, action) {
  const tile = el('span', 'tile'); setTile(tile, t); tile.setAttribute('aria-hidden', 'true');
  const b = el('button', 'song', tile, el('span', '', el('b', '', title(t)), el('small', '', sub)));
  b.onclick = () => player.play(list, i);
  const li = el('li', state.track?.id === t.id ? 'on' : '', b, action);
  li.dataset.id = t.id;
  return li;
}

function downloadButton(t) {
  const b = el('button', 'icon');
  paintDownload(b, t);
  b.onclick = () => {
    const s = dl.songs.get(t.id);
    if (s && s.state !== 'failed') { location.hash = 'library'; return; }
    dl.add(t).then(() => { if (!mayDownload()) toast(waitingText()); }, () => toast('This browser does not allow saving songs.'));
  };
  return b;
}
function paintDownload(b, t) {
  const s = dl.songs.get(t.id);
  const st = !s || s.state === 'failed' ? 'down' : s.state === 'done' ? 'done' : Math.floor(s.got / s.size * 100) + '%';
  if (b.dataset.st === st) return;
  b.dataset.st = st;
  b.className = 'icon ' + (st === 'done' ? 'done' : 'pct');
  b.replaceChildren(st === 'down' || st === 'done' ? icon(st) : st);
  if (st === 'down') b.className = 'icon';
  b.setAttribute('aria-label', (st === 'down' ? 'Download ' : st === 'done' ? 'Downloaded: ' : 'Downloading ' + st + ': ') + title(t));
}
const waitingText = () => navigator.onLine ? 'Waiting for Wi-Fi (Data Saver is on)' : 'Waiting for network';

// ---- Home ----

let tracks = saved.get('tracks', []), more = false;

async function loadTracks(next) {
  $('b-more').disabled = true;
  try {
    const before = next ? tracks.at(-1).id : '';
    const page = (await api('GET', '/tracks?before=' + before)).tracks;
    tracks = next ? tracks.concat(page) : page;
    more = page.length === 30;
    if (!next) saved.set('tracks', page); // shown at the next start, before the network answers
  } catch (e) { if (e.status || next) toast(say(e.code)); }
  $('b-more').disabled = false;
  drawHome();
}
function drawHome() {
  $('tracks').replaceChildren(...tracks.map((t, i) =>
    row(t, tracks, i, `${artist(t)} · ${mb(t.sizes[64])}`, downloadButton(t))));
  $('b-more').hidden = !more;
  $('home-empty').hidden = tracks.length > 0;
  $('home-empty').textContent = navigator.onLine ? 'No songs here yet.' : 'Connect once to load the song list.';
}
$('b-more').onclick = () => loadTracks(true);

// ---- Library ----

function subText(s) {
  if (s.state === 'done') return dl.playable(s.id) ? `${artist(s.track)} · ${mb(s.size)}` : 'Needs Premium to play (320 kbps)';
  if (s.state === 'failed') return `${say(s.error)}. Tap the arrow on Home to try again.`;
  const p = Math.floor(s.got / s.size * 100) + '% of ' + mb(s.size);
  return mayDownload() ? p : p + ' · ' + waitingText();
}
function drawLibrary() {
  const all = [...dl.songs.values()].sort((a, b) => b.at - a.at);
  const list = all.filter(s => dl.playable(s.id)).map(s => s.track);
  $('downloads').replaceChildren(...all.map(s => {
    const del = el('button', 'icon', icon('del'));
    del.setAttribute('aria-label', 'Delete download: ' + title(s.track));
    del.onclick = () => dl.remove(s.id);
    const li = row(s.track, list, list.indexOf(s.track), subText(s), del);
    li.querySelector('.song').disabled = !dl.playable(s.id);
    return li;
  }));
  const done = all.filter(s => s.state === 'done');
  $('lib-info').textContent = done.length ? `${done.length} on this phone, ${mb(done.reduce((n, s) => n + s.size, 0))}. These play without data.` : '';
  $('lib-empty').hidden = all.length > 0;
}

// ---- Settings ----

async function drawSettings() {
  const on = dataSaver();
  $('b-saver').setAttribute('aria-checked', on);
  $('saver-text').textContent = on
    ? 'On: songs play at 64 kbps and download only on Wi-Fi.'
    : isPremium() ? 'Off: 320 kbps on a fast network, and downloads use mobile data too.'
      : 'Off: downloads use mobile data too. Songs stay at 64 kbps without Premium.';
  const until = saved.get('me', {}).premium_until;
  $('prem-text').textContent = isPremium()
    ? 'You have Premium until ' + new Date(until * 1000).toLocaleDateString(undefined, {day: 'numeric', month: 'long', year: 'numeric'}) + '. Paying again adds to it.'
    : 'Better sound: 320 kbps instead of 64.';
  const plans = saved.get('plans', {});
  $('plans').replaceChildren(...Object.entries(plans).sort((a, b) => a[1].days - b[1].days).map(([id, p]) => {
    const b = el('button', 'main plan', el('span', '', p.days + ' days'), el('span', '', p.santim / 100 + ' ETB'));
    b.onclick = () => pay(id, b);
    return b;
  }));
  const used = [...dl.songs.values()].reduce((n, s) => n + s.got, 0);
  const est = await navigator.storage?.estimate?.().catch(() => null);
  $('store-text').textContent = `Downloads use ${mb(used)}.` + (est?.quota ? ` About ${((est.quota - est.usage) / 1e9).toFixed(1)} GB is free for more.` : '');
}
$('b-saver').onclick = () => {
  saved.set('saver', !dataSaver());
  drawSettings();
  dl.run(); // turning it off may let waiting downloads start
};
$('b-logout').onclick = async () => {
  if (!confirm('Log out? This also deletes the downloads on this phone.')) return;
  try { await api('POST', '/auth/logout'); } catch (e) { toast(say(e.code)); return; }
  player.stop();
  await dl.removeAll().catch(() => {});
  saved.clear(); tracks = [];
  showLogin();
};

// ---- paying ----

async function pay(plan, button) {
  button.disabled = true;
  try {
    const r = await api('POST', '/payment/checkout', {plan});
    saved.set('paying', {ref: r.tx_ref, at: Date.now()});
    location.href = r.checkout_url;
  } catch (e) { toast(say(e.code)); }
  button.disabled = false;
}

// Runs on return from Chapa, at every start and whenever the app comes back into view.
let checking = false;
async function checkPayment() {
  const p = saved.get('paying');
  if (!p || checking) return;
  checking = true;
  try {
    for (let i = 0; i < 5; i++) {
      const {status} = await api('GET', '/payment/status/' + p.ref);
      if (status === 'paid') {
        saved.set('paying', null);
        await refreshMe();
        toast('Payment received. You have Premium.');
        return;
      }
      if (status === 'failed' || status === 'refunded') {
        saved.set('paying', null);
        toast('The payment did not go through.');
        return;
      }
      if (status === 'review') { saved.set('paying', null); toast('We are checking your payment.'); return; }
      await new Promise(r => setTimeout(r, 3000));
    }
    // An abandoned checkout stays pending for ever: stop asking after a day.
    if (Date.now() - p.at > 864e5) saved.set('paying', null);
  } catch (e) { if (e.status === 404) saved.set('paying', null); } finally { checking = false; }
}

// ---- Player ----

let dragging = false;
function drawPlayer() {
  const t = state.track;
  $('mini').hidden = !t || location.hash === '#player';
  document.querySelectorAll('.list li').forEach(li => li.classList.toggle('on', Number(li.dataset.id) === t?.id));
  if (!t) return;
  $('p-title').textContent = $('m-title').textContent = title(t);
  $('p-artist').textContent = $('m-artist').textContent = artist(t);
  setTile($('p-tile'), t);
  $('p-source').textContent = state.source;
  for (const id of ['p-play', 'm-play']) {
    $(id).setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
    $(id).querySelector('use').setAttribute('href', audio.paused ? '#i-play' : '#i-pause');
  }
  $('p-next').disabled = !player.hasNext();
  const len = Math.floor(t.duration_ms / 1000);
  $('p-seek').max = len;
  $('p-len').textContent = clock(len);
  drawTime();
}
function drawTime() {
  if (dragging || document.hidden || location.hash !== '#player') return; // no work with the screen off
  const s = Math.floor(audio.currentTime);
  $('p-seek').value = s;
  $('p-seek').setAttribute('aria-valuetext', clock(s));
  $('p-now').textContent = clock(s);
}
audio.addEventListener('timeupdate', drawTime);
$('p-seek').oninput = e => { dragging = true; $('p-now').textContent = clock(e.target.value); };
// Seek once, on release: every seek costs a request.
$('p-seek').onchange = e => { dragging = false; player.seek(Number(e.target.value)); };
$('p-play').onclick = $('m-play').onclick = player.toggle;
$('p-next').onclick = player.next;
$('p-prev').onclick = player.prev;
$('b-close').onclick = () => { if (cameFromApp) history.back(); else location.hash = 'home'; };

// ---- screens. The hash is the screen, so the phone's Back button works. ----

const SCREENS = ['home', 'library', 'settings', 'player'];
let cameFromApp = false;
function show() {
  if (!saved.get('me')) { showLogin(); return; }
  let name = location.hash.slice(1);
  if (!SCREENS.includes(name) || (name === 'player' && !state.track)) name = 'home';
  $('login').hidden = true;
  $('dock').hidden = name === 'player';
  SCREENS.forEach(s => { $(s).hidden = s !== name; });
  document.querySelectorAll('nav a').forEach(a => {
    if (a.hash === '#' + name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  ({home: drawHome, library: drawLibrary, settings: drawSettings, player: drawPlayer})[name]();
  drawPlayer();
  scrollTo(0, 0);
}
addEventListener('hashchange', () => { cameFromApp = true; $('toast').hidden = true; show(); });

// ---- login ----

function showLogin() {
  SCREENS.forEach(s => { $(s).hidden = true; });
  $('dock').hidden = true; $('login').hidden = false;
  $('f-phone').hidden = false; $('f-code').hidden = true;
}
const submit = (form, fn) => {
  $(form).onsubmit = async e => {
    e.preventDefault();
    const b = $(form).querySelector('.main');
    b.disabled = true;
    try { await fn(); } catch (err) { toast(say(err.code)); }
    b.disabled = false;
  };
};
submit('f-phone', async () => {
  let r;
  try { r = await api('POST', '/auth/otp', {phone: $('phone').value, password: $('pw').value}); }
  catch (e) {
    if (e.code !== 'test_password') throw e;
    const first = $('pw-box').hidden; // a private test server: ask for its password
    $('pw-box').hidden = false; $('pw').focus();
    if (first) return;
    throw e;
  }
  $('f-phone').hidden = true; $('f-code').hidden = false; $('code').value = r.test_code || ''; $('code').focus();
  if (r.test_code) toast('Test mode: no SMS was sent. The code is filled in, tap Log in.');
});
submit('f-code', async () => {
  await api('POST', '/auth/verify', {phone: $('phone').value, code: $('code').value});
  await refreshMe();
  location.hash = 'home';
  start();
});
$('b-again').onclick = showLogin;

// ---- start ----

function setMe(m) { saved.set('me', m); if (location.hash === '#settings') drawSettings(); }
const refreshMe = async () => setMe(await api('GET', '/me'));
addEventListener('me', e => setMe(e.detail));
// The session ended on the server. Downloads stay: the same person will log in again.
addEventListener('logged-out', () => { saved.set('me', null); player.stop(); showLogin(); });

function start() {
  show();
  loadTracks();
  refreshMe().catch(() => {}); // offline: the saved copy is used
  api('GET', '/plans').then(p => { saved.set('plans', p); if (location.hash === '#settings') drawSettings(); }, () => {});
  checkPayment();
  dl.run();
}

addEventListener('downloads', () => {
  if (location.hash === '#library') drawLibrary();
  else document.querySelectorAll('#tracks li').forEach((li, i) => { if (tracks[i]) paintDownload(li.lastChild, tracks[i]); });
});
addEventListener('player', drawPlayer);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !saved.get('me')) return;
  drawPlayer(); checkPayment(); dl.run();
});
const network = () => { $('offline').hidden = navigator.onLine; if (location.hash === '#library') drawLibrary(); };
onNetworkChange(network); network();

if (saved.get('me')) start(); else showLogin();
navigator.serviceWorker?.register('sw.js').catch(() => {});
