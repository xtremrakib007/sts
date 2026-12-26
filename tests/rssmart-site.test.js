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
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\{\{|<!--if:/, 'nothing left unfilled');
  for (const id of ['sales', 'erp', 'pos', 'shop', 'whatsapp']) {
    assert.match(html, new RegExp(`RM ${prices.products[id].prices.MYR.month}<`), id);
  }
  assert.match(html, /RS SMART SOLUTIONS/);
  for (const f of ['style.css', 'site.js', 'favicon.ico', 'apple-touch-icon.png', 'img/logo-96.png', 'img/og.jpg', 'privacy.html', 'robots.txt', 'sitemap.xml']) assert.ok(fs.existsSync(path.join(out, f)), f);
  const all5 = site.pack(['sales', 'erp', 'pos', 'shop', 'whatsapp']);
  assert.equal(all5.net, all5.list * (1 - prices.bundles['5'] / 100), 'bundle discount as on the sign-up page');
});

test('without a sign-up address the buttons go to the contact form; values are escaped', () => {
  const ctx = site.values();
  assert.ok(ctx.v.SIGNUP === '#contact' || /^https:\/\//.test(ctx.v.SIGNUP));
  const out = site.render('<a href="{{SIGNUP}}">{{COMPANY}}</a><!--if:nope-->x<!--/if-->', { v: { SIGNUP: '#contact', COMPANY: 'A&B <x>' }, has: {} });
  assert.equal(out, '<a href="#contact">A&amp;B &lt;x&gt;</a>');
  assert.throws(() => site.render('{{MISSING}}', { v: {}, has: {} }), /No value/);
});

test('Cloudflare worker serves every built file', () => {
  const { workerSource } = require('../rssmart-site/deploy-cloudflare.js');
  const src = workerSource([
    { rel: '/index.html', ext: '.html', mod: 'f0.txt' },
    { rel: '/img/a.webp', ext: '.webp', mod: 'f1.bin' },
  ]);
  assert.match(src, /import f0 from "\.\/f0\.txt"/);
  assert.match(src, /"\/img\/a\.webp": \[f1, "image\/webp"\]/);
  assert.match(src, /X-Content-Type-Options/);
});
