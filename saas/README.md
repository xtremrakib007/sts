# Selling the system to other companies (one copy per company)

Each customer company gets its **own copy**: its own Firebase projects (one for
the Sales App + ERP, one for its online shop) and its own branded Android app.
The code in this repository is **Sairah Trading's copy (company #1)**, so
Sairah's build is exactly what it always was.

## Company profiles: `saas/tenants/<id>.json`

| Field | What it is |
|---|---|
| `company` | Legal name, short name (shown in the app, e.g. "STSB"), shop name, region and place ("Perak, Malaysia") |
| `locale` | Country (`MY`, `BD`, `IN`, `SG`, `NP`, `PK`, `TH` or any other) and any changes to its defaults: currency, time zone, tax (see `js/countries.js`) |
| `android` | App ID (e.g. `com.demoniaga.sales`) and app name |
| `firebase.app` | The Sales App / ERP Firebase project and its web + Android settings |
| `firebase.shop` | The online shop's Firebase project and web settings |
| `domains` | Sales App, ERP, shop and customer-email domains |
| `invoice`, `contact` | Defaults on invoices and the privacy policy until the company fills in ERP → Settings |
| `modules`, `plan` | What the company pays for (enforced from stage 4) |

`sairah.json` holds Sairah's values exactly as they are written in the code:
it is the list of what gets swapped. `sairah.json → private` lists Sairah's own
business details (address, bank account, phone, email) that must never appear
in another company's copy.

## Make a company's copy

```
node saas/icons.js demo                  # pictures from logo.png or the short name
node saas/rebrand.js demo ../build/demo-app                    # Sales App + ERP
node saas/rebrand.js demo ../build/demo-shop ../stfreshmart    # online shop
```

`rebrand.js` copies the repository, swaps every Sairah value for the company's,
puts in the company's pictures (`saas/tenants/<id>/files/`) and Firebase
Android file, blanks Sairah's address and bank details on invoices, and **fails
if any Sairah value is left**. Then build and deploy the copy as usual
(`npm ci && npm run build`, `firebase deploy --project <their project>`).

What never changes between companies: the security rules and the internal
`stsb_…` collection names (each company has its own project, so they never
meet), and the Android Java package (only the app ID changes).

`npm test` (tests/saas-rebrand.test.js) makes a full demo copy and checks it.

## Set up a new company (stage 2)

Each company gets two Google Cloud / Firebase projects: `<id>-app` (Sales App + ERP) and `<id>-shop` (online shop).

**One-time setup (you, in Google Cloud):**
1. **Platform project:** create a Google Cloud project for the platform, e.g. `saas-control`. It only holds the service account below.
2. **Service account:** create a service account in it. Give it these roles:
   - on your billing account: **Billing Account User**;
   - at organisation or folder level, or on each new project: **Project Creator**;
   - on the new projects: **Firebase Admin** and **Service Usage Admin** (it gets these automatically as the creator).
   Download its JSON key.
3. **GitHub secrets:** in this repository, under Settings → Secrets and variables → Actions, add:
   - `SAAS_PLATFORM_SA_KEY`: the JSON key;
   - `SAAS_BILLING_ACCOUNT`: the billing account id, e.g. `0X0X0X-0X0X0X-0X0X0X`;
   - `SAAS_SHOP_REPO_TOKEN`: a GitHub token that can read the shop repository.
4. **Pull requests:** tick Settings → Actions → General → **Allow GitHub Actions to create and approve pull requests**.
5. **Project quota:** a billing account starts with a small number of projects (often 5). Each company uses 2, so ask Google for more: Billing → Quotas, or the quota request form.

**For each company (from your phone: GitHub → Actions):**
1. **"SaaS: new company"**
   - Fill in: the company id, legal name, short name, country and domain.
   - It writes `saas/tenants/<id>.json`, creates both projects (Firestore, email + password login, Storage, the web and Android apps) and opens a pull request with their settings.
   - Merge the pull request.
2. **Pictures:** add them in `saas/tenants/<id>/files/` (`node saas/icons.js <id>` makes them from the short name or a `logo.png`).
3. **"SaaS: deploy company"**
   - Builds the company's copy (`saas/rebrand.js`) and deploys it to its own projects.
   - The first person to open its Sales App sets up the owner account.
4. **Custom domains:** add them in Firebase console → Hosting → Add custom domain.

**On a computer**, the same steps are:
```
node saas/provision.js new rahman --name "Rahman Traders Ltd" --short RTL --country BD --domain rahman.com.bd
node saas/provision.js rahman            # --dry-run prints the commands only
node saas/deploy.js rahman               # --only app|shop, --dry-run
```
Every step checks first whether it is already done, so running it again after a failure carries on from where it stopped. `tests/saas-provision.test.js` runs every step against a stand-in for Google Cloud.

## Every company, kept up to date (stage 3)

- **Which companies:** a company is "live" when `saas/tenants/<id>.json` has `"status": "ready"` (provision sets it) or `"live"`, and has its Firebase settings. `node saas/tenants.js deployable` lists them. To stop updates for one, set `"status": "paused"`. The demo company (`"trial"`) is never deployed.
- **On every merge to main:** **"SaaS: deploy all companies"** rebuilds and deploys each live company's Sales App + ERP to its own project, three at a time. Their Android apps pick the new code up over the air from their own Hosting.
- **After a merge in the shop repository:** its **"SaaS: update company shops"** workflow asks this repository to deploy every company's shop. It needs the shop repository secret `SAAS_STS_DISPATCH_TOKEN`: a fine-grained token with Contents read and write on this repository.
- **Android apps:** **"SaaS: Android apps"** builds each live company's own app (its app id, name, icons and Firebase settings). It publishes each as a GitHub Release `apk-<id>-v<version>-<run>`, not marked latest, so Sairah's APK link stays the same.
  - It runs on native changes (like Sairah's APK workflow) and by hand.
  - All companies' apps are signed with one platform upload key, from the secrets `SAAS_KEYSTORE_BASE64`, `SAAS_KEYSTORE_PASSWORD`, `SAAS_KEY_ALIAS` and `SAAS_KEY_PASSWORD`. Make that key the same way as Sairah's, but keep it separate. Without the key it builds a debug APK.
- **Sairah** deploys from this repository through its own workflows, as before. None of the SaaS workflows touch Sairah's projects (`tests/saas-provision.test.js` checks this).

## Plans (stage 4)

A company's plan is in its profile (`modules`, `plan`). It is written to **its own Firestore as `config/subscription`**. The apps read it there. The Firestore rules stop the company, even its owner, from changing it; only the platform account writes it.

| Part of the plan | What it does |
|---|---|
| **Modules:** `sales` (always on), `erp`, `hr`, `shop` | Without `hr`: no My HR in the Sales App and no HR & Payroll in the ERP. Without `shop`: no online-shop tab or share button, and no shop settings. Without `erp`: the ERP shows "not in your plan". |
| **Staff limit:** `userLimit` | Adding staff (one or an import) stops at the limit, with a message. If the app is bypassed, the server (`enforceStaffLimit`) switches the extra account off (status `over_limit`, sign-in disabled). That also happens when an account is switched back on over the limit. Customers and inactive staff don't count. |
| **Payment status:** `active`, `due`, `suspended` | **due:** admins see "payment due on …" (staff see nothing). When the due date plus the grace days (7 by default) has passed, **both apps lock by themselves**. **suspended:** locked now. Everyone sees "This account is paused" with only Sign Out. |

**Changing a plan:** Actions → **"SaaS: set plan"** (or `node saas/plan.js <id> …`).
- It writes the plan to the company's app at once and opens a pull request with the profile change.
- Examples:
  - payment due: status `due`, due date `2026-12-01`;
  - paid: status `active` (clears the due date);
  - lock now: `suspended`;
  - more staff: users `50`;
  - modules: `sales,erp,hr`.
- Every deploy writes the plan again from the profile.

**Sairah** has no `config/subscription`, so everything is included, there is no limit, and it never locks. `tests/plan.test.js` covers the rules. The Firestore rules test checks that nobody in a company can change its plan.

## Owner console (stage 5)

**`saas/console/`** is your page for every company. Each company card shows:
- its payment state: Active, Payment due, Locked, Being set up or Trial;
- active staff against the limit, its order count and the day it locks;
- its modules.

Locked and payment-due companies are listed first.

**The buttons start the SaaS workflows:**
- **Plan & payment:** set a payment due date, mark it paid, lock it now, or change the staff limit or modules (runs "SaaS: set plan").
- **Deploy** and **Android app.**
- **＋ New company:** sets up a company's projects (runs "SaaS: new company").
- **Refresh numbers.**
- **Recent work** links to each run.

**Signing in:** open the page and enter a **fine-grained GitHub token** for this repository with *Actions: read and write* and *Contents: read*. It stays in that browser only and is sent only to GitHub. The page has no server of its own.

**Numbers:** **"SaaS: status"** (`saas/status.js`) runs every day and from Refresh numbers. It reads each company's plan, active staff and order count from its own Firestore and keeps them as `status.json` on the `saas-status` branch.

**Putting it online:** add the repository variable **`SAAS_CONSOLE_PROJECT`** = your platform project id, e.g. `saas-control`. Give the platform service account **Firebase Hosting Admin** on that project. **"SaaS: console"** then deploys the page to `https://<project>.web.app` whenever it changes. It is never put on Sairah's or a company's site. Until then you can open `saas/console/index.html` from a computer.

## Next stages
6. Self sign-up: Billplz in Malaysia, Stripe elsewhere. 7. Sairah onto the same pipeline.
