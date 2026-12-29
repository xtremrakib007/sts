# RsSmart apps on the Play Store

RS SMART SOLUTIONS' own Android apps, one per product:

| App | Play Store id | Opens |
|---|---|---|
| **RsSmart Sales** | `org.rssmart.sales` | `https://<company id>-app.web.app/` |
| **RsSmart ERP** | `org.rssmart.erp` | `https://<company id>-app.web.app/portal/` |
| **RsSmart POS** | `org.rssmart.pos` | `<RSPOS_APP_URL>/login?c=<company id>` |
| **RsSmart Shop** | `org.rssmart.shop` | `https://<company id>-shop.web.app/` |

For companies that don't want their own name and logo: they install the
RsSmart app, type their **company ID** once (it is remembered), and the app
opens their own system: the same full Sales App, ERP, POS or shop as STSB, every
screen and feature, with their own data. Anyone can tap **▶ Try the demo** to
use the RsSmart demo company (every feature, sample data, wiped every night,
with a **✨ What's inside** tour). The app has no sign-up or payment buttons:
subscriptions are bought on rssmart.org (Play Store payment rules). The Android back button from the
company's first screen comes back to the company ID screen (to switch company).
The system itself is loaded live, so every update reaches the apps at once
with no new upload. Camera, photos, GPS check-in (Sales), sharing and printing
work. Not in these apps: push notifications and background location
(a company's own branded app, `saas-apk.yml`, has them).

Made by `saas/store-app.js` from the Sales App's Android project:
`apps.json` (names, ids, version), `door.html` / `door.js` (the company ID
screen, English and Malay), `files/` (the RsSmart launcher icons and splash,
from `node saas/store-app.js icons`).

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
4. **Store listing**: short and full description, the 512×512 icon
   (`rssmart-site/src/img/logo-512.png`), a 1024×500 feature graphic and at least
   2 phone screenshots.
5. **Testing → Internal testing** (or **Closed testing**) → Create release →
   upload the `.aab` → Play App Signing: accept. New personal accounts must run a
   closed test with 12 testers for 14 days before Production; organisation
   accounts can go straight to Production.
6. **Production** → Create release → the same `.aab` → Review → Start rollout.
