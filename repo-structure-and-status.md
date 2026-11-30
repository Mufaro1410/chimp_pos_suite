# ChimpPOS: repo structure and status (updated 27 Nov 2026)

One git repo with separate apps. The backend's history (from its first commit to "fixed password token warning") is kept under backend/.

```
chimppos/
├── backend/        Rust · Axum · SQLx · PostgreSQL (standalone Cargo project)
├── desktop/        React 18 · TypeScript · Tauri (npm workspace member, package @chimppos/desktop, v0.17.0)
├── mobile/         Expo SDK 58 · React Native 0.88 · React 19 (separate npm project, @chimppos/mobile 0.16.0)
├── packages/core/  shared TS: API client, sessions/refresh tokens (optional offline resume), typed endpoints
│                   (incl. sync bootstrap/pull/push), money maths, VAT maths, receipt descriptions (sale,
│                   offline, credit note, Z), ESC/POS encoder (escpos namespace, moved from desktop in v0.12.0),
│                   payment labels, error messages, connect codes
├── scripts/setup_local_db.sh   creates role shop_backend_user / db chimp_pos_dev
├── scripts/seed-demo.mjs       demo shop with a month of trading in USD and ZiG (npm run seed:demo)
├── web/            the web app (v0.13.0): desktop/src built for the browser (web/vite.config.ts merges desktop's config, root ../desktop, VITE_TARGET=web), served by the backend from WEB_DIR
└── Dockerfile      server + web app in one image (context = repo root; .dockerignore excludes .env, mobile, src-tauri)
```

## Desktop app: feature complete for the current backend
- Selling: Sell (till, with a USD/ZWG switch), Sales history (returns, refunds, voids, drafts), Cash registers (shifts, cash in/out, variance per currency)
- Catalogue and stock: Products (with "Reorder at" per product/variant), Categories, Stock & movements (adjustments, locations, transfers, and a Counts tab for counts posted from the phone), Purchase orders (place, receive, cancel)
- People: Customers and Suppliers with accounts (payments with allocation, credit notes, reversals, statements); supplier invoices
- Money and reports: Expenses; Reports (sales, profit, stock, purchasing, cash, VAT; CSV export)
- Tax: Settings → VAT; a VAT rate per product; VAT at the till and on receipts; Reports → VAT; Administration → Fiscalisation
- Currencies: Settings → Currencies (accept ZWG, set the day's rate, rate history)
- Administration: Users & roles (including custom roles), Settings, Sync issues (where rejected offline phone sales land), Audit log
- Per-computer settings: which cash register this computer is (Cash registers page), and the receipt printer (Settings → Receipt printer).
- Settings → Connect a phone (v0.7.0): QR code `chimppos://connect?server=…&company=…` for the phone app; warns when the address is localhost.
- Offline selling (v0.15.0; the web app cannot): the shared engine in packages/core/src/offline (moved from mobile; OfflineEngine(api, auth, baseUrl, companyId, deviceLabel, KeyValueStore); each idle round does a /health check so a drop shows within ~15 s). Desktop lib/session.tsx: sellsOffline() = !isWebApp(); localStorage store; resumeOffline; QueryCache/MutationCache mark on/offline; useOffline(). layout/Offline.tsx: OfflineStatus badge, OfflineBanner, WorkingOfflineCard (Settings), useMyWaiting (sign-out guard). PosPage offline: browseCatalog/findLocal tiles and Enter, register/location/units/tax rates from the copy, noteShift + shiftOpen, base currency only, customers/park/drafts disabled, saveOffline(payments, key) → engine.record + offlineReceipt (payments[] supported) → OfflineDoneDialog (auto-print/drawer); PaymentDialog offline mode and "Save on this computer instead" after a NetworkError. e2e/offline.mjs 12 checks (route abort to simulate).

## Roadmap (agreed with the user)
- Done:
  - VAT report; USD + ZiG (v0.4.0); receipt printer and cash drawer (v0.5.0, not yet tried on physical hardware); stock transfers (v0.6.0);
  - phone app part 1: mobile till with camera scanning (v0.7.0; the user runs it on an iPhone in Expo Go);
  - phone app part 2: stock work with the camera, plus server-side stock counts (v0.8.0);
  - phone app part 3: owner's overview, reorder levels and the alerts report (v0.9.0);
  - phone app offline selling (v0.10.0); offline sales keep their real sale time on the server (patch chimppos-offline-sale-time);
  - phone app completion (v0.11.0, patch chimppos-mobile-complete, 3 commits): customers and sales on account, price changes and discounts, parked sales, Sales tab (history, receipts, returns with refunds, voids), shift screen (cash in/out, expenses, close with count).
  - Bluetooth receipt printing and push notifications for alerts (v0.12.0, patch chimppos-printing-alerts); the Overview refreshes every 5 minutes (user asked; was 1).
  - Web app and hosting (v0.13.0, patch chimppos-web-hosting). User's plan (28 Nov): the database/server will be hosted; the owner works from anywhere; selling stays at the shop.
  - npm run dev for web/ (port 5174, vite proxy of /api, /health, /fdms-sim to CHIMP_API or :3000; patch chimppos-web-dev).
  - Layout fixes + phone product tiles (v0.14.0, patch chimppos-layout-tiles): desktop/web shell fixed to 100dvh with grid row minmax(0,1fr), .sidebar/.content scroll independently with position: relative (sr-only absolute labels had stretched the document); menu button at all widths (wide: hide/show, localStorage chimppos.sidebar.hidden; narrow: drawer, closes when the window widens or on Escape; backdrop only rendered when narrow — it used to become a grid item and squeeze the app into the 236px column); print CSS releases the shell. Phone till: width ≥ 700 (WIDE_TILL) shows product tiles (FlatList numColumns = gridColumns(width), 2–6) beside a 380-wide cart panel, controls on one line; online api.products.page({search, pageSize 60}), offline catalog.browse().
  - Desktop offline selling (v0.15.0, patch chimppos-desktop-offline), asked for by the user on 30 Nov.
- To-do list doc (Claude Docs): https://claude.ai/artifact/3GRkgvnrYJ5LrW4auBaXz1 — keep it updated as items finish.
  - Phone dark mode + chimppos:// links + hosted wording (v0.16.0, patch chimppos-phone-dark-links; app.json NOT in patches — the user's app.json has name "Chimp-POS-Ultra", slug "chimp-pos-ultra", their extra.eas.projectId; my repo matches except the projectId; keep app.json out of patches or expect conflicts). The user's app.json got committed with conflict markers; I gave them a full corrected file.
  - Many shops + AWS (v0.17.0, patch chimppos-many-shops-aws): user chose AWS (has credentials), many shops, shops sign up themselves, "start small", console guide first then Terraform.
- Next (user agreed order): two-step sign-in (TOTP) for owners/managers; later AWS Terraform; later billing for shops.

## Many shops / AWS (v0.17.0)
- services/platform_service.rs + CLI `chimpPOS_backend shops list [search] | suspend <id> [reason] | resume <id>` (no web endpoint on purpose). Suspend: companies.status='suspended', status_reason, status_changed_at (migration 20261130120000), revokes refresh_tokens; middleware already refuses tokens for non-active companies. Login after a correct password → 403 SHOP_SUSPENDED with reason (AuthError::ShopSuspended).
- Sign-up limit: rate_limit::signup_rate_limit, SIGNUPS_PER_HOUR (prod 5, dev 10000) per IP, 429 SIGNUP_RATE_LIMITED; register route split into signup_routes.
- Web sign-up shows the shop link (data-testid shop-link).
- AWS: backend/docs/AWS.md (console guide: MFA/IAM admin, enable af-south-1 opt-in, budget, SGs chimppos-web/chimppos-db, RDS PG16 db.t4g.small single-AZ 20 GiB gp3 autoscale 100, 14-day backups, encryption, deletion protection; EC2 t4g.medium Ubuntu 24.04 arm64 30 GiB, Elastic IP, recover alarm; swap 4G; Docker; app DB user chimppos via `GRANT chimppos TO postgres; CREATE DATABASE chimp_pos OWNER chimppos`; DATABASE_URL ...?sslmode=require). backend/deploy/aws/docker-compose.yml (migrate, api, caddy using ../Caddyfile.docker; env ALLOW_REGISTRATION=true, SIGNUPS_PER_HOUR, PUBLIC_BASE_URL) + .env.aws.example; .env.aws/.env.production git-ignored. Cost estimate ~$70–80/month (t4g.medium ~$31, db.t4g.small ~$30). Not run here (no AWS access).
- scripts/platform_test.py (14 checks; runs the CLI binary from backend/) in run_all_tests.sh.
- Waiting on others:
  - ZIMRA test environment: needs the user's virtual device ID, serial number and activation key from ZIMRA;
  - Windows installer: needs CI on the user's GitHub repo, plus code signing.
- Smaller items: barcode labels, ZiG offline (server sync is base currency only), adding the tax/fiscal/currency/transfer/count/alerts endpoints to openapi.yaml, clippy warnings, auto-update.

## Web app and hosting (v0.13.0)
- desktop/src/lib/platform.ts isWebApp() (= !Tauri && VITE_TARGET==='web'). In web mode: baseUrl is always location.origin (loadWebConfig); `?shop=<uuid>` link saved then stripped (takeShopFromLink); Setup asks only "Which shop is this?" (Company ID / register); Login shows "Change shop"; device label "Chrome on Windows"; core createClient({cookieSession: true}). Desktop Settings → Connect a phone shows "In a browser" link (browserLink).
- Cookie sessions: backend src/utils/web_session.rs middleware (outermost on the API router) for /auth/login, /refresh, /logout, /change-password when header X-ChimpPOS-Client: web: moves refresh_token from the JSON into cookie chimppos_session (HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=refresh_expires_in; Secure in production or X-Forwarded-Proto https), fills an empty body token from the cookie, clears it on logout and on a 401 refresh. Core: WEB_CLIENT_HEADER, COOKIE_SESSION marker stored instead of the token; HttpClientOptions.headers.
- src/utils/web_app.rs: fallback_service after with_state (so API layers don't apply): ServeDir with index.html fallback; /assets/* immutable 1y, others no-cache; app CSP (self only, style 'unsafe-inline', img data: blob:, frame-src self blob: data:); unknown /api and /fdms-sim paths → JSON 404 with API headers. Without WEB_DIR: plain-text note.
- Registration: in production /auth/register → 403 REGISTRATION_CLOSED once any company exists, unless ALLOW_REGISTRATION=true (checked manually on a production-mode instance).
- Deploy: root Dockerfile (node:22 web stage → rust:1 server stage → debian slim, WEB_DIR=/usr/share/chimppos/web); backend/docker-compose.yml builds context .. and sets PUBLIC_BASE_URL https://${API_DOMAIN}, CORS default tauri origins, ALLOW_REGISTRATION, PUSH vars; Caddyfile(.docker) one domain, zstd/gzip. DEPLOYMENT.md §3c: VM near the shop (South Africa), DNS, compose, moving data (pg_dump → pg_restore into the db container before first up), connecting tills/phones/owner, nightly docker pg_dump cron + off-site copy, internet outages. Docker Hub is blocked in the sandbox: images not built here; compose config validated and the web stage replayed from a clean copy.
- CI: EXPO_PUSH_URL set; builds web, second backend on 3001 with WEB_DIR, runs web_test.py and web/e2e/web.mjs.
- Tests: backend web_test.py (cookie flow, replay after REFRESH_ROTATION_GRACE_SECONDS, headers) in run_all_tests.sh; core tests/cookie-session.test.ts; desktop config tests; web/e2e/web.mjs 11 checks (screens in web/e2e/screens, gitignored).

## Push notifications for alerts (backend, v0.12.0; CLIENT_INTEGRATION_GUIDE.md "Push notifications")
- Tables push_devices (token UNIQUE, company, user, platform, last_sent_at, last_error), push_alert_state (company, alert_key), push_company_state (first check only records what is showing).
- services/notification_service.rs: alert_items(report) → keys like low_stock:{variant}, till_variance:{session}:{cur}, void:{id}, fiscal_rejected:{n}, sync_rejected:{n}; compose() one notification per check ("Shop: Low stock" / "Cooking Oil, 5 left", or "Shop: N new alerts" + first 3); worker every PUSH_CHECK_SECONDS (300), advisory xact lock per company; sends to Expo (EXPO_PUSH_URL, optional EXPO_ACCESS_TOKEN) in batches of 100; DeviceNotRegistered → device deleted. PUSH_NOTIFICATIONS=off disables.
- Endpoints (all reports.view): POST /notifications/devices, /devices/remove, /test (NO_PUSH_DEVICE 404, PUSH_DISABLED 409), /check. Recipients = active users with reports.view.
- scripts/push_test.py runs a stand-in push service on 127.0.0.1:18765: server must run with EXPO_PUSH_URL=http://127.0.0.1:18765/push (run_all_tests.sh header). With PUSH_CHECK_SECONDS ≤ 15 it tests only the background check (else races).

## Offline sale time (server)
- CheckoutRequest has an internal `sold_at` (serde skip, so a body value is ignored online). Sync passes the op's `client_created_at`.
- sold_at = min(client time, now); for cash also max(…, shift opened_at). It sets the sale's completed_at and the payments' created_at. Tested in scripts/offline_sync_test.py.

## Phone app (mobile/, v0.12.0)
- Not in the npm workspace: the desktop pins React 18 through root `overrides`; React Native needs React 19. It uses packages/core through `"@chimppos/core": "file:../packages/core"`; metro.config.js adds watchFolders and nodeModulesPaths.
- `npx expo install` fails in the sandbox (the React Native Directory host is blocked by the proxy): install the versions from `node_modules/expo/bundledNativeModules.json` with plain npm. Run Expo CLI with `EXPO_OFFLINE=1`.
- Tabs, by permission: Overview (reports.view; first), Sell (sales.create), Sales (sales.view), Stock (inventory.view). All stay mounted; they refresh when they come into view.
- Overview (src/screens/owner; refreshes every 5 minutes while shown): Today / 7 / 30 days vs the previous period, gross profit, trend bars, best sellers, payment methods per currency, tills, latest sales, Needs attention from /reports/alerts (lib/owner.ts).
- Sell (state-based, no router; TillScreen views cart | scan | pay | customer | parked | line | shift):
  - Connect, Sign in / forced password change, Till (search, scan, cart, USD/ZWG), Scanner, Pay (cash with change, card, mobile money, other; On account for credit customers with customers.credit, base currency, online), Done (receipt with fiscal QR and customer name, Print, Share as PDF), OfflineDone, Settings.
  - LineEditor: quantity, price each, discount (needs sales.discount; price above list → INVALID_PRICE), remove. lib/cart.ts: listPrice, discount, edit/remove/valid*, linesFromSale; reprice clears price changes.
  - CustomerPicker; ParkedSales (server drafts: Resume / Throw away).
  - ShiftScreen (tap the register pill): expected cash per currency, cash in / out / to the safe, expenses from the drawer, close counting each currency (expected shown after closing). OpenShift component shared with Settings.
- Sales tab (src/screens/sales): completed sales (infinite list, search by number) → SaleDetail: receipt, payments, returns (ReturnItems with conditions), Refund, VoidSale. lib/returns.ts holds the rules.
- Stock screens: Look up; Count (blind until review; draft in AsyncStorage); Receive a delivery; Transfers.
- Offline (src/offline): catalog.ts (local copy from /sync/pull), outbox.ts (sale.checkout ops), engine.ts (tick 15 s, pull 60 s, markOffline/markOnline from React Query). Core AuthManager resumeOffline caches the MeUser. Offline: local search, ZiG disabled, cash needs the shift seen open. Stock work, Overview, Sales history, customers, parking and the shift screen need a connection.
- Storage: refresh token in expo-secure-store; config in AsyncStorage `chimppos.mobile.config.v1`. expo-crypto supplies getRandomValues.
- Bluetooth printing (src/printer; v0.12.0): react-native-ble-manager 13 (new-arch turbo module + its Expo plugin). ble.ts (pure: pickWriteTarget prefers 18f0/2af1 etc., chunks ≤180 bytes, looksLikePrinter), bluetooth.native.ts (checks TurboModuleRegistry.get('BleManager') first → message in Expo Go; Android 12+ BLUETOOTH_SCAN/CONNECT, else location; bonded devices listed too), bluetooth.ts (web: unavailable, or window.__CHIMPPOS_FAKE_BLE__ for e2e, `off` simulates a dead printer). settings.ts AsyncStorage `chimppos.mobile.printer.v1` {bluetooth, width, autoPrint, drawer}. index.ts: printReceipt (BT or expo-print), afterSale (auto-print/drawer on Done and OfflineDone), one job at a time, reconnect once. Settings → Receipt printer (PrinterCard). SaleDetail has Print receipt. BLE only (classic-only printers unsupported).
- Alerts (src/notifications): push.native.ts (expo-notifications loaded lazily, not in Expo Go; needs extra.eas.projectId; Android channel 'alerts'), push.ts (web; window.__CHIMPPOS_FAKE_PUSH__ and window.__chimpposPushTap for e2e). alerts.ts: AsyncStorage `chimppos.mobile.push.<company>` {token, userId, ...}; turnOn/turnOff, beforeSignOut (3 s max), refreshRegistration on start. Settings → Alerts on this phone (AlertsCard, reports.view). Tap → Overview tab.
- Development build: expo-dev-client, eas.json (development/preview/production), app.config.js adds google-services.json when present. README §"Building the phone app for your phones" (eas init, FCM V1 key via eas credentials, iOS needs Apple Developer Program). Not built or run on real hardware here (no Android SDK/Xcode); expo prebuild checked (BLE permissions, NSBluetoothAlwaysUsageDescription, aps-environment).
- Android allows plain-HTTP LAN servers (expo-build-properties usesCleartextTraffic).
- Running it: backend needs `HOST=0.0.0.0`; Expo Go's "UnexpectedServerError" log lines can be ignored.
- Verified: typecheck; 54 unit tests; web build e2e with 64 checks (`npm run build:web && npm run test:e2e`; Chromium 390×844 with fake camera footage; offline simulated with Playwright routes); Android and iOS Hermes bundles build.

## Offline sync API (backend; CLIENT_INTEGRATION_GUIDE.md §2)
- GET /sync/bootstrap; GET /sync/pull/{entity}?cursor&limit (≤ 1000; upsert, never insert); POST /sync/push {device_id, operations ≤ 100} → applied | duplicate | rejected | error | in_progress.
- sale.checkout offline: base currency only; idempotency key = client_op_id; fiscal receipts issued at sync; the sale time is client_created_at (see above).
- Rejected ops: GET /sync/operations?status=rejected, retry, dismiss; desktop Administration → Sync issues; counted in /reports/alerts.

## Reorder levels and alerts (v0.9.0)
- product_variants.reorder_level NUMERIC NULL (CHECK >= 0); a number sets, null clears, absent keeps (serde double-Option). INVALID_REORDER_LEVEL.
- Low stock = active tracked variant with 0 < total on hand <= reorder_level.
- GET /api/v1/reports/alerts (reports.view): low/out of stock, till variances, tills open long, overdue orders, slow transfers, count losses, voids today, fiscal problems, sync_rejected. scripts/alerts_test.py, 35 checks.

## Stock counts (v0.8.0)
- Tables stock_counts and stock_count_items; posted counts are final. POST /api/v1/inventory/counts (inventory.adjust), GET list and /{id}.
- Stock changes by counted − system, applied at posting; movements count_adjustment. scripts/count_test.py, 56 checks.

## Stock transfers (v0.6.0)
- stock_transfers / items / sequences; endpoints GET/POST /inventory/transfers, /{id}, /{id}/receive, /{id}/cancel. Idempotent sends; balances locked in variant order.

## Receipt printer and cash drawer (v0.5.0)
- Receipts described once as blocks (packages/core/src/receipt.ts); HTML and ESC/POS renderers. Per-computer settings `chimppos.printer.v1`. Modes: dialog, network 9100, system, device.
- Not verified: physical printers; Windows spooler; Tauri invoke end to end (installing tauri-driver was blocked).

## USD and ZiG (v0.4.0, backend/docs/CURRENCIES.md)
- Base = companies.default_currency; exchange_rates append-only; one currency per sale; stale rate → 409 EXCHANGE_RATE_CHANGED; credit sales base only; tills count each currency.

## VAT and ZIMRA fiscalisation (backend/docs/FISCALISATION.md)
- VAT A 15.5%, B 0%, C exempt; prices include VAT. Fiscal modes: simulation, zimra_test, zimra_production (FDMS spec v7.2). Not yet tested against ZIMRA.

## Money rounding
- Lines are whole cents, half away from zero. Partial returns refund whole cents; the last return gets the remainder.

## Demo data (scripts/seed-demo.mjs)
- `npm run seed:demo`; password ChimpDemo-2026! for owner, manager, chipo, tinashe. Development databases only.

## Backend notes and gotchas
- checkout returns the Sale; register_id only with cash; a void refunds the full total and sets status cancelled; no GET /customers/{id}; only the owner holds customers.credit by default; minimum password 15; opening a shift is POST /cash-registers/{id}/sessions; /reports/cash/sessions has no status filter.
- Dev sandbox: /home/claude/up.sh restarts Postgres and the backend; disk is limited.
- How the user gets changes: `git am -3` patches onto their single "first commit" (v0.7.0). Delivered after that: stock, owner, offline, offline-sale-time, mobile-complete (v0.11.0), printing-alerts (v0.12.0), web-hosting (v0.13.0). Their root package-lock.json gets local changes from npm install, which blocks git am: they stash it first (told them to commit after npm install).

## Verified on PostgreSQL 16
- Backend: cargo test and the smoke, offline-sync (incl. sale time), auth, concurrency, currency, transfer, count, alerts, push and web suites (run_all_tests.sh).
- Desktop: typecheck; 43 core and 29 desktop tests; 126 browser checks (incl. offline 12). Web: 11 browser checks.
- Mobile: typecheck, 56 unit tests, 67 browser checks; Android and iOS bundles build.
