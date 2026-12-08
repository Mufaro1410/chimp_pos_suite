# ChimpPOS

Point-of-sale and shop-management system. Each client is a **separate app**; they share only the
backend API and the framework-free TypeScript core.

```
chimppos/
├── backend/          Rust · Axum · SQLx · PostgreSQL — the API every client talks to
├── desktop/          React · TypeScript · Tauri — the desktop app (Windows / macOS / Linux)
├── mobile/           Expo · React Native — the phone app (Android / iOS)
├── packages/core/    shared TS: API client, session + refresh tokens, typed endpoints, money maths,
│                     VAT, receipts
├── web/              the web app: the desktop app's screens built for a browser, served by the server
├── scripts/          dev helpers (local database setup, demo data)
└── Dockerfile        server + web app in one image, for hosting (backend/docker-compose.yml)
```

The backend is a standalone Cargo project. The desktop app, the web app and the shared core are one npm workspace
at this folder. `mobile/` is a separate npm project (React Native needs React 19, the desktop app is on
React 18); it uses `packages/core` straight from the folder.

---

## 1. Prerequisites

| For | Need |
|---|---|
| backend | Rust stable (1.85+, edition 2024), PostgreSQL 14+ running locally |
| desktop | Node 20+ and npm 10+, plus Rust and your OS's Tauri prerequisites (below) |
| tests | Python 3 (stdlib only) for the backend's end-to-end suites |

Tauri prerequisites:
* **Windows:** Microsoft C++ Build Tools and WebView2 (preinstalled on Windows 11)
* **macOS:** Xcode Command Line Tools
* **Debian / Ubuntu:**
  `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libdbus-1-dev libxdo-dev libssl-dev pkg-config build-essential`

## 2. Local PostgreSQL

```bash
./scripts/setup_local_db.sh          # creates role shop_backend_user / password chimpos and database chimp_pos_dev
# ./scripts/setup_local_db.sh --reset  # wipe and recreate it
```
Change the names with `DB_NAME=… DB_USER=… DB_PASSWORD=…`. On Windows/macOS without `sudo`, run the
SQL by hand in psql:
```sql
CREATE ROLE shop_backend_user LOGIN PASSWORD 'chimpos';
CREATE DATABASE chimp_pos_dev OWNER shop_backend_user;
```

## 3. Backend

```bash
cd backend
cp .env.example .env
#   DATABASE_URL=postgres://shop_backend_user:chimpos@127.0.0.1:5432/chimp_pos_dev
#   JWT_SECRET=<output of: openssl rand -hex 32>
#   RUN_MIGRATIONS=true      # creates/updates the tables on start; safe to leave on in development
cargo run
curl http://127.0.0.1:3000/health    # {"status":"ok","database":"connected"}
```
* API reference: `backend/docs/openapi.yaml`. How clients should use it: `backend/docs/CLIENT_INTEGRATION_GUIDE.md`.
* Use `HOST=0.0.0.0` to let other devices on the LAN (e.g. a second till) reach it.
* Production settings: `backend/docs/DEPLOYMENT.md` and `backend/.env.production.example`.

**Tests** (start the server with the settings from `.env.example` first; the suites create throw-away companies):
```bash
cargo test
./scripts/run_all_tests.sh http://127.0.0.1:3000 /tmp/server.log   # smoke, offline-sync, auth, concurrency
```
For `auth_test`, pipe the server's output to that log file: `cargo run 2>&1 | tee /tmp/server.log`.

## 4. Desktop app

```bash
npm install            # once, at this folder
npm run desktop        # opens the ChimpPOS desktop window (hot reload)
```
On first start the app asks for the **server address** (`127.0.0.1:3000`) and either your **company ID**
or lets you **create a new shop**. The company ID is shown once when the shop is created. Keep it,
because every device needs it.

The desktop app keeps the refresh token in the **OS keychain** and calls the server through Tauri's
native HTTP, so a plain-http server on the LAN works without CORS settings.

| Command | What it does |
|---|---|
| `npm run desktop:ui` | the same UI in a browser at http://127.0.0.1:5173 (quicker for UI work; uses browser storage) |
| `npm test` | core (36) + desktop (11) tests; the integration tests talk to the running backend |
| `npm run typecheck` | TypeScript checks for core and desktop |
| `npm run test:e2e` | 129 checks in a real Chromium against the real backend: `run` (sign-in, catalogue, inventory), `selling`, `buying`, `admin`, `fiscal` (VAT and fiscalisation), `currency` (USD and ZiG). Run `npm run build -w @chimppos/desktop` first; the suites start their own preview server. Set `CHROMIUM_PATH` to use an installed Chrome |
| `npm run desktop:build` | installers in `desktop/src-tauri/target/release/bundle/` (.msi/.exe, .dmg, .deb/.AppImage) |

Replace the placeholder icon with `npx tauri icon your-logo.png` (run inside `desktop/`).

### What the desktop app covers
| Area | Screens |
|---|---|
| Selling | **Sell** (search or scan, cart, price/discount edits with `sales.discount`, customer, split and cash payments with change, sale on account, park/resume, receipt printing; F2 search, F9 charge) · **Sales history** (receipts, returns + refunds, voids, drafts) · **Cash registers** (this computer's till, open/close shift, cash in/out/drops, expected-cash breakdown, counted-cash variance, shift history) |
| Catalogue & stock | Products and variants, Categories, Stock & movements (adjustments, counts, locations, **transfers** between locations: send, in transit, receive with shortfalls, cancel), **Purchase orders** (draft, place, partial/full receiving into a location, cancel) |
| People | **Customers** (profile, credit terms, balance, unpaid sales, statement, receive payment with oldest-first allocation, credit notes, reversals) · **Suppliers** (same, plus supplier invoices from a PO or free-form) |
| Money & reports | **Expenses** (cash from the till or other methods, categories, void) · **Reports** (sales, products & profit, stock value/low stock, purchasing, cash; CSV export) |
| Tax | **Settings → VAT** (registration, TIN/VAT number, prices include VAT or not, VAT categories) · VAT rate per product · VAT shown at the till and on receipts · **Fiscalisation** (built-in ZIMRA FDMS simulation or a ZIMRA device; signed receipts with verification code and QR code; credit notes; fiscal days and Z reports) |
| Administration | **Users & roles** (create, edit, deactivate, assign roles, reset passwords; custom roles copied from built-in ones; **branches** each person works at) · **Settings** (shop details, company ID, this computer) · **Sync issues** (offline operations that need a manager) · **Audit log** |

Every screen and button follows the signed-in user's permissions; the server enforces them too.

**Per-computer setting:** which cash register a computer is. Choose it on *Cash registers → Use this
register on this computer*. Cash sales, cash refunds, cash customer/supplier payments and cash expenses
go through that register's open shift.

**Not included yet:** stock transfers between locations; the web and mobile apps.

### Demo data
With the backend running, this creates a new, separate demo shop called "Demo: Chimp Mini Mart":
```bash
npm run seed:demo                        # 30 days of trading history, then today live
npm run seed:demo -- --days 60           # more history
npm run seed:demo -- --no-history        # today only (no database access needed)
```
It prints the company ID to sign in with. Every user has the password `ChimpDemo-2026!`:
**owner**, **manager**, and the cashiers **chipo** and **tinashe**.

The shop has:
* 39 products (46 variants) across groceries, bakery, dairy, drinks, fresh produce sold by the kg,
  household goods and toiletries, using all three VAT categories;
* 6 suppliers and 8 customers (two are businesses on account with a TIN);
* two tills, with about 700 sales over the month. Roughly a quarter are in ZiG, at a rate that changes a
  little each day. They include cash with change, EcoCash, card, sales on account, discounts, returns,
  voids, cash drops, and small till differences in both currencies;
* purchase orders, including short deliveries, with supplier invoices and payments;
* expenses (rent, wages, ZESA, transport), and customer account payments.

Today runs live: fiscalisation is on in simulation mode, both tills are open, one sale is parked, one
purchase order is a draft, and one is on order.

**Development databases only.** Everything is created through the API. The API always stamps the
current time, so after each simulated day the script moves that day's rows back to the right date
with `psql`, using `DATABASE_URL` from `backend/.env`. It only moves rows belonging to the new demo
shop. For tables that block changes to posted records, it switches those protective triggers off and
back on inside one transaction. The audit log is never changed, so it shows when the demo was generated.

### Receipt printer and cash drawer
In **Settings → Receipt printer**, each computer chooses how it prints:

* **Print dialog:** any printer. This is the only choice when the app runs in a browser.
* **Network receipt printer:** the printer's IP address, port 9100.
* **Receipt printer installed on this computer:** a Windows printer, or a CUPS printer on Linux or macOS.
  The job is sent raw.
* **USB or serial port:** for example `/dev/usb/lp0`, `/dev/ttyUSB0` or `COM3`.

The last three print straight to an ESC/POS thermal printer (Epson TM, Xprinter, Rongta, …) with no
dialog. They support:

* 58 mm or 80 mm paper;
* the QR code, printed as an image;
* a paper cut;
* printing the receipt by itself when a sale completes;
* opening the cash drawer on cash sales (drawer connector pin 2 or 5).

"Print a test page" and "Open the drawer" check the setup. To check a printer outside the app:
```bash
cd desktop/src-tauri && cargo run --example print_raw -- network 192.168.1.50 9100 some-escpos.bin
```
Receipts, credit notes and Z reports are described once (`desktop/src/lib/receipt-doc.ts`). That one
description is drawn on screen and encoded for the printer (`packages/core/src/escpos.ts`, shared with the phone), so both
always match.

### USD and ZiG
**Settings → Currencies** lets the shop accept ZiG (ZWG) alongside USD. A manager sets the day's rate,
and the till gets a USD / ZWG switch.

* **Prices:** prices stay in USD; a ZiG sale converts them at the rate, to the cent.
* **Sales:** each sale is in one currency and records its rate. If the rate changes while a ZiG sale is
  open, the till re-prices it before it can be completed.
* **Tills:** a till holds a float and is counted separately for each currency.
* **Fiscal receipts:** ZiG sales are fiscalised in ZWG.
* **Reports:** reports convert to USD at each sale's rate, and VAT is reported per currency.
* **Accounts:** sales on account stay in USD.

Details are in `backend/docs/CURRENCIES.md`.

### VAT and ZIMRA fiscalisation
VAT is set up in **Settings → VAT**. ZIMRA fiscal receipts are set up in **Administration → Fiscalisation**.
The details, including the steps to go live with ZIMRA, are in `backend/docs/FISCALISATION.md`.

* **One device per branch**: each location has its own fiscal device, fiscal days and Z reports, and its
  receipts print that branch's name and address. Sales at a branch without a device are not fiscalised.
* **Simulation**: try it without registering anything. Receipts are signed and checked by a built-in copy
  of ZIMRA's FDMS. They print with a real-looking QR code, but every one is marked
  **SIMULATION – NOT A FISCAL TAX INVOICE**, and the QR opens a check page on your own ChimpPOS server.
  This is meant for training and for showing businesses what compliant receipts look like.
* **Scanning the QR from a phone**: set `PUBLIC_BASE_URL=http://<this-pc-ip>:3000` and `HOST=0.0.0.0` in
  `backend/.env`.
* **ZIMRA test/production**: register the device ID, serial number and activation key that ZIMRA issues.
  This connection follows ZIMRA's published API but has not yet been tested against ZIMRA's servers, so
  start in ZIMRA's test environment.

## 5. Phone app

The phone app has four tabs: each person sees the ones their role allows.

* **Overview** (owners and managers): sales for today, 7 or 30 days against the period before, gross
  profit, a daily trend, best sellers, how customers paid, which tills are open and how much cash is in
  them, and the latest sales (tap one for its receipt). **Needs attention** lists till shortfalls, products
  out of stock or below their reorder level (set "Reorder at" on the product in the desktop app), stock
  missing in counts, tills left open, voids, overdue deliveries, slow transfers and fiscal problems; the
  tab shows a badge when something needs doing.
* **Sell**: a till that fits in a pocket. The camera scans barcodes; it sells in USD or ZiG at the
  manager's rate, takes cash (into the phone's register), card or mobile money, and shows, prints or shares
  the receipt (with the fiscal QR code when fiscalisation is on). Tap a line to change the quantity, lower
  the price or give a discount (with the discount permission). Choose a customer for their name on the
  receipt, and sell **on account** to customers with credit. **Park** a sale to serve someone else and
  resume it later. Tap the register's name for the **shift**: what should be in the drawer, cash in and out,
  expenses paid from the drawer, and closing the shift counting each currency.
* **Light or dark**, following the phone's setting when the app opens. The app turns with the phone.
* **Connecting**: the desktop's connect code can also be scanned with the phone's ordinary camera, which
  opens ChimpPOS and connects (the `chimppos://` link).
* **Wide screens** (a phone turned sideways, a tablet): the till shows the products as tiles beside the
  cart, like the desktop; tap a tile to add it, type to filter the tiles.
* **Sales**: recent sales with their receipts; **return** items (back on the shelf, damaged or unsellable)
  and refund them, or **void** a whole sale.
* **Offline**: when the server cannot be reached (Wi-Fi down, power cut at the server), the Sell tab keeps
  working from a copy of the products kept on the phone (refreshed every minute while online). Sales are
  saved on the phone with their own receipt number ("Recorded offline: not a tax invoice") and sent by
  themselves when the connection is back; the server then records them and issues any fiscal receipt. The
  app also opens offline, as the last person signed in. Offline sales are in the shop's own currency; cash
  goes to the register whose shift was open. A sale the server cannot accept (for example not enough
  stock) is kept for a manager under **Administration → Sync issues** on the desktop. Settings on the phone
  shows what is waiting. Offline sales keep the time they were made. Stock work, the Overview, sales
  history, customers, parking and the shift screen need a connection.
* **Stock**: work on the shop floor, all with the camera.
  * *Look up an item*: price, codes and stock at every location.
  * *Count stock*: each scan counts one, or type the number. The count is saved on the phone until it is
    posted, the review shows what differs (and its value at cost), and posting keeps sales made while
    counting. Counts appear on the desktop under **Stock & movements → Counts**.
  * *Receive a delivery*: check a purchase order in as it is unpacked, including part deliveries.
  * *Transfers*: send stock to another location (or move it in one step), and receive what is on its way
    here, recording any shortfall.

```bash
cd mobile
npm install
npx expo start            # then scan the QR code it prints with the Expo Go app (SDK 58) on the phone
```
* The phone talks to the server over the shop's Wi-Fi: run the backend with `HOST=0.0.0.0`, and allow
  port 3000 through the server computer's firewall.
* **Connecting**: on the desktop app open **Settings → Connect a phone**, enter the server computer's
  network address (e.g. `192.168.1.5:3000`), then in the phone app tap **Scan connect code**. Or type the
  address and the shop ID into the phone.
* **Settings** on the phone: choose which cash register the phone is, open its shift (USD and ZiG
  floats), the receipt printer, and alerts.
* **Receipt printer**: receipts print through the phone's own print service (AirPrint, Android printing) or
  go out as a PDF with Share. In the phone app built for your phones (below), **Settings → Receipt printer →
  Find a Bluetooth printer** prints straight to a Bluetooth Low Energy receipt printer (most 58 mm and 80 mm
  printers sold with "BLE" or "iOS" support; printers that only do classic Bluetooth are not supported).
  Choosing a printer prints a test page. It can print every receipt by itself, and open a cash drawer
  plugged into the printer on cash sales. The receipt is the same ESC/POS the desktop sends
  (`packages/core/src/escpos.ts`).
* **Alerts** (owners and managers): **Settings → Alerts on this phone** sends a notification when something
  new needs attention: low or out of stock, a till closed short or over, a void, an overdue order, fiscal or
  offline-sync problems. The server looks every 5 minutes (`PUSH_CHECK_SECONDS`), sends each alert once,
  and needs internet access, because notifications go through Expo's push service to Apple and Google.
  Tapping one opens the Overview. Signing out stops them on that phone. Also needs the phone app built for
  your phones.
* Tests: `npm run typecheck`, `npm test` (cart, payment, printer and alerts logic), and
  `npm run build:web && npm run test:e2e` (the real app in Chromium at phone size against a running backend
  started with `EXPO_PUSH_URL=http://127.0.0.1:18765/push`; the camera is fed barcode and QR footage, so the
  real scanner is tested, and a pretend Bluetooth printer and push service record what is sent). Set
  `CHROMIUM_PATH` if Playwright's own browser is not installed.

### Building the phone app for your phones (Bluetooth printing and alerts)
Expo Go runs everything else, but it cannot reach Bluetooth or receive notifications. For those, build
ChimpPOS itself (a "development build") with Expo's build service, EAS. Once installed, it is used like
Expo Go: `npx expo start` and the app on the phone finds it.

1. **Once:** create a free account at expo.dev, then in `mobile/`:
   ```bash
   npx eas-cli login
   npx eas-cli init      # links the app to your Expo project (adds extra.eas.projectId to app.json)
   ```
2. **Android:**
   * For alerts: create a Firebase project, add an Android app with the package `com.chimppos.mobile`,
     download its `google-services.json` into `mobile/` (it is picked up by `app.config.js`), and upload a
     Firebase service account key for FCM V1: `npx eas-cli credentials` → Android → Google Service Account →
     *Push Notifications (FCM V1)*. Expo's guide: https://docs.expo.dev/push-notifications/fcm-credentials/
   * Build: `npx eas-cli build --profile development --platform android`, then open the link it prints
     on the phone to install the APK.
3. **iPhone:** needs a paid Apple Developer Program membership. Register the phone with
   `npx eas-cli device:create`, then `npx eas-cli build --profile development --platform ios`; EAS creates
   the push key for alerts during the build.
4. Start it: `npx expo start` on the computer, open ChimpPOS on the phone.

`eas.json` also has a `preview` profile: an app that runs without the computer, to install on the shop's
phones. With Android Studio or Xcode installed, `npx expo run:android` / `npx expo run:ios` build locally.

## 6. Web app and hosting

The web app is ChimpPOS in a browser: the same screens as the desktop app (it is built from
`desktop/src`), served by the ChimpPOS server itself. Open the server's address in Chrome, Edge, Safari
or Firefox, on a computer, tablet or phone.

```bash
cd web && npm run dev          # while working on it: http://127.0.0.1:5174 (backend running on port 3000)
npm run web:build              # for the server: → web/dist, then
cd backend && WEB_DIR=$PWD/../web/dist cargo run          # open http://127.0.0.1:3000
```
`npm run dev` passes `/api` through to the backend (`CHIMP_API` to use another one), so the browser sees one
address, as on a hosted server.

* **The shop's link:** `https://<server>/?shop=<shop id>`. The desktop shows it under **Settings →
  Connect a phone**. Open it once and the browser remembers the shop; without it, the browser asks for
  the shop ID.
* **Sign-in in a browser** lasts as long as on the desktop (30 days of inactivity), but the session lives
  in an HttpOnly cookie that page scripts cannot read, so nothing in the page can steal it.
* **Differences from the desktop app:** receipts print through the browser's print dialog. Printing
  straight to a USB or network receipt printer, and opening the cash drawer, need the desktop app, so
  use the desktop app for tills.
* **Tests:** `node web/e2e/web.mjs` (Chromium against a backend started with `WEB_DIR`), and
  `backend/scripts/web_test.py`.

### Hosting the shop on the internet
**On AWS, for many shops:** `backend/docs/AWS.md` walks through the AWS console step by step (Cape Town
region, an EC2 server with the app, RDS PostgreSQL for the data, about $70–80 a month to start). Shops sign up
themselves at the server's address; you list, suspend and restore them with
`chimpPOS_backend shops list | suspend | resume`.

**On any Linux server:** with the server hosted, the owner works from anywhere in a browser or on the phone, and the tills at the
shop connect over the internet. `backend/docs/DEPLOYMENT.md` §3c has the steps: a small Linux server, a
domain name, and `docker compose up` (database, server with web app, and automatic HTTPS). It also
covers moving an existing shop's data across, backups, and connecting the desktop and phones.

On a hosted server only the first shop can register itself (`ALLOW_REGISTRATION=true` opens it again).

**When the shop's internet drops,** the desktop till and the phone app keep selling (below) and send the
sales when the connection is back. Everything else (stock work, reports, the web app itself) needs the
server. A mobile-data backup (a 4G router or a phone hotspot) keeps those going too.

### Selling offline on the desktop
The desktop app keeps a copy of the products, prices, stock and registers on the computer, refreshed every
minute while connected. If the server cannot be reached (it notices within about 15 seconds), a banner says
so and the till carries on:
* products are found and scanned from the copy;
* cash (when the register's shift was open when the server was last reached), card, mobile money and other,
  split payments too; the sale must be paid in full, in the shop's own currency;
* the sale gets its own receipt number (e.g. `U3H-0001`) and a receipt marked *Recorded offline, not a tax
  invoice*, printed and with the drawer opened as usual;
* closing and reopening the program offline keeps the cashier signed in.

Customers, sales on account, parked sales and ZiG need the connection. When it is back, the sales are sent
by themselves with the time they were made, and get their sale numbers and fiscal invoices. **Settings →
Working offline** shows the copy, what is waiting (with **Try now**), and any sale the server would not
accept, such as cash taken after the shift was closed on another computer; those wait for a manager under
**Administration → Sync issues**. If a payment loses its connection half-way, **Save on this computer
instead** keeps it without any risk of charging twice. Signing out is held while that person's sales are
still waiting. The web app cannot sell offline: it is loaded from the server.

