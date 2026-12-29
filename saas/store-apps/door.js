// RsSmart store apps (saas/store-app.js): the company ID → that company's own system.
// Only <id>-app.web.app, <id>-shop.web.app or the RsPOS address are ever opened.
(function () {
  'use strict';
  const A = window.APP;
  const ms = /^ms\b/i.test(navigator.language || '');
  const T = ms ? {
    lead: A.ms, lbl: 'ID syarikat anda', go: 'Buka ' + A.name, hint: 'Ada dalam mesej alu-aluan daripada RS SMART SOLUTIONS: alamat sistem anda tanpa “-app.web.app”.',
    bad: 'Huruf kecil, nombor atau sengkang, 3–20 aksara, bermula dengan huruf.', off: 'Tiada sambungan internet. Sambung dan cuba lagi.',
    help: 'Bantuan', privacy: 'Privasi', terms: 'Terma', demo: '▶ Cuba demo', demoHint: 'Belum ada akaun? Syarikat contoh dengan setiap ciri, dipadam setiap malam.', ph: 'cth. satulink',
  } : { bad: 'Lower-case letters, digits or dashes, 3–20 characters, starting with a letter.', off: 'No internet connection. Connect and try again.' };
  const $ = (id) => document.getElementById(id);
  for (const k of ['lead', 'lbl', 'go', 'hint', 'help', 'privacy', 'terms', 'demo', 'demoHint']) if (T[k] && $(k)) $(k).textContent = T[k];
  if (T.ph) $('id').placeholder = T.ph;
  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  const target = (id) => {
    if (A.key === 'shop') return `https://${id}-shop.web.app/`;
    if (A.key === 'pos') return `${A.pos}/login?c=${encodeURIComponent(id)}`;
    return `https://${id}-app.web.app/${A.key === 'erp' ? 'portal/' : ''}`;
  };
  // Someone pasting their whole address: keep only the id.
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/-(app|shop)\.web\.app.*$/, '').replace(/[/?#\s].*$/, '');
  const open = (id) => {
    if (navigator.onLine === false) { $('err').textContent = T.off; $('err').hidden = false; return; }
    location.href = target(id);
  };
  try { const last = localStorage.getItem('rs_company'); if (last && ID.test(last)) $('id').value = last; } catch (e) { /* storage off */ }
  $('f').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = clean($('id').value);
    if (!ID.test(id)) { $('err').textContent = T.bad; $('err').hidden = false; $('id').focus(); return; }
    $('err').hidden = true;
    try { localStorage.setItem('rs_company', id); } catch (x) { /* storage off */ }
    open(id);
  });
  // The live demo company (all features, wiped every night): signed in as a sample user.
  const DEMO = { sales: '/?demo=rep', erp: '/portal/?demo=owner' };
  const d = $('demo');
  if (d) d.addEventListener('click', (e) => {
    e.preventDefault();
    if (navigator.onLine === false) { $('err').textContent = T.off; $('err').hidden = false; return; }
    location.href = A.key === 'shop' ? `https://${A.demo}-shop.web.app/` : `https://${A.demo}-app.web.app${DEMO[A.key]}`;
  });
})();
