#!/usr/bin/env node
// Builds the RS SMART SOLUTIONS website (rssmart-site/) into rssmart-site/dist.
// Prices come from saas/prices.json, so the site and the sign-up page agree;
// contact details and the sign-up platform's address from rssmart-site/site.json.
// Pages: index.html (/ and /<lang>/), signup.html (/signup/ and /<lang>/signup/) and the
// legal pages privacy, terms and refund (/privacy/, /ms/privacy/ …). The owner console
// (saas/console/) is copied to /console/.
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
    COMPANY: site.company, APP: site.app, DOMAIN: site.domain, EMAIL: site.email, SUPPORT: site.supportEmail || site.email, REGNO: String(site.regNo || '').trim(),
    WHATSAPP: wa, PHONE: site.phone, ADDRESS: site.address,
    // The sign-up page on this site; the platform it sends sign-ups to (blank: saved here as requests).
    SIGNUP: '/signup/',
    SIGNUP_API: (safeUrl(site.signupApi) || '').replace(/\/+$/, ''),
    DEMO: (safeUrl(site.demoUrl) || '').replace(/\/+$/, ''),
    TRIAL: Number(prices.trialDays) || 14,
    SEAT: num(Number(((prices.seat || {}).MYR || {}).month) || 0),
    YEAR: new Date().getFullYear(),
    EX3: num(ex3.net), EX3LIST: num(ex3.list), EX3USERS: ex3.users,
    EX5: num(ex5.net), EX5LIST: num(ex5.list), EX5USERS: ex5.users,
  };
  for (const n of [2, 3, 4, 5]) v[`B${n}`] = pct(n);
  for (const id of Object.keys(prices.products)) { v[`P_${id}`] = num(month(id)); v[`U_${id}`] = users(id); }
  return { v, has: { whatsapp: !!wa, phone: !!site.phone, address: !!site.address, demo: !!v.DEMO, regno: !!v.REGNO } };
}

/**
 * "What our customers say": real quotes and stories from site.json (testimonials,
 * caseStudies), in place of <!--stories--> on the home page. Nothing when there are none.
 */
function stories(site, lang) {
  const ms = lang === 'ms';
  const pick = (o, k) => String((ms && o[`${k}_ms`]) || o[k] || '').trim();
  const img = (u) => (/^(https:\/\/|\/img\/)[^\s"'<>]+$/.test(String(u || '')) ? u : '');
  const quotes = (Array.isArray(site.testimonials) ? site.testimonials : []).filter((t) => t && pick(t, 'quote') && t.name).slice(0, 6);
  const cases = (Array.isArray(site.caseStudies) ? site.caseStudies : []).filter((c) => c && c.company && pick(c, 'title')).slice(0, 3);
  if (!quotes.length && !cases.length) return '';
  const q = quotes.map((t) => `<figure class="quote reveal">${img(t.logo) ? `<img src="${esc(img(t.logo))}" alt="${esc(t.company || '')}" loading="lazy" height="32">` : ''}<blockquote>“${esc(pick(t, 'quote'))}”</blockquote><figcaption><b>${esc(t.name)}</b>${t.role || t.company ? `<span>${esc([pick(t, 'role'), t.company].filter(Boolean).join(', '))}</span>` : ''}</figcaption></figure>`).join('');
  const c = cases.map((x) => `<article class="case reveal"><p class="case-co">${esc(x.company)}</p><h3>${esc(pick(x, 'title'))}</h3>${pick(x, 'result') ? `<p class="case-res">${esc(pick(x, 'result'))}</p>` : ''}${pick(x, 'text') ? `<p>${esc(pick(x, 'text'))}</p>` : ''}</article>`).join('');
  return `<section id="stories" class="sec alt"><div class="wrap"><div class="head reveal"><p class="eyebrow">${ms ? 'Kisah pelanggan' : 'Customer stories'}</p><h2>${ms ? 'Apa kata pelanggan kami' : 'What our customers say'}</h2></div>`
    + (q ? `<div class="quotes">${q}</div>` : '') + (c ? `<div class="cases">${c}</div>` : '') + '</div></section>';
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

// ── Languages ──
const LANGS = fs.readdirSync(path.join(ROOT, 'i18n')).filter((f) => f.endsWith('.js')).sort().map((f) => require(path.join(ROOT, 'i18n', f)));
const tidy = (t) => t.replace(/\s+/g, ' ').trim();
const ATTRS = /(\s(?:alt|aria-label|title)=")([^"{]*[A-Za-z][^"]*)(")/g;
const META = /(<meta (?:name="description"|property="og:(?:title|description)") content=")([^"]*)(")/g;

/** The page's text pieces: between tags (not scripts) and in alt, aria-label, title and meta text. */
function pieces(html, fn) {
  return html.split(/(<script[\s\S]*?<\/script>)/).map((part) => (part.startsWith('<script') ? part : part
    .replace(/>([^<]+)</g, (m, t) => `>${fn(t)}<`)
    .replace(ATTRS, (m, a, t, b) => a + fn(t) + b)
    .replace(META, (m, a, t, b) => a + fn(t) + b))).join('');
}
/** Text a person reads: has words once {{values}} and "RM" are taken out. */
const wordy = (t) => /[A-Za-z]{2}/.test(t.replace(/\{\{\w+\}\}/g, '').replace(/\bRM\b/g, ''));

/** The page in language L: every piece of text from L.TEXT, links that work from /<lang>/. */
function translate(html, L) {
  const out = pieces(html, (t) => {
    const k = tidy(t);
    if (!k || !(k in L.TEXT)) return t;
    return t.slice(0, t.length - t.trimStart().length) + L.TEXT[k] + t.slice(t.trimEnd().length);
  });
  return out
    .replace('<html lang="en">', `<html lang="${L.lang}">`)
    // style.css, img/…, privacy.html: from the site's root, as the page sits one folder down.
    .replace(/(\s(?:src|href)=")(?!https?:|#|mailto:|tel:|\/|\{\{)([^"]+)"/g, '$1/$2"');
}
/** English text on the page that language L has no words for. */
function untranslated(html, L) {
  const missing = new Set();
  const keep = new Set(L.KEEP || []);
  pieces(html, (t) => { const k = tidy(t); if (wordy(k) && !(k in L.TEXT) && !keep.has(k)) missing.add(k); return t; });
  return [...missing];
}
/** {{PATH}}, {{LOCALE}} and the language switch for English (L null) or language L. */
function withLang(ctx, L) {
  const other = L ? { href: '/', lang: 'en', name: 'English', label: 'EN' } : { href: `/${LANGS[0].lang}/`, lang: LANGS[0].lang, name: LANGS[0].name, label: LANGS[0].label };
  return { has: ctx.has, v: { ...ctx.v, PATH: L ? `/${L.lang}/` : '/', SIGNUP: L ? `/${L.lang}/signup/` : '/signup/', LOCALE: L ? `${L.lang}_MY` : 'en_MY', ALT_HREF: other.href, ALT_LANG: other.lang, ALT_NAME: other.name, ALT_LABEL: other.label, VLANG: L && fs.existsSync(path.join(ROOT, 'src', 'video', `erp-${L.lang}.mp4`)) ? L.lang : 'en' } };
}

/** Pages made in every language: file → folder ('' for the home page). */
const PAGES = { 'index.html': '', 'signup.html': 'signup', 'privacy.html': 'privacy', 'terms.html': 'terms', 'refund.html': 'refund', 'help.html': 'help' };
/** Pages listed in the sitemap, in every language. */
const LISTED = Object.values(PAGES);

function build(outDir = path.join(ROOT, 'dist'), site = SITE) {
  const ctx = values(site);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'src'))) {
    const src = path.join(ROOT, 'src', f);
    if (fs.statSync(src).isDirectory()) { fs.cpSync(src, path.join(outDir, f), { recursive: true }); continue; }
    if (PAGES[f] !== undefined) {
      const text = fs.readFileSync(src, 'utf8');
      const at = (...p) => { const d = path.join(outDir, ...p, PAGES[f]); fs.mkdirSync(d, { recursive: true }); return path.join(d, 'index.html'); };
      fs.writeFileSync(at(), render(text, withLang(ctx, null)).replace('<!--stories-->', () => stories(site, 'en')));
      // Each language in i18n/ gets its own copy: /ms/ and /ms/signup/ for Bahasa Melayu.
      for (const L of LANGS) fs.writeFileSync(at(L.lang), render(translate(text, L), withLang(ctx, L)).replace('<!--stories-->', () => stories(site, L.lang)));
    } else if (f.endsWith('.html')) fs.writeFileSync(path.join(outDir, f), render(fs.readFileSync(src, 'utf8'), withLang(ctx, null)));
    else fs.copyFileSync(src, path.join(outDir, f));
  }
  // The sign-up page's prices and rules: the platform's own (one source for both).
  fs.copyFileSync(path.join(ROOT, '..', 'saas', 'billing', 'billing.js'), path.join(outDir, 'signup', 'billing.js'));
  fs.writeFileSync(path.join(outDir, 'signup', 'prices.json'), JSON.stringify(prices));
  // The old address of the privacy notice still works.
  fs.writeFileSync(path.join(outDir, 'privacy.html'), '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/privacy/"><link rel="canonical" href="/privacy/"><a href="/privacy/">Privacy notice</a>\n');
  // The owner console (saas/console/): your control panel for every company, at /console/.
  // It holds no secrets: it works only with the GitHub token you give it, kept in your browser.
  fs.mkdirSync(path.join(outDir, 'console'), { recursive: true });
  for (const f of ['index.html', 'lib.js']) fs.copyFileSync(path.join(ROOT, '..', 'saas', 'console', f), path.join(outDir, 'console', f));
  fs.writeFileSync(path.join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /leads\nDisallow: /console/\nDisallow: /api/\nSitemap: https://${site.domain}/sitemap.xml\n`);
  const url = (p, L) => `<url><loc>https://${site.domain}/${L ? `${L.lang}/` : ''}${p ? `${p}/` : ''}</loc></url>`;
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${LISTED.map((p) => url(p) + LANGS.map((L) => url(p, L)).join('')).join('')}</urlset>\n`);
  return outDir;
}

module.exports = { build, render, values, pack, translate, untranslated, stories, LANGS, PAGES };
if (require.main === module) console.log('Built', path.relative(process.cwd(), build()));
