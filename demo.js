// The demo's "server": answers the app's calls inside the browser. No account, no network,
// no money. Songs are plain files next to the page.
(() => {
  const get = k => { try { return JSON.parse(localStorage.getItem('esdemo:' + k)); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem('esdemo:' + k, JSON.stringify(v)); } catch { /* keep going */ } };
  const plans = {week: {days: 7, santim: 3000}, month: {days: 30, santim: 9900}};
  const fail = (status, code) => { throw Object.assign(new Error(code), {status, code}); };
  const me = () => {
    const until = get('until') || 0;
    return {id: 1, premium: until * 1000 > Date.now(), premium_until: until};
  };

  globalThis.ES_DEMO = {
    streamURL: (id, kbps) => `songs/${id}-${kbps}.m4a`,
    async api(method, path, body) {
      const p = path.split('?')[0];
      if (p === '/auth/otp') {
        if (!/^(\+?251|0)[79]\d{8}$/.test(body.phone.replace(/[ -]/g, ''))) fail(400, 'bad_phone');
        return {sent: true, test_code: '123456'};
      }
      if (p === '/auth/verify') return body.code === '123456' ? {} : fail(401, 'wrong_code');
      if (p === '/auth/logout') { set('until', 0); return {}; }
      if (p === '/me') return me();
      if (p === '/plans') return plans;
      if (p === '/tracks') {
        const res = await fetch('songs/songs.json').catch(() => fail(0, 'offline'));
        return res.ok ? {tracks: await res.json()} : fail(res.status, 'server_error');
      }
      if (p === '/payment/checkout') { // no payment page: comes straight back, "paid"
        set('order', {ref: 'demo', plan: body.plan});
        return {tx_ref: 'demo', checkout_url: './'};
      }
      if (p === '/payment/status/demo') {
        const o = get('order');
        if (!o) fail(404, 'no_payment');
        set('until', Math.max(me().premium_until, Math.floor(Date.now() / 1000)) + plans[o.plan].days * 86400);
        set('order', null);
        return {status: 'paid'};
      }
      return fail(404, 'server_error');
    },
  };

  addEventListener('DOMContentLoaded', () => {
    const note = (where, text) => {
      const e = document.createElement('p');
      e.className = 'dim'; e.textContent = text;
      where.append(e);
    };
    note(document.getElementById('login'), 'This is a demo. Type any 09 number: no SMS is sent and nothing you type leaves this phone.');
    note(document.getElementById('plans').parentNode, 'Demo: tapping a price takes no money.');
  });
})();
