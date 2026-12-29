// Server calls, saved settings, and what we know about the network.

export class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

// Set only by the server-less demo (ethiostream/demo), which answers calls in the browser.
const demo = globalThis.ES_DEMO;

export const streamURL = (id, kbps) => demo ? demo.streamURL(id, kbps) : `/stream/${id}?q=${kbps}`;

// status 0 = no network. Everything else came from the server.
export async function api(method, path, body) {
  if (demo) return demo.api(method, path, body);
  let res;
  try {
    res = await fetch(path, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
  } catch { throw new ApiError(0, 'offline'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path === '/me') dispatchEvent(new Event('logged-out'));
    throw new ApiError(res.status, data.error || 'server_error');
  }
  return data;
}

// localStorage throws when it is blocked or full: the app must still run.
export const saved = {
  get(k, def) { try { return JSON.parse(localStorage.getItem('es:' + k)) ?? def; } catch { return def; } },
  set(k, v) { try { localStorage.setItem('es:' + k, JSON.stringify(v)); } catch { /* keep going */ } },
  clear() { try { Object.keys(localStorage).filter(k => k.startsWith('es:')).forEach(k => localStorage.removeItem(k)); } catch { /* same */ } },
};

export const dataSaver = () => saved.get('saver', true);

// Works offline: premium_until was saved at the last contact with the server.
export const isPremium = () => (saved.get('me', {}).premium_until || 0) * 1000 > Date.now();

const conn = navigator.connection;

// Chrome on Android names the network. Where the browser does not say (iPhone, most
// computers) type is undefined and we treat it as Wi-Fi, or downloads could never start.
export const onMobileData = () => conn?.type === 'cellular';
const slow = () => ['slow-2g', '2g', '3g'].includes(conn?.effectiveType);

// THE quality rule, the only place it is decided.
export function streamKbps() {
  return isPremium() && !dataSaver() && !slow() ? 320 : 64;
}
export function downloadKbps() {
  return isPremium() && !dataSaver() ? 320 : 64;
}

// THE download rule: Data Saver on = never on mobile data.
export function mayDownload() {
  return navigator.onLine && !(dataSaver() && onMobileData());
}

export function onNetworkChange(fn) {
  addEventListener('online', fn);
  addEventListener('offline', fn);
  conn?.addEventListener?.('change', fn);
}
