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
| `groceries` | Demo: Chimp Groceries | Mealie meal, bread, milk, fresh produce, drinks, household (the original `minimart` demo) |
| `coffee` | Demo: Chimp Coffee House | Coffees, teas, smoothies and sandwiches **made to order** (no stock kept for them), pastries and cakes on the shelf, coffee beans to take home; office accounts |
| `bolts` | Demo: Chimp Bolts & Nuts | Bolts, nuts, washers by the piece, the box or the kilo; screws by the box, threaded rod, anchors, tools; engineering firms and a mine on account |
| `books` | Demo: Chimp Books | School books, novels, children's books, stationery, book vouchers; schools on account |
| `gifts` | Demo: Chimp Gifts & Crafts | Cards, wrapping, candles, frames, Zimbabwean crafts, toys, hampers, gift vouchers; corporate gift accounts |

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
API_DOMAIN=app.chimppos.com
DATABASE_URL='postgresql://postgres.<project-ref>:<password>@aws-1-eu-central-1.pooler.supabase.com:5432/postgres'
JWT_SECRET=<openssl rand -base64 48>
ALLOW_REGISTRATION=true
SIGNUPS_PER_HOUR=5
DB_MAX_CONNECTIONS=10
```

Start it as in step 6. `docker compose --env-file .env.aws logs api | grep Database` shows
`Database: aws-1-eu-central-1.pooler.supabase.com:5432/postgres (hosted, over TLS)`, and
`https://app.chimppos.com/health` answers `{"status":"ok","database":"connected"}`.

## 3. Make the demo shops (from your computer)

From the repo root on your computer (needs Node and `psql`; the history step writes dates with `psql`
straight into Supabase). Give every shop its **own password** and write it down:

```bash
export DB='postgresql://postgres.<project-ref>:<password>@aws-1-eu-central-1.pooler.supabase.com:5432/postgres'
export API=https://app.chimppos.com

node scripts/seed-demo.mjs --kind hardware --allow-hosted --api $API --db "$DB" --password '<password 1>'
node scripts/seed-demo.mjs --kind clothing --allow-hosted --api $API --db "$DB" --password '<password 2>'
node scripts/seed-demo.mjs --kind onestop  --allow-hosted --api $API --db "$DB" --password '<password 3>'
```

`--from 2026-11-01` fills every day from 1 November to today instead of the last 30 days (a few shops are
closed on some Sundays, as real ones are). Each takes a few minutes from Harare (every step crosses to Frankfurt) and ends with the shop's **Company
ID**: copy it. `--name "Demo: Mbare Hardware"` gives a shop its own name, for example one per customer.
Running a kind again always makes another, separate shop.

Then close sign-up, so only your shops exist: set `ALLOW_REGISTRATION=false` in `.env.aws` and on the server
run `docker compose --env-file .env.aws up -d api`.

### A clean shop for a client to trade in for real

For a client who will enter their own sales, use `--setup-only`: the shop gets the products, opening stock,
suppliers, sample customers, staff users and two tills of its kind, and **no made-up sales**. It needs no
database access, so it's quick:

```bash
node scripts/seed-demo.mjs --kind coffee --setup-only --allow-hosted --api https://app.chimppos.com \
  --name "Rumbi's Coffee" --owner "Rumbidzai Chari" --email rumbi@example.com --password '<a password of 15+ characters>'
```

`--owner` and `--email` are the client's own (password resets go to that email). Kinds: `groceries`,
`onestop`, `hardware`, `clothing`, `coffee`, `bolts`, `books`, `gifts`. The client then edits or deletes the
sample products, or replaces them with their own list (**Products → Import** takes an Excel file).

## 4. Hand a shop to a customer

| They use | How they get in |
|---|---|
| **Web app** (nothing to install) | `https://app.chimppos.com/?shop=<Company ID>` |
| **Desktop app** | Install it, then **Server address** `app.chimppos.com` and the **Company ID** |
| **Phone app** | In the desktop or web app: **Settings → Connect a phone**, scan the code with the phone |

Users: `owner`, `manager`, `chipo`, `tinashe` (cashiers), all with that shop's password. Ask the customer
to change the owner's password on first sign-in (the user menu, top right → **Change password**).

Good things to show:
- **Owner:** Dashboard, Reports (sales, profit, stock value, VAT), the phone's Overview and alerts.
- **Cashier:** Sell, Cash registers (shift totals), returns and voids.
- **Hardware:** sell 2.5 kg of nails, 25 m of cable, 10 bags of cement on a builder's account.
- **Clothing:** the same shirt in several sizes and colours, each with its own stock and barcode.
- **One stop:** a mixed basket with zero-rated and exempt items, and the VAT report.
- **Coffee shop:** a busy counter: cappuccinos and toasted sandwiches (made to order, never "out of stock") next to croissants that are counted.
- **Bolts & nuts:** 40 M10 bolts, a box of 100, and 1.5 kg of washers on one sale; a mine workshop's account.
- **Books / gifts:** school orders on account at the start of term; vouchers (exempt) and gift wrap.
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
