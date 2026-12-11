# ChimpPOS on AWS, step by step (console)

> **Database on Supabase instead of RDS?** Follow [SUPABASE.md](SUPABASE.md) for the database, then use this
> guide with two changes: choose **Europe (Frankfurt), `eu-central-1`** everywhere instead of Cape Town (the
> server must be next to the database), and skip step 3 (RDS). `DATABASE_URL` in `.env.aws` is the Supabase
> *Session pooler* string. Without RDS the monthly cost is the EC2 server plus the Supabase plan.

This guide sets up ChimpPOS for many shops on Amazon Web Services by clicking through the AWS
console, so you see every part. Later the same setup will be written as Terraform files, so it can be
created and changed with one command.

**What you build** (the "start small" setup, all in the Africa (Cape Town) region, `af-south-1`):

```
 shops' desktops, phones, browsers
              │ HTTPS (pos.yourdomain.co.zw)
              ▼
 ┌─ EC2 server (t4g.medium, Ubuntu) ──────────────┐        ┌─ RDS PostgreSQL 16 ──────────┐
 │  Caddy (HTTPS certificates, ports 80/443)      │  5432  │  db.t4g.small, encrypted,     │
 │  ChimpPOS server + web app (Docker)            ├───────►│  automatic daily backups,     │
 └────────────────────────────────────────────────┘        │  not reachable from internet  │
                                                           └──────────────────────────────┘
```

**Cost, roughly, on demand:** EC2 t4g.medium about $31/month, RDS db.t4g.small about $30/month, disks and
backups $5–10, the public IP address about $4. About **$70–80 a month**, less with 1-year reservations
once you are sure (RDS drops to about $19). Check with the [AWS Pricing Calculator](https://calculator.aws/).

Allow about two hours the first time. Do the steps in order; each says what to write down.

---

## 1. Prepare the account (once)

1. **Protect the account.** Sign in as the root user (the email you signed up with), open your name (top
   right) → **Security credentials**, and turn on **multi-factor authentication** (an authenticator app).
   Then create an everyday sign-in: **IAM** → **Users** → **Create user** (e.g. `admin`), allow console
   access, attach **AdministratorAccess**, and turn on MFA for it too. From now on sign in as `admin`,
   not root.
2. **Switch on Cape Town.** Cape Town is an *opt-in* region: it is off until you enable it. Your name
   (top right) → **Account** → **AWS Regions** → **Africa (Cape Town)** → **Enable**. It can take a few
   minutes, sometimes hours. Then pick **Africa (Cape Town)** in the region menu (top right). Every step
   below happens in that region.
3. **Set a spending alarm.** **Billing and Cost Management** → **Budgets** → **Create budget** →
   *Monthly cost budget*, $100, your email. You are told at 85% and 100%: nothing runs up a surprise bill.

## 2. Firewalls (security groups)

**EC2** → **Security Groups** → **Create security group** (in the *default VPC*), twice:

| Name | Inbound rules | What it is for |
|---|---|---|
| `chimppos-web` | HTTP 80 from `0.0.0.0/0`; HTTPS 443 from `0.0.0.0/0`; SSH 22 from **My IP** | the server: the world reaches the app, only you reach SSH |
| `chimppos-db` | PostgreSQL 5432 from the security group `chimppos-web` | the database: only the server reaches it |

Leave the outbound rules as they are (everything allowed). If your home or office IP address changes,
edit the SSH rule again (**My IP**).

## 3. The database (RDS)

**RDS** → **Databases** → **Create database**:

- **Standard create**, engine **PostgreSQL**, version **16** (latest 16.x).
- Template **Production** is fine, but then change: **Single-AZ DB instance** (you can switch on
  Multi-AZ later, it doubles the price).
- **DB instance identifier** `chimppos-db`. **Master username** `postgres`. **Credentials management**:
  *Self managed*, a long random password. **Write it down** (password manager).
- **Instance**: *Burstable classes* → **db.t4g.small**.
- **Storage**: gp3, **20 GiB**, *storage autoscaling* on, maximum **100 GiB**.
- **Connectivity**: *Don't connect to an EC2 compute resource*, default VPC, **Public access: No**,
  existing security group **`chimppos-db`** (remove `default`).
- **Database authentication**: password.
- **Additional configuration**: initial database name *leave empty* (you create it in step 6),
  **automated backups on, 14 days**, **encryption on**, **deletion protection on**, minor version
  upgrades on, a maintenance window at night (e.g. Sunday 01:00 UTC = 03:00 in Harare).

Create it (about 10 minutes). Then open it and **write down the Endpoint**, e.g.
`chimppos-db.abc123xyz.af-south-1.rds.amazonaws.com`.

## 4. The server (EC2)

**EC2** → **Instances** → **Launch instances**:

- **Name** `chimppos-server`.
- **Image**: **Ubuntu Server 24.04 LTS**, architecture **64-bit (Arm)**.
- **Instance type**: **t4g.medium** (2 vCPU, 4 GB). Less memory is not enough to build ChimpPOS.
- **Key pair**: *Create new key pair*, `chimppos`, ED25519, `.pem`. **Keep the downloaded file safe**; it is
  the only way in by SSH.
- **Network settings** → *Select existing security group* → **`chimppos-web`**.
- **Storage**: **30 GiB gp3**.
- **Advanced details**: *Termination protection* **Enable**.

Launch. Then give it a fixed address: **EC2** → **Elastic IPs** → **Allocate Elastic IP address** →
**Associate** with `chimppos-server`. **Write down the Elastic IP.**

Let AWS restart the server by itself if its hardware fails: select the instance → **Actions** →
**Monitor and troubleshoot** → **Manage CloudWatch alarms** → alarm on *Status check failed (system)*
with action **Recover**.

## 5. Your domain

At your domain's DNS (your registrar, Cloudflare, or **Route 53** if you keep the domain at AWS), add:

| Type | Name | Value |
|---|---|---|
| A | `pos` (for `pos.yourdomain.co.zw`) | the Elastic IP |

With Cloudflare, set it to **DNS only** (grey cloud), so Caddy can get the certificate.

## 6. Install ChimpPOS on the server

From your computer (Linux or Mac terminal; on Windows use PowerShell, which has `ssh` too):

```bash
chmod 600 chimppos.pem
ssh -i chimppos.pem ubuntu@<Elastic IP>
```

On the server:

```bash
# memory headroom for the first build (Rust needs it), and security updates by themselves
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
sudo apt-get update && sudo apt-get install -y unattended-upgrades git
sudo dpkg-reconfigure -f noninteractive unattended-upgrades

# Docker
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker ubuntu
exit
```

Sign in again (`ssh -i chimppos.pem ubuntu@<Elastic IP>`) so Docker works without `sudo`, then create the
app's own database user. The app never uses the master password:

```bash
docker run -it --rm postgres:16 psql "host=<RDS endpoint> user=postgres dbname=postgres sslmode=require"
```

At the `postgres=>` prompt (choose a second long password):

```sql
CREATE ROLE chimppos LOGIN PASSWORD 'the-app-password';
GRANT chimppos TO postgres;
CREATE DATABASE chimp_pos OWNER chimppos;
\q
```

Get ChimpPOS and fill in its settings:

```bash
git clone https://github.com/<you>/<your-repo>.git chimppos
cd chimppos/backend/deploy/aws
cp .env.aws.example .env.aws && chmod 600 .env.aws
openssl rand -base64 48          # copy this into JWT_SECRET
nano .env.aws                    # API_DOMAIN, DATABASE_URL (RDS endpoint + app password), JWT_SECRET
```

`DATABASE_URL` looks like
`postgres://chimppos:the-app-password@chimppos-db.abc123xyz.af-south-1.rds.amazonaws.com:5432/chimp_pos?sslmode=require`
(`sslmode=require`: the connection to the database is encrypted). A password with `@ : / ?` in it must be
written with `%40 %3A %2F %3F` instead; simplest is a password of letters and numbers only.

Start it (the first build takes 15–30 minutes):

```bash
docker compose --env-file .env.aws up -d --build
docker compose --env-file .env.aws ps                 # migrate: exited (0); api and caddy: running
curl -s https://pos.yourdomain.co.zw/health           # {"status":"ok","database":"connected"}
```

Open `https://pos.yourdomain.co.zw`: the ChimpPOS web app, with **Create a new shop**.

## 7. Running it

All from `~/chimppos/backend/deploy/aws` on the server (`dc` saves typing):

```bash
alias dc='docker compose --env-file .env.aws'
dc logs -f api                                         # what the server is doing (Ctrl+C to stop)
dc exec api chimpPOS_backend shops list                # every shop: owner, users, sales in 30 days
dc exec api chimpPOS_backend shops list "Mbare"        # search by name, ID or owner's email
dc exec api chimpPOS_backend shops suspend <shop id> unpaid November
dc exec api chimpPOS_backend shops resume <shop id>
```

A suspended shop's people are signed out at once and cannot sign in (they see "This shop is suspended
(…). Contact ChimpPOS support."); its data is kept. Its tills keep selling offline and send the sales once
the shop is restored.

**Updating ChimpPOS:** take a snapshot first (RDS → `chimppos-db` → **Actions** → **Take snapshot**), then

```bash
cd ~/chimppos && git pull && cd backend/deploy/aws && dc up -d --build
```

New database migrations run by themselves before the server starts.

**Backups:** RDS keeps automatic daily backups for 14 days and can restore the database to any minute in
that time (**Actions** → **Restore to point in time**; this makes a *new* database, then you point
`DATABASE_URL` at it). Manual snapshots stay until you delete them. On top of that, set up the nightly
encrypted copy to S3 in another region, checked by restoring it every night, with an email when it fails:
**[BACKUPS.md](BACKUPS.md)** (about 20 minutes). Try a restore once, so you know how before you need it.

**Watch:** RDS → `chimppos-db` → **Monitoring** shows CPU, connections and free storage. A CloudWatch
alarm on *FreeStorageSpace* below 2 GB is worth adding.

## 8. Connect the shops

- A shop signs up at `https://pos.yourdomain.co.zw` (**Create a new shop**) and gets its own link to
  bookmark, `https://pos.yourdomain.co.zw/?shop=<its ID>`.
- Its desktop tills: first start (or **Change server**) → `https://pos.yourdomain.co.zw` and the shop ID.
- Its phones: desktop **Settings → Connect a phone**, scan the code (or open it with the phone's camera).

## 9. Growing later

- **More shops, busier:** a bigger RDS class (a few minutes' restart), then a bigger EC2 type.
- **No single point of failure:** RDS **Multi-AZ** (one setting), then the server as two containers on
  **ECS Fargate** behind a **load balancer**; the Terraform version will set that up.
- **Cheaper:** once the sizes are settled, 1-year **reserved instances** for EC2 and RDS.

## Stopping everything (to stop paying)

Delete in this order: EC2 instance (turn off termination protection first), Elastic IP (**Release**),
RDS database (turn off deletion protection; keep a final snapshot if you may want the data), security
groups. Snapshots cost a little each month until you delete them.
