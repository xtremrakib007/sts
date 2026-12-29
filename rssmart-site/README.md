# rssmart.org — the RS SMART SOLUTIONS website

A static, dependency-free site for **RsSmart** (RsSmart Sales, RsSmart ERP,
RsSmart POS, RsSmart Website, WhatsApp Automation).

- `src/` — the pages (`index.html`, `signup.html`, `privacy.html`, `terms.html`, `refund.html`, `leads.html`), `style.css`, `site.js` (menu,
  scroll reveals, counters, the live demo dashboard, the demo-request form), `signup.js`.
- `site.json` — contact details, `regNo` (your SSM registration number, shown on the legal pages) and `signupApi`, the sign-up platform. Blank ones are hidden.
- Prices come from `saas/prices.json`, the same file as the sign-up page.
- `src/img/` — photos from Unsplash (free licence, see `src/img/CREDITS.md`), resized to WebP.

Build: `node rssmart-site/build.js` → `rssmart-site/dist/` (upload that folder
to any static host). Test: `node --test tests/rssmart-site.test.js`.
The live dashboard in the hero is sample data, for show. Animations switch
off for people who ask their device for reduced motion.

## Sign-up (/signup/, /ms/signup/)

Every "Free trial" button goes to the site's own sign-up page. The pricing examples open it with their products already picked (`/signup/?p=sales,erp,whatsapp`). On the page, the visitor:
1. picks products and monthly or yearly, and enters the staff count; the total, the bundle discount and the extra staff update as they go;
2. enters the company: registered name, short name, their own name, phone, email, country and the system's address (`<id>-app.web.app`, suggested from the name);
3. picks a brand colour and a logo.

The prices and rules are the platform's own: the build copies `saas/prices.json` and `saas/billing/billing.js` to `/signup/`.

**Where the sign-up goes:**
- **`signupApi` set** (the platform, `https://<platform project>.web.app`): the page posts to its `/api/signup` and sends the visitor to pay (Billplz in Malaysia, Stripe elsewhere). After paying they come back to `rssmart.org/signup/?done=<id>` (or `/ms/signup/`) and see where their system will be. The platform accepts sign-ups only from `https://rssmart.org` and `https://www.rssmart.org`. Add others, such as the workers.dev address, with `SIGNUP_ORIGINS` in the platform's `.env`.
- **`signupApi` blank** (until the platform is online): the sign-up is saved with the demo requests (`/api/signup-request`). On the Demo requests page it shows as **"Sign-up: Sales + ERP + …"**, with the package, company id, short name, country, domain and colour in its note. You get a "✍️ New sign-up" message (Telegram or email). Set the company up by hand ("SaaS: new company"). The visitor is told you send the sign-in details within one working day. The logo is asked for later.

## 3D and the app videos

The hero shows a laptop and a phone in 3D playing short app videos. They tilt
toward the pointer and turn as you scroll. Floating notifications sit in front,
and a globe of dots turns behind them. "See it in action" plays each product's
video in its device (laptop, tablet or phone). The photos zoom and pan slowly
and tilt under the pointer, and sections tip into place as they appear. All
motion stops for people whose device asks for reduced motion.

The videos are made, not filmed: `video/scenes.html` draws each app screen
(ERP, Sales, POS, online shop, WhatsApp) at any moment, and
`node rssmart-site/video/record.js` records it frame by frame (30 fps,
10 s loops). For each scene, in English and Malay, it writes to
`src/video/` an MP4 (H.264), a WebM (VP9, for browsers without H.264) and a
still image shown before playing. In total they take about 5 MB, about
250 kB per video. The page loads a video only when it comes near the screen
and pauses it when it leaves. Change a screen in `scenes.html`, then run the
recorder again.

On Cloudflare the videos are kept in a Workers KV store
(`rssmart-site-media`) rather than inside the Worker, so the Worker stays
under its size limit. They are served with byte ranges, which Safari needs.
The API token needs **Workers KV Storage: Edit** as well as Workers Scripts
and D1.

## Bahasa Melayu (/ms/)

`i18n/ms.js` holds the Malay for every line on the home page. The build writes
`dist/ms/index.html` from it, with an EN / BM switch in the menu, `hreflang`
links for search engines and `/ms/` in the sitemap. `site.js` writes its own
words (the rotating headline, the live feed, form messages) in Malay on that
page, and the form server answers its errors in Malay.

When you change English text on the page, add its Malay to `i18n/ms.js`
(names, prices and samples that stay the same go in `KEEP`): the test lists
any line that is missing. Another language: add `i18n/<code>.js` the same way.

## Hindi, Bangla, Urdu, Nepali and Arabic (/hi/, /bn/, /ur/, /ne/, /ar/)

`i18n/hi.js`, `bn.js`, `ur.js`, `ne.js` and `ar.js` cover the main pages: home,
products, pricing, contact, sign in, sign-up and the help centre (`pages` in
each file). The privacy, terms and refund pages stay in English and Malay; links
to them from these languages go to the English copy. Urdu and Arabic pages are
right to left (`dir: 'rtl'`).

### Prices in each country's money

Each language file names its currency (`currency`), country (`country`) and
`locale`: Bangla shows taka, Hindi Indian rupees, Urdu Pakistani rupees, Nepali
Nepali rupees and Arabic US dollars; English and Malay ringgit. All amounts come
from `saas/prices.json`. The pricing and products pages have a currency switch
(`{{MONEY_SWITCH}}`): `site.js` swaps every `[data-m]` amount, remembers the
choice and adds `?c=<country>` to the sign-up links, so sign-up opens on that
country. A language's sign-up page starts on its own country.

- The menu has a language list (every language that has the page) in place of
  the EN / BM switch.
- `JS` in each file holds the words `site.js`, `signup.js` and `help.js` write (sign-up
  summary, form messages); the page gets them as `window.RS_T`. `{n}`, `{price}`
  and similar are filled in by the script.
- The live feed and rotating words on the home page show only in English and
  Malay.
- The translations were written for this site and not yet read by a native
  speaker: have one read each language before you promote it.
- Prices on these pages are still shown in ringgit; the sign-up page quotes
  the visitor's own currency (BDT, PKR, NPR, INR …) once they pick a country.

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

## Legal pages (/privacy/, /terms/, /refund/ and /ms/…)

- **Privacy notice** (PDPA 2010), **Terms of service** and **Refund policy**, in English and Bahasa Melayu (`i18n/ms.js`). Billplz and Stripe ask for these before they open a merchant account; Google Play asks for the privacy link.
- Linked from the home page footer, the sign-up page (the "I agree" box names all three) and each other. The old `/privacy.html` forwards to `/privacy/`.
- **Have them read before you rely on them.** They are a plain-language starting point, not legal advice. The policies in them are choices you can change:
  - free trial, then monthly plans are not refunded for the month in progress;
  - yearly plans: a full refund within 14 days of the first yearly payment;
  - locked 7 days after a missed due date, data kept;
  - data downloadable for 30 days after an account closes, backups gone 35 days later;
  - liability capped at 12 months' fees; Malaysian law and courts.
- When you change one, change the date in "Last updated" and its Malay line too.

## Help centre (/help/, /ms/help/)

`src/help.html`: short how-tos for a new company's first week — first steps,
staff, products and shops, the first invoice, installing the app, printers,
WhatsApp, the reps' end of day, and plan and payment. Malay in `i18n/ms.js`;
button and screen names stay as the app shows them (KEEP). Linked from every
footer and the sitemap, and from the welcome message the owner console writes.
Keep it in step with the app when a screen changes.

## Official door pages: erp., sales., shop., pos.rssmart.org

Each address opens an official sign-in page for that product (`door()` in
`build.js`, served by the Worker from `/go/<product>/`, in English and Malay).
A company types its id (e.g. `satulink`, remembered for next time) and goes
to its own system: `https://<id>-app.web.app/portal/` (ERP),
`https://<id>-app.web.app/` (Sales App) or `https://<id>-shop.web.app/`
(shop). `src/door.js` only ever opens those addresses. Settings in
`site.json`:
- `posUrl`: the RsPOS web app opened by pos.rssmart.org. Blank: "your link is
  in your welcome message".
- `demoUrl`: adds **Try the live demo** on the ERP and Sales pages.
- `ownCompany`: RS SMART SOLUTIONS' own company id. Adds a **staff** button.

The four addresses are attached to the Worker by the deploy (`CF_DOMAINS`).

## Customer stories

`site.json` → `testimonials` (quote, quote_ms, name, role, company, logo) and
`caseStudies` (company, title, result, text, each with an optional `_ms`). They
appear above the prices, in place of `<!--stories-->` (`stories()` in
`build.js`); with none, nothing is shown. Add only what customers agreed to
share. The help centre has a search box (`src/help.js`), and ❓ Help in the
Sales App and the ERP opens the topic for the page (`js/setup-guide.js`
`HELP_TOPICS`).

## Owner console (/console/)

The owner console (`saas/console/`, see `saas/README.md` stage 5) is copied to **/console/** on every build, so you can open it from your phone. It has no secrets: it works only with the GitHub token you give it, which stays in that browser. The page is kept out of search, isn't cached, and may only talk to GitHub and this site.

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
- **Sign-ups** also have **⚙️ Set up this company**. It opens the owner console's
  New company form in a new tab, filled in from the sign-up: company id, legal
  name, short name, country, domain, package (`sales+erp+whatsapp:30`), contact
  email and the first payment date (the day the free trial ends). Check it and
  press Create: that starts "SaaS: new company", and the request becomes
  **Signed up**.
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
