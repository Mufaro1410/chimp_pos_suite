# ChimpPOS: repo structure and status (updated 9 Dec 2026, v0.21.0)

One git repo with separate apps. The backend's history (from its first commit to "fixed password token warning") is kept under backend/.

```
chimppos/
├── backend/        Rust · Axum · SQLx · PostgreSQL (standalone Cargo project)
├── desktop/        React 18 · TypeScript · Tauri (npm workspace member, package @chimppos/desktop, v0.21.0)
├── mobile/         Expo SDK 58 · React Native 0.88 · React 19 (separate npm project, @chimppos/mobile 0.18.0)
├── packages/core/  shared TS: API client, sessions/refresh tokens (optional offline resume), typed endpoints
│                   (incl. sync bootstrap/pull/push), money maths, VAT maths, receipt descriptions (sale,
│                   offline, credit note, Z), ESC/POS encoder (escpos namespace, moved from desktop in v0.12.0),
│                   payment labels, error messages, connect codes
├── scripts/setup_local_db.sh   creates role shop_backend_user / db chimp_pos_dev
├── scripts/seed-demo.mjs       demo shop with a month of trading in USD and ZiG (npm run seed:demo)
├── web/            the web app (v0.21.0): desktop/src built for the browser (web/vite.config.ts merges desktop's config, root ../desktop, VITE_TARGET=web), served by the backend from WEB_DIR
└── Dockerfile      server + web app in one image (context = repo root; .dockerignore excludes .env, mobile, src-tauri)
```

## Learning docs written for the user (Claude Docs)
- ChimpPOS — The Complete System Guide: https://claude.ai/artifact/NnuRiLNXKk8zeJjA1Sx1Fc (architecture diagram, stack, concepts, backend, core, apps, offline, security, hosting, tests, config, workflow, glossary).
- ChimpPOS — Tax and ZIMRA Fiscalisation Explained: https://claude.ai/artifact/2CHw2zFS56vQpiWvRW9UaN (VAT basics with Zimbabwe 15.5% from 1 Jan 2026, ChimpPOS VAT model, fiscalisation concepts, receipt-life diagram, connecting to ZIMRA, tables, API, currencies, troubleshooting). Updated for per-branch devices.

## Desktop app: feature complete for the current backend
- Selling: Sell (till, with a USD/ZWG switch), Sales history (returns, refunds, voids, drafts), Cash registers (shifts, cash in/out, variance per currency)
- Catalogue and stock: Products (with "Reorder at" per product/variant), Categories, Stock & movements (adjustments, locations, transfers, and a Counts tab for counts posted from the phone), Purchase orders (place, receive, cancel)
- People: Customers and Suppliers with accounts (payments with allocation, credit notes, reversals, statements); supplier invoices
- Money and reports: Expenses; Reports (sales, profit, stock, purchasing, cash, VAT; CSV export)
- Tax: Settings → VAT; a VAT rate per product; VAT at the till and on receipts; Reports → VAT; Administration → Fiscalisation (one card per branch since v0.18.0)
- Currencies: Settings → Currencies (accept ZWG, set the day's rate, rate history)
- Administration: Users & roles (including custom roles), Settings, Sync issues (where rejected offline phone sales land), Audit log
- Per-computer settings: which cash register this computer is (Cash registers page; localStorage chimppos.till.<company>), and the receipt printer (Settings → Receipt printer).
- Settings → Connect a phone (v0.7.0): QR code `chimppos://connect?server=…&company=…` for the phone app; warns when the address is localhost.
- Offline selling (v0.15.0; the web app cannot): the shared engine in packages/core/src/offline (OfflineEngine(api, auth, baseUrl, companyId, deviceLabel, KeyValueStore); each idle round does a /health check so a drop shows within ~15 s). Desktop lib/session.tsx: sellsOffline() = !isWebApp(); localStorage store; resumeOffline; QueryCache/MutationCache mark on/offline; useOffline(). layout/Offline.tsx: OfflineStatus badge, OfflineBanner, WorkingOfflineCard (Settings), useMyWaiting (sign-out guard). PosPage offline: browseCatalog/findLocal tiles and Enter, register/location/units/tax rates from the copy, noteShift + shiftOpen, base currency only, customers/park/drafts disabled, saveOffline(payments, key) → engine.record + offlineReceipt → OfflineDoneDialog; PaymentDialog offline mode and "Save on this computer instead" after a NetworkError. e2e/offline.mjs 12 checks.

## Roadmap (agreed with the user)
- Done:
  - VAT report; USD + ZiG (v0.4.0); receipt printer and cash drawer (v0.5.0, not yet tried on physical hardware); stock transfers (v0.6.0);
  - phone app parts 1–3 (v0.7.0–v0.9.0), phone offline selling (v0.10.0), offline sale time, phone completion (v0.11.0);
  - Bluetooth receipt printing and push notifications (v0.12.0); web app and hosting (v0.13.0); npm run dev for web/;
  - layout fixes + phone product tiles (v0.14.0); desktop offline selling (v0.15.0);
  - phone dark mode + chimppos:// links + hosted wording (v0.16.0; app.json NOT in patches — the user's app.json has their own name/slug/projectId);
  - many shops + AWS console guide (v0.17.0, patch chimppos-many-shops-aws). The user applied it with `git apply --exclude=.gitignore` + their own .gitignore lines because the .gitignore base differed.
  - Fiscal device per branch (v0.18.0, patch chimppos-fiscal-per-branch), asked for on 8 Dec after asking whether a multi-branch business should be one company (answer: one company, branches = locations).
- To-do list doc (Claude Docs): https://claude.ai/artifact/3GRkgvnrYJ5LrW4auBaXz1 — keep it updated as items finish.
  - Staff per branch (v0.19.0, patch chimppos-staff-per-branch; phone 0.17.0), 8 Dec.
  - Phone: cashiers (no reports.view) see only today's sales; GET /sales?today=true (shop time zone) — patch chimppos-cashier-today, phone 0.17.1, 8 Dec.
  - 8 Dec: user reported the desktop/web sidebar no longer scrolls on its own and the menu button pushes the page aside (the pre-v0.14 symptoms). styles.css and layout/Shell.tsx have not changed since v0.15.0 here and the run.mjs layout checks pass, so their copy likely lacks v0.14's layout changes (the v0.14 patch got tangled with the app.json stash). Sent them the two current files to copy in.
  - 8 Dec: user asked what the apps poll; listed (engine 15 s tick: pull 5 feeds + tax rates every 60 s, /health otherwise; phone till open-shift 60 s; currencies 5 min; Overview 9 queries every 5 min while shown; shift summary 30 s; desktop dashboard 60 s, fiscal 15 s, cash summary 30 s; token refresh ~48 min). User chose (8 Dec 12:52): catalogue 5 min, health 1 min, offline sales 1 min, idle phone ≤ ~50 req/h, fiscal page 2 min, cash shift totals 3 min, page data 45 s, plus pause in background and shift check only on Sell. Done in v0.19.1 / phone 0.17.2 (patch chimppos-fewer-requests): packages/core/src/timing.ts TIMING (overridable via globalThis.__CHIMPPOS_TIMING__, which the desktop harness and mobile e2e set to the old fast pace); POST /sync/pull (several feeds + tax_rates in one request; engine uses api.sync.pullMany); engine health only after serverCheckWhenIdle (2 min) without contact (every round while offline), lastContact updated by markOnline and real engine requests; engine.pause()/resume(); phone AppState → engine pause/resume and React Query focusManager; useTill({watchShift}) only from TillScreen when the Sell tab shows. core tests/engine-timing.test.ts.
  - 8 Dec: user reported desktop 'amount owed' wrong. Cause: returns on customer sales never reduced the balance; refund dialog offered cash for unpaid account goods; voids of account sales demanded a full refund. Fixed in v0.19.2 / phone 0.17.3 (patch chimppos-customer-returns, commit 7282d6e): migration 20261208150000 view customer_sale_balances (owed = total − returned − paid_at_sale + refunded − allocated − credited) used by customer_account_balances, unpaid list, allocation/credit-note triggers; refund capped (409 REFUND_NOT_DUE); void refunds only till payments, credit notes block void (409 SALE_HAS_CREDIT_NOTES); GET /sales/{id}/account {on_account, …, outstanding_amount, money_due}; statement sale_return/sale_refund lines; desktop SalesPage + phone SaleDetail follow money_due. Test: backend/scripts/customer_account_test.py.
  - 8 Dec: user's 'Owes you $62.00' vs Receive payment '163.1' (Mbare Clinic Canteen (demo)): an EFT of $101.10 (payment #4) had been recorded without allocations. Balance was right; the dialog defaulted to the unpaid-sales total. v0.19.3 (patch chimppos-apply-payments, commit 9af44e8): account adds unapplied_amount + credit_not_on_sales; POST /customers/{id}/apply-payments {unapplied_amount (must match), allocations} applies oldest payments first (unique payment/sale skipped); desktop party.tsx 'Received, not applied' stat + notice + ApplyDialog, PaymentDialog starts at the balance. Phone has no customer account screens (not changed). Diagnostic query sent: check-customer-balance.sql. Note: cargo fmt reformats the whole backend — don't run it.
  - 8 Dec evening: brand (v0.20.0 / phone 0.18.0, patch chimppos-brand, commit 909f860, binary patch). Chimp face mark (brand/mark.svg) — 9 Dec replaced by the owner's chimp (brand/source/chimp.png traced with brand/trace.py, potracer; fur #a04a12, face #f3a224, glints #fde3a7; commit 79dad45, patch chimppos-brand-chimp) on brand blue #1d6fdc (gradient #2b80ec→#1a62c6); brand/make.py builds every icon (rsvg-convert + Pillow; `npx tauri icon app-icon.png` in desktop/ for the Tauri set) and Play Store screenshots from mobile/e2e/screens. Desktop: index.html inline animated splash (pop, nod, blink, dots) faded by src/splash.ts (min 1.3 s; skipped when navigator.webdriver or reduced motion); favicon.svg, manifest, privacy.html in desktop/public (served by the web app at /privacy.html); layout/Brand.tsx SidebarBrand (shop logo or chimp + shop name) and Settings → Logo card. Backend: company_logos table (migration 20261209090000), GET /shop/logo on the identity router (any signed-in user), PUT/DELETE settings.manage, /me company.logo_version; shop_logo_test.py. Phone: assets replaced (Expo template icons were still in use), app.config.js sets name ChimpPOS, icon, adaptive icon (bg #1d6fdc), expo-splash-screen plugin (added dependency ~58.0.15); src/components/ChimpMark.tsx (react-native-svg) + Splash.tsx (animated hand-over); dark palette = desktop's; eas.json appVersionSource remote, production app-bundle autoIncrement, submit to internal track. Play listing checklist brand/play-store/README.md.
  - 9 Dec: reports and dashboard per branch (v0.21.0, patch chimppos-branch-reports, commit 6868ca8). ReportQuery #[serde(skip)] branches + every_branch set by handlers/reporting.rs scope(): location_id (403 LOCATION_NOT_ALLOWED if not may_use) else auth.branch_filter(). Every query uses ($n::bigint[] IS NULL OR col=ANY($n)): sales/payments/returns/refunds/voids/profit/VAT by the sale's location; stock/movements/counts by location; cash by register location; goods receipts by gr.location_id. POs and supplier invoices have no location: purchasing/summary flag orders_and_invoices_are_whole_business; tax/vat per branch = output only, vat_payable null, input_is_whole_business_only; alerts overdue_orders only when every_branch. Dashboard/alerts return location_ids. Desktop lib/branch.tsx useReportBranch (localStorage chimppos.reportBranch.<company>) + BranchPicker on Reports (BranchCtx into useReport) and Dashboard. Phone Overview: chips 'All branches' + each branch when >1 active, default = phone register's branch. Tests: branch_reports_test.py (in run_all_tests.sh), admin.mjs step, phone step M18b. Phone package version not bumped (user's mobile/package.json differs; avoid touching it in patches).
  - 9 Dec: Supabase as database only (user's choice: Frankfurt eu-central-1, server later in AWS Frankfurt, starts empty). Patch chimppos-supabase (commit a59d077): utils/database_url.rs connect_options (local hosts as given; remote → TLS require, refuses sslmode disable/allow and port 6543 transaction pooler; logs target without password); main.rs ENV_FILE picks settings file; backend/.gitignore .env.* (!.env.example); run_all_tests.sh + seed-demo.mjs refuse non-local DB/server unless ALLOW_HOSTED_TESTS=1 / --allow-hosted; docs/SUPABASE.md; AWS.md note (Frankfurt, skip RDS). Verified with local PG ssl=on + /etc/hosts db.test + non-superuser owner db: 36 migrations + all suites (auth_test needs log path arg; platform_test needs DATABASE_URL env for CLI). Sandbox Postgres now has ssl=on (throwaway cert).
  - 11 Dec: trial with customers (demo data only; production later). User chose AWS Frankfurt + their Supabase project. Patch chimppos-trial (commit 159ce70): scripts/demo-profiles.mjs (hardware, clothing, onestop) + seed-demo --kind (minimart default), opts.qty per item, PROFILE basket/payments/salesPerDay/rent/wages; migration 20261211090000 metre unit 'm'; docs/TRIAL.md (AWS.md steps 1,2,4,5,6 in eu-central-1, skip RDS, seed from user's computer with --allow-hosted --api --db --password, then ALLOW_REGISTRATION=false; hand-over table; shops suspend/resume). Local check: hardware ~$39k/month, margin 19%; menswear ~$27k, 40%; one stop ~$9k, 20%; no negative stock. Earlier: user's DB password was wrong (fixed). Advised: trial shops not carried into production (fresh shop); 'copy setup from trial shop' offered, not built.
  - Layout report: the user's repo HAS the v0.14 commit (64556fe) and the CSS line, so it's not a missing patch. Asked what they run (Tauri on Linux = WebKitGTK, which I can't test here: Playwright WebKit download is blocked) and window width; the wide-window button intentionally pushes the page.
- Next: two-step sign-in (TOTP; explained to the user: owners/admins required on hosted, managers suggested, cashiers optional; backup codes; operator CLI to switch off). Later AWS Terraform; billing for shops.
- Discussed, not scheduled: moving pure calculations (money, VAT, receipts, ESC/POS) into a shared Rust crate (WASM for desktop/web, uniffi for phone; costs Expo Go). Cheaper first step offered: backend-generated test vectors checked by core tests.

## Staff per branch (v0.19.0)
- Migration 20261208120000_staff_per_branch.sql: users.all_locations (default true) + user_locations(company_id, user_id, location_id, assigned_by). PUT /users/{id}/locations {all_locations, location_ids} (users.manage via the generic PUT /users/ rule); not for yourself; ≥1 active branch; ManagedUser has all_locations + location_ids.
- AuthUser.locations: Option<Vec<i64>> loaded in auth_middleware (one query with ARRAY(...)); may_use(), branch_filter().
- utils/branch.rs: check_path (called in permission_middleware after the permission check; parses /sales/{id}…, /sales/returns/{id}…, /cash-registers/{id}…, /cash-sessions/{id}…, /inventory/transfers/{id}[/receive|/cancel], /inventory/counts/{id}; no queries for unrestricted users; missing record → let handler 404); require / require_tuple for bodies (create/update sale, adjustments, transfer create (from; receive_now also to), counts, PO receive, create register); of_user for sync.
- Lists filtered: /locations (?all=true = every location, for transfer destinations), /cash-registers, /inventory/stock, /inventory/movements, /sales, /inventory/transfers (from or to), /inventory/counts; query structs have #[serde(skip)] branches. Sync pull filters locations/registers/stock; push execute rejects sale.checkout/stock.adjust/cash.movement at other branches (LOCATION_NOT_ALLOWED, non-retryable; manager retry works if they work there).
- NOT limited: purchase orders list, fiscal pages. Reports/dashboard per branch done in v0.21.0 (see below).
- Desktop: UsersPage BranchesCard ("Works at" Every branch / Only these branches + checkboxes; hidden for yourself) and Branches column (when >1 location); PosPage uses only listed registers online (copy only when the list can't load) and falls back to default-or-first listed location; TransfersTab and phone TransfersScreen destinations from api.locations.listAll().
- Also fixed: fiscal device/day POSTs accept an empty body with a JSON content type (v0.18.0 used Option<Json> and broke the phone e2e helper); close_day retries up to 10×300 ms while the worker holds the device lock (was flaky).
- Tests: scripts/branch_staff_test.py in run_all_tests.sh; desktop admin.mjs 19 checks (A7-user-branches screenshot).

## Fiscal device per branch (v0.18.0)
- Migration 20261208090000_fiscal_device_per_branch.sql: fiscal_devices.location_id NOT NULL + FK (location_id, company_id) → inventory_locations; backfill = branch with most of the device's receipts, else default location; uq_fiscal_devices_active is now (company_id, location_id) WHERE active. Checked on the sandbox DB (80 active devices backfilled, none mismatched).
- issue.rs active_device(tx, company, sale_id): device of the sale's location (returns/voids use the original sale's location). No device there → not fiscalised.
- admin.rs: BranchRequest {location_id?} body on POST /fiscal/devices/simulation, /devices/retire, /days/close (Option<Json>); ZimraRegistration.location_id. Setup with no location → default location; retire/close with no location → the only device, else 409 "choose the branch". Same ZIMRA device ID on two active branches refused. Simulated device takes the location's name and address. /fiscal/status → {enabled, device_count, branches:[{location_id, location_name, location_code, is_default, location_active, device|null}]} + first device's fields at the top level (older clients). days/receipts accept location_id and return location_id/location_name; Z report and /sales/{id}/fiscal include location_id. sync_now covers every device.
- Core: FiscalDeviceStatus, FiscalBranch; FiscalStatus extends Partial<FiscalDeviceStatus>. api.fiscal.setupSimulation/retire/closeDay({location_id}).
- Desktop FiscalPage: IntroCard ("Not set up") when no device; BranchCard per branch (data-testid fiscal-branch-<id>; Start simulation / Register a ZIMRA device… per branch; DeviceDetails with Printed branch); Send now in the page header; Branch filter + column when >1 branch.
- Tests: scripts/fiscal_branch_test.py (in run_all_tests.sh); desktop e2e fiscal.mjs now 20 checks (Branches section). Mobile unchanged (types only).

## Many shops / AWS (v0.17.0)
- services/platform_service.rs + CLI `chimpPOS_backend shops list [search] | suspend <id> [reason] | resume <id>` (no web endpoint on purpose). Suspend: companies.status='suspended', status_reason, status_changed_at (migration 20261130120000), revokes refresh_tokens. Login after a correct password → 403 SHOP_SUSPENDED with reason.
- Sign-up limit: SIGNUPS_PER_HOUR (prod 5, dev 10000) per IP, 429 SIGNUP_RATE_LIMITED.
- AWS: backend/docs/AWS.md console guide; backend/deploy/aws/docker-compose.yml (migrate, api, caddy) + .env.aws.example; .env.aws/.env.production git-ignored. ~$70–80/month. Not run here (no AWS access).
- scripts/platform_test.py (14 checks).
- Waiting on others: ZIMRA test environment (user's device ID, serial, activation key — now one per branch); Windows installer (CI + code signing).
- Smaller items: barcode labels, ZiG offline, adding tax/fiscal/currency/transfer/count/alerts endpoints to openapi.yaml (fiscal endpoints are documented only in FISCALISATION.md), clippy warnings, auto-update.

## Web app and hosting (v0.13.0)
- isWebApp() (= !Tauri && VITE_TARGET==='web'); baseUrl = location.origin; `?shop=<uuid>` link; cookie sessions (web_session.rs; chimppos_session HttpOnly SameSite=Strict Path=/api/v1/auth); web_app.rs fallback_service with CSP; registration closed in production unless ALLOW_REGISTRATION=true.
- Deploy: root Dockerfile; backend/docker-compose.yml; Caddyfile(.docker); DEPLOYMENT.md §3c. Docker Hub blocked in the sandbox.
- Tests: web_test.py; web/e2e/web.mjs 12 checks.

## Push notifications for alerts (backend, v0.12.0)
- push_devices, push_alert_state, push_company_state; notification_service.rs worker every PUSH_CHECK_SECONDS (300) → Expo (EXPO_PUSH_URL). scripts/push_test.py needs the server started with EXPO_PUSH_URL=http://127.0.0.1:18765/push.

## Phone app (mobile/, v0.16.0)
- Not in the npm workspace (React 19); uses packages/core via file:../packages/core. `npx expo install` fails in the sandbox; Expo CLI needs EXPO_OFFLINE=1 CI=1.
- Tabs: Overview, Sell, Sales, Stock. Wide till ≥ 700 pt. Dark palette from Appearance. chimppos://connect links. BLE printing (react-native-ble-manager; not in Expo Go). Push via expo-notifications (not in Expo Go). Offline selling with the shared engine.
- Verified: typecheck, 56 unit tests, 68 browser checks (at v0.16.0).

## Offline sync API (backend; CLIENT_INTEGRATION_GUIDE.md §2)
- /sync/bootstrap, /sync/pull/{entity}, /sync/push (applied | duplicate | rejected | error | in_progress). Offline sale.checkout: base currency only; fiscal receipt at sync (by the sale location's device); sale time = client_created_at within limits.

## Registers (explained to the user 8 Dec)
- cash_registers belong to one location (unique code per location); cash_register_sessions: one open per register (uq_cash_sessions_one_open_per_register); cash payments need register_id with an open session at the sale's location (CASH_SESSION_NOT_OPEN / CashRegisterRequired); the device stores its register locally.

## Other modules (brief)
- Reorder levels and alerts (v0.9.0; /reports/alerts; alerts_test.py). Stock counts (v0.8.0; count_test.py). Stock transfers (v0.6.0; transfer_test.py). Receipt printer and cash drawer (v0.5.0; not verified on physical printers; tauri-driver install was blocked). USD and ZiG (v0.4.0; CURRENCIES.md).
- VAT and ZIMRA fiscalisation (FISCALISATION.md): A 15.5%, B 0%, C exempt; modes simulation, zimra_test, zimra_production (FDMS v7.2). Not yet tested against ZIMRA. Private key stored in fiscal_devices.private_key_pem.
- Money rounding: lines whole cents; banker's rounding in VAT maths (core money.ts ROUND_HALF_EVEN).
- Demo data: `npm run seed:demo`; password ChimpDemo-2026! for owner, manager, chipo, tinashe. Development databases only.

## Backend notes and gotchas
- checkout returns the Sale; register_id only with cash; a void refunds what was paid at the till (customer sales: only that; the account part is cancelled); minimum password 15; opening a shift is POST /cash-registers/{id}/sessions.
- axum's own JSON body rejections are plain text (not the {error} shape); test helpers must tolerate that.
- Dev sandbox: /home/claude/up.sh restart (Postgres + backend; set EXPO_PUSH_URL for the push suite; WEB_DIR for the web suite). Chromium at /opt/pw-browsers/chromium-1243/chrome-linux64/chrome.
- How the user gets changes: `git am -3` patches; repo folder chimp-pos-ultra. Keep package-lock.json and mobile/app.json out of patches (version bumps in package-lock are left for their npm install).

## Verified on PostgreSQL 16 (v0.19.2)
- v0.19.2: run_all_tests.sh ALL SUITES PASSED (incl. customer_account_test); 46 core + 29 desktop unit tests; desktop browser suites run 27, buying 13, admin 19, fiscal 20, currency 11, transfers 8, offline 12, selling 21; web 12; phone 57 unit + 68 browser.
- Backend: cargo test; all API suites incl. fiscal_branch_test and branch_staff_test (run_all_tests.sh: ALL SUITES PASSED).
- Desktop: typecheck; 43 core and 29 desktop tests; 131 browser checks in 8 suites. Web: 12 browser checks.
- Mobile: typecheck, 56 unit tests, 68 browser checks.
