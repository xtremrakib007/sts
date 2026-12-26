#!/usr/bin/env node
// Puts the built website (rssmart-site/dist) online as one Cloudflare Worker:
// every file is packed into the Worker as a module (the site is ~1 MB, well
// under the Worker size limit), served with its content type, security
// headers and caching. Needs CLOUDFLARE_API_TOKEN (Workers Scripts: Edit) and
// CLOUDFLARE_ACCOUNT_ID. Optional: CF_WORKER_NAME (default rssmart-site),
// CF_DOMAINS (comma-separated, e.g. "rssmart.org,www.rssmart.org": attached
// as custom domains once the domain is on the same Cloudflare account).
//   node rssmart-site/build.js && node rssmart-site/deploy-cloudflare.js
'use strict';
const fs = require('fs');
const path = require('path');

const API = 'https://api.cloudflare.com/client/v4';
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || 'set-by-proxy';
const NAME = process.env.CF_WORKER_NAME || 'rssmart-site';
const DIST = path.join(__dirname, 'dist');

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.md': 'text/markdown; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const TEXT = new Set(['.html', '.css', '.js', '.svg', '.txt', '.xml', '.md']);

function walk(dir, base = '') {
  return fs.readdirSync(dir).flatMap((f) => {
    const full = path.join(dir, f);
    const rel = `${base}/${f}`;
    return fs.statSync(full).isDirectory() ? walk(full, rel) : [{ full, rel }];
  });
}

/** The Worker: a path → module map, plus headers. */
function workerSource(files) {
  const imports = files.map((f, i) => `import f${i} from "./${f.mod}";`).join('\n');
  const map = files.map((f, i) => `  ${JSON.stringify(f.rel)}: [f${i}, ${JSON.stringify(TYPES[f.ext] || 'application/octet-stream')}]`).join(',\n');
  return `${imports}
const FILES = {
${map}
};
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname.startsWith('www.')) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    let hit = FILES[p] || FILES[p + '.html'];
    let status = 200;
    if (!hit) { hit = FILES['/index.html']; status = 404; }
    const [body, type] = hit;
    const headers = { 'Content-Type': type, ...SECURITY };
    headers['Cache-Control'] = /\\.(webp|png|jpg|svg)$/.test(p) ? 'public, max-age=2592000' : 'public, max-age=300';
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

async function deploy() {
  if (!ACCOUNT) throw new Error('Set CLOUDFLARE_ACCOUNT_ID');
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('Build first: node rssmart-site/build.js');
  const files = walk(DIST).map((f, i) => {
    const ext = path.extname(f.rel);
    return { ...f, ext, mod: `f${i}${TEXT.has(ext) ? '.txt' : '.bin'}`, buf: fs.readFileSync(f.full) };
  });
  const metadata = { main_module: 'worker.js', compatibility_date: '2025-01-01' };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([workerSource(files)], { type: 'application/javascript+module' }), 'worker.js');
  for (const f of files) {
    form.append(f.mod, new Blob([f.buf], { type: TEXT.has(f.ext) ? 'text/plain' : 'application/octet-stream' }), f.mod);
  }
  await call('PUT', `/accounts/${ACCOUNT}/workers/scripts/${NAME}`, { body: form });
  await call('POST', `/accounts/${ACCOUNT}/workers/scripts/${NAME}/subdomain`, { body: JSON.stringify({ enabled: true, previews_enabled: false }), headers: { 'Content-Type': 'application/json' } });
  const sub = await call('GET', `/accounts/${ACCOUNT}/workers/subdomain`);
  const domains = [];
  for (const hostname of String(process.env.CF_DOMAINS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      const zones = await call('GET', `/zones?name=${encodeURIComponent(hostname.replace(/^www\./, ''))}&account.id=${ACCOUNT}`);
      if (!zones.length) { domains.push(`${hostname}: not on this Cloudflare account yet`); continue; }
      await call('PUT', `/accounts/${ACCOUNT}/workers/domains`, { body: JSON.stringify({ hostname, service: NAME, environment: 'production', zone_id: zones[0].id }), headers: { 'Content-Type': 'application/json' } });
      domains.push(`${hostname}: attached (${zones[0].status})`);
    } catch (e) { domains.push(`${hostname}: ${e.message}`); }
  }
  return { files: files.length, bytes: files.reduce((s, f) => s + f.buf.length, 0), url: `https://${NAME}.${sub.subdomain}.workers.dev`, domains };
}

if (require.main === module) deploy().then((r) => console.log('✔ Online:', JSON.stringify(r, null, 2))).catch((e) => { console.error('✖', e.message); process.exit(1); });
module.exports = { deploy, workerSource };
