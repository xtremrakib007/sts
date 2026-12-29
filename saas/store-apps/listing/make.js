#!/usr/bin/env node
// The Play Store listing of the four RsSmart apps, in every language:
//   node saas/store-apps/listing/make.js [sales,erp,pos,shop] [en-US,ms-MY,…]
// Reads the texts from saas/store-apps/listing/<locale>.json and writes, for each
// app and language, the folders the Play Console (and fastlane supply) take:
//   dist/play-listing/<app>/<locale>/title.txt, short_description.txt, full_description.txt
//   dist/play-listing/<app>/<locale>/images/icon.png                512 × 512
//   dist/play-listing/<app>/<locale>/images/featureGraphic.png      1024 × 500
//   dist/play-listing/<app>/<locale>/images/phoneScreenshots/N.png  1080 × 1920 (POS, ERP: 1920 × 1080)
// The screens come from the website's app scenes (rssmart-site/video/scenes.html),
// in Malay for ms-MY and English otherwise; the captions are in each language.
// Needs Playwright's Chromium. The fonts for Bangla, Hindi, Nepali, Arabic, Urdu and
// Thai (Noto, open licence) are fetched from npm the first time, into dist/.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const SITE = path.join(ROOT, 'rssmart-site');
const OUT = path.join(ROOT, 'dist', 'play-listing');
const FONTS = path.join(ROOT, 'dist', 'play-fonts');
const LIMITS = { title: 30, short: 80, full: 4000 };

// Which scene, and when, for each screenshot (the order matches "shots" in the texts).
const SHOTS = {
  sales: [['sales', 5600], ['sales', 9300], ['sales', 7600], ['wa', 9300]],
  erp: [['erp', 9300], ['erp', 6300], ['wa', 9300]],
  pos: [['pos', 2600], ['pos', 7000], ['pos', 9300]],
  shop: [['shop', 3200], ['shop', 6900], ['shop', 9300]],
};
const PHONE = { sales: 1, shop: 1, wa: 1 }; // the other scenes are a 1280 × 800 screen
const ACCENT = { sales: '#a3e635', erp: '#60a5fa', pos: '#f472b6', shop: '#34d399' };
const ICON = { sales: '💼', erp: '📊', pos: '🧾', shop: '🛒' };
const RTL = ['ar', 'ur'];
const FONT_PKG = {
  'noto-sans-bengali': ['Noto Sans Bengali', 'bengali'],
  'noto-sans-devanagari': ['Noto Sans Devanagari', 'devanagari'],
  'noto-naskh-arabic': ['Noto Naskh Arabic', 'arabic'],
  'noto-sans-thai': ['Noto Sans Thai', 'thai'],
};

const locales = () => fs.readdirSync(__dirname).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f)).map((f) => f.slice(0, -5)).sort();
const texts = (loc) => JSON.parse(fs.readFileSync(path.join(__dirname, loc + '.json'), 'utf8'));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Problems with one language's texts (lengths the Play Console allows, every app and caption there). */
function check(loc, t) {
  const bad = [];
  for (const app of Object.keys(SHOTS)) {
    const a = t[app];
    if (!a) { bad.push(`${loc}: no ${app}`); continue; }
    if (!a.title || a.title.length > LIMITS.title) bad.push(`${loc} ${app}: title over ${LIMITS.title}`);
    if (!a.short || a.short.length > LIMITS.short) bad.push(`${loc} ${app}: short description over ${LIMITS.short} (${(a.short || '').length})`);
    if (!a.full || a.full.length > LIMITS.full) bad.push(`${loc} ${app}: full description over ${LIMITS.full}`);
    if (!Array.isArray(a.shots) || a.shots.length !== SHOTS[app].length) bad.push(`${loc} ${app}: needs ${SHOTS[app].length} captions`);
  }
  return bad;
}

function fonts() {
  fs.mkdirSync(FONTS, { recursive: true });
  let css = '';
  for (const [pkg, [family, sub]] of Object.entries(FONT_PKG)) {
    const dir = path.join(FONTS, pkg);
    if (!fs.existsSync(dir)) {
      const tgz = execFileSync('npm', ['pack', '-q', `@fontsource/${pkg}`], { cwd: FONTS, encoding: 'utf8' }).trim().split('\n').pop();
      fs.mkdirSync(dir);
      execFileSync('tar', ['-xzf', path.join(FONTS, tgz), '-C', dir, '--strip-components=1']);
      fs.unlinkSync(path.join(FONTS, tgz));
    }
    for (const w of [400, 700]) {
      const f = path.join(dir, 'files', `${pkg}-${sub}-${w}-normal.woff2`);
      css += `@font-face{font-family:'${family}';font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(f).toString('base64')}) format('woff2')}\n`;
    }
  }
  return css;
}
const FAMILY = "Inter,'Noto Sans Bengali','Noto Sans Devanagari','Noto Naskh Arabic','Noto Sans Thai',system-ui,sans-serif";

function serve() {
  const srv = http.createServer((req, res) => {
    const f = path.join(SITE, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

/** One still of a scene, as a data: URL. */
async function still(browser, base, scene, lang, t) {
  const phone = !!PHONE[scene];
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: phone ? 2 : 1.25 });
  await page.goto(`${base}/video/scenes.html?scene=${scene}&lang=${lang}`);
  await page.waitForSelector('body[data-ready]');
  await page.evaluate((x) => window.frame(x), t);
  // No pointer or tap ring in a store picture.
  await page.addStyleTag({ content: '.cur,.tap,.ripple{display:none!important}' });
  const png = await page.screenshot({ type: 'png' });
  await page.close();
  return 'data:image/png;base64,' + png.toString('base64');
}

const page = (css, dir, body, w, h) => `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><style>${css}
*{box-sizing:border-box;margin:0}html,body{width:${w}px;height:${h}px;overflow:hidden}
body{font-family:${FAMILY};color:#fff;background:radial-gradient(1200px 700px at 15% 0%,#173a6b 0%,#0b1530 55%,#070d1f 100%)}
.glow{position:absolute;inset:0;background:radial-gradient(600px 400px at 85% 100%,var(--a) 0%,transparent 70%);opacity:.22}
</style></head><body>${body}</body></html>`;

function featureHtml(css, loc, app, t, shot) {
  const dir = RTL.includes(loc) ? 'rtl' : 'ltr';
  const phone = PHONE[SHOTS[app][0][0]];
  const dev = phone
    ? `<div style="position:absolute;bottom:-150px;inset-inline-end:70px;width:270px;height:584px;border-radius:40px;border:8px solid #1e293b;background:#000 url(${shot}) top/cover;box-shadow:0 30px 60px -10px rgba(0,0,0,.6);transform:rotate(${dir === 'rtl' ? '' : '-'}6deg)"></div>`
    : `<div style="position:absolute;top:96px;inset-inline-end:28px;width:500px;height:312px;border-radius:14px;border:6px solid #1e293b;background:#fff url(${shot}) top left/cover;box-shadow:0 30px 60px -10px rgba(0,0,0,.6)"></div>`;
  return page(css, dir, `<div class="glow" style="--a:${ACCENT[app]}"></div>
<div style="position:absolute;top:58px;inset-inline-start:64px;width:${phone ? 560 : 410}px">
 <div style="display:flex;align-items:center;gap:16px"><img src="LOGO" style="width:76px;height:76px;border-radius:18px;background:#fff">
  <div style="font-size:44px;font-weight:800;letter-spacing:-.5px;direction:ltr">Rs<span style="color:${ACCENT[app]}">Smart</span> ${esc(t.title.replace(/^RsSmart\s*/, ''))}</div></div>
 <div lang="${loc}" style="margin-top:34px;font-size:${t.short.length > 66 || loc === 'th' ? 30 : 34}px;line-height:1.35;font-weight:700;word-break:keep-all;overflow-wrap:anywhere">${esc(t.short)}</div>
 <div style="margin-top:26px;display:inline-flex;gap:10px;align-items:center;padding:10px 18px;border-radius:999px;background:rgba(255,255,255,.08);font-size:20px"><span>${ICON[app]}</span><span style="direction:ltr">rssmart.org</span></div>
</div>${dev}`, 1024, 500);
}

function shotHtml(css, loc, app, caption, shot, phone) {
  const dir = RTL.includes(loc) ? 'rtl' : 'ltr';
  if (phone) {
    return page(css, dir, `<div class="glow" style="--a:${ACCENT[app]}"></div>
<div style="position:absolute;top:120px;left:80px;right:80px;text-align:center;font-size:${caption.length > 34 ? 64 : 74}px;line-height:1.25;font-weight:800">${esc(caption)}</div>
<div style="position:absolute;top:470px;left:50%;margin-left:-345px;width:690px;height:1494px;border-radius:84px;border:16px solid #1e293b;background:#000 url(${shot}) top/cover;box-shadow:0 40px 90px -20px rgba(0,0,0,.7)"></div>`, 1080, 1920);
  }
  return page(css, dir, `<div class="glow" style="--a:${ACCENT[app]}"></div>
<div style="position:absolute;top:0;bottom:0;inset-inline-start:90px;width:520px;display:flex;align-items:center;font-size:${caption.length > 30 ? 66 : 76}px;line-height:1.22;font-weight:800">${esc(caption)}</div>
<div style="position:absolute;top:170px;inset-inline-end:70px;width:1180px;height:740px;border-radius:24px;border:12px solid #1e293b;background:#fff url(${shot}) top left/cover;box-shadow:0 40px 90px -20px rgba(0,0,0,.7)"></div>`, 1920, 1080);
}

async function render(browser, html, w, h, file) {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.setContent(html, { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await p.screenshot({ path: file, type: 'png' });
  await p.close();
}

async function main() {
  const apps = (process.argv[2] || Object.keys(SHOTS).join(',')).split(',');
  const locs = (process.argv[3] || locales().join(',')).split(',');
  const bad = locs.flatMap((l) => check(l, texts(l)));
  if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
  const { chromium } = require('playwright');
  const css = fonts();
  const logoFile = path.join(SITE, 'src', 'img', 'logo-512.png');
  const logo = 'data:image/png;base64,' + fs.readFileSync(logoFile).toString('base64');
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const cache = {};
  try {
    for (const loc of locs) {
      const t = texts(loc);
      const lang = loc.startsWith('ms') ? 'ms' : 'en';
      for (const app of apps) {
        const a = t[app];
        const dir = path.join(OUT, app, loc);
        fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'title.txt'), a.title + '\n');
        fs.writeFileSync(path.join(dir, 'short_description.txt'), a.short + '\n');
        fs.writeFileSync(path.join(dir, 'full_description.txt'), a.full + '\n');
        fs.copyFileSync(logoFile, path.join(dir, 'images', 'icon.png'));
        const shots = [];
        for (const [scene, at] of SHOTS[app]) {
          const k = `${scene}-${lang}-${at}`;
          shots.push((cache[k] = cache[k] || (await still(browser, base, scene, lang, at))));
        }
        await render(browser, featureHtml(css, loc, app, a, shots[0]).replace('LOGO', logo), 1024, 500, path.join(dir, 'images', 'featureGraphic.png'));
        for (let i = 0; i < shots.length; i++) {
          const phone = !!PHONE[SHOTS[app][i][0]] || !!PHONE[SHOTS[app][0][0]];
          const [w, h] = phone ? [1080, 1920] : [1920, 1080];
          await render(browser, shotHtml(css, loc, app, a.shots[i], shots[i], !!PHONE[SHOTS[app][i][0]] && phone), w, h, path.join(dir, 'images', 'phoneScreenshots', `${i + 1}.png`));
        }
        console.log(`✔ ${app} ${loc}`);
      }
    }
  } finally {
    await browser.close();
    srv.close();
  }
}

module.exports = { SHOTS, LIMITS, locales, texts, check };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
