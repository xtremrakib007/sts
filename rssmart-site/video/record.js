#!/usr/bin/env node
// Records the website's app videos from video/scenes.html, frame by frame:
//   node rssmart-site/video/record.js [scene,scene…] [en,ms]
// Writes rssmart-site/src/video/<scene>-<lang>.mp4 (H.264) and .webm (VP9), no sound,
// and <scene>-<lang>.webp (the still shown before the video plays).
// Needs Playwright's Chromium and ffmpeg. Run it again after changing scenes.html.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'src', 'video');
const FPS = 30;
// [viewport width, height, pixel ratio, video width, still at (ms)]
const SCENES = {
  erp: [1280, 800, 1, 1280, 6200],
  pos: [1280, 800, 1, 1280, 5600],
  sales: [390, 844, 2, 540, 3300],
  shop: [390, 844, 2, 540, 4800],
  wa: [390, 844, 2, 540, 8600],
};

function serve() {
  const types = { '.html': 'text/html', '.png': 'image/png', '.webp': 'image/webp' };
  const srv = http.createServer((req, res) => {
    const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

async function main() {
  const scenes = (process.argv[2] || Object.keys(SCENES).join(',')).split(',');
  const langs = (process.argv[3] || 'en,ms').split(',');
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const sc of scenes) for (const lang of langs) {
      const [w, h, dpr, vw, still] = SCENES[sc];
      const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
      page.on('pageerror', (e) => { throw e; });
      await page.goto(`${base}/video/scenes.html?scene=${sc}&lang=${lang}`);
      await page.waitForSelector('body[data-ready]');
      await page.waitForTimeout(300);
      const ms = await page.evaluate(() => window.SCENE_MS);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `rsvid-${sc}-`));
      const n = Math.round((ms / 1000) * FPS);
      for (let i = 0; i < n; i++) {
        await page.evaluate((t) => window.frame(t), (i * 1000) / FPS);
        await page.screenshot({ path: path.join(tmp, `${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 92 });
      }
      await page.evaluate((t) => window.frame(t), still);
      const stillPng = path.join(tmp, 'still.png');
      await page.screenshot({ path: stillPng });
      await page.close();
      const name = `${sc}-${lang}`;
      const scale = `scale=${vw}:-2:flags=lanczos`;
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(tmp, '%04d.jpg'),
        '-vf', `${scale},format=yuv420p`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-tune', 'animation',
        '-movflags', '+faststart', '-an', path.join(OUT, `${name}.mp4`)]);
      // WebM (VP9) for browsers without H.264, such as Chromium on Linux
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(tmp, '%04d.jpg'),
        '-vf', `${scale},format=yuv420p`, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '40', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2',
        '-an', path.join(OUT, `${name}.webm`)]);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', stillPng, '-vf', scale, '-quality', '78', path.join(OUT, `${name}.webp`)]);
      fs.rmSync(tmp, { recursive: true, force: true });
      const kb = (f) => Math.round(fs.statSync(path.join(OUT, f)).size / 1024);
      console.log(`${name}: ${kb(`${name}.mp4`)} kB mp4, ${kb(`${name}.webm`)} kB webm, ${kb(`${name}.webp`)} kB still`);
    }
  } finally {
    await browser.close();
    srv.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
