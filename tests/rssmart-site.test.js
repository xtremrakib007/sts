// The RS SMART SOLUTIONS website (rssmart-site/): it builds, every
// placeholder is filled, and its prices are the sign-up page's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const site = require('../rssmart-site/build.js');
const prices = require('../saas/prices.json');

test('the website builds with every placeholder filled and the sign-up prices', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\{\{|<!--if:/, 'nothing left unfilled');
  for (const id of ['sales', 'erp', 'pos', 'shop', 'whatsapp']) {
    assert.match(html, new RegExp(`RM ${prices.products[id].prices.MYR.month}<`), id);
  }
  assert.match(html, /RS SMART SOLUTIONS/);
  for (const f of ['style.css', 'site.js', 'favicon.ico', 'apple-touch-icon.png', 'img/logo-96.png', 'img/og.jpg', 'privacy.html', 'robots.txt', 'sitemap.xml']) assert.ok(fs.existsSync(path.join(out, f)), f);
  const all5 = site.pack(['sales', 'erp', 'pos', 'shop', 'whatsapp']);
  assert.equal(all5.net, all5.list * (1 - prices.bundles['5'] / 100), 'bundle discount as on the sign-up page');
});

test('without a sign-up address the buttons go to the contact form; values are escaped', () => {
  const ctx = site.values();
  assert.ok(ctx.v.SIGNUP === '#contact' || /^https:\/\//.test(ctx.v.SIGNUP));
  const out = site.render('<a href="{{SIGNUP}}">{{COMPANY}}</a><!--if:nope-->x<!--/if-->', { v: { SIGNUP: '#contact', COMPANY: 'A&B <x>' }, has: {} });
  assert.equal(out, '<a href="#contact">A&amp;B &lt;x&gt;</a>');
  assert.throws(() => site.render('{{MISSING}}', { v: {}, has: {} }), /No value/);
});

test('Cloudflare worker serves every built file', () => {
  const { workerSource } = require('../rssmart-site/deploy-cloudflare.js');
  const src = workerSource([
    { rel: '/index.html', ext: '.html', mod: 'f0.txt' },
    { rel: '/img/a.webp', ext: '.webp', mod: 'f1.bin' },
  ]);
  assert.match(src, /import f0 from "\.\/f0\.txt"/);
  assert.match(src, /"\/img\/a\.webp": \[f1, "image\/webp"\]/);
  assert.match(src, /X-Content-Type-Options/);
});

// ── Demo requests API (rssmart-site/worker/api.js), run against SQLite standing in for D1 ──
function fakeD1() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, vals = []) => ({
    bind: (...v) => stmt(sql, v),
    first: async () => db.prepare(sql).get(...vals) || null,
    all: async () => ({ results: db.prepare(sql).all(...vals) }),
    run: async () => { const r = db.prepare(sql).run(...vals); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } }; },
  });
  return { prepare: (sql) => stmt(sql), exec: (sql) => db.exec(sql) };
}

async function apiEnv() {
  const api = await import('../rssmart-site/worker/api.js');
  const DB = fakeD1();
  for (const sql of api.SCHEMA) DB.exec(sql);
  const env = { DB, LEADS_PASSWORD: 'open sesame' };
  const ctx = { waitUntil: () => {} };
  const call = (p, { method = 'GET', body, ip = '1.2.3.4', cookie } = {}) => api.handleApi(new Request(`https://rssmart.org${p}`, {
    method, body: body && JSON.stringify(body),
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), 'CF-Connecting-IP': ip, ...(cookie ? { Cookie: cookie } : {}) },
  }), env, ctx);
  return { api, env, call };
}

test('demo request: checked, saved, listed and updated behind the password', async () => {
  const { api, call } = await apiEnv();
  assert.equal(api.waNumber('012-345 6789'), '60123456789');
  assert.ok(api.validateLead({ name: 'A', company: 'Kedai', phone: '0123456789' }).error);
  assert.ok(api.validateLead({ name: 'Ali', company: 'Kedai', phone: 'call me' }).error);
  assert.equal(api.validateLead({ name: 'Ali', company: 'Kedai', phone: '0123456789', interest: '<script>' }).lead.interest, 'Everything');

  const good = { name: 'Ahmad Ali', company: 'Kedai Maju', phone: '012-345 6789', interest: 'RsSmart ERP', staff: '6–20', note: 'Van sales' };
  let r = await call('/api/demo', { method: 'POST', body: good });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).id, 1);
  r = await call('/api/demo', { method: 'POST', body: { ...good, website: 'http://spam' } });
  assert.equal((await r.json()).ok, true, 'a bot is told ok but nothing is saved');
  r = await call('/api/demo', { method: 'POST', body: { ...good, phone: 'x' } });
  assert.equal(r.status, 400);

  // Not JSON → refused (a form posted from another site cannot get in).
  r = await (await import('../rssmart-site/worker/api.js')).handleApi(new Request('https://rssmart.org/api/demo', { method: 'POST', body: 'name=a', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }), {}, {});
  assert.equal(r.status, 415);

  assert.equal((await call('/api/leads')).status, 401, 'the list needs the password');
  assert.equal((await call('/api/login', { method: 'POST', body: { password: 'nope' } })).status, 401);
  r = await call('/api/login', { method: 'POST', body: { password: 'open sesame' } });
  const cookie = r.headers.get('Set-Cookie').split(';')[0];
  assert.match(r.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Strict/);
  r = await call('/api/leads', { cookie });
  const d = await r.json();
  assert.equal(d.leads.length, 1);
  assert.equal(d.leads[0].company, 'Kedai Maju');
  assert.equal(d.leads[0].wa, '60123456789');
  assert.equal(d.leads[0].ip_hash, undefined, 'the visitor address is never sent back');
  assert.deepEqual(d.counts, { new: 1 });

  assert.equal((await call('/api/leads/1', { method: 'POST', body: { status: 'won!' }, cookie })).status, 400);
  r = await call('/api/leads/1', { method: 'POST', body: { status: 'booked', notes: 'Demo Tue 3pm' }, cookie });
  assert.equal(r.status, 200);
  const after = await (await call('/api/leads?status=booked', { cookie })).json();
  assert.equal(after.leads[0].notes, 'Demo Tue 3pm');
  assert.equal((await call('/api/leads/1', { method: 'POST', body: { status: 'lost' }, cookie: 'rs_leads=9999999999999.abc' })).status, 401);
});

test('demo request: at most 5 an hour from one address', async () => {
  const { call } = await apiEnv();
  const body = { name: 'Ali', company: 'Kedai', phone: '0123456789' };
  for (let i = 0; i < 5; i++) assert.equal((await call('/api/demo', { method: 'POST', body })).status, 200);
  assert.equal((await call('/api/demo', { method: 'POST', body })).status, 429);
  assert.equal((await call('/api/demo', { method: 'POST', body, ip: '5.6.7.8' })).status, 200);
});

test('the website form posts to the API and the leads page stays out of search', () => {
  const html = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/index.html'), 'utf8');
  assert.match(html, /name="website" tabindex="-1"/, 'honeypot');
  const js = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/site.js'), 'utf8');
  assert.match(js, /fetch\('\/api\/demo'/);
  assert.doesNotThrow(() => new Function(js), 'site.js parses (no clashing names)');
  assert.match(fs.readFileSync(path.join(__dirname, '../rssmart-site/src/leads.html'), 'utf8'), /noindex/);
  const { build } = require('../rssmart-site/build.js');
  const out = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rs-'));
  build(out);
  assert.match(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8'), /Disallow: \/leads/);
});

test('demo request: when the spam check cannot load, the request is kept but marked', async () => {
  const { env, call } = await apiEnv();
  env.TURNSTILE_SECRET = 'x';
  const body = { name: 'Ali', company: 'Kedai', phone: '0123456789' };
  assert.equal((await call('/api/demo', { method: 'POST', body })).status, 200);
  assert.equal((await call('/api/demo', { method: 'POST', body })).status, 200);
  assert.equal((await call('/api/demo', { method: 'POST', body })).status, 429, 'only 2 an hour without the check');
  const cookie = (await call('/api/login', { method: 'POST', body: { password: 'open sesame' } })).headers.get('Set-Cookie').split(';')[0];
  const d = await (await call('/api/leads', { cookie })).json();
  assert.equal(d.leads[0].verified, 0);
});

// ── Bahasa Melayu (/ms/) ──
test('Bahasa Melayu: every English line on the page has Malay words, and /ms/ is built from them', () => {
  const src = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/index.html'), 'utf8');
  const ms = site.LANGS.find((L) => L.lang === 'ms');
  assert.ok(ms, 'rssmart-site/i18n/ms.js');
  assert.deepEqual(site.untranslated(src, ms), [], 'add these to rssmart-site/i18n/ms.js (TEXT, or KEEP for names)');
  for (const [k, v] of Object.entries(ms.TEXT)) {
    assert.ok(v.trim(), `empty Malay for "${k}"`);
    const parts = (s) => (s.match(/\{\{\w+\}\}/g) || []).sort().join();
    assert.equal(parts(v), parts(k), `"${k}" keeps its {{values}}`);
  }
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ms-')));
  const en = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  const bm = fs.readFileSync(path.join(out, 'ms', 'index.html'), 'utf8');
  assert.match(bm, /<html lang="ms">/);
  assert.match(bm, /<title>RsSmart oleh RS SMART SOLUTIONS/);
  assert.match(bm, /Mulakan percubaan percuma \d+ hari/);
  assert.match(bm, /<link rel="canonical" href="https:\/\/[^"]+\/ms\/">/);
  assert.match(bm, /<a class="lang" href="\/" hreflang="en"[^>]*><span class="lang-s">EN<\/span><span class="lang-l">English<\/span><\/a>/);
  assert.match(en, /<a class="lang" href="\/ms\/" hreflang="ms"[^>]*><span class="lang-s">BM<\/span><span class="lang-l">Bahasa Melayu<\/span><\/a>/);
  for (const page of [en, bm]) assert.match(page, /<link rel="alternate" hreflang="ms" href="https:\/\/[^"]+\/ms\/">/);
  assert.doesNotMatch(bm, /\{\{\w+\}\}/, 'every value filled');
  // From /ms/ the files load from the site's root
  assert.match(bm, /href="\/style\.css"/);
  assert.match(bm, /src="\/site\.js"/);
  assert.match(bm, /src="\/img\/hero-warehouse\.webp"/);
  assert.doesNotMatch(bm, /\s(?:src|href)="(?!https?:|#|mailto:|tel:|\/)[^"]/);
  // The form still sends the English product name the server knows
  assert.match(bm, /<option value="Everything">Semua<\/option>/);
  assert.match(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), /\/ms\/<\/loc>/);
});

test('Bahasa Melayu: the form and its server answer in Malay; /ms goes to /ms/', async () => {
  const js = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/site.js'), 'utf8');
  assert.match(js, /document\.documentElement\.lang === 'ms'/);
  assert.match(js, /d\.lang = MS \? 'ms' : 'en'/);
  const { call } = await apiEnv();
  let r = await call('/api/demo', { method: 'POST', body: { name: 'A', company: 'Kedai', phone: '0123456789', lang: 'ms' } });
  assert.equal((await r.json()).error, 'Sila masukkan nama anda.');
  r = await call('/api/demo', { method: 'POST', body: { name: 'A', company: 'Kedai', phone: '0123456789' } });
  assert.equal((await r.json()).error, 'Please enter your name.');
  const { workerSource } = require('../rssmart-site/deploy-cloudflare.js');
  assert.match(workerSource([{ rel: '/ms/index.html', ext: '.html', mod: 'f0.txt' }]), /FILES\[p \+ '\/index\.html'\]\) \{ url\.pathname = p \+ '\/'; return Response\.redirect/);
});
