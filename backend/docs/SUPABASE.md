# ChimpPOS with its database on Supabase

Supabase is used **only as the PostgreSQL database**. The Rust server, sign-in, permissions and everything
else stay in ChimpPOS; the apps never talk to Supabase. Development and the automated tests keep using
PostgreSQL on your own computer: the only difference is `DATABASE_URL`.

| | Your computer | Supabase staging | Supabase production |
|---|---|---|---|
| Used for | Daily work, every test suite | Trying a release on the real setup | Real shops |
| Settings file | `backend/.env` | `backend/.env.supabase-staging` | The server's environment (never in git) |
| Demo shop | `npm run seed:demo` | `--allow-hosted` | Never |
| Test suites | `scripts/run_all_tests.sh` | `ALLOW_HOSTED_TESTS=1` | Never |

## 1. Create the projects (once)

In the Supabase dashboard, **New project** (one for staging, one for production later):

- **Region:** *Central EU (Frankfurt)*, `eu-central-1`. The ChimpPOS server should run in the same region
  (AWS Frankfurt), because one sale makes many database queries and each one would otherwise cross a continent.
- **Database password:** a long random one; keep it in your password manager.
- **Data API:** switch it **off** if the form offers it. ChimpPOS does not use Supabase's REST/GraphQL API, and
  leaving it on publishes the tables in `public` to anyone with the project's public key.
- Plan: staging can be on Free (it pauses after a week without use); production on **Pro** (daily backups,
  never paused). Add **Point-in-Time Recovery** once real shops depend on it: daily backups alone can lose up to a day.
- Keep a copy outside Supabase too: the server's nightly encrypted backup to Amazon S3, [BACKUPS.md](BACKUPS.md).

If the project already exists: **Project Settings → Data API → disable** (or remove `public` from the exposed schemas).
The Security Advisor should then show no "RLS disabled" warnings for ChimpPOS's tables.

## 2. The connection string

**Connect** (top of the project) → **Session pooler** → copy the URI. It looks like:

```
postgresql://postgres.<project-ref>:<password>@aws-0-eu-central-1.pooler.supabase.com:5432/postgres
```

- **Session pooler (port 5432)** works from any network (IPv4). Use it from your computer and from a server.
- **Direct connection** (`db.<project-ref>.supabase.co:5432`) also works, but needs IPv6 or the paid IPv4 add-on.
- **Never transaction mode (port 6543).** It drops prepared statements and session locks that ChimpPOS uses
  (the fiscal worker relies on one). The server refuses to start with it and says which string to use.

The server switches on TLS by itself for any database that is not on this computer (`sslmode=require`),
and refuses `sslmode=disable`. At start-up it logs where it is connected, without the password:
`Database: aws-0-eu-central-1.pooler.supabase.com:5432/postgres (hosted, over TLS)`.

## 3. Point a server at it

Create `backend/.env.supabase-staging` (git ignores it) with the usual settings plus:

```
DATABASE_URL=postgresql://postgres.<project-ref>:<password>@aws-0-eu-central-1.pooler.supabase.com:5432/postgres
DB_MAX_CONNECTIONS=10
JWT_SECRET=<a different 64-character secret from your local one>
```

Keep `DB_MAX_CONNECTIONS` within the pooler's pool size (Database → Settings).

```bash
cd backend
ENV_FILE=.env.supabase-staging cargo run -- migrate   # creates every table in the empty database
ENV_FILE=.env.supabase-staging cargo run              # the server, using Supabase
```

`ENV_FILE` chooses the settings file; without it the server reads `.env` (your local database) as before.
Running the server on your computer against Frankfurt works but every screen is slower, because each query
travels Harare–Frankfurt and back. That is expected; once the server runs in Frankfurt it is fast.

## 4. Rules that keep the copies in step

- Tables change **only through migrations** in `backend/migrations` (they run the same way locally and on
  Supabase). Never edit tables, columns or functions in the Supabase dashboard.
- Before changing production: test the release on staging, take a backup (Database → Backups), then run
  `migrate` and update the server.
- The test suites and the demo shop refuse a database or server that is not on this computer. Staging is
  allowed when you say so (`ALLOW_HOSTED_TESTS=1`, `--allow-hosted`); production never.

## 5. Moving data later (if ever needed)

There is no data to move now: production starts empty and `migrate` creates everything. To copy a
database across later, use the same PostgreSQL major version tools:

```bash
pg_dump --format=custom --no-owner --no-privileges "<from URL>" > chimppos.dump
pg_restore --no-owner --no-privileges --dbname "<to URL>" chimppos.dump
```

## What was checked

Run in the development sandbox against a stand-in for Supabase: a fresh empty database owned by an
ordinary (not superuser) role, reached by host name over TLS. All 36 migrations applied, every API suite
passed with all connections encrypted, and the port-6543 and `sslmode=disable` settings were refused at start-up.
