# ChimpPOS: repo structure and status (updated 26 Nov 2026)

One git repo with separate apps. The backend's history (from its first commit to "fixed password token warning") is kept under backend/.

```
chimppos/
├── backend/        Rust · Axum · SQLx · PostgreSQL (standalone Cargo project)
├── desktop/        React 18 · TypeScript · Tauri (npm workspace member, package @chimppos/desktop, v0.7.0)
├── mobile/         Expo SDK 58 · React Native 0.88 · React 19 (separate npm project, @chimppos/mobile 0.7.0)
├── packages/core/  shared TS: API client, sessions/refresh tokens, typed endpoints, money maths, VAT maths,
│                   receipt description, payment labels, error messages, connect codes
├── scripts/setup_local_db.sh   creates role shop_backend_user / db chimp_pos_dev
├── scripts/seed-demo.mjs       demo shop with a month of trading in USD and ZiG (npm run seed:demo)
└── last: web/ (React), reusing packages/core
```

## Desktop app: feature complete for the current backend
- Selling: Sell (till, with a USD/ZWG switch), Sales history (returns, refunds, voids, drafts), Cash registers (shifts, cash in/out, variance per currency)
- Catalogue and stock: Products, Categories, Stock & movements (adjustments, counts, locations, transfers), Purchase orders (place, receive, cancel)
- People: Customers and Suppliers with accounts (payments with allocation, credit notes, reversals, statements); supplier invoices
- Money and reports: Expenses; Reports (sales, profit, stock, purchasing, cash, VAT; CSV export)
- Tax: Settings → VAT; a VAT rate per product; VAT at the till and on receipts; Reports → VAT; Administration → Fiscalisation
- Currencies: Settings → Currencies (accept ZWG, set the day's rate, rate history)
- Administration: Users & roles (including custom roles), Settings, Sync issues, Audit log
- Per-computer settings: which cash register this computer is (Cash registers page), and the receipt printer (Settings → Receipt printer).
- Settings → Connect a phone (v0.7.0): QR code `chimppos://connect?server=…&company=…` for the phone app; warns when the address is localhost.

## Roadmap (agreed with the user, 26 Nov 2026)
- Done:
  - VAT report;
  - USD + ZiG (v0.4.0);
  - receipt printer and cash drawer (v0.5.0, not yet tried on physical hardware);
  - stock transfers (v0.6.0);
  - phone app part 1: the mobile till with camera scanning (v0.7.0).
- Next, in the user's order ("all 3 apply, start with 2, 3, 1"):
  1. phone app part 2: stock work (counts, receiving purchase orders, transfers), with scanning;
  2. phone app part 3: the owner's view (sales, reports, stock, alerts);
  3. the web app, last.
- Waiting on others:
  - ZIMRA test environment: needs the user's virtual device ID, serial number and activation key from ZIMRA;
  - Windows installer: needs a GitHub repo for CI, plus code signing.
- Smaller items: barcode labels, adding the tax/fiscal/currency/transfer endpoints to openapi.yaml, clippy warnings, auto-update.

## Phone app (mobile/, v0.7.0)
- Not in the npm workspace: the desktop pins React 18 through root `overrides`; React Native needs React 19. It uses packages/core through `"@chimppos/core": "file:../packages/core"`; metro.config.js adds watchFolders and nodeModulesPaths.
- `npx expo install` fails in the sandbox (the React Native Directory host is blocked by the proxy): install the versions from `node_modules/expo/bundledNativeModules.json` with plain npm. Run Expo CLI with `EXPO_OFFLINE=1`.
- Screens (state-based, no router): Connect (scan the desktop's QR or type server + shop ID), Sign in / forced password change, Till (search, scan, cart, USD/ZWG), Scanner (keeps scanning; an item held in view is added once; typed codes), Pay (cash with quick amounts and change, card, mobile money, other; one payment per sale), Done (receipt with fiscal QR, Print, Share as PDF), Settings (choose the register, open a shift with USD and ZiG floats, sign out, disconnect).
- Storage: refresh token in expo-secure-store (keys `chimppos.refresh_token.<company>`; web falls back to localStorage); config in AsyncStorage `chimppos.mobile.config.v1`. expo-crypto supplies crypto.getRandomValues for idempotency keys.
- Not in part 1: customers / sales on account, price changes and discounts, parked sales, closing the shift (done on the desktop), direct Bluetooth ESC/POS printing (printing goes through the phone's print service or Share).
- Android builds allow plain-HTTP servers on the LAN (expo-build-properties usesCleartextTraffic). Microphone permission removed.
- Verified: typecheck; 10 unit tests; web build e2e with 25 checks (`npm run build:web && npm run test:e2e`; Chromium at 390×844 with fake camera footage of a QR code and an EAN-13, the zxing wasm served locally); Android and iOS Hermes bundles build. Not run on a real phone or emulator yet.

## Stock transfers (v0.6.0)
- Tables:
  - stock_transfers: number per company, from/to location, status in_transit, received or cancelled. A trigger keeps a received or cancelled transfer final and blocks deletes.
  - stock_transfer_items: quantity_sent, quantity_received.
  - stock_transfer_sequences.
- Endpoints: GET/POST /api/v1/inventory/transfers, GET /{id}, POST /{id}/receive, POST /{id}/cancel.
  - Permissions: inventory.view, inventory.transfer, and inventory.receive for receiving.
- Sending writes transfer_out at the source immediately (409 INSUFFICIENT_STOCK if short).
- Receiving writes transfer_in at the destination for what arrived; a shortfall stays recorded on the line.
- Cancelling returns the stock to the source. receive_now does both steps in one go.
- Movements carry reference_type 'stock_transfer'.
- Sends are idempotent by key and fingerprint. Balances are locked in variant order, so racing transfers never oversell (tested).
- Desktop: Stock & movements → Transfers tab (list, status filter, new transfer with stock at source, detail, receive with shortfall notes, cancel).
- Demo data: a Storeroom with one received transfer (one short) and one in transit.

## Receipt printer and cash drawer (v0.5.0)
- Receipts, credit notes and Z reports are described once as blocks (packages/core/src/receipt.ts since v0.7.0; desktop/src/lib/receipt-doc.ts re-exports it).
  - They are rendered as HTML (desktop ui/Receipt.tsx, mobile ReceiptView and receiptHtml) and as ESC/POS (desktop lib/escpos.ts: 32 or 48 columns, a raster QR code, cut, drawer pulse on pin 2 or 5).
- Settings are per computer, in localStorage `chimppos.printer.v1`. Modes: dialog, network TCP 9100, system (Windows spooler RAW or CUPS `lp -o raw`), device (/dev/usb/lp*, /dev/tty*, COMn).
- Shell commands (src-tauri/src/printer.rs): printer_send and printer_list, with validated targets. Example tool: `cargo run --example print_raw`.
- Not verified:
  - physical printers;
  - the Windows spooler (can't compile for Windows in the sandbox);
  - the Tauri invoke path end to end (installing tauri-driver was blocked).

## USD and ZiG (v0.4.0, details in backend/docs/CURRENCIES.md)
- The base currency is companies.default_currency. Extra currencies are in company_currencies, with an append-only exchange_rates table set via currencies.manage.
- Prices are in base and converted per sale: cents(price × rate), half up. sales.exchange_rate records the rate; one currency per sale.
- The client sends the exchange_rate it priced at; a stale rate returns 409 EXCHANGE_RATE_CHANGED.
- Credit sales are base-currency only. Tills count each currency (cash_session_currencies; CURRENCY_COUNT_REQUIRED).
- Reports convert to base at each sale's rate. The VAT report is per currency. Offline sync sales are base-currency only.

## VAT and ZIMRA fiscalisation (details in backend/docs/FISCALISATION.md)
- VAT categories A 15.5% (default), B 0%, C exempt; prices include VAT by default.
- VAT report: Reports → VAT, using shop-timezone days. sale_voids.sale_completed_at keeps the original sale time.
- Fiscal device modes: simulation (built-in FDMS simulator), zimra_test, zimra_production. Signing follows FDMS spec v7.2.
- The fiscal document is issued inside the checkout transaction, so GET /sales/{id}/fiscal has it right after checkout.
- Simulation receipts are clearly marked, and their QR codes open the shop's own server.
- Not yet tested against ZIMRA's real servers.

## Money rounding
- Sale lines are whole cents: round(qty × price, 2), half away from zero. Partial returns refund whole cents, and the last return gets the remainder.

## Demo data (scripts/seed-demo.mjs)
- `npm run seed:demo` creates a new shop. Options: `--days N`, `--no-history`, `--name`, `--seed`. The password is ChimpDemo-2026! for owner, manager, chipo and tinashe.
- Contents: about 700 sales over 30 days (around 25% in ZiG), returns, voids, POs, invoices, payments, expenses, a storeroom with transfers, and today traded live with fiscal simulation.
- Development databases only: rows are moved back in time for the demo shop only, with triggers switched off and on inside one transaction. The audit log is untouched.

## Backend notes and gotchas
- Behaviours to remember:
  - checkout returns the Sale;
  - register_id only goes with a cash payment;
  - a void refunds the full total;
  - there is no GET /customers/{id};
  - only the owner holds customers.credit by default;
  - minimum password length is 15.
- Error codes:
  - INVALID_TAX;
  - FISCALISATION;
  - EXCHANGE_RATE_CHANGED;
  - NO_EXCHANGE_RATE;
  - CURRENCY_NOT_ACCEPTED;
  - CREDIT_CURRENCY;
  - CURRENCY_COUNT_REQUIRED;
  - INSUFFICIENT_STOCK;
  - SAME_LOCATION;
  - TRANSFER_NOT_IN_TRANSIT.
- Dev sandbox notes:
  - local Postgres and the backend stop during long pauses; /home/claude/up.sh restarts both;
  - the disk is limited, so clear desktop/src-tauri/target/debug after builds; mobile/node_modules is about 450 MB.
- The user applies changes with `git am` patches. Their commit hashes differ from the sandbox's, but the content is identical.

## Verified on PostgreSQL 16
- Backend: cargo test (7 targets) and the smoke, offline-sync, auth, concurrency, currency and transfer API suites (run_all_tests.sh).
- Desktop: typecheck; 39 core and 25 desktop tests; 8 desktop-shell Rust tests; 111 browser checks (run 25, selling 21, buying 13, admin 17, fiscal 17, currency 11, transfers 7).
- Mobile: typecheck, 10 unit tests, 25 browser checks.
- The Tauri 0.6.0 .deb builds (0.7.0 not rebuilt: only the Settings page changed).
