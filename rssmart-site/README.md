# rssmart.org — the RS SMART SOLUTIONS website

A static, dependency-free site for **RsSmart** (RsSmart Sales, RsSmart ERP,
RsSmart POS, RsSmart Website, WhatsApp Automation).

- `src/` — the pages (`index.html`, `privacy.html`), `style.css`, `site.js` (menu,
  scroll reveals, counters, the live demo dashboard, the demo-request form).
- `site.json` — contact details and the sign-up address. Blank ones are hidden.
  Until `signupUrl` is set, the trial buttons go to the contact form.
- Prices come from `saas/prices.json`, the same file as the sign-up page.
- `src/img/` — photos from Unsplash (free licence, see `src/img/CREDITS.md`), resized to WebP.

Build: `node rssmart-site/build.js` → `rssmart-site/dist/` (upload that folder
to any static host). Test: `node --test tests/rssmart-site.test.js`.
The live dashboard in the hero is sample data, for show. Animations switch
off for people who ask their device for reduced motion.

## Online (Cloudflare)

- Live now: https://rssmart-site.xtremrakib.workers.dev (Worker `rssmart-site`).
- `deploy-cloudflare.js` packs `dist/` into one Worker (pages, CSS, JS, photos)
  with security headers, caching and a 404 that shows the home page.
  `www.` redirects to the bare domain.
- To deploy by hand: `node rssmart-site/build.js && node rssmart-site/deploy-cloudflare.js`
  (needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`).
- The workflow `.github/workflows/rssmart-site.yml` deploys on every change to
  main once the repository has the secret `CLOUDFLARE_API_TOKEN` and the
  variable `CLOUDFLARE_ACCOUNT_ID`.
- **rssmart.org itself:** add the domain to the same Cloudflare account
  (dash.cloudflare.com → Add a domain → Free plan), change the nameservers at
  the domain registrar to the two Cloudflare gives, then run the deploy with
  `CF_DOMAINS=rssmart.org,www.rssmart.org`: it attaches both names to the
  Worker and Cloudflare issues the HTTPS certificate.
