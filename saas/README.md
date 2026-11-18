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

## Next stages
2. `provision.js` — create a company's Firebase projects and deploy them.
3. Deploy every company on each merge; one signed APK per company.
4. Plans: modules, staff limit, payment due / suspended screens.
5. Owner console. 6. Self sign-up with Billplz. 7. Sairah onto the same pipeline.
