#!/usr/bin/env node
// Puts the built website (rssmart-site/dist) online as one Cloudflare Worker:
// pages, styles and photos are packed into the Worker as modules (~2 MB, under
// the Worker size limit); the app videos (/video/*.mp4, .webm) go to a Workers
// KV store ("rssmart-site-media", only new ones are uploaded) and are served
// with byte ranges, which Safari needs to play them. Everything gets its
// content type, security headers and caching, plus the API in worker/api.js
// (demo requests, the Demo requests page). It also makes, once, the D1 database "rssmart-site"
// (bound as DB) and the Turnstile spam check, and keeps the Worker's secrets.
// Optional secrets to set on a deploy (env): LEADS_PASSWORD,
// TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID. Needs CLOUDFLARE_API_TOKEN (Workers Scripts: Edit) and
// CLOUDFLARE_ACCOUNT_ID. Optional: CF_WORKER_NAME (default rssmart-site),
// CF_DOMAINS (comma-separated, e.g. "rssmart.org,www.rssmart.org": attached
// as custom domains once the domain is on the same Cloudflare account).
//   node rssmart-site/build.js && node rssmart-site/deploy-cloudflare.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const API = 'https://api.cloudflare.com/client/v4';
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || 'set-by-proxy';
const NAME = process.env.CF_WORKER_NAME || 'rssmart-site';
const DB_NAME = process.env.CF_D1_NAME || 'rssmart-site';
const KV_NAME = process.env.CF_KV_NAME || 'rssmart-site-media';
/** Served from the KV store, not packed into the Worker: the videos. */
const IN_KV = (rel) => /^\/video\/.+\.(mp4|webm)$/.test(rel);
const SECRETS = ['LEADS_PASSWORD', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'NOTIFY_EMAIL'];
const DIST = path.join(__dirname, 'dist');

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.md': 'text/markdown; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm' };
const TEXT = new Set(['.html', '.css', '.js', '.svg', '.txt', '.xml', '.md']);

function walk(dir, base = '') {
  return fs.readdirSync(dir).flatMap((f) => {
    const full = path.join(dir, f);
    const rel = `${base}/${f}`;
    return fs.statSync(full).isDirectory() ? walk(full, rel) : [{ full, rel }];
  });
}

/** The Worker: a path → module map, plus headers. */
/** The Cloudflare zone a hostname is in: erp.rssmart.org → rssmart.org (two-part endings like .com.my keep three). */
function zoneOf(hostname) {
  const parts = String(hostname).toLowerCase().split('.').filter(Boolean);
  const keep = /^(com|net|org|edu|gov|co)$/.test(parts[parts.length - 2] || '') && parts.length > 2 ? 3 : 2;
  return parts.slice(-keep).join('.');
}

/** site.json doorTo: product → address that erp./sales./shop./pos.<domain> open directly (https only). */
function doorTargets(site = {}) {
  const out = {};
  for (const [k, v] of Object.entries(site.doorTo || {})) {
    if (/^(erp|sales|shop|pos)$/.test(k) && /^https:\/\/[^\s"'<>\\]+$/.test(String(v || ''))) out[k] = String(v);
  }
  return out;
}

function workerSource(files, media = [], doorTo = {}) {
  const imports = files.map((f, i) => `import f${i} from "./${f.mod}";`).join('\n');
  const map = files.map((f, i) => `  ${JSON.stringify(f.rel)}: [f${i}, ${JSON.stringify(TYPES[f.ext] || 'application/octet-stream')}]`).join(',\n');
  const big = media.map((f) => `  ${JSON.stringify(f.rel)}: [${JSON.stringify(f.key)}, ${JSON.stringify(TYPES[f.ext] || 'application/octet-stream')}]`).join(',\n');
  return `${imports}
import { handleApi } from "./api.js";
const FILES = {
${map}
};
// The videos, in the KV store (MEDIA): path → [key, type]
const MEDIA = {
${big}
};
// erp./sales./shop./pos.<domain> that open RS SMART SOLUTIONS' own system (site.json doorTo).
const DOOR_TO = ${JSON.stringify(doorTargets({ doorTo }))};
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};
/** A video from the KV store, whole or the byte range asked for. */
async function media(request, env, [key, type]) {
  const buf = env.MEDIA && await env.MEDIA.get(key, { type: 'arrayBuffer', cacheTtl: 86400 });
  if (!buf) return new Response('Not found', { status: 404 });
  const size = buf.byteLength;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=2592000', ...SECURITY };
  const m = /^bytes=(\\d*)-(\\d*)$/.exec(request.headers.get('Range') || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': \`bytes */\${size}\` } });
    return new Response(request.method === 'HEAD' ? null : buf.slice(start, end + 1), { status: 206, headers: { ...headers, 'Content-Range': \`bytes \${start}-\${end}/\${size}\`, 'Content-Length': String(end - start + 1) } });
  }
  return new Response(request.method === 'HEAD' ? null : buf, { headers: { ...headers, 'Content-Length': String(size) } });
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname.startsWith('www.')) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    // erp., sales., shop. and pos.<domain>: the official door page for that product (build.js door()).
    const door = /^(erp|sales|shop|pos)\\./.exec(url.hostname);
    if (door && DOOR_TO[door[1]]) return Response.redirect(DOOR_TO[door[1]], 302);
    if (door && (url.pathname === '/' || url.pathname === '/ms/')) url.pathname = url.pathname + 'go/' + door[1] + '/';
    const api = await handleApi(request, env, ctx);
    if (api) return api;
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    let p = decodeURIComponent(url.pathname);
    if (MEDIA[p]) return media(request, env, MEDIA[p]);
    if (p.endsWith('/')) p += 'index.html';
    if (!p.endsWith('/') && FILES[p + '/index.html']) { url.pathname = p + '/'; return Response.redirect(url.toString(), 301); }
    let hit = FILES[p] || FILES[p + '.html'];
    let status = 200;
    if (!hit) { hit = FILES['/index.html']; status = 404; }
    const [body, type] = hit;
    const headers = { 'Content-Type': type, ...SECURITY };
    headers['Cache-Control'] = /\\.(webp|png|jpg|svg)$/.test(p) ? 'public, max-age=2592000' : 'public, max-age=300';
    if (p.startsWith('/leads')) { headers['Cache-Control'] = 'no-store'; headers['X-Robots-Tag'] = 'noindex'; }
    // The owner console keeps your GitHub token in the browser: only this site's own code may run, and it may talk only to GitHub and this site.
    if (p.startsWith('/console/')) { headers['Cache-Control'] = 'no-store'; headers['X-Robots-Tag'] = 'noindex'; headers['Content-Security-Policy'] = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.github.com; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"; }
    return new Response(request.method === 'HEAD' ? null : body, { status, headers });
  },
};
`;
}

async function call(method, url, { body, headers = {} } = {}) {
  const r = await fetch(API + url, { method, body, headers: { Authorization: `Bearer ${TOKEN}`, ...headers } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(j.errors || j)}`);
  return j.result;
}

/** The D1 database for demo requests: found or made, with its tables. */
async function database(schema) {
  const list = await call('GET', `/accounts/${ACCOUNT}/d1/database?name=${encodeURIComponent(DB_NAME)}`);
  let db = (list || []).find((d) => d.name === DB_NAME);
  if (!db) db = await call('POST', `/accounts/${ACCOUNT}/d1/database`, { body: JSON.stringify({ name: DB_NAME }), headers: { 'Content-Type': 'application/json' } });
  const id = db.uuid;
  for (const sql of schema) {
    await call('POST', `/accounts/${ACCOUNT}/d1/database/${id}/query`, { body: JSON.stringify({ sql }), headers: { 'Content-Type': 'application/json' } });
  }
  return id;
}

/** The KV store for the videos: found or made; uploads the new ones and drops ones no longer used. */
async function mediaStore(media) {
  const list = await call('GET', `/accounts/${ACCOUNT}/storage/kv/namespaces?per_page=100`);
  let ns = (list || []).find((n) => n.title === KV_NAME);
  if (!ns) ns = await call('POST', `/accounts/${ACCOUNT}/storage/kv/namespaces`, { body: JSON.stringify({ title: KV_NAME }), headers: { 'Content-Type': 'application/json' } });
  const base = `/accounts/${ACCOUNT}/storage/kv/namespaces/${ns.id}`;
  const have = new Set(((await call('GET', `${base}/keys?limit=1000`)) || []).map((k) => k.name));
  let sent = 0;
  for (const f of media) {
    if (have.has(f.key)) continue;
    await call('PUT', `${base}/values/${encodeURIComponent(f.key)}`, { body: f.buf, headers: { 'Content-Type': 'application/octet-stream' } });
    sent++;
  }
  const keep = new Set(media.map((f) => f.key));
  const old = [...have].filter((k) => !keep.has(k));
  if (old.length) await call('POST', `${base}/bulk/delete`, { body: JSON.stringify(old), headers: { 'Content-Type': 'application/json' } }).catch((e) => console.warn('Old videos not removed:', e.message));
  return { id: ns.id, sent, removed: old.length };
}

/** The Turnstile spam check for the demo form: found or made, kept to our hostnames. */
async function turnstile(hosts) {
  if (process.env.CF_TURNSTILE === '0') return null;
  try {
    const name = `${NAME} demo form`;
    const list = await call('GET', `/accounts/${ACCOUNT}/challenges/widgets?per_page=50`);
    let w = (list || []).find((x) => x.name === name);
    const domains = [...new Set(hosts.map((h) => h.replace(/^www\./, '')))];
    const body = JSON.stringify({ name, domains, mode: 'managed', clearance_level: 'no_clearance' });
    if (!w) w = await call('POST', `/accounts/${ACCOUNT}/challenges/widgets`, { body, headers: { 'Content-Type': 'application/json' } });
    else if (domains.some((d) => !w.domains.includes(d))) w = await call('PUT', `/accounts/${ACCOUNT}/challenges/widgets/${w.sitekey}`, { body, headers: { 'Content-Type': 'application/json' } });
    if (!w.secret) w = await call('GET', `/accounts/${ACCOUNT}/challenges/widgets/${w.sitekey}`);
    return { sitekey: w.sitekey, secret: w.secret };
  } catch (e) {
    console.warn('Turnstile not set up:', e.message);
    return null;
  }
}

/** Your Telegram chat with the bot: the latest chat that sent it a message (send it "hi" first). */
async function telegramChat(token) {
  const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates`);
  const j = await r.json();
  const chat = (j.result || []).map((u) => (u.message || u.channel_post || {}).chat).filter(Boolean).pop();
  if (!chat) throw new Error('Open your bot in Telegram and send it "hi", then deploy again (no chat found).');
  return String(chat.id);
}

async function deploy() {
  if (!ACCOUNT) throw new Error('Set CLOUDFLARE_ACCOUNT_ID');
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('Build first: node rssmart-site/build.js');
  const all = walk(DIST).map((f, i) => {
    const ext = path.extname(f.rel);
    const buf = fs.readFileSync(f.full);
    return { ...f, ext, buf, mod: `f${i}${TEXT.has(ext) ? '.txt' : '.bin'}`, key: `v:${f.rel}:${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}` };
  });
  const files = all.filter((f) => !IN_KV(f.rel));
  const media = all.filter((f) => IN_KV(f.rel));
  const { SCHEMA } = await import('./worker/api.js');
  const db = await database(SCHEMA);
  const hosts = [`${NAME}.${(await call('GET', `/accounts/${ACCOUNT}/workers/subdomain`)).subdomain}.workers.dev`,
    ...String(process.env.CF_DOMAINS || '').split(',').map((s) => s.trim()).filter(Boolean)];
  const ts = await turnstile(hosts);
  const store = media.length ? await mediaStore(media) : null;
  const bindings = [{ type: 'd1', name: 'DB', id: db }];
  if (store) bindings.push({ type: 'kv_namespace', name: 'MEDIA', namespace_id: store.id });
  if (ts) bindings.push({ type: 'plain_text', name: 'TURNSTILE_SITEKEY', text: ts.sitekey });
  // The free trial's length (saas/prices.json): the first payment date the console is given for a sign-up.
  bindings.push({ type: 'plain_text', name: 'TRIAL_DAYS', text: String(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'saas', 'prices.json'), 'utf8')).trialDays || 14) });
  const metadata = { main_module: 'worker.js', compatibility_date: '2025-01-01', bindings, keep_bindings: ['secret_text'] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([workerSource(files, media, JSON.parse(fs.readFileSync(path.join(__dirname, 'site.json'), 'utf8')).doorTo)], { type: 'application/javascript+module' }), 'worker.js');
  form.append('api.js', new Blob([fs.readFileSync(path.join(__dirname, 'worker', 'api.js'))], { type: 'application/javascript+module' }), 'api.js');
  for (const f of files) {
    form.append(f.mod, new Blob([f.buf], { type: TEXT.has(f.ext) ? 'text/plain' : 'application/octet-stream' }), f.mod);
  }
  await call('PUT', `/accounts/${ACCOUNT}/workers/scripts/${NAME}`, { body: form });
  const secrets = {};
  if (ts) secrets.TURNSTILE_SECRET = ts.secret;
  for (const k of SECRETS) if (process.env[k]) secrets[k] = process.env[k];
  if (secrets.TELEGRAM_BOT_TOKEN && !secrets.TELEGRAM_CHAT_ID) secrets.TELEGRAM_CHAT_ID = await telegramChat(secrets.TELEGRAM_BOT_TOKEN);
  for (const [name, text] of Object.entries(secrets)) {
    await call('PUT', `/accounts/${ACCOUNT}/workers/scripts/${NAME}/secrets`, { body: JSON.stringify({ name, text, type: 'secret_text' }), headers: { 'Content-Type': 'application/json' } });
  }
  const have = (await call('GET', `/accounts/${ACCOUNT}/workers/scripts/${NAME}/secrets`)).map((x) => x.name);
  await call('POST', `/accounts/${ACCOUNT}/workers/scripts/${NAME}/subdomain`, { body: JSON.stringify({ enabled: true, previews_enabled: false }), headers: { 'Content-Type': 'application/json' } });
  const sub = await call('GET', `/accounts/${ACCOUNT}/workers/subdomain`);
  const domains = [];
  for (const hostname of String(process.env.CF_DOMAINS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      const zones = await call('GET', `/zones?name=${encodeURIComponent(zoneOf(hostname))}&account.id=${ACCOUNT}`);
      if (!zones.length) { domains.push(`${hostname}: not on this Cloudflare account yet`); continue; }
      await call('PUT', `/accounts/${ACCOUNT}/workers/domains`, { body: JSON.stringify({ hostname, service: NAME, environment: 'production', zone_id: zones[0].id }), headers: { 'Content-Type': 'application/json' } });
      domains.push(`${hostname}: attached (${zones[0].status})`);
    } catch (e) { domains.push(`${hostname}: ${e.message}`); }
  }
  const missing = ['LEADS_PASSWORD'].filter((k) => !have.includes(k));
  const notify = have.includes('TELEGRAM_BOT_TOKEN') && have.includes('TELEGRAM_CHAT_ID') ? 'Telegram' : 'none yet';
  return { files: files.length, videos: media.length, videosUploaded: store ? store.sent : 0, bytes: files.reduce((s, f) => s + f.buf.length, 0), url: `https://${NAME}.${sub.subdomain}.workers.dev`, domains,
    database: db, spamCheck: ts ? 'Turnstile' : 'honeypot + rate limit', secretsSet: have, notifications: notify,
    ...(missing.length ? { warning: `Set ${missing.join(', ')} to open the Demo requests page (/leads).` } : {}) };
}

if (require.main === module) deploy().then((r) => console.log('✔ Online:', JSON.stringify(r, null, 2))).catch((e) => { console.error('✖', e.message); process.exit(1); });
module.exports = { deploy, workerSource, zoneOf, doorTargets };
