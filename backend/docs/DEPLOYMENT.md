# ChimpPOS deployment & operations

Tested in development: build, migrations from scratch, all four test suites, production-mode config checks, HSTS/CORS/rate-limit,
TLS to PostgreSQL, backup → restore → boot. **Not tested here:** the Docker files, systemd unit and Caddy config (no Docker/systemd in the test environment) – do one dry run on a staging machine first.

## 1. What you need
* A Linux server (1 vCPU / 1 GB is enough for one shop), PostgreSQL 15+ (managed or local), a domain name, a reverse proxy that does HTTPS (Caddy config included).
* Rust ≥ 1.85 only to build; the result is one binary (~10 MB). Migrations are embedded in it.

## 2. Configuration (environment variables)
| Variable | Default | Notes |
|---|---|---|
| `APP_ENV` | development | `production` turns on safety checks (below), HSTS and the strict rate limit |
| `DATABASE_URL` | – | add `?sslmode=require` for remote/managed databases (TLS is built in) |
| `JWT_SECRET` | – | ≥ 32 chars, not a placeholder. `openssl rand -base64 48`. **Changing it signs everyone out** |
| `CORS_ALLOWED_ORIGINS` | allow all (dev) | **required in production**, comma separated, no `*`. Tauri: `tauri://localhost,http://tauri.localhost` |
| `HOST` / `PORT` | 127.0.0.1 / 3000 | keep `127.0.0.1` when the proxy is on the same machine |
| `TRUST_PROXY` | false | `true` only if your proxy sets `X-Forwarded-For` and is the only way in; used for per-client rate limiting |
| `RUN_MIGRATIONS` | false | `true` applies migrations at start; prefer `chimpPOS_backend migrate` |
| `JWT_TTL_SECONDS` / `REFRESH_TTL_DAYS` | 3600 / 30 | access / refresh lifetime |
| `AUTH_RATE_LIMIT_PER_MINUTE` | 30 prod, 600 dev | per client IP, login/refresh/reset endpoints |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_LOCKOUT_MINUTES` | 5 / 15 | per-account lockout |
| `DB_MAX_CONNECTIONS` | 10 | statement timeout 30 s and idle-in-transaction timeout 60 s are always applied |
| `ANALYZE_INTERVAL_SECONDS` | 300 | planner-statistics refresh (see §7) |
| `SYNC_RETENTION_DAYS` | 90 | applied/dismissed offline-journal rows older than this are purged; rejected ones are never purged |
| `LOG_FORMAT` / `RUST_LOG` | text / `warn,chimpPOS_backend=info,tower_http=info` | `json` for log shippers |
| `PASSWORD_RESET_DELIVERY` | (off) | `log` is development only and is **refused in production** |
| `WEB_DIR` | (none) | folder with the built web app (`web/dist`); served at every path that is not the API. The Docker image sets it |
| `ALLOW_REGISTRATION` | false | in production only the first shop can register itself; `true` lets anyone who reaches the server create a shop |
| `PUBLIC_BASE_URL` | – | the server's public address (fiscal receipt QR codes) |
| `PUSH_NOTIFICATIONS` / `PUSH_CHECK_SECONDS` / `EXPO_ACCESS_TOKEN` | on / 300 / – | alerts on the owner's phone, through Expo's push service (needs outbound HTTPS) |

In production the server refuses to start if: `JWT_SECRET` is short or looks like a placeholder, `CORS_ALLOWED_ORIGINS` is empty or contains `*`, or reset delivery is `log`.

## 3a. Docker Compose
```
cp .env.production.example .env.production    # fill in POSTGRES_PASSWORD, JWT_SECRET, CORS_ALLOWED_ORIGINS, API_DOMAIN
docker compose --env-file .env.production up -d --build
```
Order: db → `migrate` (one-shot) → api → caddy (automatic HTTPS on 80/443). Only Caddy is published.

## 3b. Bare metal / VM (systemd + Caddy)
```
cargo build --release                         # on the server or a CI box
sudo useradd --system --no-create-home chimppos
sudo install -m755 target/release/chimpPOS_backend /opt/chimppos/
sudo install -d -m750 -o root -g chimppos /etc/chimppos
sudo cp .env.production.example /etc/chimppos/chimppos.env   # edit; chmod 640
sudo cp deploy/chimppos.service /etc/systemd/system/ && sudo systemctl enable --now chimppos
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile                # set your domain; reload caddy
```
The unit runs `migrate` before every start, so an upgrade is: replace the binary, `systemctl restart chimppos`.

## 3c. Hosting a shop on the internet (owner from anywhere, tills at the shop)
For **AWS with many shops** (RDS for the database, shops signing up themselves), follow `docs/AWS.md` instead.

What you get: `https://pos.yourshop.co.zw` opens ChimpPOS in any browser; the desktop tills and the phones
connect to the same address over the internet.

1. **A server.** A small Linux VM (Ubuntu 24.04, 1–2 vCPU, 2 GB RAM, 25 GB disk) is enough for a shop. Pick a
   provider with a data centre close to the shop (South Africa is closest for Zimbabwe), so the till stays quick.
   Open ports 22, 80 and 443 only. Install Docker (`curl -fsSL https://get.docker.com | sh`).
2. **A domain.** Point an `A` record (e.g. `pos.yourshop.co.zw`) at the server's IP address.
3. **Configuration.** On the server, with this repository checked out:
   ```
   cd backend && cp .env.production.example .env.production
   ```
   Set `POSTGRES_PASSWORD` and `JWT_SECRET` (`openssl rand -base64 48` for each) and `API_DOMAIN=pos.yourshop.co.zw`.
   `CORS_ALLOWED_ORIGINS` can stay unset: the web app is on the same address, and the default covers the desktop app.
4. **Start it:** `docker compose --env-file .env.production up -d --build` (the first build takes a while).
   Caddy gets the HTTPS certificate by itself. Check `https://pos.yourshop.co.zw/health`.
5. **The shop.** Either open `https://pos.yourshop.co.zw` and register the shop there (only the first shop can,
   see `ALLOW_REGISTRATION`), or move an existing shop's data across (below).
6. **Connect everything.**
   * Desktop tills: on first start (or **Change server** on the sign-in screen) enter `https://pos.yourshop.co.zw`
     and the shop ID.
   * Phones: desktop **Settings → Connect a phone**, enter `https://pos.yourshop.co.zw` as the address, scan the code.
   * The owner: the **In a browser** link on the same page, `https://pos.yourshop.co.zw/?shop=<shop id>`.
7. **Backups** from day one (below).

**Moving an existing shop's data** from a server on the shop's network (do it after closing time; sales made on
the old server after the copy would be lost):
```
# on the old server: a copy of the database
pg_dump -Fc "postgres://shop_backend_user:<password>@127.0.0.1:5432/chimp_pos_dev" > shop.dump
scp shop.dump you@pos.yourshop.co.zw:
# on the new server, before anyone uses it
cd backend && docker compose --env-file .env.production up -d db
docker compose --env-file .env.production exec -T db pg_restore -U chimp -d chimp_pos --no-owner --clean --if-exists < ~/shop.dump
docker compose --env-file .env.production up -d --build      # applies newer migrations, starts everything
```
Then switch the tills and phones to the new address and stop the old server, so nobody sells on two servers.
Everyone signs in again (the new server has its own `JWT_SECRET`).

**Backups with Docker:**
```
# /etc/cron.d/chimppos-backup: every night at 02:30, keep 14 days, copy off the server
30 2 * * * root cd /srv/chimppos/backend && docker compose --env-file .env.production exec -T db pg_dump -U chimp -Fc chimp_pos > /var/backups/chimppos/chimppos_$(date +\%F).dump && find /var/backups/chimppos -name '*.dump' -mtime +14 -delete
```
Copy `/var/backups/chimppos` somewhere else as well (another server, or object storage with `rclone`): a backup on
the same server is lost with it. Try a restore into a scratch database once a month (`scripts/restore.sh`).

**When the shop's internet drops:** the phone app keeps selling offline and sends the sales when the connection is
back; so does the desktop till (README, "Selling offline on the desktop"). A 4G router or phone hotspot as a backup line avoids lost sales.

**Updating:** `git pull`, then `docker compose --env-file .env.production up -d --build`. Take a backup first.

## 4. First run checklist
1. `curl https://api.example.com/health` → `{"status":"ok","database":"connected"}`
2. Register the first company (`POST /auth/register`) **once**, then decide whether public registration should stay open (put it behind your proxy's allow-list or remove the route if only you create shops).
3. Run `python3 scripts/smoke_test.py https://api.example.com` against **staging**, not production (it creates throw-away companies).

## 5. Backups (do this before you have real data)
```
DATABASE_URL=postgres://… BACKUP_DIR=/var/backups/chimppos KEEP_DAYS=14 BACKUP_RSYNC_TARGET=user@other-host:/backups ./scripts/backup.sh
# cron: 30 2 * * * …/backup.sh >> /var/log/chimppos-backup.log 2>&1
```
Custom-format dump, verified after writing, rotated, optional off-site copy. **A backup on the same disk is not a backup** – set the rsync target (or copy to object storage).
**Restore drill (do it once a month):**
```
ADMIN_URL=postgres://admin@host/postgres ./scripts/restore.sh backups/chimppos_X.dump chimp_pos_restored
```
It restores into a *new* database, runs `ANALYZE`, and prints row counts. Point a staging instance at it to check the app boots.
Managed PostgreSQL with point-in-time recovery is a good complement, not a replacement for the drill.

## 6. Monitoring
* **Liveness/DB:** `GET /health` (use for the load balancer / uptime monitor).
* **Logs:** JSON lines with request id, status and latency; errors are `ERROR`-level. Grep a customer's `x-request-id`.
* **Alert on:** health failing, 5xx rate, the log line `refresh token reuse detected` (possible stolen token), `periodic ANALYZE failed`, disk > 80 %, last backup older than 26 h.
* **Offline queue health:** `SELECT status, count(*) FROM sync_operations GROUP BY 1;` – a growing `rejected` count means managers are not resolving conflicts.

## 7. Performance notes (measured)
With 2 000 products / 600–1 000 sales: list/search/report endpoints 4–150 ms, checkout p95 ≈ 120 ms under 8-way concurrency (release build), full 2 000-variant catalogue sync in 2 pages ≈ 0.05 s.
**Planner statistics:** PostgreSQL has none after a restore and stale ones after a bulk import. We measured `/inventory/stock` at 5–7 s and `/reports/sales/by-category` hitting the 30 s timeout until `ANALYZE` ran (then 9–14 ms). The server now runs `ANALYZE` at start and every 5 min, `migrate` and `restore.sh` run it too. After a **manual** bulk import run `psql -c ANALYZE`. Keep autovacuum on.

## 8. Security checklist
* HTTPS only (proxy); HSTS is sent in production. Port 3000 must not be reachable from the internet.
* Rotate `JWT_SECRET` if it leaks (everyone signs in again). Keep `.env` files out of git (`.gitignore` already excludes `.env`).
* Refresh tokens are stored hashed; reuse of a rotated token revokes the whole session. Passwords: Argon2id.
* In the web app the refresh token lives in an HttpOnly, SameSite=Strict cookie limited to `/api/v1/auth` (Secure over
  HTTPS), used only with the `X-ChimpPOS-Client: web` header, so page scripts never see it and other sites cannot use it.
  The web app's pages carry a strict Content-Security-Policy (only the server's own scripts and connections).
* Public registration is closed in production after the first shop (`ALLOW_REGISTRATION`).
* Lockout after 5 bad passwords; per-IP rate limit on public auth endpoints (needs `TRUST_PROXY=true` behind a proxy, otherwise all clients share the proxy's IP).
* Every successful write is recorded in the append-only `audit_logs` table (`GET /audit-logs`).
* Run `cargo audit` in CI and update dependencies regularly.

## 9. Runbooks
| Situation | Action |
|---|---|
| Owner forgot password / locked out, no manager available | `chimpPOS_backend reset-password <company_id> <username>` (type the new password on stdin) – clears lockout, ends all sessions |
| `VersionMissing(…)` at migrate | a migration that the database recorded is missing from this build – restore the missing file; never edit applied migrations |
| Reports/lists suddenly slow | `psql -c ANALYZE`; check autovacuum is on |
| Rejected offline operations piling up | managers use `/sync/operations` (see client guide §2.5) |
| Need to roll back an upgrade | stop the service, restore the previous binary; migrations are additive, but if a migration must be undone restore the pre-upgrade backup (take one before every upgrade) |
| Suspected token theft | `POST /auth/logout-all` for the user, reset their password via `/users/{id}/reset-password` |

## 10. Known limitations
* Password-reset **delivery** (email/SMS) is not implemented (development log delivery only).
* No two-step sign-in (one-time codes) yet: use long passwords, especially for the owner and managers.
* The Docker image and Compose stack are checked here (compose config, the web build from a clean copy), but the
  image itself has not been built here (no access to Docker Hub): do a first run on a test server.
* Rate limiting is per process; several instances each keep their own counters (the account lockout is shared via the database).
* Payment methods on customer/supplier payments: `cash, card, mobile_money, other` (no dedicated bank transfer).
* Offline sales conflict handling is manual by design (see client guide); there is no automatic stock-borrowing.
* `docs/openapi.yaml` predates the sync, expenses, session and password endpoints and has not been regenerated.
