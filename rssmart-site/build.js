#!/usr/bin/env node
// Builds the RS SMART SOLUTIONS website (rssmart-site/) into rssmart-site/dist.
// Prices come from saas/prices.json, so the site and the sign-up page agree;
// contact details and the sign-up address from rssmart-site/site.json.
//   node rssmart-site/build.js
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.json'), 'utf8'));
const prices = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'saas', 'prices.json'), 'utf8'));

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (Math.round(n * 100) / 100).toLocaleString('en-MY', { maximumFractionDigits: 2 });
const month = (id) => Number(prices.products[id].prices.MYR.month);
const users = (id) => Number(prices.products[id].users) || 0;
const pct = (n) => Number((prices.bundles || {})[String(n)]) || 0;

/** A package's monthly price in RM, less its bundle discount. */
function pack(ids) {
  const list = ids.reduce((s, id) => s + month(id), 0);
  return { list, net: list * (1 - pct(ids.length) / 100), users: ids.reduce((s, id) => s + users(id), 0) };
}

function values(site = SITE) {
  const safeUrl = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || '')) ? u : '');
  const wa = String(site.whatsapp || '').replace(/\D/g, '');
  const ex3 = pack(['sales', 'erp', 'whatsapp']);
  const ex5 = pack(['sales', 'erp', 'pos', 'shop', 'whatsapp']);
  const v = {
    COMPANY: site.company, APP: site.app, DOMAIN: site.domain, EMAIL: site.email,
    WHATSAPP: wa, PHONE: site.phone, ADDRESS: site.address,
    SIGNUP: safeUrl(site.signupUrl) || '#contact',
    DEMO: (safeUrl(site.demoUrl) || '').replace(/\/+$/, ''),
    TRIAL: Number(prices.trialDays) || 14,
    SEAT: num(Number(((prices.seat || {}).MYR || {}).month) || 0),
    YEAR: new Date().getFullYear(),
    EX3: num(ex3.net), EX3LIST: num(ex3.list), EX3USERS: ex3.users,
    EX5: num(ex5.net), EX5LIST: num(ex5.list), EX5USERS: ex5.users,
  };
  for (const n of [2, 3, 4, 5]) v[`B${n}`] = pct(n);
  for (const id of Object.keys(prices.products)) { v[`P_${id}`] = num(month(id)); v[`U_${id}`] = users(id); }
  return { v, has: { whatsapp: !!wa, phone: !!site.phone, address: !!site.address, demo: !!v.DEMO } };
}

/** Fill {{NAME}} and keep <!--if:x-->…<!--/if--> only when x is set. */
function render(text, { v, has }) {
  const out = text
    .replace(/<!--if:(\w+)-->([\s\S]*?)<!--\/if-->/g, (_, k, body) => (has[k] ? body : ''))
    .replace(/\{\{(\w+)\}\}/g, (_, k) => {
      if (!(k in v)) throw new Error(`No value for {{${k}}}`);
      return k === 'SIGNUP' ? v[k] : esc(v[k]);
    });
  return out;
}

function build(outDir = path.join(ROOT, 'dist'), site = SITE) {
  const ctx = values(site);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'src'))) {
    const src = path.join(ROOT, 'src', f);
    if (fs.statSync(src).isDirectory()) { fs.cpSync(src, path.join(outDir, f), { recursive: true }); continue; }
    if (f.endsWith('.html')) fs.writeFileSync(path.join(outDir, f), render(fs.readFileSync(src, 'utf8'), ctx));
    else fs.copyFileSync(src, path.join(outDir, f));
  }
  fs.writeFileSync(path.join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /leads\nDisallow: /api/\nSitemap: https://${site.domain}/sitemap.xml\n`);
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://${site.domain}/</loc></url><url><loc>https://${site.domain}/privacy.html</loc></url></urlset>\n`);
  return outDir;
}

module.exports = { build, render, values, pack };
if (require.main === module) console.log('Built', path.relative(process.cwd(), build()));
