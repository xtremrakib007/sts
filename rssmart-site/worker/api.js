// RsSmart website API (runs in the rssmart-site Cloudflare Worker).
//   POST /api/demo           a visitor's demo request → saved in D1, you are told
//   POST /api/signup-request a sign-up (rssmart.org/signup/) while online payment is not set up:
//                            saved with the demo requests as "Sign-up", you are told, you set it up
//   POST /api/login          the demo-requests page password → session cookie
//   POST /api/logout
//   GET  /api/leads          the list (signed in)
//   POST /api/leads/<id>     change status / notes (signed in)
//   GET  /api/config         public settings for the page (Turnstile site key)
//   GET  /api/directory/find?h=<hash>   the RsSmart apps: which companies a staff email
//                            belongs to (h = emailHash(email)), at most 30 an hour per address
//   POST /api/directory/sync a company's system: its staff (hashed emails), signed in
//                            with Google as its own Cloud Functions account
// Bindings: DB (D1). Secrets: LEADS_PASSWORD, TURNSTILE_SECRET (optional),
// TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID (optional), NOTIFY_EMAIL + EMAIL binding (optional).
// Vars: TURNSTILE_SITEKEY (optional).

export const STATUSES = ['new', 'contacted', 'booked', 'won', 'lost'];
export const PRODUCTS = ['Everything', 'RsSmart Sales', 'RsSmart ERP', 'RsSmart POS', 'RsSmart Website', 'WhatsApp Automation'];
const LIMITS = { name: 80, company: 100, phone: 30, email: 120, interest: 40, staff: 20, note: 500 };
const SESSION_HOURS = 12;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    name TEXT NOT NULL, company TEXT NOT NULL, phone TEXT NOT NULL, email TEXT,
    interest TEXT, staff TEXT, note TEXT,
    source TEXT, ip_hash TEXT,
    status TEXT NOT NULL DEFAULT 'new', notes TEXT, updated_at TEXT,
    verified INTEGER NOT NULL DEFAULT 1
  )`,
  'CREATE INDEX IF NOT EXISTS leads_created ON leads(created_at)',
  'CREATE INDEX IF NOT EXISTS leads_ip ON leads(ip_hash, created_at)',
  `CREATE TABLE IF NOT EXISTS directory (
    h TEXT NOT NULL, company TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (h, company)
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS directory_one_company ON directory(h)',
  'CREATE INDEX IF NOT EXISTS directory_company ON directory(company)',
  'CREATE TABLE IF NOT EXISTS directory_lookups (ip_hash TEXT NOT NULL, at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS directory_lookups_ip ON directory_lookups(ip_hash, at)',
];

// ───────── Staff directory: email → company, for the RsSmart Play Store apps ─────────
// Staff sign in to RsSmart Sales / ERP with only their email and password; the
// app asks here which company the email belongs to. Only a hash of the email is
// kept (emailHash, the same in the app and the company's system), never the
// email. Each company's system sends its whole staff list (replacing the last)
// signed in with Google as its own Cloud Functions account
// <id>-app@appspot.gserviceaccount.com, so a company can only list its own staff.
// No password or key is shared.
export const DIRECTORY_AUDIENCE = 'https://rssmart.org/api/directory';
export const LOOKUPS_PER_HOUR = 30;
const COMPANY_ID = /^[a-z][a-z0-9-]{2,19}$/;
const HASH = /^[0-9a-f]{64}$/;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
/** The hash kept for a staff email (lower-case, trimmed). */
export async function emailHash(email) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('rssmart-directory:' + String(email || '').trim().toLowerCase())));
}

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let _certs = null;
async function googleKeys(fetchFn) {
  if (_certs && _certs.until > Date.now()) return _certs.keys;
  const r = await fetchFn('https://www.googleapis.com/oauth2/v3/certs');
  if (!r.ok) throw new Error('Google keys unavailable');
  _certs = { keys: (await r.json()).keys || [], until: Date.now() + 3600e3 };
  return _certs.keys;
}

/**
 * The company a Google ID token speaks for, or null: signed by Google, for
 * DIRECTORY_AUDIENCE, not expired, from <id>-app@appspot.gserviceaccount.com.
 */
export async function companyOfToken(token, { fetchFn = fetch, now = Date.now() } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let head, claims;
  try { head = JSON.parse(new TextDecoder().decode(b64url(parts[0]))); claims = JSON.parse(new TextDecoder().decode(b64url(parts[1]))); } catch (e) { return null; }
  if (head.alg !== 'RS256') return null;
  const jwk = (await googleKeys(fetchFn)).find((k) => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) return null;
  if (claims.aud !== DIRECTORY_AUDIENCE || !(claims.exp * 1000 > now) || claims.email_verified === false) return null;
  const m = /^([a-z][a-z0-9-]{2,19})-app@appspot\.gserviceaccount\.com$/.exec(String(claims.email || ''));
  return m ? m[1] : null;
}

async function directorySync(req, env, opts = {}) {
  const company = await companyOfToken((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), opts);
  if (!company) return json({ ok: false, error: 'Not allowed.' }, 403);
  const body = await req.json().catch(() => null);
  const hashes = Array.isArray(body && body.hashes) ? [...new Set(body.hashes.filter((h) => HASH.test(String(h))))] : null;
  if (!hashes || hashes.length > 5000) return json({ ok: false, error: 'Bad request.' }, 400);
  // One email, one company: an email another company listed first stays theirs.
  const taken = new Set();
  for (let i = 0; i < hashes.length; i += 90) {
    const part = hashes.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT h FROM directory WHERE company != ? AND h IN (${part.map(() => '?').join(',')})`).bind(company, ...part).all();
    for (const row of r.results || []) taken.add(row.h);
  }
  const mine = hashes.filter((h) => !taken.has(h));
  const at = new Date().toISOString();
  const stmts = [env.DB.prepare('DELETE FROM directory WHERE company = ?').bind(company)];
  for (const h of mine) stmts.push(env.DB.prepare('INSERT INTO directory (h, company, updated_at) VALUES (?, ?, ?)').bind(h, company, at));
  await env.DB.batch(stmts);
  return json({ ok: true, company, staff: mine.length, taken: [...taken] });
}

async function directoryFind(req, env, url) {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  const h = String(url.searchParams.get('h') || '');
  if (!HASH.test(h)) return json({ ok: false, error: 'Bad request.' }, 400, cors);
  const ip = await emailHash('ip:' + (req.headers.get('CF-Connecting-IP') || ''));
  const since = new Date(Date.now() - 3600e3).toISOString();
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM directory_lookups WHERE ip_hash = ? AND at > ?').bind(ip, since).first();
  if ((n && n.n) >= LOOKUPS_PER_HOUR) return json({ ok: false, error: 'Please wait a moment and try again.' }, 429, cors);
  await env.DB.prepare('INSERT INTO directory_lookups (ip_hash, at) VALUES (?, ?)').bind(ip, new Date().toISOString()).run();
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM directory_lookups WHERE at < ?').bind(since).run();
  const rows = await env.DB.prepare('SELECT company FROM directory WHERE h = ? ORDER BY company LIMIT 10').bind(h).all();
  return json({ ok: true, companies: (rows.results || []).map((r) => r.company).filter((c) => COMPANY_ID.test(c)) }, 200, cors);
}

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
});

// The form's messages in Bahasa Melayu, for requests from /ms/ (body.lang 'ms').
export const MS_ERRORS = {
  'Please fill in the form.': 'Sila isi borang.',
  'Please enter your name.': 'Sila masukkan nama anda.',
  'Please enter your company name.': 'Sila masukkan nama syarikat anda.',
  'Please enter a phone or WhatsApp number.': 'Sila masukkan nombor telefon atau WhatsApp.',
  'Please check the email address.': 'Sila semak alamat e-mel.',
  'Please wait a moment and try again.': 'Sila tunggu sebentar dan cuba lagi.',
  'We already have your request. We will be in touch soon.': 'Kami sudah menerima permintaan anda. Kami akan menghubungi anda tidak lama lagi.',
  'Please choose at least one product.': 'Sila pilih sekurang-kurangnya satu produk.',
  'Company id: 3–20 lower-case letters, digits or dashes, starting with a letter.': 'ID syarikat: 3–20 huruf kecil, nombor atau sengkang, bermula dengan huruf.',
  'Short name: 2–8 letters or digits.': 'Nama ringkas: 2–8 huruf atau nombor.',
};
const say = (body, msg) => (body && body.lang === 'ms' && MS_ERRORS[msg]) || msg;

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);

/** Checks and tidies a demo request. Returns { lead } or { error }. */
export function validateLead(body) {
  if (!body || typeof body !== 'object') return { error: 'Please fill in the form.' };
  if (body.website) return { spam: true }; // honeypot: hidden from people, bots fill it
  const lead = {};
  for (const [k, max] of Object.entries(LIMITS)) lead[k] = clean(body[k], max);
  lead.note = lead.note.replace(/\r/g, '');
  if (lead.name.length < 2) return { error: 'Please enter your name.' };
  if (lead.company.length < 2) return { error: 'Please enter your company name.' };
  const digits = lead.phone.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15 || !/^[+\d\s()-]+$/.test(lead.phone)) return { error: 'Please enter a phone or WhatsApp number.' };
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return { error: 'Please check the email address.' };
  if (!PRODUCTS.includes(lead.interest)) lead.interest = 'Everything';
  return { lead };
}

// The sign-up page's products (saas/prices.json ids) and their names on the requests page.
export const SIGNUP_PRODUCTS = { sales: 'Sales', erp: 'ERP', pos: 'POS', shop: 'Website', whatsapp: 'WhatsApp' };

/**
 * A sign-up sent while online payment is not set up: the same checks as a
 * demo request, plus the package. Becomes a request with interest
 * "Sign-up: Sales + ERP" and the details in its note. Returns { lead } or { error }.
 */
export function validateSignup(body) {
  if (!body || typeof body !== 'object') return { error: 'Please fill in the form.' };
  if (body.website) return { spam: true };
  const products = (Array.isArray(body.products) ? body.products : []).map(String).filter((p) => SIGNUP_PRODUCTS[p]);
  const uniq = [...new Set(products)];
  if (!uniq.length) return { error: 'Please choose at least one product.' };
  const id = clean(body.id, 20).toLowerCase();
  if (!/^[a-z][a-z0-9-]{2,19}$/.test(id)) return { error: 'Company id: 3–20 lower-case letters, digits or dashes, starting with a letter.' };
  const short = clean(body.short, 8).toUpperCase();
  if (!/^[A-Z0-9]{2,8}$/.test(short)) return { error: 'Short name: 2–8 letters or digits.' };
  const v = validateLead({ name: body.contact, company: body.name, phone: body.phone, email: body.email, staff: body.staff, interest: 'Everything' });
  if (v.error) return v;
  if (!v.lead.email) return { error: 'Please check the email address.' };
  const country = /^[A-Z]{2}$/.test(String(body.country || '')) ? body.country : '';
  const period = body.period === 'year' ? 'yearly' : 'monthly';
  const domain = /^[a-z0-9.-]+\.[a-z]{2,}$/.test(String(body.domain || '').toLowerCase()) ? String(body.domain).toLowerCase().slice(0, 60) : '';
  const total = clean(body.total, 80);
  const lead = { ...v.lead, interest: `Sign-up: ${uniq.map((p) => SIGNUP_PRODUCTS[p]).join(' + ')}`.slice(0, LIMITS.interest) };
  lead.note = [
    `Sign-up · ${period}${total ? ` · ${total}` : ''}`,
    `Company id: ${id} · short name ${short}${country ? ` · ${country}` : ''}`,
    `Products: ${uniq.join('+')}`,
    // Own branding (one-time fee) or the RsSmart apps (no extra cost).
    `Apps: ${body.branding === true || body.branding === 'own' ? 'own branding' : 'RsSmart apps'}`,
    domain ? `Domain: ${domain}` : '',
    /^#[0-9a-f]{6}$/i.test(String(body.color || '')) ? `Colour: ${body.color}` : '',
    body.lang === 'ms' ? 'Language: Bahasa Melayu' : '',
    /^[a-z][a-z0-9-]{2,30}$/.test(String(body.ref || '')) && body.ref !== id ? `Referred by: ${body.ref}` : '',
  ].filter(Boolean).join('\n').slice(0, LIMITS.note);
  return { lead, signup: { id, products: uniq } };
}

/**
 * A sign-up request → what the owner console's "New company" form needs
 * (saas/console prefill): id, name, short, country, domain, plan, email, due.
 * Read back from the request's note and fields; null for a demo request.
 */
export function signupSetup(l, trialDays = 14) {
  if (!/^Sign-up/.test(l.interest || '')) return null;
  const note = String(l.note || '');
  const m = /Company id: ([a-z][a-z0-9-]{2,19}) · short name ([A-Z0-9]{2,8})(?: · ([A-Z]{2}))?/.exec(note);
  if (!m) return null;
  // Products: the note's own line (newer sign-ups), else the names in "Sign-up: Sales + ERP".
  const byName = Object.fromEntries(Object.entries(SIGNUP_PRODUCTS).map(([k, v]) => [v.toLowerCase(), k]));
  const line = /^Products: ([a-z+]+)$/m.exec(note);
  const products = (line ? line[1].split('+') : String(l.interest).replace(/^Sign-up:\s*/, '').split(/\s*\+\s*/).map((n) => byName[n.trim().toLowerCase()]))
    .filter((p) => SIGNUP_PRODUCTS[p]);
  const staff = parseInt(String(l.staff || '').replace(/\D/g, ''), 10);
  const domain = (/^Domain: ([a-z0-9.-]+\.[a-z]{2,})$/m.exec(note) || [])[1] || '';
  const ref = (/^Referred by: ([a-z][a-z0-9-]{2,30})$/m.exec(note) || [])[1] || '';
  const branding = /^Apps: own branding$/m.test(note);
  const due = new Date(Date.parse(l.created_at) || Date.now());
  due.setUTCDate(due.getUTCDate() + trialDays);
  return {
    id: m[1], name: l.company, short: m[2], country: m[3] || 'MY', domain,
    plan: products.length ? products.join('+') + (staff > 0 ? `:${staff}` : '') : '',
    email: l.email || '', phone: l.phone || '', due: due.toISOString().slice(0, 10),
    ...(ref ? { ref } : {}),
    ...(branding ? { branding: true } : {}),
  };
}

/** Malaysian numbers written locally (012-345 6789) become 60123456789 for WhatsApp links. */
export function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '6' + d;
  return d;
}

export function leadText(l, id) {
  const signup = /^Sign-up/.test(l.interest || '');
  return [
    `${signup ? '✍️ New sign-up' : '🆕 New demo request'}${id ? ` #${id}` : ''}`,
    `${l.company} — ${l.name}`,
    `📞 ${l.phone}${l.email ? `  ✉️ ${l.email}` : ''}`,
    `Interested in: ${l.interest}${l.staff ? ` · Staff: ${l.staff}` : ''}`,
    l.note ? `Note: ${l.note}` : '',
    `WhatsApp: https://wa.me/${waNumber(l.phone)}`,
  ].filter(Boolean).join('\n');
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function makeSession(secret, now = Date.now()) {
  const exp = now + SESSION_HOURS * 3600e3;
  return `${exp}.${await hmac(secret, `leads:${exp}`)}`;
}

export async function checkSession(secret, value, now = Date.now()) {
  const [exp, sig] = String(value || '').split('.');
  if (!secret || !exp || !sig || Number(exp) < now) return false;
  return same(sig, await hmac(secret, `leads:${exp}`));
}

const cookie = (req, name) => (req.headers.get('Cookie') || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];

async function signedIn(req, env) {
  return checkSession(env.LEADS_PASSWORD, cookie(req, 'rs_leads'));
}

/** true: passed. false: a token that failed (a bot). null: no token — the check could not load
 * in the visitor's browser (ad blocker, slow network); such a request is kept, but marked. */
async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true;
  if (!token) return null;
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip || '' }),
  });
  const j = await r.json().catch(() => ({}));
  return !!j.success;
}

async function notify(env, text) {
  const jobs = [];
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    jobs.push(fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
    }));
  }
  if (env.EMAIL && env.NOTIFY_EMAIL && env.FROM_EMAIL) {
    const { EmailMessage } = await import('cloudflare:email');
    const subject = text.split('\n')[1] || 'New demo request';
    const raw = [`From: RsSmart website <${env.FROM_EMAIL}>`, `To: ${env.NOTIFY_EMAIL}`, `Subject: ${/sign-up/.test(text.split("\n")[0]) ? "Sign-up" : "Demo request"}: ${subject}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', `Message-ID: <${crypto.randomUUID()}@${env.FROM_EMAIL.split('@')[1]}>`, '', text].join('\r\n');
    jobs.push(env.EMAIL.send(new EmailMessage(env.FROM_EMAIL, env.NOTIFY_EMAIL, raw)));
  }
  const res = await Promise.allSettled(jobs);
  return res.filter((r) => r.status === 'fulfilled').length;
}

async function submit(req, env, ctx, validate = validateLead) {
  if (!env.DB) return json({ ok: false, error: 'Not set up yet.' }, 503);
  const body = await req.json().catch(() => null);
  const v = validate(body);
  if (v.spam) return json({ ok: true });
  if (v.error) return json({ ok: false, error: say(body, v.error) }, 400);
  const ip = req.headers.get('CF-Connecting-IP') || '';
  const check = await verifyTurnstile(env, body.turnstile, ip);
  if (check === false) return json({ ok: false, error: say(body, 'Please wait a moment and try again.') }, 400);
  const ipHash = (await sha256(`${ip}|rssmart`)).slice(0, 24);
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM leads WHERE ip_hash = ? AND created_at > ?').bind(ipHash, hourAgo).first();
  if ((recent?.n || 0) >= (check === null ? 2 : 5)) return json({ ok: false, error: say(body, 'We already have your request. We will be in touch soon.') }, 429);
  const l = v.lead;
  const now = new Date().toISOString();
  const source = clean(body.source || req.headers.get('Referer') || '', 200);
  const verified = check === null ? 0 : 1;
  const r = await env.DB.prepare(`INSERT INTO leads (created_at, name, company, phone, email, interest, staff, note, source, ip_hash, verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(now, l.name, l.company, l.phone, l.email, l.interest, l.staff, l.note, source, ipHash, verified).run();
  const id = r.meta?.last_row_id;
  ctx.waitUntil(notify(env, leadText(l, id) + (verified ? '' : '\n⚠️ Spam check did not run — check before calling.')).catch(() => 0));
  return json({ ok: true, id });
}

async function login(req, env) {
  if (!env.LEADS_PASSWORD) return json({ ok: false, error: 'The password is not set up.' }, 503);
  const body = await req.json().catch(() => ({}));
  const given = await sha256(String(body.password || ''));
  if (!same(given, await sha256(env.LEADS_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ ok: false, error: 'Wrong password.' }, 401);
  }
  const v = await makeSession(env.LEADS_PASSWORD);
  return json({ ok: true }, 200, { 'Set-Cookie': `rs_leads=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}` });
}

async function list(env, url) {
  const status = url.searchParams.get('status');
  const q = status && STATUSES.includes(status)
    ? env.DB.prepare('SELECT * FROM leads WHERE status = ? ORDER BY id DESC LIMIT 500').bind(status)
    : env.DB.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 500');
  const { results } = await q.all();
  const counts = await env.DB.prepare(`SELECT status, COUNT(*) AS n FROM leads GROUP BY status`).all();
  const week = await env.DB.prepare('SELECT COUNT(*) AS n FROM leads WHERE created_at > ?').bind(new Date(Date.now() - 7 * 864e5).toISOString()).first();
  return json({
    ok: true,
    leads: results.map(({ ip_hash, ...l }) => ({ ...l, wa: waNumber(l.phone), setup: signupSetup(l, Number(env.TRIAL_DAYS) || 14) })),
    counts: Object.fromEntries(counts.results.map((c) => [c.status, c.n])),
    thisWeek: week?.n || 0,
  });
}

async function update(req, env, id) {
  const body = await req.json().catch(() => ({}));
  const sets = []; const vals = [];
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return json({ ok: false, error: 'Unknown status.' }, 400);
    sets.push('status = ?'); vals.push(body.status);
  }
  if (body.notes !== undefined) { sets.push('notes = ?'); vals.push(clean(body.notes, 2000)); }
  if (!sets.length) return json({ ok: false, error: 'Nothing to change.' }, 400);
  sets.push('updated_at = ?'); vals.push(new Date().toISOString());
  const r = await env.DB.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
  return r.meta?.changes ? json({ ok: true }) : json({ ok: false, error: 'Not found.' }, 404);
}

/** Returns a Response for /api/* paths, or null for everything else. */
export async function handleApi(req, env, ctx) {
  const url = new URL(req.url);
  if (!url.pathname.startsWith('/api/')) return null;
  const p = url.pathname;
  // Only our own pages may post (a plain HTML form from elsewhere cannot send JSON with this check).
  if (req.method === 'POST') {
    const type = req.headers.get('Content-Type') || '';
    if (!type.startsWith('application/json')) return json({ ok: false, error: 'Bad request.' }, 415);
    const origin = req.headers.get('Origin');
    if (origin && new URL(origin).host !== url.host) return json({ ok: false, error: 'Bad request.' }, 403);
  }
  try {
    if (p === '/api/directory/find' && req.method === 'GET') return await directoryFind(req, env, url);
    if (p === '/api/directory/sync' && req.method === 'POST') return await directorySync(req, env, ctx && ctx.directory);
    if (p === '/api/config' && req.method === 'GET') return json({ turnstile: env.TURNSTILE_SITEKEY || '' }, 200, { 'Cache-Control': 'public, max-age=300' });
    if (p === '/api/demo' && req.method === 'POST') return await submit(req, env, ctx);
    if (p === '/api/signup-request' && req.method === 'POST') return await submit(req, env, ctx, validateSignup);
    if (p === '/api/login' && req.method === 'POST') return await login(req, env);
    if (p === '/api/logout' && req.method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': 'rs_leads=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    if (p === '/api/leads' || p.startsWith('/api/leads/')) {
      if (!(await signedIn(req, env))) return json({ ok: false, error: 'Please sign in.' }, 401);
      if (p === '/api/leads' && req.method === 'GET') return await list(env, url);
      const id = Number(p.split('/')[3]);
      if (Number.isInteger(id) && id > 0 && req.method === 'POST') return await update(req, env, id);
    }
    return json({ ok: false, error: 'Not found.' }, 404);
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: 'Something went wrong. Please try again.' }, 500);
  }
}
