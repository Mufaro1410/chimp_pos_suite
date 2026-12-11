# The ChimpPOS trial: demo shops for testing with customers

A test setup, separate from production later: the ChimpPOS server on one small AWS server in **Frankfurt**,
the data in your **Supabase** project (also Frankfurt), and one demo shop per kind of business, each with a
month of made-up trading so customers can try everything at once.

```
 Customers' computers, phones, browsers ──HTTPS──▶  EC2 in Frankfurt (eu-central-1)  ──TLS──▶  Supabase (Frankfurt)
                                                    ChimpPOS server + web app + Caddy
```

| Kind (`--kind`) | Shop | What is in it |
|---|---|---|
| `hardware` | Demo: Chimp Hardware & Building Supplies | Cement, bricks, steel, roofing, plumbing, electrical, paint, tools; nails by the kg, cable, pipe and rope by the metre; builders and contractors on account |
| `clothing` | Demo: Chimp Menswear | Shirts, trousers, suits, shoes, accessories in sizes and colours (each size is its own item with its own stock); a corporate uniform account |
| `onestop` | Demo: Chimp One Stop | Groceries, household, a little hardware, school wear, stationery, phone accessories; zero-rated and exempt VAT items |
| `minimart` | Demo: Chimp Mini Mart | The original grocery demo |

Every demo shop has: 4 users (owner, manager, two cashiers), 2 tills, suppliers with purchase orders and
invoices, customers with accounts, about a month of sales, returns, voids, expenses and cash shifts in USD and
ZiG, VAT, and fiscal receipts from the built-in **simulator**. Today both tills are open.

Before you start, tell each customer plainly:
- It is **demo data**: the products, prices, customers and sales are made up.
- Receipts are **not legal fiscal receipts**: fiscalisation runs in simulation (ChimpPOS is not connected to ZIMRA yet).
- The trial shop is for trying things. When they go live they get a **new, clean shop** (their trial data is not carried into it).

## 1. Supabase

Use your existing project (Frankfurt). Check two things:
- **Project Settings → Data API**: off.
- **Connect → Session pooler**: copy the string (port **5432**); you need it twice below.

The Free plan is fine for a trial; it pauses after a week with no use, so a trial nobody touches for a week
needs **Restore** in the dashboard. Move to Pro before real shops (backups). The trial holds demo data only, so the S3
backups in [BACKUPS.md](BACKUPS.md) can wait until real shops; the `backup` container then keeps copies on the
server's own disk.

## 2. The server on AWS

Follow [AWS.md](AWS.md) steps **1, 2, 4, 5 and 6** with these changes:

- **Region: Europe (Frankfurt), `eu-central-1`** everywhere (it needs no opt-in). Not Cape Town.
- **Skip step 3 (RDS)** and the `CREATE ROLE … CREATE DATABASE` part of step 6: Supabase is the database.
- In step 2 only the `chimppos-web` security group is needed.
- Instance **t4g.medium** as in the guide (building ChimpPOS needs the memory).
- `.env.aws` in step 6:

```
API_DOMAIN=pos-trial.yourdomain.co.zw
DATABASE_URL='postgresql://postgres.<project-ref>:<password>@aws-1-eu-central-1.pooler.supabase.com:5432/postgres'
JWT_SECRET=<openssl rand -base64 48>
ALLOW_REGISTRATION=true
SIGNUPS_PER_HOUR=5
DB_MAX_CONNECTIONS=10
```

Start it as in step 6. `docker compose --env-file .env.aws logs api | grep Database` shows
`Database: aws-1-eu-central-1.pooler.supabase.com:5432/postgres (hosted, over TLS)`, and
`https://pos-trial.yourdomain.co.zw/health` answers `{"status":"ok","database":"connected"}`.

## 3. Make the demo shops (from your computer)

From the repo root on your computer (needs Node and `psql`; the history step writes dates with `psql`
straight into Supabase). Give every shop its **own password** and write it down:

```bash
export DB='postgresql://postgres.<project-ref>:<password>@aws-1-eu-central-1.pooler.supabase.com:5432/postgres'
export API=https://pos-trial.yourdomain.co.zw

node scripts/seed-demo.mjs --kind hardware --allow-hosted --api $API --db "$DB" --password '<password 1>'
node scripts/seed-demo.mjs --kind clothing --allow-hosted --api $API --db "$DB" --password '<password 2>'
node scripts/seed-demo.mjs --kind onestop  --allow-hosted --api $API --db "$DB" --password '<password 3>'
```

Each takes a few minutes from Harare (every step crosses to Frankfurt) and ends with the shop's **Company
ID**: copy it. `--name "Demo: Mbare Hardware"` gives a shop its own name, for example one per customer.
Running a kind again always makes another, separate shop.

Then close sign-up, so only your shops exist: set `ALLOW_REGISTRATION=false` in `.env.aws` and on the server
run `docker compose --env-file .env.aws up -d api`.

## 4. Hand a shop to a customer

| They use | How they get in |
|---|---|
| **Web app** (nothing to install) | `https://pos-trial.yourdomain.co.zw/?shop=<Company ID>` |
| **Desktop app** | Install it, then **Server address** `pos-trial.yourdomain.co.zw` and the **Company ID** |
| **Phone app** | In the desktop or web app: **Settings → Connect a phone**, scan the code with the phone |

Users: `owner`, `manager`, `chipo`, `tinashe` (cashiers), all with that shop's password. Ask the customer
to change the owner's password on first sign-in (the user menu, top right → **Change password**).

Good things to show:
- **Owner:** Dashboard, Reports (sales, profit, stock value, VAT), the phone's Overview and alerts.
- **Cashier:** Sell, Cash registers (shift totals), returns and voids.
- **Hardware:** sell 2.5 kg of nails, 25 m of cable, 10 bags of cement on a builder's account.
- **Clothing:** the same shirt in several sizes and colours, each with its own stock and barcode.
- **One stop:** a mixed basket with zero-rated and exempt items, and the VAT report.
- Unplug the network on the desktop app and keep selling (offline sales), then plug it back.

## 5. During the trial

On the server, from `~/chimppos/backend/deploy/aws` (`alias dc='docker compose --env-file .env.aws'`):

```bash
dc exec api chimpPOS_backend shops list                          # the shops, sales in the last 30 days
dc exec api chimpPOS_backend shops suspend <Company ID> trial ended  # stops sign-in, keeps the data
dc exec api chimpPOS_backend shops resume <Company ID>           # lets them back in
```

Updating ChimpPOS during the trial: `cd ~/chimppos && git pull && cd backend/deploy/aws && dc up -d --build`
(new migrations run by themselves).

Collect feedback as you go: what they looked for and could not find, what was slow, what they would need to
switch from their current system.

## 6. After the trial

- Production gets its **own** Supabase project (Pro, with Point-in-Time Recovery) and its own server and
  domain; this trial setup can then be stopped (AWS.md, *Stopping everything*) or kept for demos.
- Never run the test suites against either. Never run the demo seed against production.
