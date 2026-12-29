// RsSmart store apps (saas/store-app.js): the company ID → that company's own system.
// Each company's data stays in its own database (its own Firebase project).
//  • Sales / ERP (full apps, like STSB): company ID + email + password. The app
//    downloads the company's complete system once from https://<id>-app.web.app/ota/
//    (the same package STSB's own updates use), switches to it and signs in.
//    From then on it opens straight to that system, runs it from the phone and
//    keeps it up to date by itself. "Change company" there brings this screen back.
//  • Shop / POS: opens the company's own shop or POS.
// Sales / ERP: staff type only email and password; the company is found from the
// email (rssmart.org/api/directory: one email, one company; only a hash of the
// email is sent). The company ID box shows only when it is not found.
// Only <id>-app.web.app, <id>-shop.web.app or the RsPOS address are ever used.
(function () {
  'use strict';
  const A = window.APP;
  // The words (door-words.js): the language chosen before (🌐, or in the company's
  // system: stfm_lang), else the phone's language, else English.
  const W = window.DOOR_WORDS || {};
  const $ = (id) => document.getElementById(id);
  const stored = () => { try { return localStorage.getItem('stfm_lang') || ''; } catch (e) { return ''; } };
  const phone = String(navigator.language || '').toLowerCase().slice(0, 2);
  let lang = W[stored()] ? stored() : W[phone] ? phone : 'en';
  let T = {};
  /** Every word on the screen in lang; right to left for Urdu and Arabic. */
  function words() {
    const w = W[lang] || W.en || {};
    T = { ...w, lead: (w.lead || {})[A.key] || A.en, go: A.full ? w.goFull : String(w.goOpen || 'Open {name}').replace('{name}', A.name), hint: A.full ? w.hintFull : w.hintId };
    // Right to left: "Sign in →" points the other way (as in the apps).
    if (w.dir === 'rtl' && T.go) T.go = T.go.replace(/[←→]/g, (x) => (x === '←' ? '→' : '←'));
    const root = document.documentElement;
    if (root) { root.lang = lang; root.dir = w.dir || 'ltr'; }
    for (const k of ['lead', 'lbl', 'go', 'hint', 'help', 'privacy', 'terms', 'demo', 'demoHint', 'lem', 'lpw']) if (T[k] && $(k)) $(k).textContent = T[k];
    if (T.ph && $('id')) $('id').placeholder = T.ph;
    if (T.pwPh && $('pw')) $('pw').placeholder = T.pwPh;
    // rssmart.org in the same language: the help centre in all of them, the legal pages in English and Malay.
    const site = 'https://rssmart.org/';
    if ($('help')) $('help').href = site + (lang === 'en' ? '' : lang + '/') + 'help/';
    for (const k of ['privacy', 'terms']) if ($(k)) $(k).href = site + (lang === 'ms' ? 'ms/' : '') + k + '/';
    const l = $('langNow'); if (l) l.textContent = w.native || lang;
  }
  words();
  // 🌐 the language menu: every language, each in its own words; the company's system then opens in it.
  const sel = $('lang');
  if (sel && sel.appendChild) {
    for (const [code, w] of Object.entries(W)) {
      const o = document.createElement('option');
      o.value = code; o.textContent = w.native; if (code === lang) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => {
      if (!W[sel.value]) return;
      lang = sel.value;
      try { localStorage.setItem('stfm_lang', lang); } catch (e) { /* storage off */ }
      words();
    });
  }
  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  const target = (id) => {
    if (A.key === 'shop') return `https://${id}-shop.web.app/`;
    if (A.key === 'pos') return `${A.pos}/login?c=${encodeURIComponent(id)}`;
    return `https://${id}-app.web.app/${A.key === 'erp' ? 'portal/' : ''}`;
  };
  // Someone pasting their whole address: keep only the id.
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/-(app|shop)\.web\.app.*$/, '').replace(/[/?#\s].*$/, '');
  const say = (msg) => { $('err').textContent = msg; $('err').hidden = !msg; };
  const busy = (msg) => { const b = $('busy'); if (b) { b.textContent = msg || ''; b.hidden = !msg; } const g = $('go'); if (g) g.disabled = !!msg; };
  const C = window.Capacitor;
  const U = C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.CapacitorUpdater;

  /**
   * Full apps: the company's complete system onto the phone, then open it.
   * login: {e, p} handed over once (same tab, read and deleted by the sign-in screen).
   */
  async function install(id, login) {
    const base = `https://${id}-app.web.app/ota/`;
    if (!U) { location.href = target(id); return; } // not inside the app (a browser): the website
    busy(T.get);
    try {
      let m;
      try {
        const r = await fetch(base + 'latest.json?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) throw new Error('none');
        m = await r.json();
      } catch (e) { throw new Error(T.none); }
      if (!m || !m.version || !m.url) throw new Error(T.none);
      const info = await C.Plugins.App.getInfo();
      if ((parseInt(info.build, 10) || 0) < (m.minNativeBuild || 0)) throw new Error(T.old);
      const b = await U.download({ url: new URL(m.url, base).href, version: m.version, checksum: m.checksum });
      try {
        localStorage.setItem('rs_company', id);
        // The company's system opens in the language of this screen.
        if (lang !== 'en' && !stored()) localStorage.setItem('stfm_lang', lang);
        if (A.key === 'erp') localStorage.setItem('rs_open', 'portal'); else localStorage.removeItem('rs_open');
        localStorage.setItem('stfm_ota_pending', 'null');
        if (login) sessionStorage.setItem('stfm_handoff', JSON.stringify({ e: login.e, p: login.p, at: Date.now() }));
      } catch (e) { /* storage off */ }
      await U.set({ id: b.id }); // reloads into the company's own system
    } catch (e) {
      busy('');
      say(e && e.message && /^[A-Z]/.test(e.message) && e.message !== 'none' ? e.message : T.fail);
    }
  }

  const open = (id, login) => {
    if (navigator.onLine === false) { say(T.off); return; }
    if (A.full) return install(id, login);
    location.href = target(id);
  };
  try { const last = localStorage.getItem('rs_company'); if (last && ID.test(last)) $('id').value = last; } catch (e) { /* storage off */ }
  /** The company of a staff email, from rssmart.org ('' when not found). */
  async function findCompany(email) {
    const data = new TextEncoder().encode('rssmart-directory:' + email.trim().toLowerCase());
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const r = await fetch('https://rssmart.org/api/directory/find?h=' + h, { cache: 'no-store' });
    if (r.status === 429) throw new Error(T.slow);
    if (!r.ok) return '';
    const j = await r.json();
    const c = (j.companies || [])[0] || '';
    return ID.test(c) ? c : '';
  }
  const coBox = $('coBox');
  const askId = () => { if (coBox) coBox.hidden = false; };
  $('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    let login = null;
    if (A.full) {
      login = { e: String($('em').value || '').trim(), p: String($('pw').value || '') };
      if (!login.e || !login.p) { say(T.need); (login.e ? $('pw') : $('em')).focus(); return; }
    }
    let id = clean($('id').value);
    if (A.full && (!coBox || coBox.hidden || !id)) {
      // The company from the email; the company ID box only when it is not found.
      if (navigator.onLine === false) { say(T.off); return; }
      say(''); busy(T.find);
      try { id = await findCompany(login.e); } catch (x) { busy(''); say(x && x.message && /^[A-Z]/.test(x.message) ? x.message : T.off); return; }
      busy('');
      if (!id) { askId(); say(T.notFound); $('id').focus(); return; }
    }
    if (!ID.test(id)) { say(T.bad); $('id').focus(); return; }
    say('');
    try { localStorage.setItem('rs_company', id); } catch (x) { /* storage off */ }
    return open(id, login);
  });
  // The live demo company (all features, wiped every night): signed in as a sample user.
  const DEMO = { sales: '/?demo=rep', erp: '/portal/?demo=owner' };
  const d = $('demo');
  if (d) d.addEventListener('click', (e) => {
    e.preventDefault();
    if (navigator.onLine === false) { say(T.off); return; }
    if (A.full && U) return install(A.demo, null); // its sign-in screen has one-tap demo sign-in
    location.href = A.key === 'shop' ? `https://${A.demo}-shop.web.app/` : `https://${A.demo}-app.web.app${DEMO[A.key]}`;
  });
})();
