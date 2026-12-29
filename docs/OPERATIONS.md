# Operations guide

How to keep the system safe and release changes (PRD §8.2, §12, §13). It
covers backups, restoring, a staging copy, releasing, the checks to do on the
live system after every release, and switching on the newer modules.

---

## 1. Backups

The function `firestoreBackupDaily` copies the whole database to a Cloud
Storage bucket every night at 02:30 (Malaysia time). **ERP → Admin → Sync
Monitor → Backups** shows the last result and has **Back up now**.

One-time setup (Google Cloud console, project `stfm-sales`):

1. **Cloud Storage → Create bucket**, e.g. `stfm-sales-backups`, region
   `asia-southeast1`, standard class.
2. On the bucket → **Lifecycle → Add rule → Delete object, age 35 days**,
   so backups older than five weeks are removed.
3. **IAM → Grant access** to `stfm-sales@appspot.gserviceaccount.com` (the
   functions' account): role **Cloud Datastore Import Export Admin**, and on
   the bucket role **Storage Admin**.
4. In the ERP: Sync Monitor → Backups → tick **Nightly backup**, enter the
   bucket name, **Save**, then **Back up now** and check it says ✅.

Optional, extra safety: **Firestore → Disaster recovery → Point-in-time
recovery: on**. It keeps 7 days of every change, so a mistake can be undone
to the minute.

The shop's project `stfreshperak` is backed up the same night from the
same screen (**🛒 Website's database**). One-time setup, in the
`stfreshperak` project: create the bucket `stfreshperak-backups` (same
lifecycle rule), then **IAM → Grant access** to
`stfm-sales@appspot.gserviceaccount.com`: role **Cloud Datastore Import
Export Admin** on the project and **Storage Admin** on the bucket. The
export itself runs as the shop project's Firestore service agent
(`service-<number>@gcp-sa-firestore.iam.gserviceaccount.com`), which also
needs **Storage Admin** on the bucket. Then tick **Nightly backup of the
website**, enter the bucket, **Save**, **Back up now** and check it says ✅.

## 2. Restoring

**Test a restore every 3 months on the staging copy (section 3), never on
the live system first.**

```bash
gcloud auth login
# list backups
gsutil ls gs://stfm-sales-backups/firestore/
# restore everything from one backup into STAGING
gcloud firestore import gs://stfm-sales-backups/firestore/2026-11-24T18-30-00-000Z --project stfm-sales-staging
# restore only some collections (e.g. invoices) into the live project
gcloud firestore import gs://stfm-sales-backups/firestore/<folder> --collection-ids=stsb_invoices --project stfm-sales
```

An import writes the backed-up documents over the current ones with the same
id. Documents created after the backup stay. Stop the WhatsApp sender and
tell staff not to work during a restore.

## 3. Staging copy

A second pair of Firebase projects to try every release before it reaches the
real business:

1. Firebase console → **Add project** `stfm-sales-staging` (Blaze plan, same
   region). Same for `stfreshperak-staging` if the shop changes.
2. Enable Authentication (email), Firestore, Storage, Functions.
3. Deploy the branch to staging:
   ```bash
   npx firebase-tools deploy --project stfm-sales-staging --only firestore:rules,storage,functions,hosting
   ```
4. Copy test data: restore last night's backup into staging (section 2), or
   create a few test outlets, products and users by hand.
5. Run the live checks (section 5) on staging. Only then merge and deploy to
   `stfm-sales`.

## 4. Releasing

1. All automated tests pass:
   ```bash
   npm test                              # unit and wiring tests
   cd emulator-tests && npm ci && npm test          # security rules
   (cd ../functions && npm ci) && npm run test:functions   # payments, audit, accounting
   npm run test:whatsapp                 # WhatsApp functions
   ```
2. Back up (section 1, **Back up now**).
3. Deploy to staging and check (section 3).
4. Merge the pull request; the GitHub workflow deploys. **A green workflow is
   not proof the business works** — do section 5.
5. If something is wrong: redeploy the previous commit
   (`git checkout <previous> && npx firebase-tools deploy …`) and, if data was
   damaged, restore the affected collections (section 2).

## 5. Live checks after every release

Do these on the live system with a test outlet and small amounts, and write
down who checked and when:

| Area | Check |
|---|---|
| Sales App | Log in as a rep; make an order with a discount; it appears in the ERP Sales Orders. Go offline, make an order, go online: it arrives once. |
| Delivery | Complete a delivery with photo and signature; the ERP proof shows both. |
| Payments | Record a part payment on an invoice: status "partial", balance right. Accept a collection in Collections: the invoice updates. |
| Accounting | Journal shows the invoice and payment entries; Trial Balance says ✅. |
| Stock | Approve a stock adjustment; the ledger and stock level change once. |
| Website | Place an order on the shop; it reaches the ERP within 2 minutes; tracking works. Online payment in Billplz test mode. |
| WhatsApp | Send a test message (Settings → WhatsApp); a reply to the business number appears in the Inbox. |
| Audit | Change a product price; Audit Trail shows who and from → to. |
| Price lists | Put a test outlet on a price list; the Sales App order screen, a WhatsApp cart and the website (logged in as that customer) show its price. |
| Warehouses | Transfer 1 unit between warehouses; Stock Movements shows it and the total does not change. |
| Sync | Sync Monitor shows ✅ for every link and nothing missing. |
| Backup | Sync Monitor → Backups shows last night ✅. |

## 6. Switching on the newer modules

**Accounting (ERP → Accounting).**

1. Enter opening balances on the go-live date with **Journal → + Journal
   entry → Opening balance**: bank and cash balances, stock value (if not
   already posted as opening stock), what customers owed (customer by
   customer is in Receivables), what you owed suppliers, against **3900
   Opening balances**.
2. **Journal → Post past records** once. It posts every existing invoice,
   payment, stock movement, bill, expense and payslip; running it again
   posts nothing twice.
3. Invoices marked paid by hand before payments were recorded land in
   **1090 Payments received before accounting (to sort)**. Move them to cash
   or bank with a journal entry once known.
4. Reconcile the bank (Cashbook & Bank → Bank) against the bank statement
   and close the first day's cash before relying on the reports.
5. Have your accountant check the chart of accounts, the payroll postings
   and the first month's Profit & Loss and Balance Sheet.

**WhatsApp Cloud API (official).** Meta charges per conversation.

1. Meta Business Manager: verify the business, add a WhatsApp number (not
   one used on a phone), create a permanent access token.
2. ERP → Settings → WhatsApp orders → Cloud API keys: access token, app
   secret, webhook verify token. Webhook URL:
   `https://us-central1-stfm-sales.cloudfunctions.net/waCloudWebhook`,
   subscribe to `messages`.
3. Create a **Utility** template with one variable, e.g.
   `Hello from SAIRAH TRADING: {{1}}`, wait for approval.
4. ERP → Settings → WhatsApp: **Official WhatsApp Cloud API**, phone number
   ID, template name and language, **Save**. The WhatsApp sender program
   pauses by itself.
5. Send a test, check ✓✓ in the Inbox, then reply START from your own phone
   and run a small campaign to yourself.

**Customer price lists (ERP → Finance → Customer Price Lists).** The owner
or Finance makes a list: a fixed price per product and/or a % off a category
or everything, and ticks the customers on it. The customer pays the lowest
of their lists and the normal or promotion price, never below a product's
minimum price. Vouchers and approved discounts still come off. The website
updates within a minute; the Sales App when the outlet is picked.

**Warehouses (ERP → Warehouses).** With one warehouse nothing changes. To
add one: **+ Add warehouse**, tick the zones it delivers to, then
**Transfer stock** into it (or receive goods into it). Orders from those
zones take stock from it on delivery; another warehouse can be chosen on the
order before delivery. Stock counts, adjustments and goods received each
name a warehouse; customer returns go back where the order came from. A
warehouse is switched off, never deleted.

**WhatsApp photos and files.** Update the WhatsApp sender program on its
phone or computer (`git pull`, `npm install`, restart) so customers' photos
and documents open in the ERP Inbox.

**Roles.** Give Finance, HR Manager, Support Agent and Warehouse Manager in
the Sales App → Users. Each sees only their pages in the ERP.

## 7. Data retention

- Audit trail, journal, payments and day closings are never deleted.
- Backups: 35 days in the bucket (lifecycle rule), longer if point-in-time
  recovery is on.
- WhatsApp conversations and staff chat: kept; delete a person's data on
  request through the Firebase console after checking with management.

## 8. Chat files, products and promotions

Staff Chat and Shop Chats can send photos, videos, voice/audio files, documents (PDF, Word, Excel, PowerPoint, ZIP, text/CSV) and product cards. Shop Chats can also send the shop's Promotions page.

- **Staff Chat** files are encrypted in the browser before upload, like the messages. They are stored at `staffChatFiles/{chatId}/…` as ciphertext; only chat members can read them. Limit: 25 MB.
- **Edit and delete (Staff Chat):** tap **⋯** next to the time on a message.
  - **✏️ Edit:** your own messages, for 24 hours after sending. Everyone sees it marked "edited". The new text is encrypted like the original.
  - **🗑️ Delete for everyone:** your own messages, at any time. In a group, admins and Regional Managers can also delete anyone's message. Everyone sees "🚫 This message was deleted".
  - What it said is wiped from the database, including the key to any file in it. The encrypted file stays in Storage, but nobody can open it.
- **Shop Chats** files are ordinary Storage files at `shopChatFiles/{chatId}/…` (staff only), and the link is copied to the shop. Limit: 20 MB. Photos over 1.5 MB are shrunk to 2048 px.
- **Storage rules** must be deployed (`firebase deploy --only storage`), or uploads are refused.
- **Bucket CORS:** staff chat downloads need CORS on the Storage bucket. The SaaS deploy applies `storage-cors.json` itself when the deploy key has Storage Admin. Otherwise, run this once per bucket:
  `gcloud storage buckets update gs://<bucket> --cors-file=storage-cors.json`

## 9. Admin sign-in codes (OTP)

**Optional, per company — off by default.** Sairah Trading does not use them. A
company that wants them gets them from the platform: `node saas/plan.js <id>
--admin-otp on` (`--admin-otp off` turns them off). This writes
`config/subscription.adminOtp`, which the company cannot change. When off,
admins sign in with their password only and nothing below applies.

The owner (super_admin) and admins confirm every new sign-in, in the Sales App
and the ERP portal, with a 6-digit code from an authenticator app (Google or
Microsoft Authenticator). The first time, the app shows a QR code to scan and
then 8 recovery codes to keep somewhere safe. Until the code is entered the
database rules give them no admin powers (`_otpOk` in `firestore.rules`).
Regional managers and other staff are not asked.

- **An admin lost their phone:** they can sign in once with a recovery code.
  The owner then taps **🔐 Reset sign-in codes** on their card in Users, and
  they scan a new QR code at the next sign-in.
- **The owner lost their phone and the recovery codes:** in the Firebase
  console → Firestore, delete the document `otpSecrets/{owner's uid}`. At the
  next sign-in the app asks to set up the authenticator app again.
- **Too many wrong codes:** 5 wrong codes lock the account's codes for 15
  minutes. Codes are refused when the phone's clock is wrong: set it to
  automatic time.
- Secrets are only in `otpSecrets/` (no app can read it), checked by the
  `adminOtp` Cloud Function (`functions/otp.js`).

## 10. Returns from the field

Reps and delivery drivers record goods an outlet hands back on a **delivered** order: open the order → **↩️ Return goods** → quantity, *damaged / expired* or *good*, reason, note and a photo. Their requests and statuses are under **Menu → ↩️ My Returns**.

- The server (`fieldReturn`) checks who raised it (the order's rep, its driver or an admin) and what is still open to return, then raises an ERP return `FR-…` in the rep's name. If the order has not reached the ERP yet, the request shows *Not accepted* with the reason; send it again later.
- ERP → **Returns**: field returns carry **📱 Field** and a **📷 Photo** button. Any admin approves or rejects as before; approval issues the credit note, puts good stock back and writes damaged stock off.
- The rep sees *Waiting for approval*, *Approved · CN-…* or *Rejected* with the admin's note. The goods themselves go back to the warehouse with the rep or driver.

## 11. Van stock

A van is a warehouse of type **🚚 Van**, driven by one sales rep or delivery driver.

1. **Set up:** ERP → **Warehouses** → *Add warehouse* → type *Van*, vehicle number, *Driven by*. A van serves no zones. Each person has at most one van.
2. **Morning — load:** ERP → **🚚 Vans** → *Load* on the van: quantities from the warehouse (one transaction, a transfer in Stock Movements). The driver gets a push and taps **✅ I received this load** under **Menu → 🚚 My Van**.
3. **Day — sell from the van:** on a new order, tick **🚚 Sell from my van**. The app checks the van has every line; the server checks again and marks the order **Delivered** at once, so the stock comes off the van. A van sale cannot carry a discount or go over the credit limit (those go to the office as normal orders). If the van is short, the order goes to the office as a normal order and the rep sees why.
4. **Day — deliver pre-orders:** orders delivered by someone who has a van take their stock off that van.
5. **Evening — count and unload:** **My Van → 🌙 End of day: count & unload**: the driver counts every item and sends it. ERP → **Vans** → *Evening counts* shows differences; when the goods are in, tap **✅ Received**: differences are booked as a stock count on the van (Stock Movements) and everything goes back to the main warehouse. **↺ Count again** sends it back with a note.

Functions: `vanLoad`, `vanStockMirror`, `vanInfoMirror`, `vanCountCreated`, `vanCountReceived`, plus the van sale step in the order bridge. Rules: `stsb_van_loads`, `van_stock`, `van_loads`, `van_counts`.


## 12. Shelf & competitor check

Required at every outlet visit: a rep (or regional manager) who is checked in cannot check out until the shelf check is saved. Tapping **✅ Check out** (or checking in at another outlet) opens it; **Later** keeps them checked in.

- **Our products:** the products the outlet ordered in the last 90 days are listed; *+ Add* for others. For each: *On shelf* (with the shelf price and the number of facings), *Out of stock* or *Not stocked*.
- **Shelf photos:** 1–4, required.
- **Competitors:** brand, product, shelf price, promotion (with an optional photo), *New product*.
- **Note** for the office.
- **Shop closed:** tick it, take a photo of the shop and say why.

Reports: **Menu → 🛒 Shelf Checks** in the Sales App (admins: everything; regional managers: their region; reps: their own) and ERP → **🛒 Shelf & Competitors** (filter by area and rep). Both show out-of-stock rates and where, shelf price against our price, facings, competitor prices and promotions, new competitor products, recent checks with photos, and notes.

Data: `shelfChecks` (one per visit, never changed) and `shelfCheckPhotos` (one photo each). No functions; rules only.

## 13. Notifications on every device

Each device keeps its own notification token, so the Android app, the web app and the ERP all get chat and other notifications at the same time.

- **One-time setup (owner):** in the Sales App on the web, **Menu → 🔔 Turn on notifications**. If the Web Push key is missing, it asks for it: Firebase console → Project settings → Cloud Messaging → Web Push certificates → *Generate key pair*, copy the key and paste it. It is saved in `config/webPush`.
- **Web app:** allow notifications when the browser asks, or use **Menu → 🔔 Turn on notifications**.
- **ERP:** tap **🔔** at the bottom of the sidebar. A tapped notification opens the right page (e.g. Staff Chat).
- **iPhone / iPad (iOS 16.4+):** open the web app in Safari → Share → *Add to Home Screen*, open it from the Home Screen icon, then **Menu → 🔔 Turn on notifications**. Safari tabs cannot get notifications. There is no iPhone app.
- Blocked by mistake: allow notifications for the site in the browser settings (lock icon next to the address).

## 14. Temperature check at loading

When a driver's (or van rep's) load has frozen or fresh goods (product **Storage**), **My Deliveries** shows **🌡️ Check temperatures before you leave**. They enter the freezer and/or chiller temperature, the vehicle number and a photo of the thermometer (also from **Menu → 🌡️ Temperature check**).

- Limits: freezer **-15 °C or colder**, chiller **0–5 °C**. The owner changes them in ERP → **🌡️ Cold Chain** (✏️).
- Too warm: the admins get a notification, and the check shows red in **🌡️ Cold Chain** and on the **top sheet** (each driver's line shows the reading, or *not checked yet*).
- Function: `coldCheckCreated`. Data: `coldChecks` (never changed by the app).

## 15. Batches and expiry (first expiry, first out)

- **Receive goods** (📥 on an HQ order): enter the **batch no.** and **expiry date** printed on the carton. Each line becomes a lot in `stsb_batches`. Stock that was already in the warehouse: ERP → **Picking & Packing → 🏷️ Batches → Add a batch** (owner or warehouse manager).
- **Picking & Packing** shows under every item **🏷️ Take: Batch B123 · exp 2027-03-01 × 20**, earliest expiry first. Orders are filled in delivery-date order, so two orders are never told to take the same cartons; expired lots show red, lots expiring within 30 days yellow. The picking slip prints the same.
- What has left the warehouse is counted from the oldest lots (stock out with drivers included). Stock not covered by any lot shows as *No batch recorded*.
- **✅ Mark packed** saves the lots on the order (`pickBatches`, `batchNos`). **🔎 Recall**: type a batch no. (or choose item + expiry date) to list every outlet that got it, with quantities, and print the call list.
- **🏷️ Batches** lists what is left of every lot. The expiry watch on the HQ orders page shows the batch no. too.

## 16. My earnings this month (reps)

Under the target card on the Sales App home screen, staff whose pay is set up in ERP → **Employees** (pay rate, allowances, commission rule) see **💰 My earnings this month**: salary (daily pay × days checked in), allowances, commission on this month's sales / delivered sales / collections (the payroll's own rule and slabs), approved claims waiting for the salary, how much more reaches the next commission slab, and the month end at the current pace.

- Amounts are hidden until **👁 Show** is tapped (the phone is often shown to customers).
- Before EPF / SOCSO / tax, and an estimate: the payslip from HR & Payroll is final.
- No new data or rules: it reads the rep's own `stsb_hr_employees` record and approved `stsb_hr_claims`.

## 17. Free samples and display gifts

Reps record goods given free to an outlet: **Outlet → 🎁 Free goods** or **Menu → 🎁 Free samples & gifts**. They choose the kind (free sample, display gift, promotion freebie, goodwill), the products and quantities, and add a photo (required for a display gift). The form shows this month's allowance used.

- **Allowance:** RM 300 per rep per month at selling price by default. The owner changes it in ERP → **🎁 Free Goods** (✏️). Going over is allowed, but those records are marked *over allowance*.
- **ERP → 🎁 Free Goods:** the month's list with photos, totals by rep (against the allowance), by outlet and by kind. **✓ Approve:** OK takes the goods out of warehouse stock (a *Free samples / gifts* stock request, booked to Marketing 6400); Cancel approves with no stock movement (taken from a van or already counted). **✕ Reject:** with a reason the rep sees. Nobody decides their own.
- Data: `freeGoods` (the rep writes once; only the decision can be added later). Rules: tests in `emulator-tests/rules.test.js`.

## 18. Outlet feedback at visits

At a visit the rep taps **💬** on the visit bar (or **💬 Feedback** on the outlet page) and records how happy the outlet is (1–5 stars), what is good 👍 or bad 👎 (delivery, quality, price, stock, rep service, payment terms, packaging), the kind (general, praise, complaint, wants a product, suggestion) and the outlet's words.

- **Complaints and ratings of 2 or less** need follow-up: the admins get a notification (function `outletFeedbackCreated`) and they stay under **⚠️ To follow up** in ERP → **💬 Outlet Feedback** until someone taps **✅ Resolve** and says what was done.
- The ERP page shows the average rating, what goes wrong most, the least happy outlets, and every comment, filtered by kind (e.g. all *Wants a product*).
- Data: `outletFeedback` (written once by the rep; only the resolution is added later).

## 19. Orders at the outlet (check in first)

While a rep is checked in at an outlet, the visit bar at the top has that outlet's actions: **📦 Order** (outlet already chosen), **💰 Collect**, **🎁 Free**, **💬 Feedback**, **🛒 Shelf**, **✅ Check out**.

When a rep taps New Order without being checked in at that outlet, the app asks:
- **🏪 Check in & order** — checks in with one tap (checking out of another outlet first; the shelf check still comes before a check-out), then opens the order.
- **📞 Phone order** — needs a reason (outlet called / WhatsApp, outlet was closed, regular phone order, other + note).
- **Continue without check-in** — only while the rule is *Remind*.

**Order buttons only after check-in (reps).** On the outlet card, the outlet details, today's plan and the route lists, a rep sees **📦 Order** only once they have checked in at that outlet today. Before that, they see **🏪 Check in**.
- **Already checked in today:** after checking in at an outlet earlier in the day, even if they have checked out since, the rep can order there again without a new check-in. The order counts as a visit order and links to that visit.
- **Phone orders:** still from the **Orders** page, with a reason.
- **Admins and regional managers:** see the Order buttons as before.

The owner sets the rule in **Rep Monitoring → Check-ins**: *Remind* (default), *Required* or *Off* (`config/visitRules.orderCheckIn`). Each order saves how it was taken (`orderChannel`: visit / phone / no_checkin, with `phoneReason`); **Rep Monitoring → Orders** shows **📞 Phone** and **No check-in** badges. Admins and regional managers are not asked.

**No order: the reason at check-out (NP).** When a rep checks out and no order was taken during that visit, the app asks **📝 No order — why?** with the NP reasons: Outlet Closed, Owner Not Available, No Stock Needed, Payment Issues, Will Order Later, Competitor Locked or Others, plus notes and an optional photo. **Save & check out** records it as the visit's NP record, linked by `outletVisitId`, then checks out.
- If an order was taken during the visit, check-out asks nothing. That includes an order made from another screen, which the app finds on the server.
- Cancelling the form leaves the rep checked in.
- The separate **📄 NP** buttons are gone for reps and regional managers. Other staff, who don't check in, still have them on the outlet card and today's plan.
- The **NP Visits** report and Rep Monitoring are unchanged.

## 20. Who gets the temperature check and free goods

An admin chooses who can use each one in the ERP: **🌡️ Cold Chain → 👥 Who can use** and **🎁 Free Goods → 👥 Who can use**. Tick whole roles, then mark named people **✅ Add** or **⛔ Leave out**. Each person's line shows whether they will get it. Saved in `config/featureAccess`; the database refuses anyone not allowed (`featureOk` in `firestore.rules`).

- **Temperature check:** by default only the **store team** (Storeman, Warehouse Manager), not sales reps or drivers. They record it in the ERP: **🌡️ Cold Chain → 🌡️ Record temperature**, choosing the driver / lorry with deliveries that day. The reading shows on that driver's top-sheet line. (This replaces section 14's "drivers and reps record it in the app"; the app form is still there for anyone the admin adds.)
- **Free samples & gifts:** by default Sales Reps, Regional Managers and Admins.
- Staff see a change the next time they open the app.

## 21. Freezers at outlets

Company freezers lent to shops are registered in the ERP: **🧊 Freezers at Outlets → ＋ Register freezer** (serial number from the sticker at the back, asset tag, model, size in litres, value, condition, and where it is: at an outlet, in store, away for repair, lost, retired). **✏️ Edit / move** moves it to another outlet or back to the store; each change is kept in the freezer's history.

- **Check at the visit:** reps tap **🧊 Freezer** on the visit bar (or on the outlet page): is it there, working, only our stock inside, clean, the temperature on its display, and a photo of the open freezer. If it is gone, they say what the outlet told them (no photo needed).
- **Problems** — not there, not working, warmer than −12 °C, other brands inside, dirty / door seal — go to the admins as a notification (function `freezerCheckCreated`) and the freezer shows **⚠️ Needs action** until someone presses **✅ Fixed**. A check that finds it not working marks it *Not working*; too warm or dirty marks it *Needs repair*.
- **📅 Check due:** a freezer at an outlet with no check in 30 days.
- **Outlet sales:** each freezer shows its outlet's sales over 30 or 90 days (shared when an outlet has two) and per litre; **💤 No sales** lists freezers at outlets that bought nothing.
- Data: `freezers` (written in the ERP by admins; the server adds `lastCheck`), `freezerChecks` (written once by the rep, for a freezer registered at that outlet).

## 22. Driver cash handover

At the end of the day delivery staff hand the cash they collected to the cashier.

- **Sales App → My Deliveries** shows **💵 Cash to hand over**: their cash payments today (taken at delivery or recorded as a cash collection) that are not in an earlier handover. **💵 Hand over cash** lists them, lets them add what they paid out of it on the road (fuel, toll, parking, meal, vehicle repair, other — keep the receipts), shows what they should hold, and asks how much they are handing over. A different amount needs a reason.
- **Every delivery is marked first.** Every delivery due today or earlier must be marked before the driver can hand over. That means delivered in full, partly delivered or not delivered, with the payment: 💵 cash, 🧾 cheque, 🏦 online or 📒 credit (not paid). If any are still Assigned or In Transit, the form lists them instead.
- **📊 Today's deliveries** in the form shows:
  - deliveries in full, partly and not delivered, and the value delivered;
  - money taken by method: cash, cheque (each cheque's number, bank and amount, to hand over with the cash), online (already in the bank) and credit (delivered, not paid);
  - the cash sum: cash from deliveries + cash from old dues − already handed over today − spent on the road = **should hold**.
- **🧮 Count your cash:** the driver enters how many of each note (RM100, 50, 20, 10, 5, 1) and coin (50, 20, 10, 5 sen) they have. The total is worked out, and becomes the amount handed over. Counting is optional; the amount can still be typed.
- The server works the cash out again from the collections (function `cashHandoverCreated`). The cashier counts against that figure; a warning shows if the phone's figure differs or a cash payment that day is missing from the handover.
- **ERP → 💵 Cash Handover** (cashier and ERP admin): every handover shows the driver's day, their note-and-coin count and their cheques. **💵 Count & confirm**: the cashier counts each note and coin next to the driver's count, and the total fills in the cash counted. They tick **All cheques received**. A different count, or missing cheques, needs a note. The driver cannot confirm their own.
- **Short:** the admins are told (function `cashHandoverUpdated`) and it stays under **⚠️ Short — open until resolved** until an ERP admin presses **☑️ Resolve**: paid back, deducted from salary, found / counting error, or written off. **Shortages by person** totals them.
- Data: `cashHandovers` (written once by the driver; the cashier's count and the admin's resolution are each added once).

## 23. Stock take (count sheets)

**ERP → 📋 Stock Take** (store team, Warehouse Manager, ERP admin).

- **＋ Start a count:** choose the warehouse and, if you like, one category, storage type (frozen / fresh / others), part of a name, or only items with stock. **🙈 Blind count** (on by default) hides the book figure from the counter. The book quantity and cost of every item are fixed at that moment. Several people? Start one sheet each.
- **Counting (on the phone):** search by name / SKU, type each count; it saves by itself every few seconds (or **💾 Save**). **✅ Submit** when done. Items not counted are left alone — they are *not* taken as zero.
- **Review (Warehouse Manager / ERP admin):** the differences with their value, totals short / over / net and the match rate. A line whose stock moved since the count started is marked. Tick lines and **↩️ Send back for recount**, **✖️ Cancel**, or **✅ Post**.
- **Posting** makes one stock adjustment per difference (counted − book at the start), in the sheet's warehouse, with the sheet number in the reason. They go through the normal stock requests: above the approval limit they wait in **✅ Stock Approvals** for a second admin; then they appear in Stock Movements and the accounts.
- Data: `stsb_stock_takes` (the store team cannot change the book figures; only the Warehouse Manager / ERP admin post or send back).

## 24. Suggested order at the outlet

**Sales App → New Order**, after choosing the outlet: **🛒 Suggested order** (under the last order, and above the products while the cart is empty).

- It looks at the outlet's last 6 orders from the past 120 days (cancelled ones are ignored).
- A product is suggested when the outlet bought it in at least half of those orders, or in the last one. The quantity is what it usually buys, adjusted for how long it has been since the last order compared with its usual gap between orders (from half to one and a half times). Products bought in cartons are rounded to whole cartons.
- Out of stock products go into the cart as requests; products no longer sold are named.
- **Stopped buying:** products in two or more of the older orders but in neither of the last two are not added. They are named in the message so the rep can ask the outlet about them.
- Everything is at today's prices and can be changed in the cart before sending. **🔁 Repeat last order** still copies the last order exactly.

## 25. Credit term: overdue bills hold new orders

A credit outlet has a **credit limit** and a **credit term** (outlet form: Bill to
Bill, 7–60 days or custom days). Before, only the limit was checked. Now a
rep's new order is also held for admin approval when the outlet has bills
**past its term**, even if it is under the limit:

- **N-day term:** any unpaid bill older than N days is overdue.
- **Bill to Bill:** the latest bill is paid when the next delivery comes,
  so any *older* unpaid bill is overdue.
- Payments (and credit notes, on the server) clear the oldest bills first,
  the same as the Collections page.
- Outlets with no term, cash outlets and orders placed by admins are not held.

The order screen shows "⚠️ Overdue: RM … past the 30-day term (oldest … days)"
when an outlet is picked, so the rep can collect first. Held orders show
**💳 Overdue 45d** (or "Over limit + overdue"); admins approve or reject them
like over-limit orders, and the push says why. The server checks again on
every new order (`functions/index.js` `_creditHold`, using
`functions/outlet-account.js`, an identical copy of `js/outlet-account.js`).


## 26. New Order: routes first, route requests, visits this week

**New Order** opens on route cards for admins. Tap a route to see its
outlets, then **📦 Order** on an outlet. The search box finds an outlet on any
route you can see. The check-in rule (§ Rep Monitoring → Check-ins) still
applies per outlet.

**Sales reps open on 📅 Today's outlets**: the same outlet cards as the
Outlets page (`outletCardHtml`, `js/outlets.js`): photo with distance,
signboard, name, due, category, rep, route, and 📦 Order, WhatsApp, Direction,
📄 NP and ℹ️ details, nearest not-yet-visited first, with "N/M visited" at the
top. Only **📦 Order** starts an order; tapping the card itself does nothing,
and tapping the photo or the signboard opens it full screen. The due is read
for the listed outlets when the list opens (shown as "—" until then). The
outlet rows inside a route and in search also order only from their button.
The list holds:

- the outlets of the routes planned for them today (the route's rep is them
  and its **visit days** include today), marked **📅 Today's route**;
- for today only, marked **⏳ Today only** (dashed border): routes and outlets
  an admin opened for them today, outlets they checked in at today, and any
  route or outlet they open themselves from **🗺️ All routes**, search or the
  Outlets page. Their own additions show as chips under "Added for today",
  with ✕ to take one off. They are kept on the phone for that day only and
  are gone the next morning.

**📅 Today's outlets / 🗺️ All routes** switches between this grid and the
route cards. With nothing planned or opened today, a rep opens on the route
cards as before. Logic: `RouteAccess.todayList` (`js/route-access.js`).

**Sales reps have one tile: 🛒 Order** (Order → route → outlet → products).
The separate Orders, Routes and Outlets tiles are gone for reps; at the top of
the route cards they have **📋 My orders**, **➕ New outlet**, **🗺️ Route list**
and **🏪 Outlet list**, and each outlet card has ℹ️ details, 💬 WhatsApp,
🧭 directions and 📦 Order. Admins, delivery men and DICs keep their tiles.

**Which routes a sales rep sees** — owner only, Rep Monitoring → Check-ins →
"Routes a sales rep sees on New Order" (`config/visitRules.routeAccess`):

| Setting | A rep sees |
|---|---|
| Their own routes and outlets (default) | Routes they are assigned to, and their own outlets |
| All routes | Every route |
| Only today's routes | The routes whose **visit days** include today (✏️ on a route) |

Admins, regional managers and the office always see every route.

Always open for a rep, whatever the setting:

- **🔁 Visited lately**: outlets they checked in at in the last 3 days. A
  follow-up order there needs no new check-in; it is saved as
  `orderChannel: 'follow_up'` (🔁 Follow-up in reports, counted as taken at
  the outlet).
- **🔓 Opened for you today**: what an admin opened for them (below).

**🔐 Route permission** (home screen tile). A rep sees two tabs, **Routes**
(their own routes) and **Outlets** (their own outlets, with the route), and a
search box. Own means routes given to them (the route's rep), and outlets on
those routes, assigned to them or added by them. Other reps' routes and
outlets are not listed and cannot be asked for (`RouteAccess.requestable`);
to cover for another rep, an admin gives them the route.
What is already open shows ✅ Open, what is asked for ⏳ Requested. They tick the
routes and outlets they need, write why, and tap **Send**: one request per
route, and the ticked outlets together. They get here from the tile, from
New Order (🔐 Ask to open…), or by trying to order at one of their outlets
that is not open (that outlet comes ticked; another rep's outlet only shows a
message). Admins get a notification; the same tile shows
them the requests waiting, with **Open for today** / **Decline**, and what was
decided today (the waiting ones also show on the **Routes** page). The rep gets a notification with the answer. An approval
lasts for that day only. Stored in `routeRequests` (Firestore rules: a rep
creates only their own pending request; admins and regional managers decide,
once).

**Visits this week** (admins and managers): outlet cards on the Outlets page and
on New Order show **👣 N× this week**, counted from check-ins since Monday, one
per rep per day.

## 27. My day: the rep's end-of-day summary

When a **sales rep** taps **Check Out** on Attendance, they first see **📋 Your
day**:

- what is still open: still checked in at an outlet, changes waiting to send,
  orders waiting for approval, and the cash to hand in;
- orders (count, value, average), collections by method, outlets visited and
  ordered (strike rate), check-ins with time spent;
- today's route plan (visited / planned, outlets missed) and no-order reasons.

**📷 Check out for the day** then takes the selfie as before. **📤 Share** sends
the summary as text (WhatsApp) to a manager. The **📋 My day** home tile shows
the same for today or any earlier day. Logic: `js/day-summary.js`.

**Reps' end of day on WhatsApp (ERP → Director Dashboard → 🌙 Reps' end of
day).** Off until switched on. Pick the hour (20:00 by default), the mobile
numbers (empty: the owner's and the Directors' mobiles in Staff, up to 5) and
the language. At that hour one WhatsApp lists the sales reps who **closed their
day** (checked out), with orders, value, collected, cash, outlets (strike rate)
and the route plan they saw; those **checked in but not closed** (and whether
still at an outlet); those with **no check-in**; and the totals. The figures are
worked out again from each rep's own orders, payments and visits (rejected
payments and cancelled orders do not count), so a rep who never closed is
still counted. Needs WhatsApp on (Settings → WhatsApp). Server: `repDayReport`
(hourly, `functions/rep-day.js`); check-out keeps "Your day" on the
attendance record (`daySummary`). A new scheduled function: deploy the
backend once.

**Reps' Monday leaderboard (ERP → Director Dashboard → 🏆 Reps' leaderboard).**
Off until switched on. Monday 08:30, each active sales rep with a mobile number
in Staff gets their own WhatsApp: their place last week (sales, cancelled
orders not counted), the top three, and this month's target so far with what
is left per day (targets/{uid}-{YYYY-MM}). Needs WhatsApp on. Server:
`repBoard` (`functions/rep-board.js`, `functions/targets.js` = `js/targets.js`).

**Reminders before the RsSmart payment (automatic).** For companies on an
RsSmart plan (config/subscription with a due date): 7 days and 1 day before,
on the day, and the day before the app locks, the owner and admins get a push
and the owner and Directors a WhatsApp (when WhatsApp is on), with the Pay now
link. Each once per due date (`planReminders/`). Server: `planReminder`
(`functions/plan-reminder.js`).

## 28. WhatsApp payment reminders to customers (overdue bills)

ERP → Settings → **🔔 Dues reminder** has a second card, **💳 WhatsApp payment
reminders to customers** (saved to `stsb_config/paymentReminders`; super admin
or ERP admin). It is off until you tick it. WhatsApp itself must be on
(Settings → WhatsApp).

Once a day, at or after the chosen hour (Malaysia time), `paymentRemindersHourly`
looks at every **credit** outlet with a **credit term** — the same overdue
check that holds new orders (§25): bills older than the term, after payments
and credit notes. An outlet gets a WhatsApp when:

- it has been overdue at least **First reminder after** days, and owes at
  least **Only if overdue at least** RM past the term;
- it was not reminded in the last **Repeat every** days;
- it has had fewer than **At most reminders per bill** for the same oldest
  bill (a payment that clears that bill starts the count again for the next).

Skipped: cash outlets, outlets without a term, no mobile number, outlets marked
`whatsappOptOut`/`payReminderOff`, and customers who replied **STOP ALL**
(STOP alone only stops promotions; a payment reminder is not a promotion).

The message (English, Malay or both) shows the overdue amount, how many bills,
the oldest bill's date, the total balance and the customer's account link
(made the first time if the outlet had none), ending "If you have already paid,
please ignore this message". **📣 Send now** runs it straight away; outlets
already reminded today are not sent twice. The card shows the last run: how
many outlets are overdue, how many were reminded, who and why others were
skipped. Messages appear in Settings → WhatsApp → recent messages as
**💳 Payment reminder**. Per outlet, `payReminders/{outletId}` (server only)
keeps the last day, the oldest bill and the count.

**Official Cloud API:** WhatsApp only lets a business send free text to a
customer who wrote in the last 24 hours. For the rest, create a **Utility**
template in Meta with one body variable `{{1}}` (the whole message goes there),
wait for approval and enter its name and language in **Cloud API template for
reminders**. If empty, the general Cloud template is used. With the default
WhatsApp Web sender (wa-sender) no template is needed.
Logic: `functions/payment-reminder.js`.

## 29. Daily close by channel

ERP → Accounting → **📊 Daily Close** (super admin, owner and Finance) shows
one day on one page. Pick the date and press **🔄 Refresh**; the server works
the day out in a few seconds (`stsb_daily_close/{date}`, functions
`dailyCloseRefresh`). Every night at 23:50 the day is worked out once more
(`dailyCloseNightly`).

- **Sales by channel:** Sales App (reps), Website, WhatsApp, Office (orders
  entered in the ERP) and **POS (RsPOS)** when the RsPOS link is on. Orders
  count on their order date (COD / credit split, cancelled apart); deliveries
  and failed deliveries on the day they happened. POS is the till sales of
  the day less the refunds given that day, read straight from RsPOS.
- **Payments received** that day by method (cash, cheque, online, other)
  and the POS tills by method.
- **Cash expected and received:** cash collected by drivers and reps, what
  they handed over (less road expenses), what is not handed over yet, cash
  taken at the office; against what the cashier received (💵 Cash Handover).
  **Cash by person** shows who is short, waiting or has not handed over.
  Till cash stays with RsPOS (its own cash-up) and shows separately. The
  Cashbook cash count (🏦 Cashbook → 🔒 Close the day) shows if done.
- **Stock problems:** products on the day's orders that are not in stock
  records, orders whose stock could not be updated, stock below zero, more
  reserved than on hand, POS sales not taken off ERP stock.

The list at the top says what is still open. **🔒 Close the day** signs it
off with your name; with open points a note is required. A closed day cannot
be refreshed or reopened. **📤 Share** sends the summary as text (WhatsApp).
Logic: `functions/daily-close.js`.

## 30. Collections audit (payments)

Every payment keeps one id from the Sales App to the ERP (`collections/{id}`,
`zones/{z}/collections/{id}` and `stsb_collections/{id}` share it), so the
same entry can never post twice.

- **Possible duplicates.** When a payment reaches the ERP, the server
  compares it with the outlet's other payments: the same reference
  (cheque or transfer no.), or the same amount, method and day. A match
  shows "⚠ Possible duplicate" on ERP → Collections; accepting it asks you
  to confirm and records who cleared it. Recording a payment against an
  invoice in the ERP warns the same way.
- **Accepted money is locked.** Once the ERP has accepted, rejected or
  voided a payment, a Sales App change to its amount, method, date, outlet
  or order is not carried over: the ERP shows "App edit refused" with the
  old and new values. Deleting an accepted payment in the app does not
  remove it either ("deleted in the app after acceptance").
- **Rejecting needs a reason** (up to 200 characters), saved with your name.
- **Voids, not deletes.** Nobody can delete a payment any more. In the Sales
  App, 🚫 Void asks for a reason and sends a request (the person who took
  the payment, or an admin). In the ERP, finance can ask to void an
  accepted payment; an ERP admin (owner / super admin) approves or keeps
  it. An approved void reverses the ledger entry.
- **Rejected and voided payments stop counting** everywhere: outlet
  balances and credit holds, overdue reminders, cash handover, day summary,
  daily close, rep performance and commission, dashboards and reports. The
  app shows them struck through with the ERP's reason.

Logic: `js/payment-controls.js` (copied to `functions/`); server trigger
`collectionControls`; rules in `firestore.rules`.

## 31. Bad-debt write-offs

For money a customer will not pay (shop closed, owner gone, dispute lost).
Nothing is deleted or edited away; the debt is written off with a reason and
an approval.

- **Ask.** Finance or an ERP admin: Accounting → ✂️ **Bad-Debt Write-offs** →
  **Write off a debt** (an outlet's balance), or ✂️ next to an invoice on
  **Receivables** (what is left on that invoice). An amount and a reason are
  required. The server checks the amount against what is owed now and shows
  it; asking for more is refused.
- **Approve.** An ERP admin (owner / super admin) approves, or turns it down
  with a note. You cannot approve your own request, except the owner. The
  amount is checked again on approval.
- **What it does.** The invoice's balance drops (status *Written off*), and
  the outlet owes that much less everywhere: Sales App balances and credit
  holds, overdue reminders, the customer's statement link. In the books:
  Dr 6960 *Bad debts written off*, Cr 1100 *Accounts receivable*.
- **Reverse.** If the customer pays after all, an ERP admin presses
  **↩️ Reverse** with a reason: the debt and the books come back, then record
  the payment as usual.

Every step is in the Audit Log. Logic: `js/write-offs.js` (copied to
`functions/`); server trigger `writeOffControls`, books `ledgerFromWriteOffs`.

## 32. Approvals Inbox

**📥 Approvals Inbox** (top of the ERP sidebar; also for Finance, Cashier,
HR and the Warehouse Manager) lists everything waiting for a decision that
you may take, oldest first, with what it is, for whom, the amount, who asked,
why and how long it has waited (red after a day). The number on the sidebar
counts them and refreshes with the other badges.

What it collects: discounts, stock adjustments, stock counts to post,
payments to accept, payment voids, bad-debt write-offs, staff advances,
leave, claims / overtime, free goods, cash handovers to count, cash
shortages and van counts to receive. Voids and write-offs show only for the
owner and super admins, who decide them.

**Open →** goes to the page that decides it, with its usual rules and
buttons (the inbox changes nothing by itself). Something you asked for
yourself says so: another admin decides it.

New void and write-off requests also send a push to the owner and super
admins. Logic: `js/approvals.js`.

## 33. SST Report

ERP → Accounting → 🧾 **SST Report** (Finance, owner and super admins) is a
working paper for the SST-02 return. Pick the first and last month of the
taxable period (it starts on the last finished two-month block) and press
**Work it out**; the server adds it up in a few seconds
(`stsb_tax_reports/{YYYY-MM_YYYY-MM}`, function `taxReportRefresh`).

- **Tills (RsPOS)**: every sale line keeps its tax, rate and value. The report
  groups them (Sales Tax 10%, Service Tax 8%, exempt…). Refunds made in the
  period take back their share of the value and tax, line by line, even for
  sales made before the period.
- **ERP invoices** dated in the period (not void): any SST on them, less credit
  notes on invoiced orders.
- **Orders without an invoice** (Sales App, website, WhatsApp, office),
  delivered in the period, net of returns: shown as sales with no SST.

The **Check before filing** box warns when RsPOS is not linked or could not be
read, when there is no SST number in Settings → Company, and when the tills
charged SST but wholesale did not.

Nothing is posted to the books (account 2500 SST payable is not used). Check
the figures before filing. Export to Excel or print. Logic:
`functions/tax-report.js`.

## 34. Supplier Prices

ERP → Purchasing → 💹 **Supplier Prices** (owner, Finance, Warehouse
Manager) shows, per stock item, what each supplier charged on the goods
received on HQ orders: the last price, the lowest, highest and average, and
who is cheapest now. **Price rises** lists receipts dearer than the last one
from the same supplier by more than the percentage you choose (5% by
default). When goods are received, the ERP compares each line with that
supplier's last price and asks before posting a dearer one. Export to Excel.
Logic: `js/supplier-prices.js`.

## 35. Fixed Assets

ERP → Accounting → 🚚 **Fixed Assets** (owner and Finance) keeps the vans,
freezers, chillers and equipment. Each asset is depreciated in equal monthly
amounts (straight line) over its useful life, down to its residual value,
starting in the month it was bought.

- **Add asset**: cost, residual value, useful life (suggested per category),
  date bought and how it was paid (bank, cash, owed to the supplier, or
  **Already owned** for assets from before the ERP: enter the depreciation
  already taken and the month to carry on from).
- The server posts each finished month on the 1st (`depreciationMonthly`),
  and catches up straight away when an asset is saved (`assetDepreciation`):
  Dr 6970 Depreciation, Cr 1590 Accumulated depreciation. The asset itself is
  Dr 1500 Fixed assets, Cr the money account, 2000 or 3900.
- Once a month is posted the cost, life and dates are fixed. **Dispose** (sold,
  scrapped or lost) with the date, what it fetched and a reason: depreciation
  stops that month and the books take it out at book value, with the gain
  (4900) or loss (6975). **Void** is only for an asset entered by mistake
  before any depreciation. Assets are never deleted.
- 📅 shows the whole schedule. Export to Excel.

Logic: `js/fixed-assets.js` (and its identical copy `functions/fixed-assets.js`).

## 36. POS takings in the books

With RsPOS linked (ERP → Settings → RsPOS), each day of the outlet tills'
money is posted to the books as **one journal**, `POS YYYY-MM-DD`
(`stsb_pos_books/{date}`, kind `pos_day`). Until now only the stock side of
till sales reached the books.

| What happened at the till | Debit | Credit |
|---|---|---|
| Sale | cash 1000, card / e-wallet / DuitNow 1010, on account 1150, gift card / layby 2600 | 4000 Sales (net of SST), 2500 SST |
| Refund | 4100 Sales returns, 2500 SST (in proportion) | the way it was paid back (store credit → 2600) |
| Gift card sold / topped up | money | 2600 owed in goods |
| Gift card given (goodwill) | 6400 Marketing | 2600 |
| Gift card cancelled | 2600 | 4900 Other income |
| Layby deposit / payment | money | 2600 |
| Layby cancelled | 2600 | 1000 (refunded in cash) or 4900 (kept) |
| Return without a receipt | 4100 | 1000 or 2600 (store credit) |
| Payment on a POS customer account | money | 1150 |

- **2600 Gift cards, store credit & layby deposits owed (POS)** is money
  already taken for goods not yet given. It goes down when a card is spent
  or a layby is collected (the sale is paid by "gift card" / "layby").
- **1150 Outlet (POS) customer accounts**: sales on account at the till,
  less payments on account. Manual adjustments of a POS account are not
  posted (the daily close lists them); post them by hand in the Journal.
- **When:** worked out with 📊 Daily close (today, and on every refresh), and
  once more at 00:20 the next night for offline tills, until the day is
  closed. The Daily close page shows a 🧾 POS takings card with the journal.
  Days before this was switched on are not posted.
- **Stock:** goods set aside on layby now leave the ERP's stock when the
  layby is made (`pos_layby`), come back if it is cancelled
  (`pos_layby_cancel`), and a return without a receipt puts them back
  (`pos_return`). All are cost of sales (5000), like a till sale.

Logic: `functions/pos-books.js` (tests: `tests/pos-books.test.js`).

## 37. Company roles, job titles and the Approval Rules

**New roles** (Sales App → Users; only the owner can give them):

| Role | Signs in to | Can do |
|---|---|---|
| Director (MD / CEO) | ERP | Sees everything: sales, stock, the books, reports, HR summaries. Changes nothing, except approving or turning down items the Approval Rules send to Directors. |
| Head of Accounts | ERP (finance pages, home: Approvals) | Everything Finance does, plus approving bills, supplier payments, expenses and journals as the Approval Rules say. |
| Accounts Assistant | ERP (finance pages, home: Supplier Bills) | Enters bills, supplier payments, expenses and journals. **Everything they enter waits for approval**, and they cannot close the day. |
| Head of Sales | ERP (sales pages) | Reads orders, invoices, collections, credit notes and stock; approves discounts if the Approval Rules name Head of Sales. |

**Job title.** Each user can have a free-text job title (e.g. "Chief Executive Officer"). It is shown on the user card and in the ERP sidebar next to the name. It is a label only; the role decides what the person can do.

**Approval Rules** (ERP → Admin → Approval Rules; the owner or a super admin edits them, saved in `stsb_config/approvals`). For each kind of item you set up to three levels by amount:

- up to amount 1 → these roles approve (none = no approval needed);
- up to amount 2 → these roles approve;
- above → these roles approve.

Kinds: supplier bills, supplier payments, expenses, journals, bad-debt write-offs, discounts, stock adjustments. With no rules saved, finance items need no approval (as before), write-offs and discounts go to super admins, and stock adjustments go to super admins and the Warehouse Manager.

How it is enforced:

- The database rules check the level for the amount: a person can only approve if their role is named there, never their own item (the owner may approve anything). Only approver roles (Director, Head of Accounts, Finance, Head of Sales, Warehouse Manager, super admin) can ever approve, whatever is saved.
- A bill, expense or journal that waits (or was turned down) does not count anywhere: not in the books, supplier balances, aging, the Business Overview or statements. A supplier payment that waits does not reduce any bill until it is approved; the server (`supplierPaymentApproved`) then applies it to the bills. An approved journal is posted by `ledgerManualEntryApproved`.
- Turning down needs a note. A turned-down bill or expense is voided.
- The Approvals Inbox shows "For you" (items you may decide, counted in the badge) and "Waiting for someone else" (with who it waits for).

Limits: ERP super admins can still change orders and stock directly, so for discounts and stock the rules mainly govern who else may approve. An Accounts Assistant cannot make supplier returns against approved bills.

**Fixed:** Finance, HR Manager, Support and Warehouse Manager users were turned away at ERP sign-in; they now get their own pages.

**Approval alerts** (ERP → Approval Rules → 🔔 Alerts; the owner or a super admin sets them, saved in `stsb_config/approvalAlerts`):

- When a bill, supplier payment, expense, journal, write-off, discount or stock adjustment starts waiting, everyone whose role the rules name for its amount gets a push on their phone and in the ERP (tap → Approvals). The person who asked is never told to approve their own; if nobody else is named, the owner is told.
- **WhatsApp** (off by default): the same people also get a WhatsApp at the mobile number on their user, through the WhatsApp sender (ERP → Settings → WhatsApp).
- **Reminders:** while it still waits, they are reminded every 24 hours, at most 3 times (both can be changed; 0 = no reminders). The server checks every hour.
- **Decided:** the person who asked gets a push: ✅ approved, or ❌ turned down with the note.
- Server: `approvalAlert*` triggers (one per kind) and `approvalAlertReminders` (hourly); progress per item in `stsb_approval_alerts` (server only). Logic: `functions/approval-alerts.js`.

## 38. Director Dashboard

ERP → **🎩 Director Dashboard** (`directorDash`). It is the Director's home page; ERP admins have it in the sidebar too. Every figure opens the page with the detail.

- **Today:** net sales (against yesterday), payments collected, orders placed (with how many wait to be confirmed or delivered), and how many items wait for approval (red when any waited over a day).
- **This month:** net sales (against the same days last month), gross margin, expenses, profit after expenses (rough: gross profit − expenses).
- **Money:** cash + bank from the books (accounts 1000 and 1010, plus payments not sorted yet in 1090), what customers owe (the overdue part in red), what we owe suppliers, stock value.
- **Cards:** what waits for approval per kind with the oldest wait; low stock; batches expired or expiring within 30 days; top 5 reps and outlets this month.
- Sales, margin and the top lists use the Business Overview's calculations (`js/mgmt-dashboard.js`); money, waiting times, expiry and the weekly figures are in `functions/director-dash.js`.

**Monday summary:** every Monday at 08:00 (`directorWeeklySummary`) the Directors and the owner get a push. It covers last week's sales (Monday to Sunday) against the week before, payments collected, overdue, cash + bank, how many approvals wait (and how many over a day), and how many items are low on stock. The owner or a super admin switches it off on the dashboard (`stsb_config/directorDigest.weekly`).

**Weekly report on WhatsApp:** at the same time, the owner gets a fuller report on WhatsApp, in English or Bahasa Melayu:
- last week's sales against the week before, and payments collected;
- what is overdue, with the three customers who owe most and how late each is;
- cash + bank;
- the top three reps by sales;
- the items at or below their reorder level;
- what waits for approval;
- a link to the ERP.

Set it up on the dashboard's **Monday summary** card (owner or super admin):
- **Send it on WhatsApp** (`directorDigest.whatsapp`, on unless switched off). It switches separately from the push.
- **Mobile numbers** (`waTo`, up to 5). Leave it empty to send to the mobile numbers of the owner and the Directors in Staff.
- **Language** (`waLang`).
- **Preview last week's report** shows the message from the figures on screen.

It needs WhatsApp Automation in the plan and switched on (ERP → Settings → WhatsApp). It goes through `waOutbox` as event `ownerReport`, one message per number and week (`owner_report_<Monday>_<number>`), so a rerun never sends twice. On the official Cloud API it is sent with the approved template for `ownerReport` (or the default template) unless the owner wrote in the last 24 hours. A reply of STOP ALL stops it like any message. Built by `ownerReport()` in `functions/director-dash.js` (tests/director-dash.test.js).

## 39. Approval History

ERP → Admin → **🗂️ Approval History** (`approvalHistory`; also for the Director and the finance roles). Every decision taken under the Approval Rules, newest first: supplier bills, supplier payments, expenses, journals, write-offs, discounts and stock adjustments.

- **Each row:** when it was decided, the kind, what it was (supplier, customer, bill or invoice), the amount, approved or turned down, who asked, who decided, how long it waited (red when over a day), and the note.
- **Filters:** dates (this month by default), kind, approver, outcome, and a search over names, suppliers, customers and notes. Click an approver in the table to see only their decisions.
- **Totals:** decisions, approved and turned-down amounts, the average, median and longest wait.
- **By approver:** decisions, approved / turned down, amount approved, and how quickly each person decides (average, median, longest).
- **Export:** 📥 Excel or CSV of the rows shown by the filters (all of them, also past the 500 shown on screen).
- Records someone cannot open are left out and named at the bottom. Logic: `functions/approval-history.js`. Discount decisions now also store the approver's name (`discountReviewedByName`).


## 40. Month-end close

ERP → Accounting → **🔒 Month-end Close** (`monthClose`; for the finance roles, the Director and ERP admins). Once Accounts have checked a month, they close it: the books are then **closed up to and including** that month (`stsb_period_close/state.through`).

- **Who:** Finance, the Head of Accounts or an ERP admin closes. Only a month that has ended can be closed, and closing goes forward only (closing November also closes everything before it). An Accounts Assistant can see the page but not close.
- **Before closing — the checklist:** entries dated in the months being closed that still wait (supplier bills, supplier payments, expenses, journals, write-offs, customer payments to accept), and the days of the month without a day close. These are warnings: closing is still allowed. Anything decided later is posted in the open month.
- **Once closed:**
  - No new supplier bill, supplier payment, supplier return, expense or journal entry can be dated in a closed month. The form says so, and the database refuses it.
  - A bill or expense dated in a closed month keeps its amount, date, account, method and supplier. Paying an old bill and cancelling an old expense still work: they post in the open month.
  - The server never posts a journal entry into a closed month. A change to an old record (a late approval, a cancellation, a payment accepted late) is posted **today**, and the entry keeps the date it would have had as `movedFrom`. A manual journal entry dated in a closed month (for example one approved after the close) is refused with the reason. Enter it again in the open month.
  - So the month's figures in Financial Reports stay as they were when it was closed.
- **Reopening:** the Director or the Head of Accounts (or an ERP admin) reopens a month with a reason of at least 10 characters. Reopening a month also reopens every month after it. Close it again once the correction is in.
- **History:** every close and reopen, with who, when and the reason, is kept on the page (`stsb_period_close_log`, never changed or deleted). Reopenings also show in **Approval History** as "Books reopened".
- Logic: `functions/period-close.js`. Rules: `_booksOpen`, `_pcEditOk` and the `stsb_period_close` rules in `firestore.rules`. Server: `_postLedger` and `_postManual` in `functions/index.js`.

## 41. Budget vs Actual

ERP → Accounting → **🎯 Budget vs Actual** (`budgets`; for the finance roles, the Director and ERP admins). Spending against a monthly budget, per cost account.

- **Budgets** (✏️ Set budgets; Finance, the Head of Accounts or an ERP admin; an Accounts Assistant and the Director only see them): one per year (`stsb_budgets/{year}`). For each expense (6xxx) or cost-of-sales (5xxx) account, type an amount under "Every month" to fill the year, or change single months (for example more electricity in the hot months). Empty means no budget.
- **Spent** is what the books show for that account in the month (the journal's month totals, debit − credit), the same figure as in the Profit & Loss. So bills, expenses, payroll, depreciation and write-offs all count, not only entries on the Expenses page.
- **This month:** budget, spent, left (or over) and how much is used, per account. Amber from 80 %, red over 100 %. ⏩ "ahead of pace" means more of the budget is used than of the month gone (by over 10 points). Accounts with spending but no budget are listed first, and their total is shown apart.
- **Year to date:** each month's spending per account (hover for that month's budget), with the year's budget, spending and share used so far. 🔒 marks closed months (Month-end Close §40); their figures never change, so neither does their comparison.
- **Director Dashboard:** a "Budget this month" card with the five accounts using most of their budget.
- **Alerts** (`budgetAlerts`, every 3 hours): when an account passes the alert level (90 % unless changed on ✏️ Set budgets, 50–100 %), and again when it passes 100 %, Finance, the Head of Accounts, the Directors and the owner get a push, and a WhatsApp if switched on. Each is sent once per account and month (`stsb_budget_alerts`).
- Logic: `functions/budget.js`.

## 42. Who has access

ERP → Admin → **🔑 Who has access** (`accessReview`; for the Director and the owner). One list of every staff member, from the Sales App profiles (`users`) and the ERP profiles (`stsb_users`). When someone has both, the ERP profile wins, as it does at ERP sign-in, and a different Sales App role is shown under it.

- **For each person:**
  - **Role and job title.**
  - **ERP pages they can open:** all of them for admins, sub-admins and ERP users. For the other roles, the pages of their ERP mode. None for Sales App-only roles.
  - **What they can approve, and up to what amount,** per kind (supplier bills, payments to suppliers, expenses, journals, write-offs, discounts, stock). This comes from the Approval Rules (§37): for example "Expenses: up to RM 5,000.00" or "Over RM 5,000.00". The owner approves any amount.
  - **Last sign-in:** the later of their last sign-in (Firebase Auth) and their last activity in the app (`lastSeen`).
  - **Two-step sign-in:** ✓ when an authenticator app is set up. "Not set up" is shown only for the roles that use it (admins and super admins). The top tile says whether the company requires it (`config/subscription.adminOtp`).
- **Not used for 30 days or more:** these accounts are flagged in red and counted at the top. An account that was never signed in counts from the day it was made. Owners and accounts already switched off are never flagged.
- **Switching off** (the owner only, never their own account and never the owner account): 🚫 Switch off, with an optional reason. The server then:
  - sets the status to `disabled` in `users` and `stsb_users`;
  - blocks sign-in in Firebase Auth;
  - signs the person out on every phone and computer.

  ✅ Switch on undoes it, with the role they had before. Requests go to `stsb_access_switch/{uid}`, and the server (`accessSwitch`) carries them out.
- **Changes to roles and access:** at the bottom of the page. Each change to someone's role, status, owner flag, zone or job title shows who changed it and when, from `audit_trail` (kind `user` / `erp_user`, written only by the server). The Sales App's Disable / Enable and zone moves now stamp who did it (`updatedBy`). The rules refuse a stamp with anyone else's uid.
- **The list itself:** the server builds it every morning at 06:10 and whenever 🔄 Update the list is pressed (`accessReviewDaily`, `accessReviewNow`, `stsb_access_review/latest`). The "as of" time is shown at the top.
- **Export:** 📥 Excel or CSV.
- Logic: `functions/access-review.js`.

## 43. Bank statement import

ERP → Cashbook & Bank → **🏦 Bank** → **📥 Import bank statement** (Finance, the Head of Accounts, an Accounts Assistant or an ERP admin; the Director sees the result). It replaces ticking each bank line by hand against the paper statement. Ticking by hand still works.

- **The file:** the statement export from internet banking, as Excel (.xlsx) or CSV. It works with Maybank, CIMB, Public Bank, RHB and any bank whose export has:
  - a date column;
  - either one amount column (with a DR/CR column, a minus sign or brackets) or separate withdrawal and deposit columns.

  The header row is found even below the account details. Dates are read day first (31/12/2026, 31-12-26, 31 Dec 2026). Opening balance, totals and blank rows are skipped. Before anything is saved, the preview shows the columns it read, the money in and out and the closing balance.
- **Importing twice is safe.** Each line has a key made from its date, amount, balance and text, so lines already imported are left out (`stsb_bank_lines/{key}`). Each upload is kept as a record (`stsb_bank_statements`), which is never changed.
- **Matching** (`functions/bank-import.js`). Each statement line is compared with the bank lines in the books (account 1010) that are not ticked yet:
  - **Ticked at once (sure):**
    - the same amount within 4 days, and a reference in both (an invoice, cheque or transfer number);
    - the same amount, where that is the only possible pair either way.
  - **Suggested, accepted with ✓ Match:**
    - several book lines with the same amount (the closest date is offered);
    - one deposit that equals up to 4 receipts added together (for example a day's cash banked in one go).
  - **Other…** picks any book line with the same amount, at any date.
- **Lines that are not in the books:**
  - **Post as bank charges** (6500) or **Post as interest received** (4900) is offered when the text says so (charge, fee, stamp duty, interest, hibah…).
  - **Post to…** takes any other account.

  The entry goes through the Approval Rules and the Month-end Close check like any journal entry. It names the line in its reference (`BANK-…`), so it is matched as soon as it posts. Money in that nobody recorded is usually a customer payment: record the payment, and it matches on the next import or visit. **Set aside** (with a reason) is for lines that need no entry, such as a transfer reversed the next day.
- **In the books, not on the statement:** deposits made on the last days and cheques the supplier has not banked yet. Old ones are worth a look.
- **The reconciliation:**
  - the statement's closing balance is filled into "Statement balance", so the difference shows straight away (0 = ✅ Reconciled);
  - unticking a line by hand puts its statement line back on the list to match.
- **Month-end Close (§40):** the checklist now also warns when:
  - the bank statement has not been imported up to the month's last day;
  - statement lines in the month are not yet matched, posted or set aside.
- Rules: `stsb_bank_statements` (never changed or deleted) and `stsb_bank_lines` (the bank's date and amount never change, and each change is stamped with who made it).

## 44. Quick order sheet (Sales App → New Order)

On the product screen of New Order, **📷 / 📋** (next to the category list) switches between the photo grid and the **quick order sheet**. The phone remembers the choice.

- **One compact row per product** shows the price per carton and per piece, the pieces per carton and the stock. For products this outlet has ordered before, it also shows 🔁 its last quantity and date, its average, and how many of its recent orders included it.
- **Type CTN and PCS straight into the row.**
  - The quantity is in the order at once; there is no "Add to cart" per product. 0 takes the product out.
  - **Next / Enter** on the keyboard jumps to the next box down the list.
  - A row in the order is marked green and shows its line total. It also warns when the quantity is more than the stock.
  - Out-of-stock products become a 🔔 request, as on the grid.
- **Order of the rows:** first "🔁 Usually ordered here" (most often first), then the rest by category and name. Out of stock comes last in each group. Search, the category list, Favourites, Bought before and barcode scan all work in the sheet; a scan jumps to the product's box.
- **Suggested quantities** (from the outlet's recent orders, as in 🛒 Suggested order) show in grey in the empty boxes. **🛒 Fill N suggested** puts them all in the order, to check and change.
- **Prices** are the same as on the grid: the outlet's price list, live promotions and free goods. Discounts per product are given in the cart (✏️) or on the grid.
- **The running order bar** at the bottom, in both views, shows:
  - lines, cartons and pieces, and the total after discounts;
  - discounts, 🎁 free pieces and 🔔 requests;
  - for outlets with a credit limit, the **credit left after this order** (red with the amount over, when the order goes past the limit).
- Logic: `js/order-sheet.js`.

## 45. Order review, autosave, outlet sign-off and proforma (Sales App → New Order)

- **Autosave.** Every change to an order is saved on the phone while the rep
  works: lines, quantities, the rep's discounts, notes and delivery date. If
  the app closes, the signal drops or the phone dies, nothing is lost.
  - Picking the outlet again asks: **continue the unfinished order**, or start
    a new one (which deletes the unfinished one).
  - New Order lists **📝 Unfinished orders** above the outlets, with
    **Continue** and **✕**.
  - One draft per outlet; the newest 5 are kept, each for 2 days. A placed
    order deletes its draft.
  - A continued order uses **today's** prices, price list and promotions. A
    product now out of stock becomes a 🔔 request; one no longer sold is
    dropped, and the rep is told.
  - Kept on the phone only (`stfm_oc_drafts_<uid>`), never sent to the server.
- **Review screen** (🛒 Review). Before **Place Order** the rep sees:
  - the outlet, lines, cartons and pieces, and the total;
  - the credit left after the order (red, with the approval warning, when it
    goes over);
  - the delivery date and notes, editable right there;
  - each line, with ✏️ and 🗑, the rep's discount, 🎁 free goods and 🔔
    requests.
- **✍️ Outlet sign-off** (optional). The outlet signs with a finger and the
  rep writes who signed, or the rep photographs the shop's stamp (or both).
  - It is saved on the order (`signoff: {signature, name, stamp, at, by}`)
    and shows on the order's details for the office and the driver.
  - If the order changes after signing, the box says so. Placing the order
    then asks whether to go ahead without the sign-off.
- **📄 Send proforma.** A PDF quotation of the order is shared to WhatsApp
  (or downloaded on a computer) before the order is placed.
  - It shows: number `PF-<outlet>-<yymmdd>-<hhmm>`, the company and outlet,
    lines, discount, total, free goods, requests and notes.
  - Its footer says it is not a tax invoice, and that a discount is subject to
    approval.
- Logic: `js/order-draft.js` (tests: `tests/order-draft.test.js`).

## 46. Must-sell items (Sales App → New Order; ERP → ⭐ Must-sell)

- **The list.** Admins open **Products → ⭐ Must-sell** in the Sales App. ERP admins may write it too.
  - Each item is a product, with outlet types (none ticked = all outlets), a minimum per order in pieces, optional From / To dates (for a launch or a promotion) and a note for reps.
  - At most 40 items. Stored in `config/mustSell`, which every field user reads.
- **New Order.**
  - The products show **⭐ Must-sell** (with the minimum), and the 📋 sheet lists them first.
  - The running order bar shows **⭐ Must-sell 3/5**.
  - The review lists the missing ones, each with **+ Add** and a **Why not?** reason: outlet still has stock, no shelf space, owner refused, price too high, other. **+ Add** puts in the minimum; an out-of-stock product is requested instead.
  - An item that is only requested (out of stock) counts as not sold, but needs no reason.
  - Placing an order with missing items and no reason asks once.
  - The order keeps `mustSell: {due, met, requested, skipped}`, and the ERP copy carries it (`functions/erp-sync.js`).
- **ERP → ⭐ Must-sell** (Head of Sales, Director, ERP admins). For the last 7, 30 or 90 days:
  - coverage, meaning must-sell lines sold out of lines due;
  - coverage by product (with the main reason it was skipped), by rep and by route, worst first;
  - why reps skipped.
  - Cancelled orders don't count. Excel / CSV export.
- Logic: `js/must-sell.js` (tests: `tests/must-sell.test.js`); the admin screen is `js/must-sell-ui.js`.

## 47. Access conflicts (ERP → Who has access → ⚠️ Access conflicts)

- **What it flags:** one person who can both do something and approve or check it.

| Level | Can | And can |
|---|---|---|
| High | Enter supplier bills | Approve paying suppliers |
| High | Enter supplier bills | Approve supplier bills |
| High | Post journal entries | Approve journal entries |
| High | Collect money from outlets | Approve bad-debt write-offs |
| High | Add and change staff | Run payroll |
| Medium | Enter expenses | Approve expenses |
| Medium | Give discounts or set prices | Approve order discounts |
| Medium | Count or adjust stock | Approve stock adjustments |
| Medium | Record cash received | Reconcile the bank |

- **How it is worked out:** live, each time the page opens, from:
  - each person's role (the ERP pages it opens, and their Sales App role);
  - what the **Approval Rules** let them approve. With no rules set, finance staff approve finance entries.
  - Owners are not listed, because they can do everything by design. Switched-off accounts are not listed either.
- **Each conflict shows** who, the two duties, the risk and how to fix it (change the Approval Rules, or the role's pages). There is an Excel export.
- **Allowing one.** In a small team one person may have to do both. The Director, or the owner, presses **Allow…**:
  - gives a reason (at least 5 characters) and a date, at most a year ahead;
  - it moves to **Reviewed and allowed**, which shows who allowed it, why and until when;
  - after that date it shows as open again ("Allowance ended");
  - **Withdraw** takes the allowance back;
  - nobody can allow their own conflict;
  - stored in `stsb_access_conflicts/{uid}__{rule}`.
- **Director dashboard:** a ⚠️ Access conflicts card lists the open ones (high first) and links to Who has access.
- Logic: `functions/access-conflicts.js` (tests: `tests/access-conflicts.test.js`).

## 48. Cash-flow forecast (ERP → Cash forecast)

- **What it shows:** cash + bank week by week for the next 13 weeks (week 1 is today to Sunday), the lowest point, and the weeks under the minimum balance. A red warning names the first week cash runs short.
- **Money in:**
  - open invoices, on their due date plus how many days late that customer usually pays (from invoices paid in the last 6 months; customers with no history get the average); overdue ones count this week;
  - invoices over 90 days late are left out as doubtful (shown in the notes);
  - new sales at the average of the last 3 complete months, collected after the usual number of days from invoice to payment.
- **Money out:**
  - approved supplier bills not fully paid, on their due date (overdue: this week); bills waiting for approval are not counted;
  - new purchases at the last 3 months' rate, paid after the usual supplier terms;
  - payroll (salaries + employer EPF/SOCSO/EIS from the books) on pay day;
  - expenses at the last 3 months' rate, spread over the days.
- **Planned items:** Finance, the Head of Accounts or an ERP admin adds one-off or weekly/monthly items (loan, tax, a big stock buy, money from the owner), sets the minimum balance and pay day (default 7), and can switch off new sales or purchases. Changes show at once; **Save plan** keeps them in `stsb_cash_plan/main`. The Director and Accounts Assistants only read it.
- **How accurate:** the first forecast opened each week is kept (`stsb_cash_snaps/{Monday}`, never changed). The **How accurate** tab compares each kept week with the money that really went in and out of cash and bank in the books.
- **Director dashboard:** a 💧 card with the lowest point and a bar per week.
- **Excel:** the 13 weeks with every line.
- Logic: `functions/cash-forecast.js` (tests: `tests/cash-forecast.test.js`).

## 49. Supplier payment run (ERP → Payment run)

- **What it is:** pay suppliers in one weekly batch instead of bill by bill.
- **New run:**
  - choose the pay date, "pay bills due up to" (default a week after the pay date) and how it is paid;
  - the page ticks the bills to pay: overdue first (oldest due date first), then the ones due by that date, as long as they fit in the **room to pay**;
  - **room to pay:** the lowest weekly cash balance from the pay date on in the cash forecast (§48), without the old unpaid bills, minus the minimum. Paying now lowers every later week by the same amount;
  - tick bills on or off, change an amount to pay part of a bill, or **⏸ Hold** a supplier for this run. **✨ Suggest again** starts over;
  - bills already in a run that waits for approval can't be picked again; bills waiting for approval themselves are not listed;
  - **📤 Submit run** (Finance, the Head of Accounts, an Accounts Assistant or an ERP admin). The pay date must be in an open month.
- **Approval:** one decision for the whole run under the Approval Rules for supplier payments, on the run's total. It shows in the Approvals Inbox, and the approvers get the usual push. Turned down: the run is void. Finance can cancel a run while it waits. No approval needed under the rules: it is recorded at once.
- **Recorded by the server** (`payRunPost`): one supplier payment per bill, dated the pay date, with the run number as reference, so the books, supplier statements and bills update together. A bill is never paid more than it still owes then: one paid or voided meanwhile is skipped (shown on the run).
- **Runs tab:** every run with its status, who asked and who decided. Each run has:
  - **🏦 Bank file:** CSV, one row per supplier (name, bank, account, amount, date, reference, email, bills) for the bank's bulk payment upload. Suppliers without bank details are named; add them on the supplier;
  - **🧾 Advices:** a printable payment advice per supplier listing the bills paid.
- **Approval History** lists decided runs; the payments the run records are not listed again.
- Stored in `stsb_pay_runs`; logic: `functions/payment-run.js` (tests: `tests/payment-run.test.js`).

## 50. Late payer alert (Receivables, Sales App)

- **What it is:** catches an outlet that starts paying later than it usually does, before the debt grows.
- **How it is worked out** (from the ERP invoices):
  - **usually:** how many days after the due date the outlet paid, on average (by amount), for invoices paid 45 days to 6 months ago. A new outlet with fewer than 2 of those gets the company's average;
  - **lately:** the average days late of its last 3 invoices that fell due in the last 90 days. Paid ones count the days they took; unpaid overdue ones count the days so far;
  - **⚠️ paying later than usual:** lately is at least the set number of days (default 14) more than usually, with 2 such invoices or 1 still unpaid. **👀 a bit later:** from half that.
- **Every morning at 07:41** the server (`latePayersDaily`) checks every outlet that owes or paid lately and keeps one record per outlet (`stsb_pay_habits`):
  - the rep gets a push the first day an outlet of theirs starts paying later than usual (once, not every day);
  - the Head of Sales gets one summary: how many outlets, how much is overdue between them, the worst ones and their reps.
- **Sales App:** the outlet card shows **⚠️ Paying late** (or 👀); the account box on the order screen says "usually pays 5 days late, lately 27".
- **Hold credit orders** (off by default): a new credit order for such an outlet waits for approval like an over-limit order (title "Late Payer: Approval Needed"), checked by the server too. Admin orders are not held.
- **ERP → Receivables:** a **Pay habit** column (days late lately vs usually) and **Only paying later than usual**. Not shown with "Add up customer groups".
- **Settings** (card at the bottom of Receivables, saved in `stsb_config/latePayers`): on/off, days later than usual (3–90), tell the rep, send the Head of Sales a summary, hold credit orders. Only an ERP admin can change them; Finance, the Director and the Head of Sales can see them. Saving checks the outlets again at once (no pushes). Turning it off removes the records and lifts the holds for new orders.
- Logic: `functions/late-payers.js` (tests: `tests/late-payers.test.js`).

## 51. Promise to pay (Sales App, Receivables)

- **What it is:** when a late outlet says "RM 2,000 by Friday", the rep records it and the system follows up.
- **Recording:**
  - **Sales App:** on the order screen, an outlet that owes has **🤝 Promise**: amount, pay-by date (today up to 60 days ahead) and a note. Admins record it for the outlet's rep;
  - **ERP → Receivables:** open a customer and use **🤝 Record a promise to pay** (Finance or an ERP admin, for example after a phone call). The rep of the outlet's latest invoice gets it.
  - Whoever made it, an admin or Finance can **cancel** it while it is open (entered by mistake).
- **Kept:** as soon as the outlet's payments since the day it was made reach the amount, it is marked ✅ kept (server, `promiseKeep`). Payments are the ERP collections, which include Sales App payments; one waiting for ERP acceptance counts, rejected and void ones don't.
- **Every morning at 07:51** (`promisesDaily`):
  - a promise still short more than the grace days (default 2) after its date is marked 💔 **broken**, and the Head of Sales gets one push listing them;
  - each rep gets one push for their promises due that day;
  - the Sales App puts outlets with a promise due today (or late) at the top of today's list, with a 🤝 badge.
- **Hold credit orders** (off by default): an outlet with this many (default 2) broken promises in 90 days gets new credit orders held for approval ("💳 Broken Promises: Approval Needed"), checked by the app and the server. Admin orders are not held.
- **ERP → Receivables:**
  - a **Promise** column (🤝 open, ✅ kept, 💔 broken) and a **Broken promises** filter;
  - **Payment promises** card: the open promises by date, and per rep for the last 90 days: made, kept, broken, open, kept rate and how much of the promised money came in.
- **Settings** (same card, `stsb_config/promises`): on/off, days of grace (0–14), remind the rep, tell the Head of Sales, hold credit orders after N broken. Only an ERP admin can change them.
- Stored in `stsb_promises` and `stsb_promise_holds`; logic: `functions/promises.js` (copy: `js/promises.js`; tests: `tests/promises.test.js`).

## 52. Credit review (ERP → Credit review)

- **What it is:** keeps each credit outlet's limit and terms in line with how it actually buys and pays.
- **Suggestions** (worked out when the page opens, from the invoices, the late payer analysis §50 and broken promises §51):
  - **⛔ Move to cash:** the oldest unpaid bill is 90+ days past due (setting);
  - **⬇️ Lower:** paying later than usual, 2+ broken payment promises in 90 days, or a bill 60+ days past due. The limit goes down 25% (setting); with broken promises the term is also one step shorter (60 → 45 → 30 → 14 → 7 → bill to bill);
  - **⬆️ Raise:** pays on time (usually up to 3 days late, lately no worse), no bill more than 7 days past due, no broken promise, and the balance reached 90% of the limit at 2 or more of the last 6 month-ends. The limit goes up 25% (setting), rounded up (to 100 under RM 5,000, to 500 from RM 5,000);
  - everything else: not listed.
- **Each suggestion** shows why in plain words. Finance (or an ERP admin) can **✓ Accept** it as it is, change the limit or term first, or **Skip** it for now.
- **Approval:** the Approval Rules have a new line, **Customer credit limit changes**, compared with how much the limit goes up (a cut is 0). With nothing set, no approval is needed (an Accounts Assistant's changes still wait). A change waiting for approval shows in the Approvals Inbox, alerts the approvers and appears in Approval History; turned down, it is void. It can be cancelled while it waits.
- **Applied by the server** (`creditChangeApply`): the outlet's limit, term and credit/cash are changed in the Sales App (both copies), stamped with who decided (audit trail), and the rep gets a push. If the outlet's limit was changed by someone else meanwhile, it is not applied ("review it again").
- **Changes tab:** every change with who asked, who decided and its status.
- **Every 1st of the month at 08:17** (`creditReviewMonthly`) Finance and the Head of Accounts get a push with how many suggestions wait.
- **Director dashboard:** a **💳 Customer credit** card: credit given vs owed now, and the suggestions waiting (counted on the 1st and whenever Finance opens the page).
- **Settings** (Settings tab, `stsb_config/creditReview`): raise by %, lower by %, move to cash after N days. Only an ERP admin can change them.
- Stored in `stsb_credit_changes` and `stsb_credit_review`; logic: `functions/credit-review.js` (tests: `tests/credit-review.test.js`).

## 53. Outlets going quiet (Sales App, ERP → Quiet outlets)

- **What it is:** catches a regular outlet that stops ordering, before it is lost.
- **How it is worked out** every morning at 07:31 (`quietOutletsDaily`), from the Sales App orders (cancelled ones don't count):
  - only outlets with 3 or more order days in the last year;
  - **usual gap:** the middle (median) number of days between its orders over the last 6 months;
  - **😴 quiet:** no order for 2 × its usual gap (setting) and at least 14 days (setting). Usually weekly and nothing for 18 days is quiet; usually fortnightly needs 28;
  - **💤 lost:** no order for 60 days (setting);
  - **at risk:** what it usually ordered a month (the 90 days before its last order).
- **Sales App:**
  - the outlet card shows **😴 Quiet · 18 d** or **💤 Lost**;
  - on New Order, today's list puts quiet outlets up (after visited ones and promises due), the biggest first;
  - the account box on the order screen says "No order in 18 days (usually every 7 days). Usually about RM … a month" with **Ask why**: closed, competitor, our prices, we were out of stock, delivery/service, owner away, slow sales, other (with a note). Reps see their own outlets; admins all.
- **Mondays:** each rep gets one push listing their quiet and lost outlets; the Head of Sales gets a summary: how many, sales at risk, the reps with most, and how many were won back last week.
- **Won back:** a quiet or lost outlet that orders again is removed from the list and noted (`stsb_quiet_wins`), with how long it was quiet and the reason given.
- **ERP → Quiet outlets** (Head of Sales, Director, ERP admin): the list with rep, route, days without an order, usual gap, last order, sales at risk and why (filters by status, rep and reason; Excel), totals by reason and by rep (asked why, won back), outlets won back in the last 90 days, and the settings (ERP admin only).
- **Director dashboard:** a **😴 Outlets stopped ordering** card: sales at risk, lost, not asked why, won back this month and the biggest ones.
- Stored in `stsb_quiet_outlets`, `stsb_quiet_reasons` and `stsb_quiet_wins`; settings `stsb_config/quietOutlets`; logic: `functions/quiet-outlets.js` (copy: `js/quiet-outlets.js`; tests: `tests/quiet-outlets.test.js`).


## 54. Chain of command (ERP → Approval Rules, Approvals inbox, Sales App)

- **What it is:** every request climbs one step at a time. Nobody skips a step, and nobody decides their own request (the owner excepted).
  - **Finance:** Accounts Assistant (enters) → Finance → Head of Accounts → Director → Owner. Kinds: supplier bills, supplier payments, expenses, journals, credit limits, write-offs.
  - **Sales:** Sales Rep → Regional Manager → Head of Sales → Director → Owner. Kind: discounts.
  - **Warehouse:** Storeman → Warehouse Manager → Director → Owner. Kind: stock requests.
- **How a request moves:**
  - it starts with the first role above the person who asked;
  - each step approves finally when the amount is within its limit; otherwise **Approve** passes it to the next role, and the step is kept (who, when, any note);
  - a rejection at any step is final;
  - the owner and ERP super admins can decide at any step, with no limit.
- **Limits:** ERP → Approval Rules shows each chain with a limit per role:
  - blank means no limit (that role always finalises);
  - 0 means the role checks and passes everything up;
  - limits cannot go down as you climb the chain.
  - Defaults keep the old behaviour, except write-offs: Finance, the Head of Accounts and the Director check and pass up, so the owner decides.
- **Alerts** (`approvalAlerts`, `discountChainAlert`):
  - each step tells only the people holding the next role (a Regional Manager only for their own zone);
  - when nobody holds a role, the item moves up automatically ("passed up: nobody holds the role");
  - with **Escalate after N reminders** set, an item nobody decides moves up by itself.
- **ERP:** the Approvals inbox, write-offs, stock approvals and discounts show the trail ("Passed up by …") and the button reads **Approve → Head of Accounts** when it passes up. Approval history adds a **via** column.
- **Sales App:**
  - a rep's discount waits for the Regional Manager first;
  - a Regional Manager above their limit passes it up from the order;
  - the Regional Manager, Head of Sales and Director get a **🏷️ Discounts to approve** tile: approve (final or passed up) or reject. The order goes to the ERP only once it is final.
- **Who does what:**
  - Accounts Assistant: enters bills, expenses, receipts, journals and write-offs. Every entry waits for Finance. No bank import or matching, payment runs, budgets, month close or approving;
  - Finance: posts and matches bank statements, makes payment runs and approves within its limit. Budgets and the cash plan are read-only;
  - Head of Accounts: closes the month, sets budgets and the cash plan, approves within its limit.
- Settings: `stsb_config/approvals` (`{kind: {limits: {role: amount}}}`, `alerts.escalateAfter`); logic: `functions/approval-matrix.js` (copy: `js/approval-matrix.js`; Sales App: `js/discount-chain.js`); tests: `tests/approval-matrix.test.js`, `tests/chain-of-command.test.js`, emulator `rules.test.js`.

## 55. HR chain of command (Sales App → My HR → Team, ERP → Approvals, Leave, Claims, Staff Advances)

- **What it is:** leave, expense claims, overtime and staff advances climb the chain one step at a time, like §54:
  - **Staff → their line manager → HR Manager → Director → Owner.**
- **The line manager** (first step) depends on who asks:
  - a rep, delivery man, driver, DIC or cashier: their zone's Regional Manager;
  - a storeman: the Warehouse Manager;
  - Finance or an Accounts Assistant: the Head of Accounts;
  - a Regional Manager: the Head of Sales;
  - anyone else: the HR Manager. The HR Manager's own requests go to the Director, and the Director's go to the Owner.
- **Limits** (ERP → Approval Rules):
  - one limit for all line managers, then the HR Manager and the Director;
  - leave in days, overtime in hours, claims and advances in RM;
  - defaults keep today's behaviour: the line manager finalises leave, claims and overtime. For advances the line manager checks and passes up, and the HR Manager finalises.
- **Who decides where:**
  - Regional Managers: Sales App → My HR → Team (their zone, including advances at their step); **Approve → HR Manager** when it is above their limit;
  - the Head of Sales, Warehouse Manager, Head of Accounts, HR Manager and Director: ERP → Approvals (only what waits at their step), or the Leave / Claims / Staff Advances pages;
  - an advance approved without a repayment plan (by the Director, or by a line manager within their limit) shows **Set plan** in Staff Advances: HR sets the plan, then pays out.
- **Alerts:** each step tells only the people at that step (a Regional Manager only for their zone). When nobody holds a role, the request moves up on its own. A request sent from an older app gets its first step from the server.
- **Requests from before the chain** (no step) keep the old rules: the zone's admin or Regional Manager, or HR, decides them once.
- Logic: `functions/approval-matrix.js` (chain `hr`, `LINE_MANAGER`); rules `_hr*` in `firestore.rules`; alerts `approvalAlertLeave`, `approvalAlertClaim`, `approvalAlertOvertime`, `approvalAlertAdvance`; tests: `tests/hr-chain.test.js`, emulator `rules.test.js`.

## 56. Acting approvers (ERP → Approvals → Acting approver, Sales App → My HR → Team)

- **What it is:** while an approver is away, a stand-in decides at their step of the chain of command (§54, §55), between two dates, with the absent person's limit.
- **Who sets it:**
  - the person who is away, for their own role: ERP → Approvals → **+ Name a stand-in**; a Regional Manager can also use Sales App → My HR → Team → **Acting approver while I'm away**;
  - the HR Manager or an ERP admin, for anyone.
  - At most 62 days at a time, and the dates must not be over.
- **What the stand-in can do:**
  - decide what waits at that step: finance entries, write-offs, stock, discounts (Sales App → Discounts to approve) and HR requests;
  - a Regional Manager's stand-in covers only that zone;
  - they never decide their own requests;
  - the history and the steps show **"Ali for Siti"**.
- **Alerts** go to the stand-in too, so nothing moves up on its own while someone covers the step.
- **Leave:** when an approver's leave is approved, they get a push asking them to name a stand-in, unless one already covers those dates.
- **Choosing a stand-in:**
  - the list comes from the staff chat directory (staff who opened Staff Chat);
  - pick someone whose ERP pages show the work, e.g. Finance for the Head of Accounts;
  - one person can stand in for one absent person per role at a time.
- **How it is enforced:** stored in `stsb_acting/{standInUid}_{role}` (Malaysia-time window `startMs`–`endMs`), and `firestore.rules` (`_acting`, `_actingIn`) check it on every decision.
- Logic: `functions/acting.js` (copy: `js/acting.js`; ERP: `/vendor/acting.js`); tests: `tests/acting.test.js`, emulator `rules.test.js`.

## 57. Approval delays (ERP → Approval Delays, Director Dashboard, Monday summary)

Where approvals get stuck. Module: `functions/approval-delays.js` (served as `/vendor/approval-delays.js`).

- **Who sees it:** the Director, Finance, the Head of Accounts and ERP admins (same as Approval History).
- **How a step is timed:** from when the request reached that role (asked, or passed up from the step below) to when that role passed it up or decided. Each step is kept on the record (`approval.steps`, `steps`, `discountSteps`), and the step it was decided at is the record's `atRole` (`discountAtRole` for orders). Records decided before the chain of command show as one step.
- **The page:**
  - Average wait, the slowest step, what waits now, and how many passed up on their own (nobody in the role / waited too long) or were decided by a stand-in.
  - Waiting now, by step: how many, how many over a day, the oldest and how long it has waited at that step.
  - By chain (Finance, Sales, Warehouse, HR): this month against last month.
  - By step and by person, slowest first. Export to Excel (two sheets).
  - Period: this month, last month or the last 90 days.
- **Director Dashboard:** the ⏱️ Approvals card (average wait this month, the longest waiting, the slowest step).
- **Monday summary:** the approvals part now reads "12 waiting for approval, oldest 3 days at Head of Accounts · approvals took 7 h on average". It uses the server's alert records (`stsb_approval_alerts`): `firstAt` (new; kept across steps) to `decidedAt` for those decided in the last 7 days. Requests that started waiting before this release use their last step's `sentAt` instead.
- Nothing new to set up: no new collection, rules or scheduled function.

## 58. Purchase orders and the three-way match (ERP → HQ Orders, Supplier Bills)

Module: `functions/three-way-match.js` (served as `/vendor/three-way-match.js`). Server: `billMatchCheck` and `approvalAlertPurchaseOrder`.

- **Who raises orders:** the Warehouse Manager and ERP admins. They come from Reorder Suggestions (now also in the Warehouse menu) or by hand. Manual lines now take an agreed unit price, and the supplier name is suggested from the supplier list.
- **Approval:** a purchase order follows the Approval Rules (kind *Purchase orders*, finance chain, on the order total).
  - The default is that Finance approves any amount. Set limits in ERP → Approval Rules to pass larger orders up to the Head of Accounts and the Director.
  - Placing an order within the person's limit sends it at once; owners and super admins always place at once.
  - Otherwise it waits (`pending_approval`) in ERP → Approvals and is placed (`ordered`) once approved. Turned down, it is cancelled for good.
  - A Warehouse Manager always needs approval. Once approved, the total cannot go up.
- **Sending:** 🖨 prints the order (or saves it as PDF). 💬 opens WhatsApp to the supplier's phone with the order as text.
- **Receiving:** as before (📥 Receive Goods). 🔒 Close a part-delivered order the supplier will not complete.
- **Billing:** 🧾 Bill on the order. Finance, the Head of Accounts and Accounts Assistants can now do this; enter the invoice total and the tax + delivery in it. The form shows at once whether the bill matches.
- **The check (server, on every new or changed bill for an order).** The bill is held (`matchHold`) when, past the tolerance:
  - a received unit cost is above the order's price; or
  - more was received than ordered; or
  - an item received was not on the order; or
  - the bill (less tax and delivery) is above the received quantity × the order's price.
  
  Defaults: 2% or RM 5, whichever is more. The Head of Accounts sets these in Supplier Bills → ⚖️ Matching, and can require an order for every bill.
- **A held bill:**
  - It is left out of 💳 Pay, payments spread over a supplier's bills (also once a waiting payment is approved), and the payment run.
  - The Head of Accounts and the Directors get a push.
  - In Supplier Bills → 🔎 Check, the Head of Accounts or a Director (never whoever entered the bill) approves the difference with a reason. If the total changes later, it is checked again.
- **Reports (HQ Orders):** still to come, late, waiting for approval, received but not billed, bills held. Also each supplier's record: on time, in full, and days to deliver. The Director Dashboard has a 🛒 Purchasing card.
- **Older orders and bills** are unchanged. Orders without prices are checked against the received cost.
- **Rules:**
  - drafts can be edited; placing follows the rules; a decided approval stays; a cancelled order stays cancelled;
  - only drafts and cancelled orders can be deleted;
  - Finance may only link bills to the received notes;
  - only the server writes the check, and the release is in the releaser's own name.

## 59. One-tap approvals (phone alerts, ERP → Approvals)

- **What it does:** the approval alert on a phone or browser now has two buttons: **✅ Approve** and **👀 Review**.
  - ✅ Approve decides straight from the notification, without opening the app. A second notification says what happened ("✅ Approved" or "⬆️ Passed up to Head of Accounts").
  - 👀 Review (or tapping the alert) opens ERP → Approvals with that request on a large card at the top: amount, who asked and why, the steps so far, the three-way match badge for bills, and big Approve / Turn down buttons.
  - Turning down always needs the ERP, so a reason is written.
- **Which requests:** supplier bills, supplier payments, pay runs, expenses, journals, credit limits and purchase orders, up to **RM 5,000** by default.
  - Write-offs, discounts, stock and HR requests never get the button.
- **Same chain of command:** the server checks everything again at the moment of the tap:
  - the person is still active, it is still waiting at their step, the Approval Rules let them decide it (acting approvers count), it is not their own request, and the amount has not gone up since the alert;
  - within their limit it is final, above it it passes up exactly as in the ERP.
- **The link in each alert** is for one person, one request and one step. It works once and expires after two days. The server keeps a record of each tap (`stsb_quick_tokens`, server only).
- **8 am summary (Mon–Sat):** each approver with something waiting gets "📥 N waiting for you" with the age of the oldest.
- **Settings:** ERP → Approvals → **📱 Phone approvals** (ERP admin): turn the button on or off, change the amount, turn the morning summary on or off. Saved in `stsb_config/quickApprove`.

## 60. Selling the system as packages (SaaS)

- **What a company can buy:** any one, any mix, or all of five products: Sales App, ERP (with HR & payroll), Website, POS (RsPOS) and WhatsApp automation.
  - The more products, the bigger the discount: 10 % for 2, up to 25 % for all 5.
  - Staff accounts beyond what the products include are charged per seat.
- **Sign-up page:** the company picks its products and the number of staff, then gives its registered name, short name, brand colour and logo, and pays (Billplz in Malaysia, Stripe elsewhere).
- **What it gets:** its own private copy (own Firebase projects), branded with its registered name, colour and logo:
  - the website project only if it bought the website;
  - the Android app only if it bought the Sales App.
- **Inside the apps** only what it bought is shown:
  - **without the ERP**, the ERP opens as the back office of the website, POS or WhatsApp (products, stock, orders, settings, inbox);
  - **without the Sales App**, the Sales App keeps only staff accounts, products and zones;
  - **without WhatsApp**, no WhatsApp message is sent.
- **Details for the operator:** `saas/README.md`, stage 10.

## 61. Security (ERP → 🔒 Security)

- **Security page (Director and owner):** ERP → 🔒 Security.
  - Sign-ins of the last 180 days: who, when, which app (Sales App, Android, ERP), the internet address and the device.
  - Failed sign-ins of the last 90 days, with a warning when one address or one account fails 10 times within an hour.
  - Whether the password rule was applied.
- **Security policy (owner only, saved in `config/security`):**
  - **Sign out when idle:** off, or after 5 minutes to 8 hours with no use. The time is shared by all open tabs. A warning shows a minute before. Web only: the Android app is not signed out.
  - **Two-step sign-in:** requires an authenticator code from the owner and admins, even when the plan does not require it.
  - **Minimum password length:** 8 to 64 characters. The apps check it, and the server sets it as the Firebase password policy (`securityPolicyApply`), so older apps cannot get round it.
  - **Office internet addresses for the ERP:** up to 50 addresses or ranges (for example `203.0.113.0/24`). Leave the list empty to allow everyone.
    - The ERP then opens only from those addresses; the Sales App is not affected.
    - **➕ Add this address** adds the one you are on, and the page warns before you lock yourself out.
    - This is a screen-level check: it stops ERP use from elsewhere, but it is not a network firewall on the data.
- **Server:** `securityApi` records sign-ins (`signins`) and failed sign-ins (`signinFails`; email addresses partly hidden, at most 30 an hour from one address). `securityLogCleanup` removes old records every night.
- **Browser headers (Firebase Hosting):** HSTS, no MIME sniffing, a strict referrer policy and a permissions policy on every page. The app and the ERP can't be put inside another site's frame; `/customer` still can, because the shop frames it.
- **App Check (off until a key is set):**
  1. In Google Cloud → reCAPTCHA, create a **website key** for the app's domains.
  2. In GitHub → Settings → Secrets and variables → Actions → **Variables**, add `APPCHECK_SITE_KEY` with the key. The next deploy turns App Check on in the Sales App (web) and the ERP.
  3. In Firebase → App Check, register the web app with that key and **watch** the requests for a week ("monitor").
  4. Only then **enforce** for Firestore and Storage. The Android app does not send App Check yet (Play Integrity is not set up), so enforcing would block it: keep it on "monitor" while the Android app is in use.
- **SaaS companies:** each company's App Check key goes in `tenants.json` as `security.appCheckSiteKey`. The company chooses where its data is kept at sign-up (Singapore, Mumbai, Tokyo, Sydney, Belgium, Frankfurt, London, Dammam or Iowa). The cloud functions still run in `us-central1`.

## 62. Suppliers who bill in another currency (ERP → Supplier Bills)

- **The supplier:** in Suppliers → ✏️, set **Bills in currency**, for example USD. Leave it as the company's own currency for local suppliers.
- **Exchange rates:** Supplier Bills → **💱 Exchange rates**.
  - A rate is how much of the company's own currency buys 1 unit of the other currency (for example 4.45 ringgit for 1 US dollar). Each currency has one rate per day.
  - Bills and payments use the latest rate on or before their date. A rate typed in a bill or payment is kept for next time.
- **A bill:** for such a supplier, enter the amount in their currency and the rate.
  - The bill's value in the company's own currency (amount × rate) is what the books, approvals, aging and the three-way match use.
  - The currency and rate never change afterwards.
- **Paying it:** use 💳 Pay on the bill. Enter the amount in the supplier's currency and the rate on the payment day.
  - The payment clears the bill at the bill's rate, and the bank pays at the day's rate.
  - The difference is an **exchange gain or loss**, posted to account **6980 Foreign exchange gains & losses**. The screen shows it before saving.
- **Not mixed:**
  - Foreign bills are paid one at a time. A payment to a supplier as a whole, and a payment run, cover only bills in the company's own currency.
  - The approval limit applies to the bill value cleared.
- **Month-end:** 💱 Exchange rates lists the foreign bills still owed, what they are worth at today's rates, and the unrealised gain or loss. Nothing is posted automatically; to show it in the month's figures, make a journal entry.

## 63. Group of companies (ERP → 🌐 Group)

- **What it is:** a parent company sees its subsidiaries as one group. Each company keeps its own copy of the system, its own currency and its own staff. Nobody from the parent signs in to a subsidiary.
- **Linking a company (once):**
  1. In the **subsidiary's** ERP, its owner opens 🌐 Group → **🔑 Make a link code** and sends the code to the parent's owner. The code is shown only once.
  2. In the **parent's** ERP, its owner pastes the code under **Companies in this group**, gives the company a name, and presses ➕ Add company. The subsidiary is asked for its figures straight away, to check the code.
  - Making a new code stops the old one. **Stop sharing** in the subsidiary ends the link. **Remove** in the parent takes the company out.
- **What a subsidiary shares:** the month totals of its books, its sales, cash and bank, what customers owe and what is overdue, what it owes suppliers, how many approvals are waiting, and what group companies owe or bought. No customer lists, invoices or staff are shared.
- **The group report (Director and owner of the parent):** choose the months and press 📊 Show the group.
  - **Each company:** sales, cash, money owed and overdue, side by side.
  - **Profit & loss and balance sheet:** one column per company, eliminations, and the group total.
  - **Currencies:** everything is in the parent's currency, using the rates in 💱 Exchange rates (Supplier Bills). Profit & loss uses the average of the rates in the period; the balance sheet uses the rate on the last day.
  - A company with no rate, or that doesn't answer, is left out and named at the top.
  - **⬇️ CSV** exports the report for Excel.
- **Sales between group companies:** in each company, the owner marks which customers (outlets) and suppliers are group companies (🌐 Group, at the bottom). The report then takes out:
  - sales to group companies, against cost of sales;
  - what group companies owe each other (receivables against payables).
  - If the two sides don't match, the difference is shown as **Intercompany difference (to check)**, usually because one company hasn't recorded an invoice yet.
- **Limits:**
  - at most 30 companies and 36 months at a time;
  - entries without a valid date are left out and named;
  - unrealised profit on stock still held by a group company is not taken out.

## 64. Customers billed in another currency (ERP → Invoices)

- **Setting a customer:** Supplier Bills → 💱 Exchange rates → **Customers billed in another currency**. Choose the customer and the currency, for example USD. This is for the owner only. Invoices already made stay as they are.
- **Invoices:** they are priced in the company's own currency as usual (price lists, discounts, the order).
  - For such a customer, the invoice also keeps the customer's currency, the rate on the invoice date and the amount in that currency (total ÷ rate).
  - Without a saved rate for that day or earlier, the invoice isn't made: save a rate first.
  - The currency and rate never change afterwards.
- **Printing:** the A4 invoice and the receipt show every amount in the customer's currency, with a line giving what it is worth in ours ("Equivalent to MYR 4,450.00 at 1 USD = 4.45 MYR").
- **Receiving payment:** 💳 Payment on the invoice asks for the amount in the customer's currency and the rate on the day.
  - The payment clears the invoice at the invoice's rate.
  - The money received is worked out at the day's rate, and the difference is an **exchange gain or loss** on account **6980**. The screen shows it before saving.
- **Not mixed:** a payment recorded for the customer as a whole (without an invoice) is applied only to invoices in its own currency.
- **Month-end:** 💱 Exchange rates lists customer invoices still owed in another currency, next to the supplier bills, with the unrealised gain or loss. Nothing is posted automatically.
- **Not yet in the customer's currency:** the Sales App's outlet account, and the WhatsApp payment reminders. They still show our own currency.

## 65. Languages in the ERP (top bar → language)

- **What is translated:** the menu, page titles, buttons, column headings and the short messages, in **Bahasa Malaysia** and **Bangla**. The lists are `js/i18n/erp/ms.js` and `bn.js`.
  - The other languages (Hindi, Urdu, Nepali, Thai, and Arabic since December) have the core list (about 700 entries). What is not in it shows in English until they are updated.
  - Anything not in a list shows in English.
  - About 570 older long sentences (help text, longer warnings) are still in English. They are listed in `tests/i18n-erp-untranslated.json`, and that list can only get shorter.
- **Each person's choice:** the language picked in the top bar is kept on the person's account (`stsb_user_prefs/{uid}`), so it follows them to any browser.
  - **Order of choice:** the person's own choice first, then the one picked in this browser, then the company default.
- **Company default:** Settings → Company profile → **Company default language**. New staff start in it.
  - **At sign-up (SaaS):** it is set from the country: Bangladesh → Bangla, Nepal → Nepali, Thailand → Thai, Pakistan → Urdu, others → English. `saas/plan.js` writes it to `config/subscription.language`. `node saas/provision.js new … --language ms` chooses another.
  - The company default in Settings takes priority over the sign-up one.
- **Printing in the customer's language:** Settings → Company profile → **🌐 Customer languages**. Choose the customer and the language.
  - Their A4 invoices and thermal receipts then print in that language: the labels, totals and "Thank you!". Names, items and amounts stay as they are.
  - The amount in words stays in English, so it is left off the A4 invoice in other languages.
  - Other customers print in English, as before.
  - Not yet in the customer's language: purchase orders, payslips and statements.
- **Checks:** `npm run test:i18n-coverage` reads every text on the ERP pages. It fails when a new text has no Malay or Bangla translation. Add the translation to both lists (`js/i18n/erp/ms.js`, `bn.js`) in the same change.
- Translations are machine-quality until a native speaker checks them. That is why a language shows to everyone only once it is ticked "checked" in Settings. Until then, admins see it marked with a *.

## 66. Departments and the Purchase Manager

- **Departments:** each role belongs to one department, and each department works in its own ERP pages. The role picker groups the roles by department.

  | Department | Roles |
  |---|---|
  | Management | Owner, Admin, Director |
  | Sales | Head of Sales, Regional Manager, Sales Rep |
  | Distribution | Distribution In-charge, Delivery Man, Driver |
  | Warehouse | Warehouse Manager, Storeman |
  | Purchasing | Purchase Manager |
  | Finance | Head of Accounts, Finance, Accounts Assistant, Cashier |
  | HR | HR Manager |
  | Customer support | Support Agent |

  The list is `js/roles.js` `DEPARTMENTS`.
- **Purchase Manager** (Purchasing; only the owner gives the role). The ERP opens on HQ Orders.
  - **Pages:** Suppliers, HQ Orders (purchase orders), Reorder Suggestions, Supplier Prices, and Inventory, Stock Movements and Stock Value (view only).
  - **Suppliers:** adds suppliers and keeps them up to date, but cannot delete them.
  - **Purchase orders:** raises them, and places their own orders without approval up to their own limit. Above the limit, an order waits for Finance and goes up the finance chain as usual. They never decide anyone else's order.
  - **The limit:** set in Approval Rules → Purchase orders → "Outside the chain". The default is 0, so every order waits.
  - **Not theirs:** receiving goods (Warehouse), supplier bills and payments (Finance), stock counts and picking.
- **Alongside the Warehouse Manager:** the Warehouse Manager keeps raising purchase orders and seeing supplier prices, as before. Companies without a Purchase Manager work as they did.

## 67. My jobs (ERP → ✅ My jobs)

Every department opens the ERP on its own job list: what waits for it today, with counts. Tap a line to open the page where the work is done.

- **Warehouse:** orders to pick (due today or earlier), packed orders waiting dispatch, goods to receive, stock counts in progress or waiting to post, items at or below their minimum.
- **Purchasing:** items to reorder, purchase orders to place or waiting for approval, late deliveries from suppliers.
- **Finance:** collections to accept, supplier bills due this week, bills held by the three-way match, days to close, cash handovers to count.
- **Sales:** new orders to accept, discounts to review.
- **Distribution:** orders without a delivery date, deliveries due with no delivery man, deliveries still out from earlier days.
- **HR:** leave, claims and staff advances to decide; this month's payroll from the 25th until it is approved.
- **Approvals:** anything waiting at a role in the Approval Rules shows in that role's department (the Director's own approvals under Management).

**Late jobs are in red,** with how many are late and how many days the oldest has waited.

**Who sees what:** each department sees its own list. The owner, ERP admins and the Director see a tile per department with its counts and late items, and tap a tile to open that list.

**Updates:** the server works the lists out every 30 minutes. ↻ Refresh works them out now (at most once a minute).

**Morning push:** at 08:00 each department head (Warehouse Manager, Purchase Manager, Head of Accounts and Finance, Head of Sales, Distribution In-charge, HR Manager, Director) gets one notification with their counts. Departments with nothing waiting get none. An ERP admin turns it off on the My jobs page.

## 68. Scorecards (ERP → ✅ My jobs → 📏 Scorecard)

Under its jobs, each department sees how it is doing this month, worked out from what is already in the system. Each measure shows this month's value, the target and last month's value.

| Department | Measures (default target) |
|---|---|
| Sales | Sales this month, average invoice, customers who bought, new outlets (no default: set your own) |
| Distribution | Deliveries on time (90%), returns |
| Warehouse | Orders packed in time (95%), items out of stock (0) |
| Purchasing | Supplier deliveries on time (90%), supplier deliveries late now (0) |
| Finance | Days to collect, DSO (45), days to close each day (1), supplier bills overdue (0) |
| HR | Requests decided within 2 days (90%), payroll approved by the 28th |

- **Colours:** 🟢 on target, 🟡 within 10% (or one off a zero target), 🔴 further off, ⚪ no target.
- **On pace:** sales, customers, new outlets and returns grow through the month. Until the month ends they are graded against the share of the target for the days gone ("on pace").
- **Targets:** 🎯 Targets, for the owner, ERP admins and the Director. Leave a box empty for no target. New targets apply from the next refresh (every 3 hours, or ↻ Scorecard).
- **Who sees what:** the same people as the job lists. The owner, ERP admins and the Director see every department side by side and tap one to open it.
- **Monday push:** at 08:30 each department head gets their scorecard and the measure to watch. An ERP admin turns it off in 🎯 Targets.

## 69. Stop supply and firmer payment reminders (ERP → Credit review → ⛔ Stop supply)

**Stop supply** puts a whole outlet on hold, not just one order.

- **Who:** Finance, the Head of Accounts, the Director and ERP admins stop an outlet with a reason the rep sees. Only they release it, again with a reason. Every stop and release is kept in the history, with who did it and why.
- **What it does:**
  - In the Sales App the outlet shows a red "Supply stopped" box, and a rep cannot place an order for it.
  - Any new order for the outlet waits for approval with the reason: an admin's own order, WhatsApp or the website.
  - The rep, the Head of Sales and Finance get a notification when it is stopped and when it is released.
- **Stop by itself (optional, off by default):** every morning at 07:40 the server stops outlets whose oldest bill is N days past the credit term (default 60). After a person releases an outlet, the server waits N days (default 7) before it would stop it again. The Head of Accounts or an ERP admin sets this.

**Firmer payment reminders** (ERP → Settings → Dues reminder → WhatsApp payment reminders → "Or on these days past due"):
- With days set (for example 3, 7, 14), each overdue bill gets one WhatsApp on each of those days.
- The messages get firmer: a friendly reminder, a second reminder, then a final reminder saying supply may be stopped.
- A new oldest bill starts again from the first. Leave the box empty to keep "every N days, at most N times".

## 70. Targets by product line, and the reps' ranking (Sales App → 🎯 target card; ERP → 🎯 Rep targets)

A rep's monthly target can now also be split by **product line** (the product categories). For example: Drinks RM 20,000, Frozen RM 8,000.

- **Setting them:**
  - In the Sales App, admins use ⚙️ Set on the target card. The form now lists every product category; leave a line empty for none.
  - In the ERP, the Head of Sales and ERP admins use 🎯 Rep targets → 🎯 Set targets (one rep, or the whole team).
- **The rep** sees "By product line" under their target ring: sales, target and % for each line, red when behind the pace for the day of the month.
- **Admins** see the team's lines on their card, and each rep's line % in the "Reps this month" list.
- **ERP → 🎯 Rep targets** (Head of Sales, the Director and ERP admins) shows:
  - every rep ranked by % of target (🥇🥈🥉), with sales, target and pace;
  - a chip for each product line;
  - the team's total, target and month-end projection.
  - The Director sees this page but cannot change targets.
- **Line sales** count each order line after its discount. Free goods and cancelled orders don't count.

## 71. Live delivery tracking for customers (WhatsApp → customer page)

Customers with a customer page link (`/customer?t=…`) can now follow their delivery.

- **When the driver sets off** (the order goes from Assigned to In Transit), the customer gets a WhatsApp message with a link: "📍 See where your driver is and about when they arrive".
  - This is its own message, "📍 On the way", in ERP → Settings → WhatsApp. It is on by default; switch it off there.
  - If the order goes straight to In Transit, the "Out for delivery" message carries the link instead.
- **The link** opens the customer page with a tracking card at the top:
  - the driver on a map (OpenStreetMap), the driver's name and the distance;
  - "About N minutes away": straight-line distance × 1.3 at 30 km/h, rounded up to 5 minutes. It is an estimate, and the page says so. There is no estimate if the shop has no saved location.
  - It refreshes every 30 seconds.
  - If the driver's phone has not sent a position in the last 15 minutes, the page says the location is not available right now.
  - Before the driver leaves it says the order is not out yet. After delivery it says delivered.
- **The delivered message** now names who received it ("Received by: …") and links to the delivery photo. The link opens the customer page with the photo already showing.
- **Privacy:** the server answers only for that shop's own order, and shows the driver's position only while that order is In Transit. It sends the position rounded to about a metre, and nothing else from the driver's record.
- **Driver position** comes from the Sales App's location tracking for delivery staff (`users/{uid}.lastLat/lastLng/lastLocationAt`). If tracking is off on the driver's phone, customers see "location not available".

## 72. Download all our data (ERP → Settings → ⚙️ System → 📥 Download all our data)

One button gives the company its own records as **one Excel file**, with a sheet for each of:

- customers (the Sales App's outlets);
- products;
- orders, plus an **Order lines** sheet with one row per product ordered;
- invoices;
- payments (collections);
- stock;
- staff (Sales App users and ERP-only staff);
- suppliers, purchase invoices and expenses.

**What is in each sheet**
- Every field is a column: the record's id, then the usual columns (name, date, total…), then the rest A–Z.
- Dates are written as ISO dates and times.
- Lists and nested details are written as text (JSON).
- **Left out:** passwords, PINs, log-in and device tokens, and API keys. Pictures (delivery photos, signatures, selfies) show as "[picture]".
- Text that starts with `=`, `+`, `-` or `@` gets a leading `'`, so Excel never runs it as a formula. Numbers and phone numbers are left as they are.

**Who can use it.** It reads with the person's own access. A sheet they cannot open is left out, and the page lists it under "Not included". Use a Director or ERP admin account for everything.

**Keep the file safe.** It holds customers' and staff's personal details.

The nightly database backup (§ Backups, in Sync Monitor) is still the copy used to restore the system. This file is the copy people can open and read.

## 73. Payments core: merchant account, QR collection, payment audit

**Where:** ERP → Collections (the bottom of the page): **💳 How customers pay you** and **📜 Payment audit**.

**How customers pay you (the merchant settings).** One record per company: `stsb_config/merchant`.
- It holds the provider (bank QR, n2Tap, Curlec, Billplz or other), the approval status (not started → submitted → approved, or rejected / suspended), the merchant id, the methods delivery staff can take, the settlement bank, the account's last 4 digits, and the company's own QR picture.
- Only the **Director** and the **Head of Accounts** can change it. Finance and the Sales App can read it.
- It never holds passwords, API keys or card numbers. The form refuses an id that looks like a full account number.
- Money goes straight to the company's own account. Nothing passes through us.

**QR at delivery.** When the status is *approved*, "QR" is a method and a QR picture is saved, delivery staff see a **📱 QR** option when they complete a delivery.
- The app shows the company's QR to the customer and asks for the bank reference.
- The payment is saved as normal but marked `awaitConfirm`. The delivery shows "to confirm".
- **It does not count as paid** — not in the Sales App balance, the customer page or ERP — until finance **accepts** it in Collections. Accept it only after it shows in the bank. Collections shows how many QR payments are waiting.
- If finance rejects it, it never counts. The mark is locked when the payment is saved, so nobody can remove it to skip the check.
- WhatsApp dues reminders treat a QR payment that is waiting as paid, so a customer who has just paid is not chased.

**Cards and phone wallets (n2Tap SoftPOS) and Curlec automatic debit** can be recorded in the settings but are **not live**. They wait for the providers' written confirmation of their terms, settlement and SDK (PRD §13). The app offers QR only.

**Payment audit** (`stsb_payment_audit`). The server writes one entry for each of these:
- a payment entered;
- a payment accepted, rejected or voided (with who did it and the reason);
- a payment deleted in the app, or an edit the app refused;
- every change to the merchant settings (ids shown as the last 4 characters only; the QR picture as "a picture").

Each entry's id is the event's id, so a retried event never writes twice. Nobody can change or delete an entry. Finance, the Director and ERP admins can read it. The page shows the latest 60.

**Subscriptions (SaaS platform).** A failed Stripe payment now tells the company's admins which try failed and when Stripe tries again. The owner console shows the same note. A repeated Billplz or Stripe message is handled once. See `saas/README.md`.

## 74. Delivery ratings and customer problems

**Where:** the customer's page (from the WhatsApp "delivered" message), each department's ✅ My jobs, and ERP → 🚚 Customer problems.

**The customer.** The "delivered" WhatsApp message now ends with "⭐ How was the delivery?" and a link to the customer's own page. There they:
- tap 1–5 stars;
- can say what went wrong: item missing, damaged or spoiled, wrong item, late, the driver, wrong price or bill, or something else;
- can add a few words and a photo (the page makes the photo smaller first).

A delivery can be rated once, for 14 days after it is delivered, and only by that outlet (its private link). Every delivered order on the page shows **⭐ Rate delivery**, or the stars already given. The page is in English and Malay.

**Cases.** A problem, or a rating of 2 or less, opens a case for the department that fixes it. The case is due within **48 hours**.

| Problem | Department |
|---|---|
| Item missing, damaged or spoiled, wrong item | Warehouse (Warehouse Manager) |
| Late, the driver, or only a low rating | Distribution (DIC) |
| Wrong price or bill | Finance |
| Something else | Sales (Head of Sales) |

- The department's heads get a push straight away.
- The case shows in their ✅ My jobs as "Customer problems to resolve", and as late once it is past its due time.
- In ERP → 🚚 Customer problems, someone in that department, the Director or an ERP admin presses **✅ Resolve** and says what was done. Nothing else on a case can be changed, and nobody can delete one.

**The page** shows the average rating, how many were rated 2 or less, the problems still open (late ones in red), what goes wrong most, and the ratings by driver. Each department sees its own cases first and can switch to all departments.

**Scorecards.**
- Distribution gets **Customer delivery rating** (target 4.5 ★).
- Distribution, Warehouse and Finance each get **Customer problems open now** (target 0).

The Director can change these targets like any other.

**Data.** `stsb_delivery_feedback/{orderId}`. Only the server writes it (`customerPortal`, POST).

## 75. Urgent delivery by rented transport

Normal orders go on the distribution delivery schedule (ERP → Delivery Planner). An **urgent** order goes by rented transport, and the customer pays for it. The charge is **quoted each time**.

**Who asks.**
- The customer, at website checkout (⚡ Urgent: the date and time needed, and the reason).
- The rep, on the Sales App order form (⚡ Urgent delivery: the reason, and when it is needed). A van sale is never urgent.

**The steps** (ERP → ⚡ Urgent deliveries, for the DIC; the Director sees it read-only):
1. **Waiting for a quote.** The DIC asks a transporter, then presses **💬 Quote**. They enter the charge for the customer, the transporter, the vehicle and, if known, the rental cost. If the rental costs more than the charge, the page warns first.
2. **Quote sent.**
   - The customer gets a WhatsApp: the charge, "added to your bill", and a link to their page. (ERP → Settings → WhatsApp → "⚡ Urgent delivery" turns this message on or off.)
   - On the page the order shows the charge, with **Yes, send it urgently** and **No, normal delivery**.
   - Changing the quote sends a new message. An answer given for an old amount is refused, so the customer sees the new one first.
3. **The customer answers.** The DIC gets a push either way.
   - **Yes:** the charge is now owed.
   - **No:** the order goes on the normal schedule, at no extra charge.
4. **🚚 Transport booked.** The DIC records the transporter, vehicle and rental cost. Record the rental in Expenses as usual. Then deliver the order as normal.

At any step before it is sent, **🚫 Not possible** (with a reason) puts the order back on the normal schedule, at no charge.

**The charge** counts only once the customer agreed. It is added to what the order owes:
- the Sales App outlet balance and collections;
- the customer page;
- the credit limit check;
- WhatsApp dues reminders;
- the tax report.

The ERP invoice shows it as its own line, "Urgent delivery charge (rented transport)", with no product and no stock.

**Who can change what.**
- The DIC (or an ERP admin) quotes, withdraws and records the transport. The DIC can never mark a quote as agreed: only the customer's answer, through the server, does that.
- Nobody can put a quote on an order from the Sales App.

**The page** also shows, for 7, 30 or 90 days: the urgent orders, what customers were charged, and the rental cost against it (the margin on trips sent). The Delivery Planner marks urgent orders with ⚡ and where they are.

**On the online shop.** Checkout explains the charge before the customer picks ⚡ Urgent. Each time the quote moves (quoted, agreed, declined, not possible, sent), `shopOrderStatus` copies its state, charge and transporter to the shop order as `urgent` (`shop-sync.js` `shopUrgentPatch`; never the rental cost). Track your order then shows the quote, and an agreed charge is added to the total there. The shop's admin orders list shows the state next to URGENT.

## 76. Route profit (ERP → 🛣️ Route profit)

What each delivery route earns against what it costs to deliver, month by month. The Director, Finance, the Head of Accounts and the DIC see it, and the Director Dashboard shows **Delivery cost** as a share of sales.

- **Drop:** one delivered order. The route is the outlet's route; orders without one are under "— No route —".
- **Earnings:** the gross profit on what was delivered (delivered value minus the cost of goods from the stock ledger's sale entries), plus urgent delivery charges agreed and sent.
- **Delivery cost**, in four parts:
  - ⛽ **Road:** what delivery men spent on the road (fuel, toll, parking, repairs…), as written on their cash handover. It is shared over the routes they delivered that day.
  - 🚚 **Vehicle:** expenses on the delivery-cost accounts (default 6300 Transport & fuel). An expense that names a route goes to it; the rest is shared by drops.
  - 🧑‍✈️ **Pay:** the payslips (employer cost) of delivery men and drivers, shared over the routes each delivered that month. Office staff are not counted.
  - ⚡ **Rental:** the rented transport for urgent orders (§75).
- **Smallest worthwhile order:** the order whose gross profit covers the route's cost per drop (cost per drop ÷ gross margin), rounded up to 10.

The server works the month out at 02:40 every night (and last month until the 10th) into `stsb_route_profit/{YYYY-MM}`; **🔄 Refresh** does it now (`myJobsApi/route-profit`, at most once a minute).

**Minimum orders.** The Director or the Head of Accounts can type a minimum for each route (or **Use the suggestions**), tick **Warn reps…** and save (`stsb_config/routeProfit`). The Sales App then asks the rep to confirm an order below its route's minimum; it never blocks it. The online shop keeps its own single minimum order (shop admin → Settings).

Notes on the page say what could not be put on a route (road spending on days without deliveries, expenses in a month without deliveries) and how many orders have no cost of goods in the ledger.

## 77. Changing a staff member's role (ERP → 👥 Staff roles; Sales App → Users → 🔁 Role)

The owner, a **Director**, the **HR Manager** and **admins** change what a person does. Choose the new role, give a reason (and the zone, for field roles when the person has none), and press **Change role**.

| Who | May give | May not touch |
|---|---|---|
| Owner (and the super admin) | every role, admin and Director included | the owner account |
| Director, admin | every staff role | Admin, Director, Owner (and people who hold them) |
| HR Manager | every staff role | the same, and HR Manager |

- An admin changes roles only for people in their own zone (or with no zone).
- Nobody changes their own role.
- Field roles (Regional Manager, rep, delivery man, driver, DIC, cashier) need a zone.

How it works: the request is saved in `stsb_role_changes`. The server (`roleChange`, rules in `js/role-change.js`) checks it again, sets the role on the Sales App profile (`users`) and the ERP profile (`stsb_users`) with `previousRole`, `roleChangedAt` and `roleChangedBy` (the audit trail records who), signs the person out everywhere, and tells them by push. They see their new pages at their next sign-in. The request keeps the result (**Done** or **Refused** with the reason) and is the log shown at the bottom of the page; nobody can edit or delete it.

Creating new accounts is unchanged (Sales App → Users → Add User).

## 78. Leavers (ERP → 🚪 Leavers)

When someone resigns or is let go, HR sets **Serving notice** and the **Last working day** in Employees → Job. The Leavers page (HR, the Director, admins and the owner) then lists them with the days left and what they still hold or owe. **📋 Checklist** shows each item:

| Item | Where it comes from | How it is cleared |
|---|---|---|
| 💵 Cash not handed over | their cash collections (last 120 days) not in any cash handover | they hand it to the cashier |
| ⚠️ Cash shortages | their handovers still marked Short | resolve on Cash Handover |
| 💳 Staff advance owed | approved / repaying advances | collect it or take it from the final pay |
| 🏪 Outlets | outlets assigned to them (or created by them with no rep) | **🤝 Hand over** to another rep |
| 🗺️ Routes | routes where they are the rep or the delivery man | **🤝 Hand over** |
| 📦 Open orders | their orders not delivered, cancelled or rejected | see them through on Sales Orders |
| 🚚 Van | the van assigned to them | count the stock back in, then **🤝 Hand over** |
| 📥 Approvals | requests waiting where they are an approver | decide them, name an acting approver, or change the role |
| 🧰 Company assets | fixed assets with **Held by** = them (new field on the asset) | get them back, then **🤝 Hand over** |

Hand-overs are done by the server (`myJobsApi/leaver/handover`) and logged on the checklist. Anything settled another way is ticked **✓ Settled** with a note (e.g. "taken from the final pay"); a tick can be undone. The checklist is kept in `stsb_leavers/{uid}` (only the server writes it).

Every morning at 07:10 (`leaverDaily`):
- **3 days before the last day**, if anything is still open, HR, the Directors and the owner get a push listing it (once per last day).
- **The day after the last day** the account is switched off (Sales App and ERP profiles `disabled`, sign-in blocked, signed out everywhere) and the employee is marked **Left**. Everything they did stays in their name. Only last days in the past 14 days are closed this way, so people marked Left long ago are not switched off suddenly; the owner can do that in Who has access. The owner account is never switched off.

## 79. Stops and loading (ERP → Delivery Planner → 🗺️ Stops & loading)

Choose a delivery man in the planner's filter, then **🗺️ Stops & loading**. The Distribution In-charge gets the day's orders in a driving order: **🧭 Plan by distance** starts from the depot (set once with **📍 Set the depot here**, `stsb_config/loadOrder`), takes the nearest stop next and then untangles the route; orders for the same outlet share one stop and outlets without a location pin go last. ↑ / ↓ move a stop. **💾 Save stop order** writes `stopNo` on each order; the driver's My Trips lists the stops in that order with "Stop N". **🖨️ Load sheet** prints the stops backwards (load the last stop first, so the first stop is at the door) with the totals to load.

## 80. Expiry clearance (ERP → 🏷️ Clearance)

Every morning at 06:20 (`clearanceDaily`) the server looks at what is left of each batch (first expiry, first out) and proposes a discount for batches close to expiry: by default **15% from 30 days before, 30% from 14 days, 50% from 7 days** (change the tiers on the page). The Warehouse Manager, the Head of Sales or the Director presses **▶ Start** (the % can be changed; a price below cost is shown in red) or **Not this one**. Start (`clearanceAction`):
- makes a normal **discount promotion** for the product (the Sales App applies it by itself, and the server price check accepts it) ending the day before expiry;
- lowers the website's **promo price** for the product (the earlier promo price is kept and put back at the end);
- tells the reps.

It steps up by itself at the next tier, and ends (promotion off, shop price back) when the batch is sold or expired; expired stock still goes to a write-off. **Start clearances by themselves** skips pressing Start. Records: `stsb_clearance/{stock item__batch}`, settings `stsb_config/clearance`.

## 81. Credit applications for new outlets (ERP → 🆕 Credit applications)

When a rep saves an outlet **on credit**, the Sales App asks for the credit application: the registered name, SSM no., the owner's IC, kind of business, years trading, owned or rented premises, the limit and term asked for, a bank reference, and photos of the **shop front, the SSM certificate and the owner's IC** (`credit_docs/` in Storage). The outlet's page shows "Credit not approved yet" until Finance decides. **Until then every credit order for the outlet is held for approval** (reason "Credit not approved yet").

The server (`creditApplicationNew`) scores it (0–100: years trading, premises, bank reference, and what the **same business** — same SSM no., IC or phone on another outlet — owes, has overdue or had written off) and recommends a limit and term; Finance gets a push. Finance, the Head of Accounts or the Director opens **Review**, sees the photos, the score and the reasons, and chooses **Approve credit** (limit and term), **Cash only for now** or **Turn down** (with a note). The server (`creditApplicationDecided`) changes the outlet (root and zone copies) and tells the rep. Records: `stsb_credit_applications/{outletId}`.

## 82. The rep's day on a map (Sales App → Routes → Today's plan)

Today's plan now puts the outlets still to visit in a **visiting order from where the rep is** (nearest next, then untangled), numbered 1, 2, 3…, with the **distance, the driving and visiting time** (30 km/h, 15 minutes a visit) and when the last visit should end. **Show on the map** draws the stops (green ordered, amber no order, blue collected, grey to visit) and the rep's position; **🧭 Whole route** opens Google Maps with the stops as waypoints (in parts of 9). Outlets the rep visited that were **not on the plan** are listed under it.

## 83. Price changes with notice (ERP → 📣 Price changes)

The Head of Sales, the Director or an ERP admin plans a price change: product, new price, **from date** (within 180 days), a reason, and whether to tell the outlets. Every morning at 07:05 (`priceChangeDaily`):
- **N days before** (7 by default, set under ⚙️ Notice, with the language) the outlets that bought the product in the last 90 days get **one WhatsApp message** listing every change coming (through `waOutbox`; opted-out outlets are skipped), and the reps get a push;
- **on the day** the catalog price changes by itself (price history and the website follow as usual).

While a change is coming, the rep's order screen shows "⬆️ RM 9.50 from 5 Jan" on the product. A planned change can be cancelled until then. Records: `stsb_price_changes`, settings `stsb_config/priceNotice`.

## 84. Bank deposits matched to outlets (ERP → 🏦 Bank deposits)

After a statement is imported (§ Cashbook & Bank → Bank), money in that nobody recorded is listed here with the outlet that most likely paid: an **invoice number** in the description or reference, the **outlet's name** or **phone number** in it, and whether the **amount** equals one of its bills or its oldest bills together. **Sure** ones (a clear lead) can be recorded together with **Record all sure ones**; the rest show the best guesses to pick from, or any outlet. **Record** makes a bank-transfer payment for the outlet with the bank reference (allocated to its oldest bills by the server, as any payment) and notes it on the bank line; the bank page then ticks the line by itself. Lines that are not outlet payments are left for Finance to post or set aside on the bank page as before.

## 85. Backup check (ERP → Settings → Backups)

The nightly backup only starts the export. Every morning at 08:15 (`backupCheckDaily`, or **Check now** on the backup card) the server checks, for the ERP and for the website when its backup is on:
- a backup ran in the last 26 hours and started without an error;
- the export **finished** without an error (and how many documents it wrote);
- its **files are in the bucket**: the summary file and the data files;
- it is **not much smaller** (half or less) than the last good one.

The result shows on the backup card; any problem is pushed to the owner and admins; one record a day is kept in `stsb_backup_checks`. **Setup:** the Cloud Functions account needs **Storage Object Viewer** on each backup bucket (for the website's bucket too), or the check says it cannot read the bucket. A full restore test into a spare project is still done by hand (§2).

## 86. Shop offers: buy more, save more and mix and match (ERP → 🎁 Shop offers)

Discounts for buying more on the online shop:
- **One product:** steps by quantity, for example 5 CTN RM5 off, 10 CTN 2 % off.
- **Mix and match:** any of the chosen products together, for example any 10 CTN of these frozen items, 3 % off.

**Setting one:** a name, the products, cartons or pieces, up to 5 steps (each a % off, up to 50 %, or an amount off), optional start and end dates, and optionally which customers (visitors, members, wholesale; none ticked means everyone; staff never get offers).
- An **ERP admin or a Director** puts it on the shop straight away.
- The **Head of Sales** sends it for approval: the Directors get a push, and a Director (or the owner) **approves** it or **turns it down** with a reason. The Head of Sales hears either way.
- Anyone of them can **end** an offer; the Head of Sales can end or withdraw only their own.

**On the shop:** the server (`shopOfferWritten`) copies a live offer to the shop with the shop's product ids; the card shows how many products are on the shop, or a warning when some are not.
- The product page shows the offer and its steps. Product cards show "🎁 Buy more, save more" or "🎁 Mix & match offer".
- The cart says how many more to add for the next step ("Add 3 more CTN to get 2% off"). For a mix-and-match offer it lists the other products in it, with **+1** buttons.
- The cart and checkout take the discount off; checkout (`createOrder`) works it out again on the server. A product counts for one offer only (the one worth most). A voucher then counts on what is left.
- The Promotions page lists every offer.

**In the ERP:** the shop order arrives with the offer as an approved discount (type `shop_offer`, or `voucher+offer` with a voucher too), and the offer is named in the order notes. Records: `stsb_shop_offers`; on the shop, `offers/{id}`.

**Search:** when a shop search finds nothing, the shop now suggests products that come close (a spelling mistake, part of a word, or the Malay word), or else popular products.

## 87. Receipts and signed invoice copies

**Payment receipt.** When a sales rep (💰 Collection → + Record) or a delivery man (Complete delivery) records a payment, the app shows a receipt:
- receipt number (the payment's own number, `COL-…`), customer, amount in figures and words, how it was paid (reference, bank and cheque date), what it was for, who collected it, and what is still owed when the app knows it;
- cheque and QR payments say they count once the money reaches the bank; a payment the office rejects or voids later shows VOID;
- **🖨️ Print** (any printer, also a small receipt printer), **📤 Share** (the phone's share sheet) and **💬 WhatsApp** (the customer's number).

Every payment has a **🧾** button on the Collection list to open its receipt again.

**Sent by WhatsApp on its own:** the server (`_queueReceipt`, on each new payment) sends the receipt to the outlet's WhatsApp number through the usual sender, with a link to the receipt on the customer's page. It is sent once, and only when WhatsApp messages are on (ERP → Settings → WhatsApp, "🧾 Payment receipt"). It is not sent when the outlet turned WhatsApp messages off, or has no mobile number. On the customer's page, every payment has a **🧾 Receipt** button.

**Cash handover receipt ("collection received").** Delivery men hand over cash from My Deliveries, and now **sales reps too, from Collection** (💵 Hand over cash). The cashier, the **DIC** (now also on 💵 Cash Handover in the ERP) or an admin counts it and confirms. Then:
- the ERP opens the "collection received" receipt: who handed over, the cash received against what was expected (with expenses), short or over, every payment in it, and who received it. **🖨️ Print** or **💬 WhatsApp** it; **🧾 Receipt** on any counted handover opens it again;
- the server sends it to the person's WhatsApp (their phone number in their user profile), when "💵 Collection received" is on in ERP → Settings → WhatsApp;
- the person sees **🧾 Receipt** on the handover in the app.

**Signed invoice copy (credit).** When goods are left on credit (nothing paid, or part paid), the delivery screen asks for a photo of **our invoice copy with the customer's chop and signature**.
- Without it the delivery cannot be saved. When the driver cannot get it (no chop, the person in charge is away, the customer refused, will sign next visit), they tick "Could not get it chopped and signed" and choose why.
- It is kept once and never changed (`signedInvoices/{order}`, the photo in `signedInvoices/{order}/files/photo`).
- The office, the driver and the zone's sales reps can see it.

**Asking for payment with it (ERP → Receivables):** open a customer. Each unpaid invoice shows:
- **📄** when there is a signed copy: view it, **🖨️ Print** it, or **💬 Ask for payment**. This WhatsApps the customer the invoice number, the amount still due and a link to the signed copy on their page;
- **📎** when there is none (or the driver could not get it): add a photo or scan of a copy that came back on paper. It is kept once.

On the customer's page, invoices with a signed copy show **📄 Signed copy**. The automatic payment reminders link to that page.

## 88. Recording a payment (Sales App → 💰 Collection → + Record payment)

Three steps, then confirm:
1. **Customer:** search by name, route or phone. The customers who owe the most come first, with what they owe. "Collect" on Outlet dues, an outlet or a visit opens straight on that customer.
2. **What they owe:** each unpaid invoice, oldest first, with how many days old it is (yellow after 30 days, red after 60) and what is already paid. An approved opening balance is the first line.
   - Tick the invoices being paid and the amount fills itself; **Pay all** ticks every one. The amount can be changed (a part payment).
   - The screen says how the money pays them ("Pays ORD-1041 in full, RM 200.00 to ORD-1102 · still owed after: RM 430.00"). Paying more than owed is kept as paid in advance.
   - One invoice ticked: the payment is for that order, and the office applies it to that invoice. Several ticked: they are named on the payment, and the office applies it oldest first.
3. **Payment:** the amount and how they paid:
   - Cash;
   - Bank Transfer, DuitNow or TNG, with the reference;
   - Cheque, with its number, bank and date.

   Optionally add a **photo of the bank slip or cheque**. It is kept once, on its own (`collectionSlips/{payment no}`), and the office opens it from ERP → Collections (📎 Slip photo). The date cannot be in the future.

**Review →** shows everything once more: amount in words, method, reference, which invoices it pays and what is still owed. If a payment with the **same reference**, or the same customer, amount, method and day, is already recorded, it warns before saving. **✅ Confirm & save** saves it and opens the receipt (§87).

The delivery screen also warns when a cheque or transfer reference was already used.

**The list:**
- three totals at the top: today, this month, and cheques and transfers still to clear;
- payments grouped by day, with each day's total;
- quick filters: Today, This week, This month, All, and by method;
- search by customer, receipt number or reference;
- each payment shows its status (with the office, accepted, finance to confirm, rejected, void) and has 🧾 receipt and 🚫 ask to void. Rejected and voided payments stay listed, struck through.

## 89. The ERP menu in folders

A long ERP menu is grouped into folders of related pages. A menu of 12 pages or fewer (the storeman, DIC, cashier, Support) stays as it is.
- **Always on top:** My jobs, Dashboard, Approvals Inbox and Director Dashboard, as far as the person has them.
- **Folders:**

  | Folder | Pages |
  |---|---|
  | 📊 Overview & reports | Business Overview, Reports, Financial Reports, Salesman / Daily Orders, Delivery Report, Route profit, Price & Discount History |
  | 🛒 Sales & customers | Sales Orders, Discount Approvals, Customer Price Lists, Price changes, Rep targets, Must-sell, Quiet outlets, Outlet Feedback, Shelf & Competitors, Free Goods, Freezers at Outlets, Customer problems |
  | 💰 Invoices & collections | Invoices, Receivables, Collections, Cash Handover, Bank deposits, Credit review, Credit applications, e-Invoice Requests, Bad-Debt Write-offs, Customer Statements |
  | 🚚 Delivery | Delivery Planner, Urgent deliveries, Dispatch, Returns, Vans, Cold Chain |
  | 📦 Products & stock | Products, Inventory, Picking, Stock Movements, Stock Take, Stock In / Out, Stock Approvals, Warehouses, Transfers, Stock Value & Expiry, Clearance, Reorder Suggestions |
  | 🏭 Purchasing & suppliers | Suppliers, HQ Orders, Supplier Bills & Payments, Payment run, Supplier Prices |
  | 📒 Accounting | Expenses, Cashbook & Bank, Daily Close, Journal, Budget vs Actual, Cash forecast, Month-end Close, SST Report, Fixed Assets |
  | 👥 HR & payroll | Employees, Payroll, Leave, Claims & Overtime, Cash Salaries, Staff Advances, Leavers, HR Settings |
  | 🌐 Online shop & WhatsApp | Shop offers, Shop Chats, WhatsApp Inbox, WhatsApp Campaigns |
  | ⚙️ Admin & settings | Settings, Staff roles, Approval Rules, Approval History, Approval Delays, Who has access, Security, Group, Audit Trail, Sync Monitor |

- **Opening folders:** tap a folder to open or close it. The browser remembers which folders are open, and the folder of the page on screen always opens.
- **Counters:** a closed folder shows the total of its pages' counters, for example payments waiting for the office plus cash handovers to count.
- **Search menu** at the top finds any page by its name or its folder's name.
- Each person sees only their own pages and their plan's pages; a folder with none of them does not show. Staff Chat and Open RsPOS stay at the bottom.

The grouping is in `js/erp-menu.js`. A new ERP page is added to one of its folders, and `tests/erp-menu.test.js` fails until it is.

## 90. Customer statement of account

A statement shows one customer's account over a period:
- the balance brought forward (an approved opening balance counts);
- every invoice (what was delivered), credit note, payment and bad-debt write-off, each with the running balance;
- the closing balance (amount due, or a credit balance), with the amount in words;
- how old the amount due is: 0–30, 31–60, 61–90 and over 90 days. Payments and credits clear the oldest bills first;
- the invoices still unpaid, each with a link to its signed and chopped copy (§87) when there is one;
- the company's name, address and logo, and where to pay (bank, account number, payee from ERP → Settings → Company).

Rejected and voided payments, cancelled orders and write-offs that were not applied or were reversed do not count. Dates are the company's days.

**Where to get one**
- **ERP → Receivables:** open a customer and tap **📄 Statement**. Choose the dates and tap ↻ Show. Then:
  - **🖨️ Print / PDF** prints it, or saves it as a PDF from the print window;
  - **💬 WhatsApp** queues it for the WhatsApp sender. If the sender is off, the ERP offers to open WhatsApp on the computer instead;
  - **🔗 Copy link** copies the link to the statement on the customer's page.
- **ERP → 💰 Invoices & collections → Customer Statements:**
  - shows everyone who owes, those owing for over 30 days, those never sent a statement, or everyone;
  - filters by route, by sales rep, or by customer name;
  - **🖨️ Print** prints all of them (or only the ones ticked), each on its own page. 300 at a time at most;
  - **💬 WhatsApp** sends them all. Customers with no mobile number, or who opted out, are skipped;
  - **Last statement sent** shows when each customer was last sent one, for which period, who sent it, and whether it went out.
- **Sales App:** an outlet's menu (⋮), or its details page, has **📄 Statement**. Pick the last 3 months, this month, last month or the last 6 months, then Print / PDF, Share or WhatsApp. Reps see their own outlets; admins see all of them.
- **The customer's own page** (the 🔗 customer link): the **🖨️ Statement** button shows the same statement, for the last 3 months, this month, last month or the last 6 months, ready to print.

**Monthly WhatsApp on the 1st.** ERP → Settings → WhatsApp → **📄 Monthly statement of account**. It is **off** until you turn it on.
- When it is on, at about 9:20 in the morning on the 1st, every customer who still owes gets last month's statement on WhatsApp, with the link to view or print it.
- Skipped: customers who owe nothing, who opted out (or replied STOP ALL), or who have no mobile number.
- Each customer gets at most one a month. The result of the last run shows on the Customer Statements page.

**Behind it**
- The statement is worked out in `js/statement.js`; `functions/statement.js` is an exact copy.
- The server sends it out from three places:
  - `statementApi` for staff: one statement, the list, printing many, sending;
  - `customerPortal` (`&stmt=`) for the customer's page;
  - `statementMonthly` for the monthly run.
- WhatsApp messages go through `waOutbox` with event `statement`. The monthly run uses the id `stmt_<outlet>_<month>`.
- Tests: `tests/statement.test.js`.

## 91. Signed invoice copies in the Sales App

The sales rep and the managers can open the signed and chopped invoice copies (§87) in the Sales App, to show the customer as proof when asking for payment. This includes copies the office uploaded in the ERP (Receivables → 📎).
- **From the order:** an order's invoice screen shows **📄 Signed copy** when there is one ("(office)" when it was uploaded in the ERP), or **⚠️ No signed copy yet**.
- **From the outlet:** the outlet's menu (⋮) and its details page have **📄 Signed copies**. It lists every copy for that outlet, newest first, with the date, who took it and what was owed at delivery.
- **Open** shows the photo. **📤 Share** sends the photo through the phone's share sheet (WhatsApp, for example) or downloads it.

**Who sees which copies**

| Who | Copies they see |
|---|---|
| Sales rep | Copies of their own orders, and their zone's |
| Delivery man | The copies they took |
| Regional Manager, Head of Sales, Director, admins | All copies |
| Office (cashier, DIC, finance) | All copies |

Each copy carries the order's sales rep (`repId`):
- the driver's app sets it from the order;
- the ERP sets it from the ERP order;
- the server (`signedCopyRep`) fills it in for any copy that has none, and once a day (`signedCopyRepDaily`) for older copies.

Tests: `tests/signed-app.test.js` and the emulator rules tests.

## 92. When the Firestore rules do not deploy ("409 … already exists")

firebase-tools first tries to update the rules release. If that fails for any reason, it tries to create the release instead. So every rules failure is reported as `HTTP Error: 409, Release … cloud.firestore already exists`, and Firebase's real reason is not shown.

How `saas/deploy.js` handles it:

- On the second try, the Firestore rules are deployed on their own with `--debug`, so a rules failure no longer holds back the functions of batch 1.
- That try keeps only the lines that carry Firebase's answer (cut to 400 characters), such as size limits or missing permissions.
- If the rules still fail, the deploy fails with "Firestore rules not deployed, even on a second try". The step's log shows the reason just before that message.

The rules that are live stay in force until a deploy succeeds. Firebase limits the size of a ruleset, and `firestore.rules` is now about 220 KB. If the reason is size, shorten the rules: shared helper functions and fewer repeated conditions help. Comments may not help.

## 93. Collection page: Cash, Cheque, Online and QR tiles

The Collection page in the Sales App shows four tiles above the list:

| Tile | Payment methods counted |
|---|---|
| Cash | Cash |
| Cheque | Cheque |
| Online | Bank Transfer |
| QR | DuitNow and TNG |

How the totals work:
- They use the dates chosen (the last 30 days by default) and the search.
- Rejected, void and not-yet-counted payments are left out.

Tap a tile to see its payments. Each payment shows:
- the customer and the date;
- the receipt number and who submitted it;
- the reference (and the cheque's bank and date);
- the invoices it pays, with a button for the receipt.

The quick filters (Today / This week / This month / All, and the method chips) are gone, and so is the "No payments" box with its button. "+ Record payment" stays at the top of the page.

The code is in `js/collect.js`: `KINDS`, `kindOf`, `byKind` and `invoiceRefs`. Tests are in `tests/collect.test.js`.

## 94. Collection follow-ups and collection targets

### Follow-ups (Sales App → Collection → Outlet dues)

The outlets that owe money are listed with the ones to chase first on top:

1. a promise to pay that is late;
2. a promise to pay due today;
3. a follow-up due today or earlier;
4. the longest overdue past the credit term;
5. promises still to come;
6. the rest.

Each row shows a flag for its group, how many days it is overdue, any open promise, the next follow-up date and the last note.

**Follow up** opens a popup with:
- what the outlet owes, and how much of it is overdue;
- Call, the statement (print or WhatsApp), **Promise to pay** and Collect;
- what the customer said, and when to follow up again;
- the last 10 follow-ups.

How it is stored and sent:
- The last follow-up is on the outlet (`followUp`), and the last 10 are in `followUps`.
- Reps can already update their outlets, so there is no rules change.
- Every morning at 08:35, `followUpReminderDaily` sends each rep one push. It lists the outlets whose follow-up is due that still owe money.

Promises to pay are the existing feature (`stsb_promises`, `js/promises.js`, §Promise to pay): the same records, reminders, broken-promise alerts and credit holds. The Collection page only reads them to order the list.

### Collection targets

A monthly collection target sits next to the sales target on the same record, `targets/{uid}-{YYYY-MM}.collect`. `__all__` is the team's target.

Where it is set:
- Sales App → Set Sales Target → "Monthly collection target";
- ERP → 🎯 Rep targets → Set targets.

Where it is shown:
- **Rep's Collection page:** a card shows collected against the target, the percentage, the amount needed each day, and whether the rep is on track or behind. An admin sees the team's card.
- **ERP 🎯 Rep targets:** "Collected", "Collection target", the percentage and the pace for each rep, plus the team totals. A "Rank by collection" option turns the table into a leaderboard.

Which payments count: payments dated this month that are not rejected or void. A payment that is still waiting for confirmation does not count yet.

The code is in `js/followup.js` (the server has an exact copy, `functions/followup.js`). Tests are in `tests/followup.test.js`.

## 95. Firestore rules size: firestore.deploy.rules

### Why the rules stopped deploying

Every Firestore rules release from #238 (December 2026) onwards was refused. With #244, the deploy log showed Firebase's real answer: `Total size of compiled executables must be smaller than 256000 bytes (actual: 260504 bytes)`. Google limits the compiled size of a ruleset, and the rules had grown just past it.

### How it works now

- **`firestore.rules`** is still the file people read, edit and review, and the file the unit tests check.
- **`firestore.deploy.rules`** is what `firebase.json` deploys and what the emulator tests run against. `scripts/compact-rules.js` makes it from `firestore.rules` by:
  - taking out the comments, blank lines and indentation;
  - writing the four longest expressions that repeat hundreds of times as calls to four helper functions, so each is compiled once:

    | Expression | Helper |
    |---|---|
    | `request.resource.data.diff(resource.data).affectedKeys()` | `chg()` |
    | `request.resource.data` | `nd()` |
    | `resource.data` | `od()` |
    | `request.auth.uid` | `me()` |

The rules mean exactly the same. The emulator rules tests (193) pass against the compact copy.

### After changing firestore.rules

Run `npm run rules` and commit both files. `tests/rules-compact.test.js` fails until `firestore.deploy.rules` matches. Don't name a function `chg`, `nd`, `od` or `me` in `firestore.rules`; the script stops with an error if you do.

If a future release is refused for size again, the deploy log will say so (§92). The next things to shrink:
- repeated role lists that could become helper functions;
- `hasOnly([...])` field lists that repeat.

## 96. Online shop: delivery times, delivery fee and out-of-stock choices

These are set in the shop's **Admin → Settings → Delivery** (stfreshmart repository, `functions/delivery.js`).

**Delivery times.** Customers choosing Standard delivery pick a day and then a time, for example 09:00–12:00.
- Each time can take a set number of orders a day. Once full, it shows as "Full" and can't be chosen.
- A cancelled order gives its place back.
- The time comes to the ERP in the order's "When" note and in `deliverySlot`.

**Delivery fee.** The fee is added to Standard and Urgent orders, never to Pickup.
- An area with its own fee applies when the postcode matches it, for example `50000-50999, 52100, 47*`. Otherwise the standard fee applies.
- Above the "free delivery" amount there is no fee. The cart shows "Add RM X more for free delivery".
- With "Only deliver to these areas" ticked, other postcodes can only choose Pickup.
- In the ERP the fee is a charge of its own, `shopDeliveryFee` on the order, as an agreed urgent charge is. The goods total stays the goods. The fee is:
  - in what the customer owes;
  - in statements;
  - a line on the invoice: "Delivery fee (area)".

  The code is `UrgentDelivery.shopFeeOf` / `chargeOf` / `invoiceLines` in `js/urgent-delivery.js`.

**If an item is out of stock.** At checkout the customer picks one choice for the whole order, or a choice for each item:
- replace with a similar item;
- call me first;
- leave it out (no charge).

The choice shows on each item in the shop's Admin → Orders, and in the ERP order's notes ("If out of stock: …").

Tests: `tests/shop-delivery-fee.test.js` here, and `tests/delivery-slots.test.mjs` in the shop.

## 97. Online shop: problems reported on delivered orders

Customers report damaged, missing, wrong, expired, short or poor-quality items
from **Track your order → Report a problem** on the website, within 14 days of
delivery, with up to 3 photos, and ask for a **credit** or **replacements**.

1. Every 2 minutes, with the shop's other extras, new reports are copied into
   `stsb_shop_problems` (code: `functions/shop-problems.js`, `_importShopProblems`).
   Admins get a push; the customer sees "Being checked".
2. **ERP → Returns → Problems reported on the online shop** shows the items,
   reasons, photos and note. An ERP admin presses **Credit** / **Send
   replacements**, or **✕** to turn it down with a reason the customer sees.
3. **Credit:** a return `SP-<id>` is made (goods written off, not back into
   stock). A **second admin** approves it as any return; its credit note
   settles the report and the amount shows on the website.
   **Replacements:** a free order `RPL-…` (prices 0, confirmed, no price check)
   is made on the customer's account; plan its delivery like any order.
4. The outcome shows on the website and goes to the customer on WhatsApp
   (when WhatsApp is on). If the order or an item cannot be found in the ERP,
   the report goes back to "To check" with the reason in red.

## 98. Online shop: account credit at checkout

A business customer with an ERP account (an outlet) can spend their credit
on the website. Credit is what the statement shows as paid in advance: credit
notes (returns, accepted problem reports) and payments beyond the delivered
bills, less credit already used on shop orders not delivered yet
(code: `functions/shop-credit.js`; shop: `functions/store-credit.js`).

- The ERP writes each shop account's credit to the shop (`customerCredit/{outletId}`)
  within about 2 minutes of a credit note, payment, write-off or order change,
  and checks every account once a day.
- At checkout, **Use my account credit** is ticked when there is credit. The shop
  takes it off what is left to pay and holds it until the ERP has the order; a
  cancelled order gives it back. Online payment bills only the rest.
- The order arrives with `creditApplied` and `toPay`, and its notes say
  "Paid from account credit: … · collect …". Collect only that amount: the
  outlet's balance already counts the credit (payments clear the oldest bills
  first), so nothing else needs entering.
- Guests (no account) have no credit; refund them another way.

## 99. Online shop: loyalty points

The shop's admin switches on loyalty points in shop Admin → Settings → ⭐ Loyalty points, and sets the rates there. Customers earn points on delivered website orders and spend them at checkout. Points are kept on the shop (`loyalty/{uid}`), not in the ERP.

- **On the ERP order:** points a customer used come in as part of the order's approved discount. The type is `points` (or `voucher+points`, `offer+points`, `voucher+offer+points`), and the order carries `pointsUsed` and `pointsAmount`. The notes say "Loyalty points: 500 points = -5.00". The order total, and so the invoice and the statement, is what the customer pays. No approval is needed.
- **Earning:** points are added on the shop when the order is delivered, on the goods paid for. Delivery and what points paid don't count, and a short delivery earns less.
- **Changing a customer's points:** only from the shop's Admin → Settings, by mobile number, with a reason. The customer sees the reason.

## 100. Online shop: refer a business

On the shop, a customer can share a referral link from My account → Refer a business. A business that signs up with that link (or types the code in) is tagged with the customer who referred it.

- **Sales App → Outlets → shop sign-ups:** the card shows "🤝 Referred by: …" (`shopSignups.referredByName`), so the rep knows who to thank.
- **Points:** when the new business's first order is delivered, both get the referral points set in shop Admin → Settings → ⭐ Loyalty points, once. This happens on the shop; the ERP sees the points only when they are spent (§99).
- **Cancelling:** an admin can cancel a referral there, with a reason, before the points are given.

## 101. Online shop: pay now when the account is on hold

For each shop account linked to an ERP outlet, the ERP also sends the account's standing (`customerCredit/{outletId}.account`, from `SCR.accountStatus`). It uses the same checks as a new order's credit hold:
- bills past the credit term,
- room left on the credit limit,
- supply stopped,
- credit not yet approved,
- late-payer or broken-promise hold.

When any of these applies, shop checkout hides cash on delivery, says why, and asks the customer to pay online or by QR.

- **Refreshing:** the standing is refreshed when orders, payments, credit notes or write-offs change, when a supply stop or a late-payer or promise hold changes, when the outlet's payment type, limit, term or approval changes, and once a day.
- **Prepaid orders:** a shop order paid online, or in full from account credit, comes in with `prepaid: true` and is never held for credit, since nothing is owed. A QR payment is still checked by a person, so the usual hold applies.
## 102. Online shop: reorder reminders by WhatsApp

The shop learns how often each business orders. Once a business is late for its usual order, the shop sends one reminder at 10 am: a push to its phone, and, when shop Admin → Settings → Reorder reminders → "Also by WhatsApp" is on, a WhatsApp message.

- **How the WhatsApp goes out:** the shop queues `reorderNudges`. Every 2 minutes the ERP sends each one through `waOutbox` (event `shop_reorder`), with a link to the shop's Quick order with the business's last order filled in. The link uses the shop's address from the shop connection settings.
- **When it isn't sent:** if the ERP's WhatsApp is off, or there's no phone number or shop address, the nudge is marked `skipped` with the reason and nothing is sent.

## 103. Online shop: several buyers per business

A business's own shop login (the outlet's account) can add up to 10 buyer logins for its staff, in My account → Buyers. Buyers order at the business's prices, and their orders are charged to the same outlet, as usual. Buyers don't see the business's balance and can't spend its credit.

- **Order limit:** each buyer can have a limit. An order above it waits for the owner to approve it in My account. Once approved, the buyer can place one order, up to the approved amount, within 3 days.
- **In the ERP:** the order's notes say "Ordered by buyer: name (number)", plus ", approved by the owner" when it needed approval.
- **Logging in:** buyers log in with the WhatsApp login code, like any shop account.

## 104. Inviting staff by email (Sales App → Users → + Add User)

- **Invite instead of a password:** type the name, email and role and leave **Password** blank.
  - The account is made with a random password, and the person gets an email to set their own ("reset your password", from Firebase). Ask them to look in spam too.
  - With a password typed, it works as before and no email is sent.
- **The message to send them:** after saving, 📨 **Invite to the app** shows a ready message: set the password from the email, install the app, sign in with that email. Send it with **💬 WhatsApp** (to their phone number when one was entered), **📤 Share** or **📋 Copy text**. The message can be edited first.
  - **An RsSmart company** (`<id>-app.web.app`): the message links to **RsSmart Sales** on the Play Store, or **RsSmart ERP** for office roles (admin, finance, accounts, HR, purchasing, warehouse, storeman, DIC, director, support). It says no company ID is needed: the app finds the company from the email. It also gives the web address for phones without the Play Store.
  - **Any other company** (STSB, own branding): the message gives the company's own app address and "Add to Home screen".
- **📨 Invite** on someone in the list who has not opened the app yet sends the password email again and shows the message again.
- The code is `js/staff-invite.js` (tests: `tests/staff-invite.test.js`). The Play Store links work once the apps are published there.

## 105. Play Store listing in every app language

- The texts are in `saas/store-apps/listing/<language>.json` for the four apps in eight languages (en-US, ms-MY, hi-IN, bn-BD, ur, ne-NP, ar, th).
- `npm run play-listing` writes the upload folders, with the descriptions, the icon, the feature graphic and the screenshots, to `dist/play-listing/<app>/<language>/`. `saas/store-apps/README.md` → "The store listing" has the details.
- To change a listing: edit the JSON, run `npm test` (it checks the Play Console limits), then run `npm run play-listing` again and upload the new files.
