#!/usr/bin/env node
// ═══════════════ SAAS: A COMPANY'S PICTURES ═══════════════
// Makes every picture the apps use (web icons, favicon, logo, Android launcher
// icons and splash screens) for a company, at the same sizes as Sairah's, into
// saas/tenants/<id>/files/ (which saas/rebrand.js copies over the copy).
//
//   node saas/icons.js <tenant-id>
//
// With saas/tenants/<id>/logo.png the logo is used; without it, the company's
// short name on its brand colour (company.color, default green).
// Needs Playwright with Chromium (installed with the tests).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// Pictures to make: Sairah's files (any size) at these paths.
const PICTURES = [
  'logo.png', 'icon-192.png', 'icon-512.png', 'favicon.png', 'assets/st-logo-source.png',
  ...['hdpi', 'mdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].flatMap((d) => [
    `android/app/src/main/res/mipmap-${d}/ic_launcher.png`,
    `android/app/src/main/res/mipmap-${d}/ic_launcher_round.png`,
    `android/app/src/main/res/mipmap-${d}/ic_launcher_foreground.png`,
    `android/app/src/main/res/drawable-land-${d}/splash.png`,
    `android/app/src/main/res/drawable-port-${d}/splash.png`,
  ]),
  'android/app/src/main/res/drawable/splash.png',
];

/** Width and height of a PNG file. */
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 1, 4) !== 'PNG') throw new Error(`${file} is not a PNG`);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

/** What a picture looks like: a full icon, a round one, an icon foreground, or a splash screen. */
function kindOf(rel) {
  if (/splash/.test(rel)) return 'splash';
  if (/_round/.test(rel)) return 'round';
  if (/_foreground/.test(rel)) return 'foreground';
  if (rel === 'logo.png') return 'logo'; // the sign-in and splash screens' picture
  return 'icon';
}

const page = (t, logo, kind, w, h) => {
  const color = (t.company && t.company.color) || '#16a34a';
  const text = String(t.company.shortName || t.company.name || '?').slice(0, 4);
  const m = Math.min(w, h);
  // company.logoFill: the logo is already a finished square app icon, so the
  // icons use it edge to edge (rounded) instead of small on a white tile.
  const fill = !!(logo && t.company.logoFill && kind !== 'splash');
  const size = kind === 'splash' ? 40 : fill || kind === 'logo' ? 100 : 70;
  const mark = logo
    ? `<img src="${logo}" style="${fill ? 'width:100%;height:100%;object-fit:cover' : `max-width:${size}%;max-height:${size}%;object-fit:contain`}">`
    : `<div style="font:800 ${Math.round(m * (kind === 'splash' ? 0.12 : text.length > 3 ? 0.26 : 0.32))}px/1 Arial,Helvetica,sans-serif;color:${kind === 'splash' || logo ? color : '#fff'};letter-spacing:-.02em">${text.replace(/[<&>]/g, '')}</div>`;
  const bg = kind === 'splash' ? '#ffffff' : kind === 'foreground' || (logo && (fill || kind === 'logo')) ? 'transparent' : (logo ? '#ffffff' : color);
  const shape = kind === 'round' ? 'border-radius:50%;' : kind === 'icon' || (kind === 'logo' && !logo) || (fill && kind === 'logo') ? `border-radius:${Math.round(m * 0.18)}px;` : '';
  // Android adaptive icon foreground: keep the mark inside the middle 66%.
  const pad = kind === 'foreground' ? `padding:${Math.round(m * 0.17)}px;box-sizing:border-box;` : '';
  return `<!doctype html><html><body style="margin:0;background:transparent">
    <div style="width:${w}px;height:${h}px;${pad}display:flex;align-items:center;justify-content:center;background:${bg};${shape}overflow:hidden">${mark}</div></body></html>`;
};

async function makeIcons(id) {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, 'tenants', `${id}.json`), 'utf8'));
  return makeIconsFor(t, path.join(__dirname, 'tenants', id, 'logo.png'), path.join(__dirname, 'tenants', id, 'files'));
}

/** The pictures for profile t (company.color, shortName, logoFill) from logoFile into out/ (only = the paths to make). */
async function makeIconsFor(t, logoFile, out, only = PICTURES) {
  const logo = fs.existsSync(logoFile) ? 'data:image/png;base64,' + fs.readFileSync(logoFile).toString('base64') : '';
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const made = [];
  try {
    const ctx = await browser.newContext({ deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    for (const rel of only) {
      const src = path.join(ROOT, rel);
      if (!fs.existsSync(src)) continue;
      const { w, h } = pngSize(src);
      const kind = rel === 'assets/st-logo-source.png' ? 'icon' : kindOf(rel);
      await p.setViewportSize({ width: w, height: h });
      await p.setContent(page(t, logo, kind, w, h));
      const to = path.join(out, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      await p.screenshot({ path: to, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
      made.push(rel);
    }
  } finally { await browser.close(); }
  return made;
}

module.exports = { PICTURES, pngSize, kindOf, makeIcons, makeIconsFor };

if (require.main === module) {
  const id = process.argv[2];
  if (!id || id === 'sairah') { console.error('Usage: node saas/icons.js <tenant-id> (not sairah)'); process.exit(2); }
  makeIcons(id).then((m) => console.log(`✔ ${m.length} pictures in saas/tenants/${id}/files/`))
    .catch((e) => { console.error('✖ ' + e.message); process.exit(1); });
}
