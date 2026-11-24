# STSB WhatsApp sender

Sends order updates to customers on WhatsApp automatically:
✅ order confirmed · 🚚 out for delivery · 📦 delivered · ❌ cancelled / ⚠️ delivery failed.

It can also alert staff to each new website order (ERP → Settings → WhatsApp →
“New website order alerts to staff”). These go ahead of customer updates that
are waiting, but are held at night like them.

The STSB server puts each message in a queue (Firestore `waOutbox`). This
program runs on an **always-on phone or computer**, is logged in to WhatsApp
as a *linked device*, and sends the queued messages.

> ⚠️ **This uses an unofficial WhatsApp Web connection.** It is free, but it is
> against WhatsApp's terms and **WhatsApp may ban the number**. Use a
> **separate SIM / WhatsApp number**, not your main business number.

To lower the risk it waits 8–20 s between messages, sends at most 250 a day,
holds messages from 9 pm to 8 am, skips messages older than 24 h, and only
messages customers who have an order. All of this can be changed in
`config.json`.

## One-time setup

### 1. A login for the sender (Firebase console, project `stfm-sales`)
1. **Authentication → Users → Add user**: an email such as
   `wa-sender@stfreshmart.my` and a strong password. Copy the **User UID**.
2. **Firestore → `users` → Add document**, document ID = that UID, fields:
   - `name` (string): `WhatsApp sender`
   - `email` (string): the same email
   - `role` (string): `wa_sender`
   - `status` (string): `active`

This account can only read the WhatsApp queue and mark messages sent.

### 2. Install on the phone (Termux)
```
pkg update && pkg install -y nodejs-lts git
cd ~/sts && git pull          # or: git clone https://github.com/xtremrakib007/sts.git
cd wa-sender
npm install
cp config.example.json config.json
nano config.json              # email, password, phone (the number that sends, e.g. 60123456789)
```
On a computer, see **Run it on a desktop computer** below.

### 3. Link WhatsApp
```
bash start.sh
```
It prints a **PAIRING CODE**. On the phone that has the sending WhatsApp number:
**WhatsApp → Settings → Linked devices → Link a device → Link with phone number
instead**, and enter the code. The sender shows `WhatsApp: connected`.

### 4. Turn it on
ERP → **Settings → 💬 WhatsApp**: switch it on and choose which updates to send.
The card also shows whether the sender is online and how many messages went out today.

## Run it on a desktop computer (Windows, Mac or Linux)
Instead of a phone, any computer that stays on works. Only **one** sender may
run for the number: stop the phone copy first (Ctrl+C in Termux), or it and
the computer will keep logging each other out.

1. Install **Node.js 20 or newer** (the LTS installer from nodejs.org) and **Git**
   (git-scm.com). Open a new Command Prompt / Terminal and check: `node -v`.
2. Get the code:
   ```
   git clone https://github.com/xtremrakib007/sts.git
   cd sts/wa-sender
   npm install
   ```
3. Settings: copy `config.example.json` to `config.json` and fill in the
   sender's email, password and `phone` (Windows: `copy config.example.json config.json`,
   then `notepad config.json`). Or copy `config.json` from the phone.
4. Start it:
   - **Windows:** double-click `start.bat` (or run `start.bat` in the folder).
   - **Mac / Linux:** `bash start.sh`.
5. Link WhatsApp with the pairing code as in step 3 above. To keep the phone's
   existing link instead, copy the phone's `wa-auth` folder into `wa-sender`
   before starting (with the phone copy stopped).

Keep it running:
- Windows: Settings → System → Power → **Sleep: Never** (when plugged in).
  Mac: System Settings → Energy → **Prevent automatic sleeping**.
- Start with the computer (optional): Windows — press Win+R, type
  `shell:startup`, and put a shortcut to `start.bat` there. Mac — System
  Settings → General → Login Items, add a small script that runs `bash start.sh`.
- Leave the window open (minimise it); closing it stops the sender.

Updating later: in the `sts` folder run `git pull`, then in `wa-sender`
`npm install`, and restart (close the window, start again).

## WhatsApp orders (catalogue and cart)
With ERP → Settings → 🛍️ WhatsApp orders switched on and the connection set to
**This WhatsApp sender**, the sender also:
- **Reads customers' carts:** a customer opens the catalogue, adds to cart and
  sends it. The cart becomes a Sales Order (WA-…) in the ERP, from the same
  stock as every other order, and the customer gets a confirmation.
- **Welcomes people who message without a cart:** they get the welcome
  message with the catalogue link, at most once a day.
- **Keeps the catalogue up to date:** this number's WhatsApp Business
  catalogue follows the ERP's products, prices and stock. Items out of stock
  are hidden, and products need a photo to appear.

For this the number must be a **WhatsApp Business** app number (free). Prices
on orders always come from the ERP. If catalogue prices show 1000× too big or
small, set `catalogPriceFactor` in `config.json` (default 1000).

The official WhatsApp Cloud API (no phone needed, no ban risk) is the other
connection in the same ERP settings; it does not use this program.

## Keep it running (Android)
- Settings → Apps → Termux → Battery → **Unrestricted** (no battery optimisation).
- Keep the phone on the charger and Wi-Fi.
- `start.sh` takes a wake lock and restarts the sender if it stops.
- Optional: the **Termux:Boot** app can start `start.sh` when the phone restarts.

## Good to know
- Every message ends with the customer's portal link (their orders, delivery and balance); the server makes the link the first time if the outlet has none.
- Customers get messages on the number in their outlet's **phone** field
  (an optional `whatsapp` field wins). Set `whatsappOptOut: true` on an outlet to stop
  messages to it.
- Each order sends each update once, even if the order changes again.
- If the sender is off, messages wait in the queue; anything older than
  24 h is skipped rather than sent late.
- If WhatsApp logs the device out, delete the `wa-auth` folder and link again.

## Troubleshooting
- **`disconnected (515)` once right after linking**: normal, WhatsApp asks the
  new device to reconnect.
- **`disconnected (408)` / `(428)` every minute or two, with Firestore `ETIMEDOUT`
  errors**: the phone is cutting Termux's network while it sleeps. Check:
  - Termux's notification says **wake lock held** (pull down the notification
    bar; if not, tap *Acquire wakelock* in it).
  - Settings → Apps → Termux → Battery → **Unrestricted**; also turn off
    *Pause app activity if unused* and any "smart / adaptive battery" for it.
  - Settings → Wi-Fi → (advanced) **Keep Wi-Fi on during sleep: Always**, and turn
    off *Wi-Fi assistant / Intelligent network switching* and *Data saver*.
  - In the recent-apps screen, **lock** Termux so it is not cleared.
  - Keep the phone charging. Messages wait in the queue while it reconnects.
- **`disconnected (408)` again and again**: the connection timed out. Update
  (`git pull`, then restart `bash start.sh`): the sender skips chat history
  and waits longer between retries. Also check the phone is not saving battery
  on Termux (Battery → Unrestricted) and has a steady internet connection.
- **`another copy … took over this login` (440)**: two senders, or WhatsApp
  Web open in a browser on the same number. Keep only one running.
- **`The sender is already running`**: a copy is open in another Termux
  window. Stop it, or delete `sender.lock` if nothing is running.
- **`logged this device out` (401)**: delete the `wa-auth` folder and link again.
