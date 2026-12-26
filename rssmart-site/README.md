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

## Bahasa Melayu (/ms/)

`i18n/ms.js` holds the Malay for every line on the home page. The build writes
`dist/ms/index.html` from it, with an EN / BM switch in the menu, `hreflang`
links for search engines and `/ms/` in the sitemap. `site.js` writes its own
words (the rotating headline, the live feed, form messages) in Malay on that
page, and the form server answers its errors in Malay.

When you change English text on the page, add its Malay to `i18n/ms.js`
(names, prices and samples that stay the same go in `KEEP`): the test lists
any line that is missing. Another language: add `i18n/<code>.js` the same way.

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

## Demo requests

- The contact form posts to `/api/demo` (code: `worker/api.js`). Each request is
  saved in the Cloudflare D1 database **rssmart-site** (table `leads`).
- **Spam:** a hidden honeypot field, Cloudflare Turnstile (invisible for most
  people), and at most 5 requests an hour from one address. If Turnstile cannot
  load in a visitor's browser, the request is still saved (at most 2 an hour)
  and marked **Not verified**.
- **Your list:** `/leads` (password = the Worker secret `LEADS_PASSWORD`). Each
  request has WhatsApp and Call buttons, a status (New, Contacted, Demo booked,
  Signed up, Not interested) and your notes.
- **Telegram alert (optional):** make a bot with @BotFather, send your bot
  "hi", then deploy with `TELEGRAM_BOT_TOKEN=<token>` (or the repository secret
  `RSSMART_TELEGRAM_BOT_TOKEN`): the deploy finds your chat and saves both.
- **Email alert (later):** once rssmart.org is on Cloudflare with Email
  Routing, add a `send_email` binding `EMAIL` and the secrets `NOTIFY_EMAIL`,
  `FROM_EMAIL`.
- To change the password: deploy with `LEADS_PASSWORD=<new>` (or set the
  repository secret `RSSMART_LEADS_PASSWORD`).

## Live demo

When `site.json` has `demoUrl` (the demo company's Sales App, e.g.
`https://rssmart-demo-app.web.app`), the site shows a "Try the live demo"
button and a section with four ways in: owner, sales rep, driver and
storekeeper. Each link signs the visitor straight in. See saas/README.md,
stage 13.
