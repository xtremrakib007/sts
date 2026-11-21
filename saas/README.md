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

## Next stages
3. Deploy every company on each merge; one signed APK per company.
4. Plans: modules, staff limit, payment due / suspended screens.
5. Owner console. 6. Self sign-up: Billplz in Malaysia, Stripe elsewhere. 7. Sairah onto the same pipeline.
