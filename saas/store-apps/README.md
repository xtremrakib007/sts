# RsSmart apps for the Play Store

RS SMART SOLUTIONS' own Android apps: **RsSmart Sales, RsSmart ERP, RsSmart POS
and RsSmart Shop**. One app for every company that does not want its own
branding; each company's data stays in its own database (its own Firebase
project), never mixed with another's. A company that wants its own name and
logo still gets its own branded app (`saas-apk.yml`, "SaaS: Android apps").
RsSmart's sample company (`rssmart-demo`) is the showcase in the same apps.

**Sales and ERP are full apps, like STSB.** The first screen asks company ID,
email and password. The app downloads that company's complete system once from
`https://<id>-app.web.app/ota/` (the package STSB's own updates use), switches
to it and signs in. From then on it opens straight to that system, runs it from
the phone (offline too) and keeps it up to date by itself. "Change company" on
its sign-in screen goes back to the first screen. ERP opens at the ERP.

**Shop and POS** open the company's own shop / POS from its company ID.

**Languages.** The first screen speaks every language the apps have: English,
Bahasa Melayu, Hindi, Bangla, Urdu, Nepali, Thai and Arabic (`door-words.js`),
right to left for Urdu and Arabic. It follows the phone's language; 🌐 at the
top changes it. The company's system then opens in the same language (the
Sales App and ERP lists in `js/i18n/`), and staff can change it there in My
Profile. A language shows in the company's own picker only once the company
has ticked it "checked" (ERP → Settings).

Not in the shared apps: push notifications (each company's own Firebase
project would need this app registered) and background location (Play Store
declaration). Check-in GPS while the app is open works.
## Build

GitHub → **Actions** → **RsSmart: Play Store apps** → **Run workflow** (all, or one app).
Each app becomes a Release `store-<app>-v<version>-<build>` with:
- `RsSmart-<App>.aab`: the file for the Play Console.
- `RsSmart-<App>.apk`: install on a phone to try it first.

The build number goes up with every run. For a new version shown in the store,
raise `version` in `apps.json`. POS needs the repository variable
`RSPOS_APP_URL` (the RsPOS web app address); without it POS is skipped.

Signing ("upload key"): RS SMART SOLUTIONS' own key, never STSB's. Make it once
with **Actions → RsSmart: make the Play Store key** (needs the secret
`SAAS_GITHUB_TOKEN`: a fine-grained GitHub token for this repository with
"Secrets: Read and write"). It is made inside GitHub and saved as the secrets
`RSSMART_KEYSTORE_BASE64`, `RSSMART_KEYSTORE_PASSWORD`, `RSSMART_KEY_ALIAS`,
`RSSMART_KEY_PASSWORD`; nobody sees it. One key serves all four apps; keep it for
every later upload (with Play App Signing a lost upload key can be reset in the
Play Console). Without the key the workflow builds a debug APK only.

## Put them on the Play Store (once per app)

1. A Google Play developer account (play.google.com/console, one-time USD 25),
   as an **organisation** in the name RS SMART SOLUTIONS (needs the SSM number
   and a D-U-N-S number), so the store shows "RS SMART SOLUTIONS".
2. **Create app** → name `RsSmart Sales` (etc.), App, Free.
3. **App content**: privacy policy `https://rssmart.org/privacy/`; app access:
   "All or some functionality is restricted" → give Google a demo company ID and
   sign-in; ads: none; data safety: name, email, phone, location (Sales), photos,
   "collected, encrypted in transit, users can ask for deletion".
4. **Store listing**: all of it is ready in eight languages (see "The store
   listing" below): title, short and full description, the 512×512 icon, the
   1024×500 feature graphic and 3–4 phone screenshots per app. Add English (US)
   as the default, then **Manage translations → Add your own translations** for
   ms-MY, hi-IN, bn-BD, ur, ne-NP, ar and th, and paste each one's files.
5. **Testing → Internal testing** (or **Closed testing**) → Create release →
   upload the `.aab` → Play App Signing: accept. New personal accounts must run a
   closed test with 12 testers for 14 days before Production; organisation
   accounts can go straight to Production.
6. **Production** → Create release → the same `.aab` → Review → Start rollout.

## The store listing

The Play Store texts of the four apps are in `saas/store-apps/listing/<language>.json`:
English (en-US), Malay (ms-MY), Hindi (hi-IN), Bangla (bn-BD), Urdu (ur), Nepali
(ne-NP), Arabic (ar) and Thai (th). These are the same languages as the apps. Each file has
the title, the short description (80 characters at most), the full description
(4000 at most) and the screenshot captions, for each app.

`npm run play-listing` (or `node saas/store-apps/listing/make.js [apps] [languages]`)
writes everything the Play Console asks for into `dist/play-listing/<app>/<language>/`:

- `title.txt`, `short_description.txt`, `full_description.txt`
- `images/icon.png` (512 × 512) and `images/featureGraphic.png` (1024 × 500)
- `images/phoneScreenshots/1.png …` 1080 × 1920. POS and ERP's office screens are
  1920 × 1080.

The folders follow fastlane's layout (`fastlane supply --metadata_path
dist/play-listing/sales`), or you can upload them by hand. The screens are the
website's app scenes (`rssmart-site/video/scenes.html`), in Malay for ms-MY and in
English for the other languages. The caption above each screen is in the listing's
own language. The script needs Playwright's Chromium. The first time it runs, it
fetches the open Noto fonts for Bangla, Hindi, Nepali, Arabic, Urdu and Thai from
npm. `tests/play-listing.test.js` checks the lengths and that every language has
every app.

Ask a native speaker to read the non-English texts before you publish.
