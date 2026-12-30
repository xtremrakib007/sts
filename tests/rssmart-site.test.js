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
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /\{\{|<!--if:/, 'nothing left unfilled');
  const html = fs.readFileSync(path.join(out, 'pricing', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\{\{|<!--if:/, 'nothing left unfilled');
  for (const id of ['sales', 'erp', 'pos', 'shop', 'whatsapp']) {
    assert.match(html, new RegExp(`<span data-m="CUR">RM</span> <span data-m="P_${id}">${prices.products[id].prices.MYR.month}</span>`), id);
  }
  assert.match(html, /RS SMART SOLUTIONS/);
  for (const f of ['style.css', 'site.js', 'favicon.ico', 'apple-touch-icon.png', 'img/logo-96.png', 'img/og.jpg', 'privacy.html', 'privacy/index.html', 'terms/index.html', 'refund/index.html', 'console/index.html', 'robots.txt', 'sitemap.xml']) assert.ok(fs.existsSync(path.join(out, f)), f);
  const all5 = site.pack(['sales', 'erp', 'pos', 'shop', 'whatsapp']);
  assert.equal(all5.net, all5.list * (1 - prices.bundles['5'] / 100), 'bundle discount as on the sign-up page');
});

test('the sign-up buttons go to the site\'s own sign-up page; values are escaped', () => {
  const ctx = site.values();
  assert.equal(ctx.v.SIGNUP, '/signup/');
  assert.equal(site.values({ ...JSON.parse(fs.readFileSync(path.join(__dirname, '../rssmart-site/site.json'), 'utf8')), signupApi: 'https://saas-control.web.app/' }).v.SIGNUP_API, 'https://saas-control.web.app');
  assert.equal(site.values({ signupApi: 'javascript:alert(1)' }).v.SIGNUP_API, '', 'only an https address');
  const out = site.render('<a href="{{SIGNUP}}">{{COMPANY}}</a><!--if:nope-->x<!--/if-->', { v: { SIGNUP: '#contact', COMPANY: 'A&B <x>' }, has: {} });
  assert.equal(out, '<a href="#contact">A&amp;B &lt;x&gt;</a>');
  assert.throws(() => site.render('{{MISSING}}', { v: {}, has: {} }), /No value/);
});

test('Cloudflare worker: pages from its modules, videos from KV with byte ranges, API first; /ms goes to /ms/', async () => {
  const { workerSource } = require('../rssmart-site/deploy-cloudflare.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-worker-'));
  const files = [{ rel: '/index.html', ext: '.html', mod: 'f0.txt', body: 'home' }, { rel: '/ms/index.html', ext: '.html', mod: 'f1.txt', body: 'malay' }, { rel: '/img/a.webp', ext: '.webp', mod: 'f2.bin', body: 'IMG' }];
  const media = [{ rel: '/video/a.mp4', ext: '.mp4', key: 'v:/video/a.mp4:abc' }];
  let src = workerSource(files, media);
  assert.match(src, /"\/img\/a\.webp": \[f2, "image\/webp"\]/);
  assert.doesNotMatch(src, /import f\d+ from "\.\/f\d+\.bin";\n.*mp4/, 'videos are not packed into the Worker');
  for (const f of files) { src = src.replace(`"./${f.mod}"`, `"./${f.mod}.mjs"`); fs.writeFileSync(path.join(dir, `${f.mod}.mjs`), `export default ${JSON.stringify(f.body)};`); }
  fs.writeFileSync(path.join(dir, 'worker.mjs'), src.replace('"./api.js"', '"./api.mjs"'));
  fs.writeFileSync(path.join(dir, 'api.mjs'), "export async function handleApi(req) { return new URL(req.url).pathname === '/api/x' ? new Response('api') : null; }");
  const worker = (await import(path.join(dir, 'worker.mjs'))).default;
  const video = new TextEncoder().encode('0123456789').buffer;
  const env = { MEDIA: { get: async (k, o) => (k === 'v:/video/a.mp4:abc' && o.type === 'arrayBuffer' ? video : null) } };
  const go = (p, init) => worker.fetch(new Request(`https://rssmart.org${p}`, init), env, {});
  assert.equal(await (await go('/api/x')).text(), 'api');
  let r = await go('/');
  assert.equal(r.status, 200); assert.equal(await r.text(), 'home');
  assert.equal(r.headers.get('X-Frame-Options'), 'DENY');
  r = await go('/ms');
  assert.equal(r.status, 301); assert.equal(r.headers.get('Location'), 'https://rssmart.org/ms/');
  assert.equal(await (await go('/ms/')).text(), 'malay');
  // the whole video, then the ranges Safari asks for
  r = await go('/video/a.mp4');
  assert.equal(r.status, 200); assert.equal(r.headers.get('Content-Type'), 'video/mp4'); assert.equal(r.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(await r.text(), '0123456789');
  r = await go('/video/a.mp4', { headers: { Range: 'bytes=0-1' } });
  assert.equal(r.status, 206); assert.equal(r.headers.get('Content-Range'), 'bytes 0-1/10'); assert.equal(await r.text(), '01');
  r = await go('/video/a.mp4', { headers: { Range: 'bytes=7-' } });
  assert.equal(await r.text(), '789'); assert.equal(r.headers.get('Content-Range'), 'bytes 7-9/10');
  r = await go('/video/a.mp4', { headers: { Range: 'bytes=-3' } });
  assert.equal(await r.text(), '789');
  assert.equal((await go('/video/a.mp4', { headers: { Range: 'bytes=20-' } })).status, 416);
  assert.equal(r.headers.get('Cache-Control'), 'public, max-age=2592000');
  // a page that is not there: the home page, as a 404
  r = await go('/nope.html');
  assert.equal(r.status, 404); assert.equal(await r.text(), 'home');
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
  return { prepare: (sql) => stmt(sql), exec: (sql) => db.exec(sql), batch: async (list) => { db.exec('BEGIN'); try { for (const x of list) await x.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } } };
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
  const html = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/contact.html'), 'utf8');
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
  const ms = site.LANGS.find((L) => L.lang === 'ms');
  assert.ok(ms, 'rssmart-site/i18n/ms.js');
  for (const f of Object.keys(site.PAGES)) {
    const src = site.withParts(fs.readFileSync(path.join(__dirname, '../rssmart-site/src', f), 'utf8'), site.PAGES[f]);
    assert.deepEqual(site.untranslated(src, ms), [], `${f}: add these to rssmart-site/i18n/ms.js (TEXT, or KEEP for names)`);
  }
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
  // The language menu: the current language's label, then every language.
  assert.match(bm, /<summary class="lang" aria-label="Bahasa: Bahasa Melayu"><svg[^]*?<\/svg><span class="lang-s">BM<\/span><span class="lang-l">Bahasa Melayu<\/span>/);
  assert.match(bm, /<a href="\/" hreflang="en"><span class="lang-n" lang="en" dir="ltr">English<\/span>/);
  assert.match(en, /<summary class="lang" aria-label="Language: English"><svg[^]*?<\/svg><span class="lang-s">EN<\/span><span class="lang-l">English<\/span>/);
  assert.match(en, /<a href="\/" hreflang="en" aria-current="true">[^]*?<svg class="lang-t"/, 'the current language is ticked');
  assert.match(en, /<span class="lang-n" lang="ar" dir="rtl">العربية<\/span><span class="lang-e" lang="en">Arabic<\/span><span class="lang-c" dir="ltr">AR<\/span>/, 'each language in its own script, with its English name');
  assert.match(en, /<a href="\/ms\/" hreflang="ms"><span class="lang-n" lang="ms" dir="ltr">Bahasa Melayu<\/span>/);
  for (const page of [en, bm]) assert.match(page, /<link rel="alternate" hreflang="ms" href="https:\/\/[^"]+\/ms\/">/);
  assert.doesNotMatch(bm, /\{\{\w+\}\}/, 'every value filled');
  // From /ms/ the files load from the site's root
  assert.match(bm, /href="\/style\.css"/);
  assert.match(bm, /src="\/site\.js"/);
  assert.match(bm, /src="\/img\/hero-warehouse\.webp"/);
  assert.doesNotMatch(bm, /\s(?:src|href)="(?!https?:|#|mailto:|tel:|\/)[^"]/);
  // The form still sends the English product name the server knows
  assert.match(fs.readFileSync(path.join(out, 'ms', 'contact', 'index.html'), 'utf8'), /<option value="Everything">Semua<\/option>/);
  assert.match(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), /\/ms\/<\/loc>/);
});

test('Bahasa Melayu: the form and its server answer in Malay', async () => {
  const js = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/site.js'), 'utf8');
  assert.match(js, /document\.documentElement\.lang === 'ms'/);
  assert.match(js, /d\.lang = MS \? 'ms' : 'en'/);
  const { call } = await apiEnv();
  let r = await call('/api/demo', { method: 'POST', body: { name: 'A', company: 'Kedai', phone: '0123456789', lang: 'ms' } });
  assert.equal((await r.json()).error, 'Sila masukkan nama anda.');
  r = await call('/api/demo', { method: 'POST', body: { name: 'A', company: 'Kedai', phone: '0123456789' } });
  assert.equal((await r.json()).error, 'Please enter your name.');
});

// ── App videos in 3D devices (rssmart-site/video/) ──
test('app videos: every video the page plays exists for English and Malay, as MP4, WebM and a still', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-vid-')));
  for (const [page, lang] of [['', 'en'], ['ms', 'ms']]) {
    // the hero laptop and phone on the home page, the five products on /products/
    const html = ['', 'products'].map((p) => fs.readFileSync(path.join(out, page, p, 'index.html'), 'utf8')).join('');
    const vids = [...html.matchAll(/<video ([^>]*)>/g)].map((m) => m[1]);
    assert.ok(vids.length >= 7, `${page || 'en'}: hero laptop + phone and five products`);
    for (const attrs of vids) {
      assert.match(attrs, /\bmuted\b/); assert.match(attrs, /\bplaysinline\b/); assert.match(attrs, /preload="none"/);
      const src = attrs.match(/data-src="\/video\/([a-z]+)-([a-z]+)\.mp4"/);
      assert.ok(src, attrs);
      assert.equal(src[2], lang, `${page} plays the ${lang} video`);
      for (const ext of ['mp4', 'webm', 'webp']) assert.ok(fs.existsSync(path.join(out, 'video', `${src[1]}-${lang}.${ext}`)), `${src[1]}-${lang}.${ext}`);
      assert.match(attrs, new RegExp(`poster="/video/${src[1]}-${lang}\\.webp"`));
    }
  }
  const total = fs.readdirSync(path.join(out, 'video')).reduce((s, f) => s + fs.statSync(path.join(out, 'video', f)).size, 0);
  assert.ok(total < 8 * 1024 * 1024, `videos stay small (${Math.round(total / 1024)} kB)`);
  const js = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/site.js'), 'utf8');
  assert.match(js, /canPlayType\('video\/mp4/, 'WebM where MP4 cannot play');
  assert.match(js, /IntersectionObserver[\s\S]{0,300}v\.pause\(\)/, 'videos pause off screen');
  // every scene the recorder knows is drawn by scenes.html
  const scenes = fs.readFileSync(path.join(__dirname, '../rssmart-site/video/scenes.html'), 'utf8');
  for (const sc of ['erp', 'sales', 'pos', 'shop', 'wa']) assert.match(scenes, new RegExp(`function ${sc}\\(\\)`));
});


// ── Sign-up on rssmart.org (/signup/) ──
test('sign-up page: built in English and Malay, with the platform\'s prices and rules, linked from the home page', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-su-')));
  const en = fs.readFileSync(path.join(out, 'signup', 'index.html'), 'utf8');
  const bm = fs.readFileSync(path.join(out, 'ms', 'signup', 'index.html'), 'utf8');
  for (const page of [en, bm]) {
    assert.doesNotMatch(page, /\{\{\w+\}\}|<!--if:/);
    assert.match(page, /<script src="\/signup\/billing\.js" defer><\/script>/);
    assert.match(page, /<script src="\/signup\.js" defer><\/script>/);
    assert.match(page, /data-api=""/, 'no platform yet: sign-ups are saved as requests');
    assert.doesNotMatch(page, /\s(?:src|href)="(?!https?:|#|mailto:|tel:|\/)[^"]/);
  }
  assert.match(bm, /<html lang="ms">/);
  assert.match(bm, /<h1>Bina pakej anda<\/h1>/);
  assert.match(bm, /<a href="\/signup\/" hreflang="en"/);
  assert.match(en, /<a href="\/ms\/signup\/" hreflang="ms"/);
  assert.match(en, /<link rel="canonical" href="https:\/\/[^"]+\/signup\/">/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'signup', 'prices.json'), 'utf8')), prices, 'the same prices as the platform');
  assert.equal(fs.readFileSync(path.join(out, 'signup', 'billing.js'), 'utf8'), fs.readFileSync(path.join(__dirname, '../saas/billing/billing.js'), 'utf8'));
  const home = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.match(home, /href="\/signup\/">Free trial</);
  assert.match(fs.readFileSync(path.join(out, 'pricing', 'index.html'), 'utf8'), /href="\/signup\/\?p=sales,erp,whatsapp"/);
  assert.match(fs.readFileSync(path.join(out, 'ms', 'pricing', 'index.html'), 'utf8'), /href="\/ms\/signup\/\?p=sales,erp,pos,shop,whatsapp"/);
  assert.match(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), /\/signup\/<\/loc>.*\/ms\/signup\/<\/loc>/);
  const js = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/signup.js'), 'utf8');
  assert.match(js, /fetch\(`\$\{API\}\/api\/signup`/, 'with a platform: its sign-up, then payment');
  assert.match(js, /fetch\('\/api\/signup-request'/, 'without: a request saved here');
  assert.match(js, /\/\^https:\\\/\\\/\/\.test\(j\.payUrl/, 'only an https payment page');
});

test('sign-up request: checked, saved with the demo requests as "Sign-up", you are told, Malay errors', async () => {
  const { api, call } = await apiEnv();
  const good = { contact: 'Aiman', name: 'Kedai Maju Sdn Bhd', short: 'kmsb', id: 'kedaimaju', phone: '012-345 6789', email: 'aiman@example.com',
    country: 'MY', period: 'year', products: ['sales', 'erp', 'whatsapp', 'bogus', 'sales'], staff: '30', color: '#2563eb', domain: 'kedaimaju.my', total: 'RM 6,274.50 / year' };
  const v = api.validateSignup(good);
  assert.equal(v.lead.interest, 'Sign-up: Sales + ERP + WhatsApp');
  assert.equal(v.lead.company, 'Kedai Maju Sdn Bhd');
  assert.equal(v.lead.name, 'Aiman');
  assert.match(v.lead.note, /^Sign-up · yearly · RM 6,274\.50 \/ year\nCompany id: kedaimaju · short name KMSB · MY\nProducts: sales\+erp\+whatsapp\nApps: RsSmart apps\nDomain: kedaimaju\.my\nColour: #2563eb$/);
  // Own branding (one-time fee) is noted, and the console's set-up link carries it.
  const own = api.validateSignup({ ...good, branding: true });
  assert.match(own.lead.note, /\nApps: own branding\n/);
  assert.equal(api.signupSetup({ ...own.lead, created_at: '2026-12-01T00:00:00Z' }).branding, true);
  assert.equal(api.signupSetup({ ...v.lead, created_at: '2026-12-01T00:00:00Z' }).branding, undefined, 'RsSmart apps: no branding');
  assert.match(api.leadText(v.lead, 9), /^✍️ New sign-up #9\nKedai Maju Sdn Bhd — Aiman/);
  assert.equal(api.validateSignup({ ...good, products: [] }).error, 'Please choose at least one product.');
  assert.match(api.validateSignup({ ...good, id: '9lives' }).error, /^Company id/);
  assert.match(api.validateSignup({ ...good, short: 'X' }).error, /^Short name/);
  assert.equal(api.validateSignup({ ...good, email: '' }).error, 'Please check the email address.', 'an email is needed to send the sign-in');
  assert.ok(api.validateSignup({ ...good, website: 'x' }).spam);

  let r = await call('/api/signup-request', { method: 'POST', body: good });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
  r = await call('/api/signup-request', { method: 'POST', body: { ...good, products: [], lang: 'ms' } });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'Sila pilih sekurang-kurangnya satu produk.');
  const cookie = (await call('/api/login', { method: 'POST', body: { password: 'open sesame' } })).headers.get('Set-Cookie').split(';')[0];
  const d = await (await call('/api/leads', { cookie })).json();
  assert.equal(d.leads[0].interest, 'Sign-up: Sales + ERP + WhatsApp');
  // "Set up this company": the console's New company form, read back from the request.
  const su = d.leads[0].setup;
  assert.deepEqual({ ...su, due: undefined }, { id: 'kedaimaju', name: 'Kedai Maju Sdn Bhd', short: 'KMSB', country: 'MY', domain: 'kedaimaju.my', plan: 'sales+erp+whatsapp:30', email: 'aiman@example.com', phone: '012-345 6789', due: undefined });
  assert.match(su.due, /^\d{4}-\d{2}-\d{2}$/);
});

test('set-up details: from a sign-up request (old ones too), none for a demo request; the requests page links to the console', async () => {
  const { api } = await apiEnv();
  const base = { interest: 'Sign-up: Sales + ERP + POS + Website + Wh', company: 'Kedai Maju Sdn Bhd', email: 'a@b.my', staff: '25', created_at: '2026-12-01T03:00:00Z' };
  // A newer note names the products, even when the interest was cut short at 40 characters.
  let su = api.signupSetup({ ...base, note: 'Sign-up · monthly\nCompany id: kedaimaju · short name KMSB · MY\nProducts: sales+erp+pos+shop+whatsapp' }, 14);
  assert.equal(su.plan, 'sales+erp+pos+shop+whatsapp:25');
  assert.equal(su.due, '2026-12-15', 'first payment when the free trial ends');
  // An older note: products from the interest.
  su = api.signupSetup({ ...base, interest: 'Sign-up: Sales + WhatsApp', staff: '', note: 'Sign-up · monthly\nCompany id: kedaimaju · short name KMSB' });
  assert.equal(su.plan, 'sales+whatsapp');
  assert.equal(su.country, 'MY');
  assert.equal(api.signupSetup({ interest: 'Everything', note: 'Company id: x' }), null, 'a demo request');
  const page = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/leads.html'), 'utf8');
  assert.match(page, /\/console\/#new\?/);
  assert.match(page, /encodeURIComponent\(v\)/);
});

test('legal pages: privacy, terms and refund in English and Malay, linked from the home and sign-up pages; old privacy address forwards', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  for (const p of ['privacy', 'terms', 'refund']) {
    for (const [dir, words] of [['', /Last updated: /], ['ms/', /Kemas kini terakhir: /]]) {
      const html = fs.readFileSync(path.join(out, dir, p, 'index.html'), 'utf8');
      assert.match(html, words, `${dir}${p}`);
      assert.doesNotMatch(html, /\{\{|<!--if:/, `${dir}${p}: nothing left unfilled`);
      assert.match(html, new RegExp(`href="/${dir}terms/"`), `${dir}${p}: links in its own language`);
    }
  }
  assert.match(fs.readFileSync(path.join(out, 'terms/index.html'), 'utf8'), /laws of Malaysia/);
  assert.match(fs.readFileSync(path.join(out, 'refund/index.html'), 'utf8'), /14 days of your first yearly payment/);
  assert.match(fs.readFileSync(path.join(out, 'privacy.html'), 'utf8'), /url=\/privacy\//);
  assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /href="\/terms\/"/);
  assert.match(fs.readFileSync(path.join(out, 'ms/signup/index.html'), 'utf8'), /href="\/ms\/refund\/"[^>]*>dasar bayaran balik/);
  const map = fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8');
  for (const u of ['/terms/', '/ms/refund/', '/privacy/']) assert.ok(map.includes(`https://rssmart.org${u}`), u);
  // The registration number shows only when set.
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'terms/index.html'), 'utf8'), /\(\)/);
  const withReg = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')), { ...JSON.parse(fs.readFileSync(path.join(__dirname, '../rssmart-site/site.json'), 'utf8')), regNo: '202601012345 (1234567-X)' });
  assert.match(fs.readFileSync(path.join(withReg, 'terms/index.html'), 'utf8'), /RS SMART SOLUTIONS \(202601012345 \(1234567-X\)\)/);
});

test('owner console at /console/: copied from saas/console, kept out of search, locked down', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  for (const f of ['index.html', 'lib.js']) assert.equal(fs.readFileSync(path.join(out, 'console', f), 'utf8'), fs.readFileSync(path.join(__dirname, '../saas/console', f), 'utf8'), f);
  assert.match(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8'), /Disallow: \/console\//);
  const src = fs.readFileSync(path.join(__dirname, '../rssmart-site/deploy-cloudflare.js'), 'utf8');
  assert.match(src, /p\.startsWith\('\/console\/'\)[^\n]*connect-src 'self' https:\/\/api\.github\.com/);
  assert.match(src, /name: 'TRIAL_DAYS'/);
});

test('help centre: one page of how-tos in English and Malay, linked from every page footer and the sitemap', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  const en = fs.readFileSync(path.join(out, 'help', 'index.html'), 'utf8');
  const ms = fs.readFileSync(path.join(out, 'ms', 'help', 'index.html'), 'utf8');
  for (const id of ['start', 'staff', 'products', 'invoice', 'app', 'printer', 'whatsapp', 'day', 'pay']) {
    assert.match(en, new RegExp(`<section id="${id}">`), id);
    assert.match(en, new RegExp(`href="#${id}"`), `${id} in the topics`);
  }
  assert.match(en, /<h1>Help centre<\/h1>/);
  assert.match(ms, /<h1>Pusat bantuan<\/h1>/);
  assert.match(ms, /<html lang="ms"/);
  assert.match(ms, /href="\/ms\/terms\/"/, 'Malay links stay in Malay');
  for (const html of [en, ms]) assert.doesNotMatch(html, /\{\{|<!--if:/);
  assert.match(en, new RegExp(`free trial lasts ${prices.trialDays} days`));
  assert.deepEqual(site.untranslated(fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/src/help.html'), 'utf8'), site.LANGS[0]), []);
  for (const p of ['index.html', 'privacy/index.html', 'terms/index.html', 'refund/index.html', 'signup/index.html']) {
    assert.match(fs.readFileSync(path.join(out, p), 'utf8'), /href="\/help\/"/, p);
  }
  assert.match(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), /\/help\/<\/loc>.*\/ms\/help\/<\/loc>/s);
});

test('contact emails: info@ for enquiries, support@ in the help centre and the owner messages', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  assert.match(fs.readFileSync(path.join(out, 'contact', 'index.html'), 'utf8'), /mailto:info@rssmart\.org/);
  assert.match(fs.readFileSync(path.join(out, 'help', 'index.html'), 'utf8'), /mailto:support@rssmart\.org/);
  const C = require('../saas/console/lib.js');
  assert.match(C.welcome({ company: { legalName: 'X' }, plan: {} }).text, /email support@rssmart\.org/);
});

test('referrals: ?ref on the sign-up page, kept on the request, shown on the requests page, passed to the console', async () => {
  const api = await import('../rssmart-site/worker/api.js');
  const good = { contact: 'Aiman', name: 'Kedai Maju Sdn Bhd', short: 'kmsb', id: 'kedaimaju', phone: '012-345 6789', email: 'aiman@example.com', country: 'MY', products: ['sales'] };
  const v = api.validateSignup({ ...good, ref: 'rahman' });
  assert.match(v.lead.note, /\nReferred by: rahman$/);
  assert.doesNotMatch(api.validateSignup({ ...good, ref: 'kedaimaju' }).lead.note, /Referred/, 'not by itself');
  assert.doesNotMatch(api.validateSignup({ ...good, ref: '<x>' }).lead.note, /Referred/);
  const setup = api.signupSetup({ ...v.lead, created_at: '2026-12-27T00:00:00Z' });
  assert.equal(setup.ref, 'rahman');
  assert.equal(api.signupSetup({ ...api.validateSignup(good).lead, created_at: '2026-12-27T00:00:00Z' }).ref, undefined);
  const js = fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/src/signup.js'), 'utf8');
  assert.match(js, /new URLSearchParams\(location\.search\)\.get\('ref'\)/);
  assert.match(js, /\.\.\.\(REF \? \{ ref: REF \} : \{\}\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/src/leads.html'), 'utf8'), /🎁 referred by/);
});

test('customer stories: only real entries from site.json, hidden when there are none, Malay where given, escaped', () => {
  const site0 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/site.json'), 'utf8'));
  assert.deepEqual([site0.testimonials, site0.caseStudies], [[], []], 'nothing made up on the live site');
  const out0 = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  assert.doesNotMatch(fs.readFileSync(path.join(out0, 'index.html'), 'utf8'), /id="stories"|<!--stories-->/);
  const withStories = { ...site0,
    testimonials: [{ quote: 'We invoice the same day <now>.', quote_ms: 'Kami membuat invois pada hari yang sama.', name: 'Aiman', role: 'Owner', company: 'Kedai Maju', logo: 'javascript:x' }, { quote: '', name: 'Empty' }],
    caseStudies: [{ company: 'Mini Mart Jaya', title: 'From paper to phones', title_ms: 'Dari kertas ke telefon', result: 'Orders 3x faster', text: 'Ten reps now take orders on the app.' }] };
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')), withStories);
  const en = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  const ms = fs.readFileSync(path.join(out, 'ms', 'index.html'), 'utf8');
  assert.match(en, /<section id="stories"[\s\S]*What our customers say[\s\S]*“We invoice the same day &lt;now&gt;\.”[\s\S]*<b>Aiman<\/b><span>Owner, Kedai Maju<\/span>[\s\S]*From paper to phones[\s\S]*Orders 3x faster[\s\S]*<\/section>\n<\/main>/);
  assert.doesNotMatch(en, /javascript:x|Empty/);
  assert.match(ms, /Apa kata pelanggan kami[\s\S]*Kami membuat invois pada hari yang sama\.[\s\S]*Dari kertas ke telefon/);
});

test('help: a search box on the help centre; ❓ Help in the Sales App and the ERP opens the topic for the page', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')));
  const en = fs.readFileSync(path.join(out, 'help', 'index.html'), 'utf8');
  assert.match(en, /<input class="help-search" id="helpQ" type="search" aria-label="Search the help"/);
  assert.match(fs.readFileSync(path.join(out, 'ms', 'help', 'index.html'), 'utf8'), /aria-label="Cari bantuan"/);
  assert.match(en, /<script src="\/help\.js" defer><\/script>/);
  assert.ok(fs.existsSync(path.join(out, 'help.js')));
  const SG = require('../js/setup-guide.js');
  assert.equal(SG.helpUrl('users', 'en'), 'https://rssmart.org/help/#staff');
  assert.equal(SG.helpUrl('myDay', 'ms'), 'https://rssmart.org/ms/help/#day');
  assert.equal(SG.helpUrl('somethingElse', 'bn'), 'https://rssmart.org/help/');
  const ids = [...fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/src/help.html'), 'utf8').matchAll(/<section id="(\w+)">/g)].map((m) => m[1]);
  for (const t of Object.values(SG.HELP_TOPICS)) assert.ok(ids.includes(t), `topic ${t} is on the help page`);
  const erp = fs.readFileSync(path.join(__dirname, '..', 'public/portal/index.html'), 'utf8');
  for (const [, t] of erp.match(/const _HELP_TOPICS = \{([^}]*)\}/)[1].matchAll(/'(\w+)'/g)) assert.ok(ids.includes(t), `ERP topic ${t}`);
  assert.match(erp, /onclick="openHelp\(\)" title="Help">❓/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'), /onclick="openHelp\(\)">❓ Help<\/button>/);
});

test('official doors: erp., sales., shop. and pos.rssmart.org open their door page; the id goes only to <id>-app/-shop.web.app', async () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rssmart-')), { ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/site.json'), 'utf8')), demoUrl: 'https://rssmart-demo-app.web.app', ownCompany: 'rssmart', posUrl: '' });
  for (const k of Object.keys(site.DOORS)) for (const p of [['go', k], ['ms', 'go', k]]) assert.ok(fs.existsSync(path.join(out, ...p, 'index.html')), p.join('/'));
  const erp = fs.readFileSync(path.join(out, 'go', 'erp', 'index.html'), 'utf8');
  assert.match(erp, /<h1><span aria-hidden="true">🏢<\/span> RsSmart ERP<\/h1>/);
  assert.match(erp, /href="https:\/\/rssmart-demo-app\.web\.app\/portal\/"/);
  assert.match(erp, /href="https:\/\/rssmart-app\.web\.app\/portal\/"[^>]*>🔑 RS SMART SOLUTIONS staff/);
  assert.match(erp, /<script src="\/door\.js" defer>/);
  assert.match(fs.readFileSync(path.join(out, 'ms', 'go', 'sales', 'index.html'), 'utf8'), /Buka Aplikasi Jualan saya/);
  const shop = fs.readFileSync(path.join(out, 'go', 'shop', 'index.html'), 'utf8');
  assert.doesNotMatch(shop, /live demo/, 'the demo has no shop');
  assert.match(shop, /href="https:\/\/rssmart-shop\.web\.app\/"/);
  const pos = fs.readFileSync(path.join(out, 'go', 'pos', 'index.html'), 'utf8');
  assert.match(pos, /sign-in link is in your welcome message/);
  assert.match(site.door('pos', { domain: 'rssmart.org', company: 'X', email: 'a@b.c', posUrl: 'https://rspos-x.web.app/' }, 'en'), /href="https:\/\/rspos-x\.web\.app"/);
  assert.doesNotMatch(site.door('erp', { domain: 'rssmart.org', company: 'X', email: 'a@b.c', ownCompany: 'Bad"id' }, 'en'), /staff/);
  // door.js: only ids, only *.web.app
  const js = fs.readFileSync(path.join(__dirname, '..', 'rssmart-site/src/door.js'), 'utf8');
  const loc = { href: '' }, store = {};
  const els = { doorForm: { addEventListener: (e, f) => { els.submit = f; } }, doorId: { value: '', focus() {} }, doorErr: { hidden: true } };
  const run = (key, value) => {
    els.doorId.value = value; loc.href = '';
    new Function('document', 'location', 'localStorage', js)({ getElementById: (id) => els[id], body: { dataset: { door: key } } }, loc, { getItem: (k) => store[k], setItem: (k, v) => { store[k] = v; } });
    els.doorId.value = value; els.submit({ preventDefault() {} });
    return loc.href;
  };
  assert.equal(run('erp', 'SatuLink'), 'https://satulink-app.web.app/portal/');
  assert.equal(run('sales', 'https://satulink-app.web.app/x'), 'https://satulink-app.web.app/');
  assert.equal(run('shop', 'satulink'), 'https://satulink-shop.web.app/');
  assert.equal(run('erp', 'evil.com/x'), '');
  assert.equal(els.doorErr.hidden, false);
  assert.equal(store.rs_company, 'satulink');
  // the Worker: erp.rssmart.org/ → /go/erp/, /ms/ → /ms/go/erp/, other paths untouched
  const { workerSource } = require('../rssmart-site/deploy-cloudflare.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-door-'));
  const files = [['/index.html', 'home'], ['/go/erp/index.html', 'erp door'], ['/ms/go/erp/index.html', 'pintu erp'], ['/style.css', 'css']].map(([rel, body], i) => ({ rel, ext: path.extname(rel), mod: `f${i}.txt`, body }));
  let src = workerSource(files, []);
  for (const f of files) { src = src.replace(`"./${f.mod}"`, `"./${f.mod}.mjs"`); fs.writeFileSync(path.join(dir, `${f.mod}.mjs`), `export default ${JSON.stringify(f.body)};`); }
  fs.writeFileSync(path.join(dir, 'worker.mjs'), src.replace('"./api.js"', '"./api.mjs"'));
  fs.writeFileSync(path.join(dir, 'api.mjs'), 'export async function handleApi() { return null; }');
  const worker = (await import(path.join(dir, 'worker.mjs'))).default;
  const get = async (u) => (await worker.fetch(new Request(u), {}, {})).text();
  assert.equal(await get('https://erp.rssmart.org/'), 'erp door');
  assert.equal(await get('https://erp.rssmart.org/ms/'), 'pintu erp');
  assert.equal(await get('https://erp.rssmart.org/style.css'), 'css');
  assert.equal(await get('https://rssmart.org/'), 'home');
  assert.equal(await get('https://erpx.rssmart.org/'), 'home');
  assert.match(fs.readFileSync(path.join(__dirname, '..', '.github/workflows/rssmart-site.yml'), 'utf8'), /CF_DOMAINS: rssmart\.org,www\.rssmart\.org,erp\.rssmart\.org,sales\.rssmart\.org,shop\.rssmart\.org,pos\.rssmart\.org/);
});

test('Cloudflare custom domains: a subdomain is attached in its parent zone', () => {
  const { zoneOf } = require('../rssmart-site/deploy-cloudflare.js');
  assert.equal(zoneOf('erp.rssmart.org'), 'rssmart.org');
  assert.equal(zoneOf('www.rssmart.org'), 'rssmart.org');
  assert.equal(zoneOf('rssmart.org'), 'rssmart.org');
  assert.equal(zoneOf('sales.satulinksolutions.com.my'), 'satulinksolutions.com.my');
});

// ── Staff directory (RsSmart apps: email → company), rssmart-site/worker/api.js ──
test('staff directory: a company lists only its own staff (Google-signed), one email one company, lookups limited', async () => {
  const { api, env } = await apiEnv();
  const nodeCrypto = require('node:crypto');
  const { privateKey, publicKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (claims, key = privateKey) => {
    const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' }), body = b64(claims);
    return `${head}.${body}.${nodeCrypto.sign('sha256', Buffer.from(head + '.' + body), key).toString('base64url')}`;
  };
  const fetchFn = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const now = Date.now();
  const claims = (email, extra = {}) => ({ iss: 'https://accounts.google.com', aud: api.DIRECTORY_AUDIENCE, exp: Math.floor(now / 1000) + 600, email, email_verified: true, ...extra });
  const ctx = { waitUntil: () => {}, directory: { fetchFn, now } };
  const sync = (token, hashes) => api.handleApi(new Request('https://rssmart.org/api/directory/sync', {
    method: 'POST', body: JSON.stringify({ hashes }), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } }), env, ctx);
  const find = async (email, ip = '9.9.9.9') => api.handleApi(new Request(`https://rssmart.org/api/directory/find?h=${await api.emailHash(email)}`, { headers: { 'CF-Connecting-IP': ip } }), env, ctx);

  // who may list: only <id>-app@appspot.gserviceaccount.com, signed by Google, for rssmart.org, not expired
  assert.equal(await api.companyOfToken(jwt(claims('satulink-app@appspot.gserviceaccount.com')), { fetchFn, now }), 'satulink');
  for (const bad of [jwt(claims('someone@gmail.com')), jwt(claims('satulink-app@appspot.gserviceaccount.com', { aud: 'https://x' })),
    jwt(claims('satulink-app@appspot.gserviceaccount.com', { exp: 1 })), jwt(claims('satulink-app@appspot.gserviceaccount.com'), nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), 'x.y']) {
    assert.equal(await api.companyOfToken(bad, { fetchFn, now }), null);
  }
  const satu = jwt(claims('satulink-app@appspot.gserviceaccount.com')), maju = jwt(claims('maju-app@appspot.gserviceaccount.com'));
  const h = (e) => api.emailHash(e);
  let r = await sync(satu, [await h('Ali@Satu.my'), await h('siti@satu.my')]);
  assert.deepEqual(await r.json(), { ok: true, company: 'satulink', staff: 2, taken: [] });
  assert.equal((await sync('nope', [])).status, 403);
  // one email, one company: maju cannot take Ali
  r = await sync(maju, [await h('ali@satu.my'), await h('abu@maju.my')]);
  assert.deepEqual(await r.json(), { ok: true, company: 'maju', staff: 1, taken: [await h('ali@satu.my')] });
  // lookups: by hash only, any origin (the app), the company found
  r = await find(' ALI@satu.my ');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await r.json(), { ok: true, companies: ['satulink'] });
  assert.deepEqual((await (await find('abu@maju.my')).json()).companies, ['maju']);
  assert.deepEqual((await (await find('nobody@x.my')).json()).companies, []);
  // a new list replaces the old: Siti left Satulink
  await sync(satu, [await h('ali@satu.my')]);
  assert.deepEqual((await (await find('siti@satu.my')).json()).companies, []);
  assert.equal((await api.handleApi(new Request('https://rssmart.org/api/directory/find?h=rep@x.my'), env, ctx)).status, 400);
  // at most LOOKUPS_PER_HOUR an hour per address
  let last;
  for (let i = 0; i < api.LOOKUPS_PER_HOUR; i++) last = await find('ali@satu.my', '7.7.7.7');
  assert.equal(last.status, 200);
  assert.equal((await find('ali@satu.my', '7.7.7.7')).status, 429);
});

test('staff directory: the company system sends hashed emails of active staff (RsSmart companies only)', async () => {
  const DIR = require('../functions/directory.js');
  const api = await import('../rssmart-site/worker/api.js');
  assert.equal(DIR.emailHash(' Ali@Satu.my'), await api.emailHash('ali@satu.my'), 'same hash in the company system, the worker and the app');
  assert.equal(DIR.companyOf('satulink-app'), 'satulink'); assert.equal(DIR.companyOf('stfm-sales'), '');
  assert.deepEqual(DIR.hashesOf([{ email: 'a@x.my' }, { email: 'A@x.my' }, { email: 'b@x.my', status: 'disabled' }, {}]), [DIR.emailHash('a@x.my')]);
  const calls = [];
  const fetchFn = async (u, o = {}) => {
    calls.push([u, o]);
    if (u.startsWith('http://metadata')) return { ok: true, text: async () => 'tok\n' };
    return { ok: true, json: async () => ({ ok: true, staff: 1, taken: [] }) };
  };
  assert.deepEqual(await DIR.sync([{ email: 'a@x.my' }], { project: 'stfm-sales', fetchFn }), { ok: true, skipped: 'not an RsSmart company' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await DIR.sync([{ email: 'a@x.my' }], { project: 'satulink-app', fetchFn }), { ok: true, staff: 1, taken: [] });
  assert.match(calls[0][0], /audience=https%3A%2F%2Frssmart\.org%2Fapi%2Fdirectory/); assert.equal(calls[0][1].headers['Metadata-Flavor'], 'Google');
  assert.equal(calls[1][0], 'https://rssmart.org/api/directory/sync'); assert.equal(calls[1][1].headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(calls[1][1].body), { hashes: [DIR.emailHash('a@x.my')] });
  assert.ok(!calls[1][1].body.includes('a@x.my'));
});

test('separate pages: products, pricing, contact and sign in, in English and Malay, with one shared menu and footer', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pages-')));
  const read = (...p) => fs.readFileSync(path.join(out, ...p, 'index.html'), 'utf8');
  for (const p of ['products', 'pricing', 'contact', 'signin']) {
    const en = read(p), ms = read('ms', p);
    assert.match(en, new RegExp(`<a data-nav="${p}" aria-current="page" href="/${p}/">`), `${p}: its menu item is marked`);
    assert.equal((en.match(/aria-current="page"/g) || []).length, 1, `${p}: one marked menu item`);
    assert.match(en, new RegExp(`<a href="/ms/${p}/" hreflang="ms"`), `${p}: the language menu stays on the page`);
    assert.match(ms, new RegExp(`<a href="/${p}/" hreflang="en"`));
    assert.match(ms, /<html lang="ms">/);
    assert.match(en, /<link rel="stylesheet" href="\/style.css">/);
    assert.match(en, /class="cta-band"/, `${p}: the closing call to action`);
    assert.doesNotMatch(en, /<!--part:|\{\{/, `${p}: everything filled in`);
    assert.match(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), new RegExp(`/${p}/</loc>.*/ms/${p}/</loc>`, 's'));
  }
  const home = read();
  assert.match(home, /href="\/products\/#sales"/, 'home: each product links to its details');
  assert.doesNotMatch(home, /id="pricing"|id="faq"|id="demo"/, 'pricing, FAQ and the demo form have their own pages');
  assert.match(read('contact'), /<form class="form" id="demo"/);
  assert.match(read('products'), /<article class="card" id="wa">/);
  const pricing = read('pricing');
  assert.match(pricing, /id="faq"/);
  assert.match(pricing, /Own branding<\/h3>\s*<p class="plan-price"><span data-m="CUR">RM<\/span> <span data-m="BRAND_FEE">1,500<\/span> <small>once<\/small>/);
  assert.match(read('ms', 'pricing'), /Aplikasi kami, atau jenama anda sendiri/);
  assert.match(read('signup'), /<a data-nav="products" href="\/products\/">/, 'the sign-up page has the same menu');
  assert.doesNotMatch(read('signup'), /href="\/#/, 'no links to the old one-page sections');
  assert.match(fs.readFileSync(path.join(__dirname, '../rssmart-site/src/site.js'), 'utf8'), /pricing: 'pricing\/'/, 'old #pricing links still land on pricing');
});

test('Hindi, Bangla, Urdu, Nepali and Arabic: the main pages and the help centre in full, right to left for Urdu and Arabic, legal pages in English', () => {
  const MAIN = ['', 'products', 'pricing', 'contact', 'signin', 'signup', 'help'];
  const want = { hi: 'ltr', bn: 'ltr', ur: 'rtl', ne: 'ltr', ar: 'rtl' };
  const scripts = ['site.js', 'signup.js', 'help.js'].map((f) => fs.readFileSync(path.join(__dirname, '../rssmart-site/src', f), 'utf8')).join('\n');
  const jsWords = new Set([...scripts.matchAll(/\bT\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'")));
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-langs-')));
  const sitemap = fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8');
  for (const [lang, dir] of Object.entries(want)) {
    const L = site.LANGS.find((x) => x.lang === lang);
    assert.ok(L, `rssmart-site/i18n/${lang}.js`);
    assert.equal(L.dir, dir, lang);
    assert.deepEqual(L.pages, MAIN, `${lang}: the main pages`);
    for (const [f, folder] of Object.entries(site.PAGES)) {
      if (!MAIN.includes(folder)) continue;
      const src = site.withParts(fs.readFileSync(path.join(__dirname, '../rssmart-site/src', f), 'utf8'), folder);
      assert.deepEqual(site.untranslated(src, L), [], `${lang} ${f}: add these to rssmart-site/i18n/${lang}.js`);
    }
    const parts = (s) => (s.match(/\{\{\w+\}\}|\{\w+\}/g) || []).sort().join();
    for (const [k, v] of [...Object.entries(L.TEXT), ...Object.entries(L.JS)]) {
      assert.ok(v.trim() || k.trim() === ',', `${lang}: empty for "${k}"`);
      assert.equal(parts(v), parts(k), `${lang} "${k}" keeps its {{values}}`);
    }
    for (const w of jsWords) assert.ok(L.JS[w], `${lang}: words the page scripts write — "${w}"`);
    for (const p of MAIN) {
      const html = fs.readFileSync(path.join(out, lang, p, 'index.html'), 'utf8');
      assert.match(html, new RegExp(`<html lang="${lang}"${dir === 'rtl' ? ' dir="rtl"' : ''}>`), `${lang}/${p}`);
      assert.doesNotMatch(html, /\{\{|<!--if:/, `${lang}/${p}: nothing left unfilled`);
      assert.match(html, /<script>window\.RS_T=\{/, `${lang}/${p}: the scripts' words`);
      assert.doesNotMatch(html, new RegExp(`href="/${lang}/(privacy|terms|refund)/`), `${lang}/${p}: legal pages link to English`);
      assert.match(html, new RegExp(`<a href="/${p ? `${p}/` : ''}" hreflang="en"><span class="lang-n" lang="en" dir="ltr">English</span>`), `${lang}/${p}: the language menu`);
      if (p !== 'help') assert.match(html, new RegExp(`hreflang="${lang}" href="https://rssmart\\.org/${lang}/${p ? `${p}/` : ''}"`), `${lang}/${p}: search engines see it`);
      assert.ok(sitemap.includes(`https://rssmart.org/${lang}/${p ? `${p}/` : ''}<`), `${lang}/${p} in the sitemap`);
    }
    assert.match(fs.readFileSync(path.join(out, lang, 'help', 'index.html'), 'utf8'), /<details class="lang-dd">/, `${lang}/help: the language menu`);
    for (const legal of ['privacy', 'terms', 'refund']) assert.ok(!fs.existsSync(path.join(out, lang, legal)), `${lang}: ${legal} stays in English`);
  }
  // English and Malay pages offer every language that has the page.
  const en = fs.readFileSync(path.join(out, 'pricing', 'index.html'), 'utf8');
  for (const lang of Object.keys(want)) assert.match(en, new RegExp(`<a href="/${lang}/pricing/" hreflang="${lang}"`), lang);
  assert.match(fs.readFileSync(path.join(out, 'help', 'index.html'), 'utf8'), /<a href="\/ar\/help\/" hreflang="ar"/);
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'privacy', 'index.html'), 'utf8'), /hreflang="ar"/);
  assert.match(fs.readFileSync(path.join(__dirname, '../rssmart-site/src/help.js'), 'utf8'), /window\.RS_T[^]*details\.lang-dd[^]*Escape/, 'help.js: translated words, and the menu closes');
  assert.match(fs.readFileSync(path.join(out, 'ar', 'index.html'), 'utf8'), /أدِر المبيعات والمخزون/);
  for (const f of ['site.js', 'signup.js']) assert.match(fs.readFileSync(path.join(__dirname, '../rssmart-site/src', f), 'utf8'), /\.lang-dd\[open\][^]*Escape/, `${f}: the language menu closes on a tap outside or Escape`);
});

test('local prices: each language page in its own currency, a currency switch on pricing and products, sign-up on the matching country', () => {
  const out = site.build(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-money-')));
  const read = (...p) => fs.readFileSync(path.join(out, ...p, 'index.html'), 'utf8');
  const want = { '': ['MYR', 'RM'], ms: ['MYR', 'RM'], hi: ['INR', '₹'], bn: ['BDT', '৳'], ur: ['PKR', 'Rs'], ne: ['NPR', 'रू'], ar: ['USD', 'US$'] };
  for (const [lang, [cur, sign]] of Object.entries(want)) {
    for (const page of ['pricing', 'products']) {
      const html = read(...(lang ? [lang] : []), page);
      assert.match(html, new RegExp(`<span data-m="CUR">${sign.replace('$', '\\$')}</span> <span data-m="P_sales">${site.money(cur).P_sales}</span>`), `${lang || 'en'}/${page}: ${cur}`);
      assert.match(html, new RegExp(`<option value="${cur}" selected>`), `${lang || 'en'}/${page}: the switch starts on ${cur}`);
      const m = JSON.parse(html.match(/window\.RS_MONEY=(\{.*?\})<\/script>/)[1]);
      assert.equal(m.cur, cur);
      for (const c of site.CURRENCIES) assert.equal(m.all[c.code].P_erp, site.money(c.code).P_erp, `${c.code} in the switch`);
      assert.doesNotMatch(html, /Malaysian ringgit/);
    }
  }
  assert.equal(site.money('BDT').P_sales, Number(prices.products.sales.prices.BDT.month).toLocaleString('en-MY'));
  assert.equal(site.money('PKR').BRAND_FEE, Number(prices.branding.setup.PKR).toLocaleString('en-MY'));
  for (const [lang, c] of Object.entries({ bn: 'BD', hi: 'IN', ur: 'PK', ne: 'NP' })) assert.match(read(lang, 'signup'), new RegExp(`<option value="${c}" selected>`), `${lang}: sign-up starts on ${c}`);
  assert.doesNotMatch(read('signup'), /<option value="\w\w" selected>/, 'English sign-up: Malaysia first, as before');
  assert.doesNotMatch(read('pricing'), /content="[^"]*data-m=/, 'no markup inside meta tags');
  const js = fs.readFileSync(path.join(__dirname, '../rssmart-site/src/site.js'), 'utf8');
  assert.match(js, /RS_MONEY[^]*localStorage\.setItem\('rs-cur'/, 'the switch remembers the choice');
  assert.match(fs.readFileSync(path.join(__dirname, '../rssmart-site/src/signup.js'), 'utf8'), /qs\.get\('c'\)/, 'sign-up reads ?c=');
});

test('doorTo: erp.<domain> opens RS SMART SOLUTIONS\' own ERP; other doors stay; only https addresses', async () => {
  const { workerSource, doorTargets } = require('../rssmart-site/deploy-cloudflare.js');
  assert.deepEqual(doorTargets({ doorTo: { erp: 'https://sales.rssmart.org/portal/', shop: 'javascript:alert(1)', x: 'https://a.b', pos: 'http://a.b' } }), { erp: 'https://sales.rssmart.org/portal/' });
  assert.deepEqual(doorTargets({}), {});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rssmart-site', 'site.json'), 'utf8')).doorTo, { erp: 'https://sales.rssmart.org/portal/' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-door-'));
  const files = [{ rel: '/go/sales/index.html', ext: '.html', mod: 'f0.txt', body: 'sales door' }, { rel: '/index.html', ext: '.html', mod: 'f1.txt', body: 'home' }];
  let src = workerSource(files, [], { erp: 'https://sales.rssmart.org/portal/' });
  for (const f of files) { src = src.replace(`"./${f.mod}"`, `"./${f.mod}.mjs"`); fs.writeFileSync(path.join(dir, `${f.mod}.mjs`), `export default ${JSON.stringify(f.body)};`); }
  fs.writeFileSync(path.join(dir, 'worker.mjs'), src.replace('"./api.js"', '"./api.mjs"'));
  fs.writeFileSync(path.join(dir, 'api.mjs'), 'export async function handleApi() { return null; }');
  const worker = (await import(path.join(dir, 'worker.mjs'))).default;
  let r = await worker.fetch(new Request('https://erp.rssmart.org/'), {}, {});
  assert.equal(r.status, 302); assert.equal(r.headers.get('Location'), 'https://sales.rssmart.org/portal/');
  r = await worker.fetch(new Request('https://sales.rssmart.org/'), {}, {});
  assert.equal(r.status, 200); assert.equal(await r.text(), 'sales door');
  assert.equal(await (await worker.fetch(new Request('https://rssmart.org/'), {}, {})).text(), 'home');
});
