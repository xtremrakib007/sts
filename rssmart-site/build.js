#!/usr/bin/env node
// Builds the RS SMART SOLUTIONS website (rssmart-site/) into rssmart-site/dist.
// Prices come from saas/prices.json, so the site and the sign-up page agree;
// contact details and the sign-up platform's address from rssmart-site/site.json.
// Pages: index.html (/ and /<lang>/), products, pricing, contact and signin (/pricing/,
// /ms/pricing/ …), signup.html (/signup/ and /<lang>/signup/), help and the legal pages
// privacy, terms and refund. Shared menu and footer: parts/ (<!--part:nav--> …). The owner console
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
const month = (id, cur = 'MYR') => Number(((prices.products[id].prices || {})[cur] || {}).month) || 0;
const users = (id) => Number(prices.products[id].users) || 0;
const pct = (n) => Number((prices.bundles || {})[String(n)]) || 0;

/** A package's monthly price (in ringgit unless cur says), less its bundle discount. */
function pack(ids, cur = 'MYR') {
  const list = ids.reduce((s, id) => s + month(id, cur), 0);
  return { list, net: list * (1 - pct(ids.length) / 100), users: ids.reduce((s, id) => s + users(id), 0) };
}

function values(site = SITE) {
  const safeUrl = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || '')) ? u : '');
  const wa = String(site.whatsapp || '').replace(/\D/g, '');
  const v = {
    COMPANY: site.company, APP: site.app, DOMAIN: site.domain, EMAIL: site.email, SUPPORT: site.supportEmail || site.email, REGNO: String(site.regNo || '').trim(),
    WHATSAPP: wa, PHONE: site.phone, ADDRESS: site.address,
    // The sign-up page on this site; the platform it sends sign-ups to (blank: saved here as requests).
    SIGNUP: '/signup/',
    SIGNUP_API: (safeUrl(site.signupApi) || '').replace(/\/+$/, ''),
    DEMO: (safeUrl(site.demoUrl) || '').replace(/\/+$/, ''),
    TRIAL: Number(prices.trialDays) || 14,
    YEAR: new Date().getFullYear(),
    ...money('MYR'),
    EX3USERS: pack(['sales', 'erp', 'whatsapp']).users, EX5USERS: pack(['sales', 'erp', 'pos', 'shop', 'whatsapp']).users,
  };
  for (const n of [2, 3, 4, 5]) v[`B${n}`] = pct(n);
  for (const id of Object.keys(prices.products)) v[`U_${id}`] = users(id);
  return { v, has: { whatsapp: !!wa, phone: !!site.phone, address: !!site.address, demo: !!v.DEMO, regno: !!v.REGNO } };
}

// ── Money: every price on the site in one currency ──
// The currencies the price list has, with the sign shown before the amount. A language
// page shows its own (L.currency; English and Malay: ringgit) and the pricing and
// products pages have a switch to any of them (site.js swaps the [data-m] amounts).
const CURRENCIES = [
  { code: 'MYR', sign: 'RM', country: 'Malaysia' },
  { code: 'SGD', sign: 'S$', country: 'Singapore' },
  { code: 'INR', sign: '₹', country: 'India' },
  { code: 'BDT', sign: '৳', country: 'Bangladesh' },
  { code: 'PKR', sign: 'Rs', country: 'Pakistan' },
  { code: 'NPR', sign: 'रू', country: 'Nepal' },
  { code: 'USD', sign: 'US$', country: 'Other countries' },
].filter((c) => Object.values(prices.products).every((p) => p.prices && p.prices[c.code]));
const MONEY_KEYS = ['CUR', 'SEAT', 'BRAND_FEE', 'EX3', 'EX3LIST', 'EX5', 'EX5LIST', ...Object.keys(prices.products).map((id) => `P_${id}`)];

/** The price values ({{CUR}}, {{P_sales}}, {{EX3}} …) in one currency. */
function money(cur) {
  const c = CURRENCIES.find((x) => x.code === cur) || CURRENCIES[0];
  const ex3 = pack(['sales', 'erp', 'whatsapp'], c.code);
  const ex5 = pack(['sales', 'erp', 'pos', 'shop', 'whatsapp'], c.code);
  const m = {
    CUR: c.sign,
    SEAT: num(Number(((prices.seat || {})[c.code] || {}).month) || 0),
    // Own branding: a one-time fee (the RsSmart apps cost nothing extra).
    BRAND_FEE: num(Number(((prices.branding || {}).setup || {})[c.code]) || 0),
    EX3: num(ex3.net), EX3LIST: num(ex3.list), EX5: num(ex5.net), EX5LIST: num(ex5.list),
  };
  for (const id of Object.keys(prices.products)) m[`P_${id}`] = num(month(id, c.code));
  return m;
}

/** The currency switch (pricing and products pages), and every currency's amounts for site.js. */
function moneySwitch(cur, L) {
  const word = (CUR_WORD[(L && L.lang) || 'en']) || CUR_WORD.en;
  const opts = CURRENCIES.map((c) => `<option value="${c.code}"${c.code === cur ? ' selected' : ''}>${esc(`${c.code} · ${c.sign}`)}</option>`).join('');
  const all = Object.fromEntries(CURRENCIES.map((c) => [c.code, money(c.code)]));
  return `<label class="cur-sw"><span>${esc(word)}</span><select id="curSw" aria-label="${esc(word)}">${opts}</select></label>`
    + `<script>window.RS_MONEY=${JSON.stringify({ cur, all }).replace(/</g, '\\u003c')}</script>`;
}
const CUR_WORD = { en: 'Currency', ms: 'Mata wang', hi: 'मुद्रा', bn: 'মুদ্রা', ur: 'کرنسی', ne: 'मुद्रा', ar: 'العملة' };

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

/**
 * The official door pages: erp., sales., shop. and pos.<domain> (the Worker serves
 * /go/<product>/ there). A company types its id and goes to its own system:
 * https://<id>-app.web.app/portal/ (ERP), https://<id>-app.web.app/ (Sales App),
 * https://<id>-shop.web.app/ (shop); POS opens site.posUrl. Also: the live demo
 * (demoUrl; ERP and Sales App) and RS SMART's own system (ownCompany).
 */
const DOORS = {
  erp: { icon: '🏢', name: 'RsSmart ERP', en: 'The office: stock, invoices, accounts, HR and reports.', ms: 'Pejabat: stok, invois, akaun, HR dan laporan.', go: 'Open my ERP', goMs: 'Buka ERP saya' },
  sales: { icon: '📱', name: 'RsSmart Sales', en: 'Field reps: orders, collections, routes and visits.', ms: 'Wakil jualan: pesanan, kutipan, laluan dan lawatan.', go: 'Open my Sales App', goMs: 'Buka Aplikasi Jualan saya' },
  shop: { icon: '🛒', name: 'RsSmart Online Shop', en: 'Your own online shop, linked to the same stock.', ms: 'Kedai dalam talian anda sendiri, dengan stok yang sama.', go: 'Open the shop', goMs: 'Buka kedai' },
  pos: { icon: '🧾', name: 'RsSmart POS', en: 'The shop counter: sales, receipts, cash and stock.', ms: 'Kaunter kedai: jualan, resit, tunai dan stok.', go: 'Open RsSmart POS', goMs: 'Buka RsSmart POS' },
};
function door(key, site, lang) {
  const d = DOORS[key], ms = lang === 'ms', t = (en, m) => (ms ? m : en);
  const safe = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || '')) ? String(u).replace(/\/+$/, '') : '');
  const pos = safe(site.posUrl), demo = safe(site.demoUrl);
  const own = /^[a-z][a-z0-9-]{2,19}$/.test(String(site.ownCompany || '')) ? site.ownCompany : '';
  const home = `https://${esc(site.domain)}${ms ? '/ms/' : '/'}`;
  const title = `${d.name} — ${t('official sign-in', 'log masuk rasmi')}`;
  const demoOk = demo && (key === 'erp' || key === 'sales');
  const form = key === 'pos'
    ? (pos ? `<a class="btn door-go" href="${esc(pos)}" rel="noopener">${esc(t(d.go, d.goMs))} →</a>` : `<p class="door-note">${t('Your RsSmart POS sign-in link is in your welcome message. Lost it? Write to', 'Pautan log masuk RsSmart POS ada dalam mesej alu-aluan anda. Hilang? Tulis kepada')} <a href="mailto:${esc(site.supportEmail || site.email)}">${esc(site.supportEmail || site.email)}</a>.</p>`)
    : `<form class="door-form" id="doorForm" novalidate><label for="doorId">${t('Your company ID', 'ID syarikat anda')}</label>
<div class="door-row"><input class="door-in" id="doorId" name="id" autocomplete="organization" autocapitalize="none" spellcheck="false" placeholder="${t('e.g. satulink', 'cth. satulink')}" pattern="[a-z][a-z0-9-]{2,19}" required><button class="btn" type="submit">${esc(t(d.go, d.goMs))} →</button></div>
<p class="door-hint">${t('It is in your welcome message: your system\'s address without “-app.web.app”.', 'Ada dalam mesej alu-aluan anda: alamat sistem anda tanpa “-app.web.app”.')}</p>
<p class="door-err" id="doorErr" hidden>${t('Lower-case letters, digits or dashes, 3–20 characters, starting with a letter.', 'Huruf kecil, nombor atau sengkang, 3–20 aksara, bermula dengan huruf.')}</p></form>`;
  const extra = [
    demoOk ? `<a class="btn ghost" href="${esc(demo)}${key === 'erp' ? '/portal/' : '/'}" rel="noopener">▶ ${t('Try the live demo', 'Cuba demo langsung')}</a>` : '',
    own ? `<a class="btn ghost" href="${key === 'pos' ? esc(pos || '#') : `https://${own}-${key === 'shop' ? 'shop' : 'app'}.web.app/${key === 'erp' ? 'portal/' : ''}`}" rel="noopener">🔑 ${t('RS SMART SOLUTIONS staff', 'Kakitangan RS SMART SOLUTIONS')}</a>` : '',
  ].filter(Boolean).join('');
  return `<!doctype html>
<html lang="${ms ? 'ms' : 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · RS SMART SOLUTIONS</title>
<meta name="description" content="${esc(t(`RS SMART SOLUTIONS official ${d.name.replace('RsSmart ', '')} system. ${d.en}`, `Sistem ${d.name.replace('RsSmart ', '')} rasmi RS SMART SOLUTIONS. ${d.ms}`))}">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/img/logo-96.png" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="theme-color" content="#030b1f">
<link rel="stylesheet" href="/style.css">
</head>
<body class="legal-page door-page" data-door="${key}">
<header class="nav scrolled"><div class="wrap nav-in"><a href="${home}" class="logo"><img class="mark" src="/img/logo-96.png" alt="" width="40" height="40"><span><b>Rs<em>Smart</em></b><small>RS SMART SOLUTIONS</small></span></a><div class="legal-nav"><a class="lang" href="${ms ? '/' : '/ms/'}" lang="${ms ? 'en' : 'ms'}">${ms ? 'EN' : 'BM'}</a><a class="btn sm" href="${home}help/">${t('Help', 'Bantuan')}</a></div></div></header>
<main class="wrap narrow door" id="main">
  <p class="eyebrow">${t('RS SMART SOLUTIONS · official system', 'RS SMART SOLUTIONS · sistem rasmi')}</p>
  <h1><span aria-hidden="true">${d.icon}</span> ${esc(d.name)}</h1>
  <p class="lead">${esc(t(d.en, d.ms))}</p>
  ${form}
  ${extra ? `<div class="door-extra">${extra}</div>` : ''}
  <p class="door-foot">${t('New to RsSmart?', 'Baru dengan RsSmart?')} <a href="${home}signup/">${t('Start a free trial', 'Mulakan percubaan percuma')}</a> · <a href="${home}">${esc(site.domain)}</a></p>
</main>
<footer class="foot"><div class="wrap copy">© ${new Date().getFullYear()} ${esc(site.company)}. <a href="${home}privacy/">${t('Privacy', 'Privasi')}</a> · <a href="${home}terms/">${t('Terms', 'Terma')}</a></div></footer>
${key === 'pos' ? '' : '<script src="/door.js" defer></script>'}
</body>
</html>
`;
}

/** Fill {{NAME}} and keep <!--if:x-->…<!--/if--> only when x is set. */
function render(text, { v, has }) {
  const out = text
    .replace(/<!--if:(\w+)-->([\s\S]*?)<!--\/if-->/g, (_, k, body) => (has[k] ? body : ''))
    .replace(/\{\{(\w+)\}\}/g, (_, k, off, text) => {
      if (!(k in v)) throw new Error(`No value for {{${k}}}`);
      if (k === 'SIGNUP' || k === 'LANG_MENU' || k === 'MONEY_SWITCH') return v[k];
      // Amounts in the page's text are marked, so the currency switch can change them.
      if (MONEY_KEYS.includes(k) && text.lastIndexOf('<', off) <= text.lastIndexOf('>', off)) return `<span data-m="${k}">${esc(v[k])}</span>`;
      return esc(v[k]);
    });
  return out;
}

// ── Languages ──
// Bahasa Melayu first (the English pages' quick switch), then the rest by code.
// A language may cover only some pages (L.pages, folders); links to the others go to English.
// L.dir 'rtl' (Urdu, Arabic) turns the page right to left; L.JS: the words the page scripts write.
const LANGS = fs.readdirSync(path.join(ROOT, 'i18n')).filter((f) => f.endsWith('.js')).map((f) => require(path.join(ROOT, 'i18n', f)))
  .sort((a, b) => (a.lang === 'ms' ? -1 : b.lang === 'ms' ? 1 : a.lang.localeCompare(b.lang)));
const covers = (L, folder) => !L || !L.pages || L.pages.includes(folder);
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
    .replace('<html lang="en">', `<html lang="${L.lang}"${L.dir === 'rtl' ? ' dir="rtl"' : ''}>`)
    // The words the page scripts write (site.js, signup.js), for languages other than Malay.
    .replace('</head>', () => (L.JS ? `<script>window.RS_T=${JSON.stringify(L.JS).replace(/</g, '\\u003c')}</script>\n</head>` : '</head>'))
    // Pages this language does not cover: their English copy.
    .replace(/(\shref=")\{\{PATH\}\}(\w+)\//g, (m, a, folder) => (covers(L, folder) ? m : `${a}/${folder}/`))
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

/**
 * The language menu in the page's header: every language that has this page, the
 * current one first (its short label shows; the list opens on a tap).
 */
function langMenu(folder, cur) {
  const all = [{ lang: 'en', name: 'English', label: 'EN' }, ...LANGS].filter((L) => L.lang === 'en' || covers(L, folder));
  const here = cur || all[0];
  const href = (L) => `/${L.lang === 'en' ? '' : `${L.lang}/`}${folder ? `${folder}/` : ''}`;
  const globe = '<svg class="lang-g" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M2.8 12h18.4M12 2.8c2.6 2.7 3.9 5.8 3.9 9.2s-1.3 6.5-3.9 9.2M12 2.8C9.4 5.5 8.1 8.6 8.1 12s1.3 6.5 3.9 9.2" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
  const chev = '<svg class="lang-v" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const tick = '<svg class="lang-t" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const items = all.map((L) => {
    const now = L.lang === here.lang;
    const sub = LANG_EN[L.lang] && LANG_EN[L.lang] !== L.name ? `<span class="lang-e" lang="en">${esc(LANG_EN[L.lang])}</span>` : '';
    // Every row follows the page's direction; only the name is written in its own.
    return `<a href="${href(L)}" hreflang="${L.lang}"${now ? ' aria-current="true"' : ''}>`
      + `<span class="lang-n" lang="${L.lang}" dir="${L.dir === 'rtl' ? 'rtl' : 'ltr'}">${esc(L.name)}</span>${sub}<span class="lang-c" dir="ltr">${now ? tick : esc(L.label)}</span></a>`;
  }).join('');
  return `<details class="lang-dd"><summary class="lang" aria-label="${esc(LANG_WORD[here.lang] || 'Language')}: ${esc(here.name)}">${globe}<span class="lang-s">${esc(here.label)}</span><span class="lang-l">${esc(here.name)}</span>${chev}</summary>`
    + `<div class="lang-list"><p class="lang-h">${globe}<span>${esc(LANG_WORD[here.lang] || 'Language')}</span></p><div class="lang-items">${items}</div></div></details>`;
}
/** The menu's words: each language's name in English, and the word "Language". */
const LANG_EN = { en: 'English', ms: 'Malay', hi: 'Hindi', bn: 'Bangla', ur: 'Urdu', ne: 'Nepali', ar: 'Arabic' };
const LANG_WORD = { en: 'Language', ms: 'Bahasa', hi: 'भाषा', bn: 'ভাষা', ur: 'زبان', ne: 'भाषा', ar: 'اللغة' };

/** Pages made in every language: file → folder ('' for the home page). */
const PAGES = { 'index.html': '', 'products.html': 'products', 'pricing.html': 'pricing', 'contact.html': 'contact', 'signin.html': 'signin', 'signup.html': 'signup', 'privacy.html': 'privacy', 'terms.html': 'terms', 'refund.html': 'refund', 'help.html': 'help' };

/**
 * The pieces every page shares (rssmart-site/parts/): <!--part:head--> (icons, style),
 * <!--part:nav--> (the menu) and <!--part:foot--> (the closing call to action and footer).
 * The menu marks the page it is on (data-nav="products" → aria-current="page").
 */
const PARTS = Object.fromEntries(fs.readdirSync(path.join(ROOT, 'parts')).filter((f) => f.endsWith('.html')).map((f) => [f.replace(/\.html$/, ''), fs.readFileSync(path.join(ROOT, 'parts', f), 'utf8').trimEnd()]));
function withParts(text, folder) {
  return text.replace(/<!--part:(\w+)-->/g, (m, k) => {
    if (!(k in PARTS)) throw new Error(`No part ${k}`);
    return PARTS[k];
  }).replace(/ data-nav="(\w+)"/g, (m, k) => (k === folder ? `${m} aria-current="page"` : m));
}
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
      let text = withParts(fs.readFileSync(src, 'utf8'), PAGES[f]);
      // The language switch goes to the same page in the other language.
      // Search engines: one alternate link per language this page has (the source lists en and ms).
      text = text.replace(/(<link rel="alternate" hreflang="ms" href="https:\/\/\{\{DOMAIN\}\}\/ms\/([^"]*)">)/, (m, link, rest) => link + LANGS.filter((L) => L.lang !== 'ms' && covers(L, PAGES[f]))
        .map((L) => `\n<link rel="alternate" hreflang="${L.lang}" href="https://{{DOMAIN}}/${L.lang}/${rest}">`).join(''));
      const lang = (L) => { const c = withLang(ctx, L); c.v.ALT_PAGE = c.v.ALT_HREF + (PAGES[f] ? `${PAGES[f]}/` : ''); c.v.LANG_MENU = langMenu(PAGES[f], L);
        const cur = (L && L.currency) || 'MYR'; Object.assign(c.v, money(cur)); c.v.MONEY_SWITCH = moneySwitch(cur, L);
        if (L && L.locale) c.v.LOCALE = L.locale;
        return c; };
      const at = (...p) => { const d = path.join(outDir, ...p, PAGES[f]); fs.mkdirSync(d, { recursive: true }); return path.join(d, 'index.html'); };
      fs.writeFileSync(at(), render(text, lang(null)).replace('<!--stories-->', () => stories(site, 'en')));
      // Each language in i18n/ gets its own copy: /ms/ and /ms/signup/ for Bahasa Melayu.
      // A language's sign-up page starts on its own country (Bangla: Bangladesh …).
      const home = (html, L) => (L.country ? html.replace(`<option value="${L.country}">`, `<option value="${L.country}" selected>`) : html);
      for (const L of LANGS) if (covers(L, PAGES[f])) fs.writeFileSync(at(L.lang), home(render(translate(text, L), lang(L)).replace('<!--stories-->', () => stories(site, L.lang)), L));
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
  for (const key of Object.keys(DOORS)) for (const lang of ['en', 'ms']) {
    const d = path.join(outDir, ...(lang === 'ms' ? ['ms'] : []), 'go', key);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'index.html'), door(key, site, lang));
  }
  fs.mkdirSync(path.join(outDir, 'console'), { recursive: true });
  for (const f of ['index.html', 'lib.js']) fs.copyFileSync(path.join(ROOT, '..', 'saas', 'console', f), path.join(outDir, 'console', f));
  fs.writeFileSync(path.join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /leads\nDisallow: /console/\nDisallow: /api/\nSitemap: https://${site.domain}/sitemap.xml\n`);
  const url = (p, L) => `<url><loc>https://${site.domain}/${L ? `${L.lang}/` : ''}${p ? `${p}/` : ''}</loc></url>`;
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${LISTED.map((p) => url(p) + LANGS.filter((L) => covers(L, p)).map((L) => url(p, L)).join('')).join('')}</urlset>\n`);
  return outDir;
}

module.exports = {
  CURRENCIES, money, DOORS, door, build, render, values, pack, translate, untranslated, stories, withParts, LANGS, PAGES, PARTS };
if (require.main === module) console.log('Built', path.relative(process.cwd(), build()));
