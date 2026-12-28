# Selling the system to other companies (one copy per company)

Each customer company gets its **own copy**: its own Firebase projects (one for
the Sales App + ERP, one for its online shop) and its own branded Android app.
The code in this repository is **Sairah Trading's copy (company #1)**, so
Sairah's build is exactly what it always was.

## The platform's brand: RsSmart by RS SMART SOLUTIONS

What we sell is **RsSmart**, by **RS SMART SOLUTIONS**. Its products are
**RsSmart Sales** (the Sales App), **RsSmart ERP**, **RsSmart POS** (RsPOS, the
`rspos` repository), **RsSmart Website** (the online shop) and **WhatsApp
Automation**. The names live in `saas/prices.json` (`brand`, and each product's
`name`), so the sign-up page, the owner console and the bills say the same.
A package bill names the brand once: "RsSmart Sales + ERP + WhatsApp Automation".
Each customer company's own apps still carry **its** name and logo, not ours.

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
   - With a Google Cloud **organisation**: the repository **variable** `SAAS_ORG` (Variables tab), the organisation's number (IAM & Admin → Settings). A service account cannot create projects without it. Or `SAAS_FOLDER`, a folder's number.
4. **Pull requests:** tick Settings → Actions → General → **Allow GitHub Actions to create and approve pull requests**.
5. **Project quota:** a billing account starts with a small number of projects (often 5). Each company uses 2, so ask Google for more: Billing → Quotas, or the quota request form.

**For each company (from your phone: GitHub → Actions):**
1. **"SaaS: new company"**
   - Fill in: the company id, legal name, short name, country and domain.
   - Optional: the **shop name** (`shop_name`, e.g. MYMART): the online shop's name, also used on WhatsApp messages. Empty: "<name> Online".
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

**On the website:** every website build copies it to **https://rssmart.org/console/** (`rssmart-site/`), so it opens from your phone today. On the Demo requests page, a sign-up's **⚙️ Set up this company** opens the New company form here filled in (`#new?id=…&plan=…&lead=…`, `prefill()` in `lib.js`); after Create, the request is marked Signed up.

**Messages to the owner.** Each company card has **👋 Welcome** and **⏰ Payment reminder** (`welcome()`, `reminder()` in `lib.js`). Welcome: its Sales App and ERP addresses, the newest Android app from Releases, the first steps, the help centre and the trial's end. Payment reminder: the trial ending or the next payment, the days left (or when it locks, once overdue), the price you type and the payment link. English or Bahasa Melayu; edit the text, then **WhatsApp** (to the profile's `contact.phone`), **Email** (`contact.email`) or **Copy** — they open on your own device, nothing is sent by the server. New companies take a contact mobile (console form, sign-up, `--phone`, the workflow's `phone`).

**Is it being used?** The daily numbers (`saas/status.js`) also read each company's orders in the last 7 days, its last sign-in (`signins/`) and how far "Getting started" is (`config/setup.progress`, saved by the Sales App). Each card shows them; **📞 Needs a call** lists companies whose trial or payment is 14 days away or less (or due) and that have not signed in for 7 days, took no orders this week or are under half way through Getting started — or any company quiet for 14 days (`health()` in `lib.js`). **⏰ Due this week** at the top lists trials and payments in the next 7 days with a **Remind** link.

**Automatic reminders:** each company's own backend sends them (`planReminder`, `functions/plan-reminder.js`): a push to the owner and admins and a WhatsApp to the owner and Directors, 7 days and 1 day before the due date, on the day, and the day before it locks. The profile's `status: "trial"` reaches the app as `trial` (the message says "free trial"); recording a payment (status active with a new due date) moves the profile from trial to active.

**Referrals:** each company's ERP (Director Dashboard → 🎁 Refer a business, RsSmart companies only) shows its link `rssmart.org/signup/?ref=<code>` (the code is its Firebase project without `-app`, `refCode()`). A sign-up through it carries "Referred by: <code>" (Demo requests page: 🎁 referred by …; the New company form says who). When the new company pays its first bill, press **🎁 Free month** on both companies' cards: their next payment moves 30 days later.

**In the app:** a week before the due date (`config/subscription` `dueDate`), admins see "Your plan renews in N days" with **Pay now** (`Plan.notice` kind `soon`); on the due date it becomes the payment-due notice, and 7 days later the app locks.

**New company** takes the package too (`sales+erp+whatsapp:30`, products and staff, or a plan id), the contact email and the first payment date.

**On the platform project (later):** add the repository variable **`SAAS_CONSOLE_PROJECT`** = your platform project id, e.g. `saas-control`. Give the platform service account **Firebase Hosting Admin** on that project. **"SaaS: platform"** then deploys the page to `https://<project>.web.app/console/` whenever it changes. It is never put on Sairah's or a company's site. Until then you can open `saas/console/index.html` from a computer.

## Self sign-up and payments (stage 6)
Companies sign up and pay by themselves on `https://<project>.web.app/` (the platform project, `saas/signup/`).
The same sign-up is on the website, **rssmart.org/signup/** (`rssmart-site/`, set `signupApi` in its `site.json`). It posts to the platform's `/api/signup`, and the payer comes back to the website. The platform allows that from `https://rssmart.org` and `https://www.rssmart.org`, plus any site listed in `SIGNUP_ORIGINS` (`.env`, comma-separated).
- **Malaysia** pays through **Billplz** (FPX online banking or card, in RM).
- **Every other country** pays through **Stripe** by card, in SGD or INR where `saas/prices.json` has a price, otherwise USD.

**Plans and prices:** `saas/prices.json`. The trial is 14 days and the grace period 7. The prices in it now are **placeholders**: change them before going live. Each plan sets the modules and the staff limit.

**What happens:**
1. **Malaysia:** the company is set up straight away. Its first Billplz bill is due on the day the trial ends.
2. **Other countries:** the company goes to Stripe Checkout. It is set up once its card is saved and the trial has started.
3. **Setting up** runs **"SaaS: new company"**, which creates the projects and opens a pull request. **You still approve each company by merging that pull request**, then you deploy it ("SaaS: deploy company", or the console).
4. **A payment arrives:** the plan becomes *active* and is paid up to the end of the period ("SaaS: set plan" runs by itself).
5. **A Stripe payment fails:** the company's admins see "Payment due" with a **Pay now** button and a note saying which try failed and when Stripe tries again. The owner console shows the same note (💳) on the company's card, and the platform keeps the last failure on the company (`lastFailure`, cleared by the next payment). The app locks after the grace days.
6. **Each day,** Malaysian companies whose paid period ends within 7 days get a new Billplz bill and a Pay now button.

**Guards:**
- at most `SIGNUP_DAILY_LIMIT` sign-ups a day (10 by default), and 3 per internet address;
- reserved ids such as `sairah` cannot be used;
- Billplz and Stripe messages are checked against their signatures;
- each Billplz bill and Stripe event is handled once: a repeat (providers resend) is noted in `paymentEvents` and does nothing;
- if a payment provider's keys are not set up, sign-up stays closed for those countries.

**Setting it up (on top of the console's settings):**
- **Firestore:** create a Firestore database in the platform project. Give the platform service account **Cloud Functions Admin**, **Secret Manager Admin** and **Service Account User** there. The project must be on the Blaze plan.
- **Repository secrets:**
  - `SAAS_DISPATCH_TOKEN`: a fine-grained GitHub token for this repository, with *Actions: read and write*.
  - **Billplz:** `BILLPLZ_API_KEY` and `BILLPLZ_X_SIGNATURE`. In Billplz, turn on X Signature under *Settings → Keys & Integration*.
  - **Stripe:** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
- **Repository variables:**
  - `BILLPLZ_COLLECTION_ID`;
  - `BILLPLZ_SANDBOX` = `true` while testing;
  - `SIGNUP_DAILY_LIMIT`, if you want a cap other than 10.
- **Stripe webhook:** in Stripe, add a webhook to `https://<project>.web.app/api/stripe` for these events:
  - `checkout.session.completed`
  - `invoice.paid`
  - `invoice.payment_failed`
  - `customer.subscription.deleted`

  Billplz needs no setup: each bill carries its callback address.
- **Deploy:** run **"SaaS: platform"**. Without the payment keys only the console goes online.

**Testing first:** use Stripe's test keys and the Billplz sandbox (`BILLPLZ_SANDBOX=true`). Use a sandbox collection id too.

**By hand:** `node saas/plan.js <id> --pay-url https://…` sets a Pay now link yourself; `--pay-url=` removes it.

**Admin sign-in codes** (authenticator app, docs/OPERATIONS.md §9) are off for every company unless it asks: `node saas/plan.js <id> --admin-otp on` turns them on, `--admin-otp off` turns them off again.

## Sairah on the same deploy script (stage 7)
**Deploys:** Sairah Trading (company #1) is deployed by the same script as every company, `saas/deploy.js`. What it deploys and when it deploys stay exactly as before. Sairah is this repository itself, so no copy is made.

| Workflow | When | What runs |
| --- | --- | --- |
| Deploy to Firebase Hosting on merge | every merge to `main` | build → tests → `node saas/deploy.js sairah --only hosting` |
| Deploy Firebase backend on merge | when functions or rules change, or by hand | tests and rules tests → `node saas/deploy.js sairah --only backend` (functions, Firestore rules and indexes, then Storage rules) |
| Manual Hosting Deploy (fallback) | by hand | `node saas/deploy.js sairah --only hosting` |
| Android APK | as before | unchanged |

**Keys:** these workflows still sign in with Sairah's own key, `FIREBASE_SERVICE_ACCOUNT_STFM_SALES`. The platform service account never gets access to Sairah's projects, and "SaaS: deploy all companies" never includes Sairah. Sairah's shop still deploys from the shop repository's own workflows.

**Owner console:** Sairah shows at the top of the console as *Company #1 · everything included*. It has no plan or payment. Its buttons start its own workflows:
- **Deploy site**
- **Deploy backend**
- **Android app**

**Sairah's numbers (staff and orders):** "SaaS: status" reads them with Sairah's own key. To allow it, give that service account the **Cloud Datastore Viewer** role on `stfm-sales`, in Google Cloud console → IAM. This is a read-only role. Until then, Sairah's card says the role is missing.

## RsPOS: one sign-up and one console (stage 8)
**RsPOS** (the shop till, repository `rspos`, web app `RsPOS2/`) is sold here too. Unlike the Sales App + ERP, it runs every shop in **one** Firebase project, and takes its own payments (Billplz for MYR, Stripe otherwise; see `RsPOS2/SELLING_RSPOS.md` there).

**On the sign-up page:**
- **Add RsPOS** (a tick under the plans) adds `addons.pos` from `saas/prices.json` to the plan's price. It is paid together with the plan, in one Billplz bill or one Stripe subscription. The prices are **placeholders**.
- When the company is set up (straight away in Malaysia, after the Stripe checkout elsewhere), the platform creates its RsPOS shop through RsPOS's `payApi/platform`. The shop uses the plan `addons.pos.plan` and has the same trial end.
- **The owner's RsPOS username is the company id** (or `<id>-pos` if that was taken; the console shows it). The first time, the owner sets a password with *Forgot password* on the RsPOS sign-in page.
- **Every payment carries over:**
  - paid → the shop is paid up to the same day;
  - payment due or failed → the shop's owner sees *Pay now* with the same link.

  In RsPOS the shop says "paid together with your STSB plan" instead of its own *Pay online*.
- To sell from the ERP's stock, link the shop in ERP → Settings → RsPOS.
- If RsPOS is down at set-up, the sign-up still goes through; the error is kept on the company (`posError` in the platform's Firestore). Then create the shop by hand from the RsPOS superadmin.
- **Only a till for one shop?** Set `posSignupUrl` in `saas/prices.json` to RsPOS's own sign-up page (e.g. `https://<rspos site>/signup`). The page then links to it. RsPOS takes those shops' payments itself.

**In the owner console:** below the companies is the list **RsPOS shops**: every shop, its plan and standing (locked, selling stopped and overdue first), who it is billed with, and its owner's username. Its buttons start **"SaaS: RsPOS plan"** (`saas/pos.js`):
- *+14 days trial*;
- *Record payment* (months and plan, for a bank transfer);
- *Suspend* / *Reactivate*.

Online payments need none of these. The numbers come with "SaaS: status".

**Setting it up:**
1. In RsPOS, set the secret `RSPOS_PLATFORM_SECRET`: a random text of at least 24 characters, e.g. `openssl rand -hex 24`.
2. Here, add the **secret** `RSPOS_PLATFORM_SECRET` with the same value.
3. Add the **variable** `RSPOS_API_URL` = `https://us-central1-<rspos project>.cloudfunctions.net/payApi`.
4. Run **"SaaS: platform"**. Without these, the RsPOS tick says it cannot be added yet and the console shows no RsPOS shops.
5. **One Stripe account for both** is fine: RsPOS's card payments carry `product: rspos`, and the platform ignores them (`stripeAction`).

`tests/saas-pos.test.js` covers all of this with a stand-in RsPOS.

## RsPOS joined to the ERP, one login, the company's own brand (stage 9)
A company that signs up with **Add RsPOS** now gets all three with no hand work:

1. **Auto-link to the ERP.** The platform creates the RsPOS shop *before* it starts "SaaS: new company". The shop's id goes into the profile (`"rspos": {"companyId", "username"}`; by hand: `--rspos "<shop id>[:<username>]"` on `saas/provision.js` or the *rspos* box of the workflow). After each deploy that includes the backend, `saas/pos-link.js`:
   - gives the company's ERP service account (`<id>-app@appspot.gserviceaccount.com`) **Cloud Datastore User** on the RsPOS project;
   - writes `stsb_config/rsposLink` in the ERP (shop id, RsPOS project, RsPOS web address). The ERP then starts its first full stock sync.

   It writes only when something differs, and it leaves a link a person switched off alone. To run it by hand: `node saas/pos-link.js <id> [--dry-run]`.
2. **One login.** ERP staff with a role allowed into the shop (the same roles as the website's SSO) see **Apps → 🧾 Open RsPOS ↗** in the ERP sidebar. It works like this:
   - The ERP (`/api/rspos-sso`, function `rsposSso`) writes a one-time ticket into RsPOS's `ssoTickets`. The ticket lasts 2 minutes and holds the person's e-mail and role.
   - The ERP opens `https://<rspos>/sso#t=<ticket>`.
   - RsPOS (`redeemSsoTicket`) deletes the ticket and checks that the company is still linked. It signs in the shop member with that e-mail, or else the shop owner if the person is the ERP's super admin.

   Anyone else is refused. The ERP's Settings → RsPOS tab has the RsPOS web address and an *Open RsPOS* button.
3. **The company's brand.** A shop made by the platform keeps the company's name, short name and logo (`https://<id>-app.web.app/icon-512.png`) in `brands/<company id>`.
   - Inside RsPOS, the sidebar and tab title show them, with "POS · RsPos" under the name.
   - The sign-in page shows them at `https://<rspos>/login?c=<company id>`; send owners that link.

**Setting it up (once):**
1. Add the **variables** `RSPOS_PROJECT` (the RsPOS Firebase project id) and `RSPOS_APP_URL` (e.g. `https://<rspos project>.web.app`).
2. In the RsPOS Google Cloud project, give the deploy service account (the one in the secret `SAAS_PLATFORM_SA_KEY`) the role **Project IAM Admin**, so that it can grant each new ERP access.
3. In the RsPOS project, give its functions' service account the role **Service Account Token Creator** on itself. `redeemSsoTicket` signs custom tokens.
4. Deploy RsPOS's functions, rules and web app, then run **"SaaS: deploy all"** here. Companies that already exist get linked if their profile has `rspos`.

**Security, please read:**
- Every linked ERP has Datastore access to the **whole shared** RsPOS project, not only its own shop. A company's ERP code could therefore read or write other shops' data, or write a ticket for another shop.
- That is acceptable only because company projects are run and deployed by you and customers cannot run their own code in them.
- If that ever changes, replace the direct access with a per-shop HTTP API with its own secret, as `erpLinkMovement` already does in the other direction.

`tests/saas-pos.test.js` covers the order of creation, the link (with a stand-in `gcloud`/`curl`), the ticket and the ERP button. RsPOS's `tests/unit/sso.cjs` covers redeeming.

## Next stages
All nine SaaS stages are done. Possible next steps:
- translate the admin pages and the ERP;
- more country payroll packs;
- a per-shop RsPOS API in place of the shared Datastore access (see stage 9).

## Packages: any of five products (stage 10)
A company buys **any one, any mix, or all** of five products. It is always its own private copy under its registered name.

| Product | What it switches on (`modules`) | Included staff |
|---|---|---|
| 📱 **Sales App** (`sales`) | Field sales: orders, outlets, routes, collection, deliveries, attendance; the company's own Android app | 10 |
| 🏢 **ERP** (`erp`) | `erp` + `hr`: stock, invoices, purchasing, accounts, approvals, HR & payroll, reports | 10 |
| 🛒 **Website** (`shop`) | The online shop on its own domain (its own `<id>-shop` project) | 3 |
| 🧾 **POS** (`pos`) | RsPOS tills for the shop counter, linked to the ERP's stock (stage 8–9) | 5 |
| 💬 **WhatsApp automation** (`whatsapp`) | Order updates, payment reminders, back-in-stock, campaigns, the shared inbox and approval alerts (official WhatsApp Business API) | 2 |

**Prices** are in `saas/prices.json → products` (per currency, monthly and yearly; placeholders: change them before going live).
- **Bundle discount** (`bundles`): 2 products 10 % off, 3 → 15 %, 4 → 20 %, all 5 → 25 %.
- **Staff:** the products' included staff add up. Each staff account above that costs `seat` a month.
- The ready-made plans (Starter, Pro, Business) still work for existing companies.

**Package ids** are the products joined by `+`, with `:<staff>` when more staff were bought: `sales+erp+whatsapp`, `erp+pos:40`. You can use them anywhere a plan is asked for:
- the sign-up;
- "SaaS: new company" (`plan`);
- `node saas/provision.js new <id> --plan …`.

**What each mix gets:**
- **No Sales App:** the Sales App keeps only its admin pages (staff accounts, products, zones, logs), with a bar to the ERP. No Android app is built (`deployable --part apk`).
- **No ERP:** the ERP opens as the **back office** of the website, POS and WhatsApp (`Plan.ERP_CORE`): dashboard, products, stock levels, orders, settings, shop chats, the WhatsApp inbox and campaigns, the audit trail and who-has-access. Accounts, purchasing, HR and the rest stay closed. With the Sales App alone the ERP stays closed.
- **No website:** no `<id>-shop` project is created or deployed. Shop pages and settings are hidden.
- **No POS:** no RsPOS shop, and no "Open RsPOS".
- **No WhatsApp:** the server queues no WhatsApp message. Anything queued is marked `not_in_plan` and never sent. Website sign-in codes still go, as part of the website.

**Changing products later:** in the owner console (Plan & payment → modules), or `node saas/plan.js <id> --modules erp,hr,shop,whatsapp`. Adding the website: run "SaaS: new company" again for the id (it makes the shop project), merge, then deploy.

**Branding by the registered name:** the sign-up asks for the registered (legal) name, the short name, a brand colour and an optional logo (PNG up to 300 KB).
- The name goes on the apps, invoices, the website and the Android app name (`saas/rebrand.js`).
- "SaaS: new company" fetches the colour and logo from the platform (`GET /api/brand/<id>`) and makes every picture with `saas/icons.js`: icons, favicon, Android launcher icons and splash. Without a logo, the short name on the brand colour is used.
- The pictures are added to the company's pull request.
- **A deploy refuses a company without its own pictures**, so no company ever shows Sairah's logo.
- Repository variable needed: `SAAS_CONSOLE_PROJECT` (already set for the console). The platform's address comes from it.

`tests/saas-packages.test.js` covers the prices, the sign-up, the platform, the apps and the wiring.

## Security and data region (stage 11)

- **Data region:** the sign-up page asks where the company's data is kept, and suggests the region nearest its country.
  - `provision.js` creates Firestore and the Storage bucket there. A company made by hand takes `--region <id>`, for example `--region europe-west3`; without it the region nearest the country is used.
  - The list is `REGIONS` in `saas/provision.js` (the same as `DATA_REGIONS` in `billing.js`). EU countries default to Belgium (`europe-west1`).
  - The region can't be changed once the database exists.
- **App Check:** put the company's reCAPTCHA website key in `tenants.json` as `"security": { "appCheckSiteKey": "..." }`. `deploy.js` builds the apps with it. Without a key, App Check stays off for that company.
- **The security policy** (idle sign-out, two-step sign-in, password length, office addresses) is set by each company's owner in ERP → 🔒 Security. See docs/OPERATIONS.md §61.

## Groups of companies (stage 12)

- A customer with several companies (for example one per country) buys a copy for each. Their owners then link them in ERP → 🌐 Group (docs/OPERATIONS.md §63). Nothing has to be set up on the platform.
- The parent's server asks each subsidiary's `groupApi/figures` (`https://us-central1-<project>.cloudfunctions.net/groupApi`) with the key from its link code. The subsidiary keeps only a hash of the key.
- Each company in a group is billed as its own company.

## Live demo: try it without signing up (stage 13)

A sample company anyone can open from the website: **Maju Jaya Distributors
(Demo)**, a small FMCG distributor in Ipoh, with the RsSmart logo. It has 30
shops on 3 routes, 20 products (generic names, no brands), a month of orders
and payments up to today, and warehouse stock with a few items running low.

- `saas/tenants/rssmart-demo.json`: the company profile. Its `"demo"` block
  marks it as the demo; `company.logoFill` uses the RsSmart icon edge to edge.
- `saas/demo/data.js`: the sample company, rebuilt for any day (the same
  shops and products every time, the dates moved up to today).
- `saas/demo/seed.js <projectId>`: wipes the demo's data and logins and writes
  the sample company again. It refuses any company that is not marked
  `"demo"`. It keeps `config/subscription` (the plan) and `config/rsposLink`.
  Try it with `--dry-run`.
- `saas/demo/demo-mode.js`: put only into the demo company's Sales App and ERP
  (saas/rebrand.js). It adds a "Demo company" banner and a "Try the demo"
  chooser on the sign-in screen. A link such as `/?demo=rep` or
  `/portal/?demo=owner` signs in straight away. In the demo, the Sales App
  skips the new-phone approval.
- Logins (public on purpose): `owner@`, `rep@`, `driver@` and `store@demo.rssmart.org`,
  password `RsSmartDemo1`.
- Workflow **SaaS: demo**: resets the demo at 03:17 Malaysia time every night,
  or when you run it by hand.

To put it online:
1. Run **SaaS: new company** with id `rssmart-demo` and merge its pull request.
2. Run **SaaS: deploy company** for `rssmart-demo`.
3. Run **SaaS: demo** once, to fill it with the sample data.
4. Put the Sales App's address in `rssmart-site/site.json` → `demoUrl`.
   The website then shows "Try the live demo".
