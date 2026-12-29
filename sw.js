// Keeps the app itself on the phone, so it opens with no network. Songs are not handled
// here: downloads live in IndexedDB, and /stream goes straight to the network.
const CACHE = 'app-cc97f5310117';
// Relative, so the app also works from a sub-folder.
const SHELL = ['./', 'app.css', 'app.js', 'net.js', 'downloads.js', 'player.js',
  'app.webmanifest', 'demo.js', 'icon-192.png'].map(u => new URL(u, location).pathname);

self.addEventListener('install', e => {
  // 'reload' skips the HTTP cache, so files of two versions never mix.
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(u => new Request(u, {cache: 'reload'}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // Any query (Chapa adds one on return) still opens the same page.
  const key = u.pathname;
  if (!SHELL.includes(key)) return;
  e.respondWith(caches.match(key).then(hit => hit || fetch(e.request)));
});
