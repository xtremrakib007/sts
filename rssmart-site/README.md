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
