# Automatic backups to Amazon S3

Every night the server makes a copy of the ChimpPOS database and keeps it in Amazon S3, in a different
region from the database. This is **on top of** the database's own backups (RDS automated backups, or
Supabase's daily backups): those live with the same provider and the same account, so one mistake or one
compromised account could lose both. This copy is separate, encrypted with a key that is not on the server,
and checked every night.

## What happens each night

At `BACKUP_AT` (default **01:30**, Harare time), the `backup` container next to the ChimpPOS server:

1. **Dumps** the database (`pg_dump`, the `public` schema, which holds every ChimpPOS table).
2. **Proves it restores**: it starts a scratch PostgreSQL inside the container, restores the dump into it,
   and compares shops, sales, products and the migration count with the live database. A dump that does not
   restore counts as a failed backup.
3. **Encrypts** it with [age](https://age-encryption.org) to your public key. The server can make backups
   but cannot read them; only the private key you keep off the server can.
4. **Uploads** it to S3: `chimppos/daily/…`, and the first backup of each month also to `chimppos/monthly/…`.
   It writes `chimppos/last-success.json` (time, file, checksum, size).
5. **Emails you if anything failed** (through Amazon SNS), and optionally calls a "dead man's switch" URL
   after every good backup, which emails you when a night's backup *didn't happen at all*.

S3 keeps **30 daily** and **12 monthly** copies (lifecycle rules delete older ones). The server's
permissions cannot delete backups, and bucket versioning keeps an overwritten one for 7 days.

Cost: a 6 MB backup a night is a few cents a month. Even at 1 GB it is about $1–2.

## Set it up (once, about 20 minutes)

Do these in the AWS console as the admin user. Put the bucket and the alert topic in a **different region
from the database**: for a database in Frankfurt (Supabase), **Africa (Cape Town), `af-south-1`** or Europe
(Ireland), `eu-west-1`. The examples below say eu-west-1; use your region everywhere instead.

**Cape Town is an opt-in region:** turn it on first (top-right account menu → **Account** → **AWS Regions** →
Africa (Cape Town) → **Enable**; it takes a few minutes).

### 1. The encryption key (on your own computer)

Install age (`winget install FiloSottile.age` on Windows, `brew install age` on a Mac,
`sudo apt install age` on Ubuntu), then:

```bash
age-keygen -o chimppos-backup-key.txt
```

It prints `Public key: age1…`. **Write down the public key**: it goes on the server.
The file `chimppos-backup-key.txt` is the **private key**: without it no backup can be read, by anyone,
ever. Keep it in your password manager and one more safe place (a USB stick in a safe). **Never put it on
the server.**

### 2. The bucket

**S3** → **Create bucket**:

- **Name**: something unique, e.g. `chimppos-backups-<your company>`; region **eu-west-1**.
- **Block all public access**: on (the default).
- **Bucket Versioning**: **Enable**.
- **Default encryption**: SSE-S3 (the default).

Create. Then the lifecycle rules (which delete old copies) with AWS CloudShell (the `>_` icon at the top of
the console):

```bash
curl -sO https://raw.githubusercontent.com/<you>/<your-repo>/main/backend/deploy/backup/s3-lifecycle.json
aws s3api put-bucket-lifecycle-configuration --bucket chimppos-backups-<your company> \
  --lifecycle-configuration file://s3-lifecycle.json
```

(Or paste the contents of `backend/deploy/backup/s3-lifecycle.json` into a file in CloudShell.)

### 3. The failure email

**SNS** (region eu-west-1) → **Topics** → **Create topic** → *Standard*, name `chimppos-backup-alerts`.
**Write down its ARN.** Then **Create subscription** → protocol **Email** → your address. Open the email AWS
sends and click **Confirm subscription**.

### 4. Let the server use them

**IAM** → **Policies** → **Create policy** → **JSON**: paste `backend/deploy/backup/iam-policy.json`,
replacing `BUCKET_NAME` (twice) and `TOPIC_ARN`. Name it `chimppos-backup`.

**IAM** → **Roles** → **Create role** → *AWS service* → **EC2** → attach `chimppos-backup` → name
`chimppos-server`.

**EC2** → `chimppos-server` → **Actions** → **Security** → **Modify IAM role** → `chimppos-server`.

The backup runs in a container, which reaches the role through one more network hop than the server
itself, so allow that once (CloudShell; `i-…` is the instance ID):

```bash
aws ec2 modify-instance-metadata-options --region <the server's region> --instance-id i-… \
  --http-tokens required --http-put-response-hop-limit 2
```

No access keys are stored anywhere: the role's credentials rotate by themselves.

#### On Lightsail (instead of the role)

A Lightsail server cannot take an IAM role, so the backup uses an access key of a user that may do nothing
but write backups and send the failure email:

1. **IAM** → **Users** → **Create user** → name `chimppos-backup` (no console access) → **Attach policies
   directly** → `chimppos-backup` → create.
2. Open the user → **Security credentials** → **Create access key** → *Application running outside AWS* →
   copy the **Access key** and the **Secret access key** (the secret is shown once).
3. In `.env.aws` on the server (never in git):

   ```bash
   BACKUP_AWS_ACCESS_KEY_ID=AKIA…
   BACKUP_AWS_SECRET_ACCESS_KEY=…
   ```

The key cannot delete backups or read anything else in the account. If it ever leaks, deactivate it in
IAM and make a new one.

### 5. Turn it on

On the server, in `~/chimppos/backend/deploy/aws/.env.aws`:

```bash
BACKUP_S3_BUCKET=chimppos-backups-<your company>
BACKUP_S3_REGION=eu-west-1
BACKUP_AGE_RECIPIENT=age1…            # the public key from step 1
BACKUP_SNS_TOPIC_ARN=arn:aws:sns:eu-west-1:…:chimppos-backup-alerts
```

Then:

```bash
alias dc='docker compose --env-file .env.aws'
dc up -d --build backup
dc run --rm backup run        # one backup now, to see it work
dc run --rm backup list       # what is kept
```

`run` prints each step and ends with `saved s3://…/daily/chimppos-<date>.dump.age` and `done`.

**Optional, recommended:** a free check at [healthchecks.io](https://healthchecks.io) with a 1-day period
and 2-hour grace. Put its ping URL in `BACKUP_PING_URL` and run `dc up -d backup`. If a night passes
without a good backup (server down, container stopped), it emails you.

## Try a restore (do this once now, then every few months)

A backup is only proven when you have restored it. Do this on your own computer, where the private key is
(Mac, Linux, or Windows with WSL), with the PostgreSQL 17 client tools and age installed:

1. Make a **new, empty** database: a new Supabase project, a new RDS database, or a local one
   (`createdb chimppos_restore_test`). Never the live one: the script refuses the live database and any
   database that already has tables.
2. Download the newest backup: **S3** → your bucket → `chimppos/daily/` → the newest file → **Download**.
3. Restore it:

   ```bash
   BACKUP_AGE_KEY_FILE=chimppos-backup-key.txt \
     sh backend/deploy/backup/backup.sh restore chimppos-2026-12-11T2330Z.dump.age \
     "postgres://user:password@host:5432/chimppos_restore_test"
   ```

It prints `restored: N shops, N sales`. To check it fully, start a ChimpPOS server on that database (for
example locally with `DATABASE_URL` pointing at it) and sign in. Then delete the test database.

## When you really need it

1. Create a new, empty database (Supabase: a new project in Frankfurt; RDS: a new database).
2. Restore the backup you want into it, as above.
3. Change `DATABASE_URL` in `.env.aws` to the new database and run `dc up -d`.
4. Sales made after the backup's time are not in it; tills that were offline still send theirs when they
   reconnect.

For a mistake noticed within the last days, the database's own point-in-time restore (RDS, or Supabase PITR)
loses less: up to the minute. Use this S3 copy when that is not available or not trusted.

## Checking on it

```bash
dc logs --tail 50 backup                          # last nights' runs
dc run --rm backup list
```

`chimppos/last-success.json` in the bucket shows the time of the last good backup.

## Settings

| Setting | Default | |
|---|---|---|
| `BACKUP_S3_BUCKET` | none | Without it, copies are kept on the server's disk only (`backups` volume): better than nothing, not a real backup |
| `BACKUP_S3_REGION` | `eu-west-1` | The bucket's region (e.g. `af-south-1` for Cape Town) |
| `BACKUP_AWS_ACCESS_KEY_ID`, `BACKUP_AWS_SECRET_ACCESS_KEY` | none | Lightsail only: the `chimppos-backup` user's key (EC2 uses its role) |
| `BACKUP_AGE_RECIPIENT` | none | Your age public key. Without it, backups rely on S3's own encryption only |
| `BACKUP_SNS_TOPIC_ARN` | none | Failure emails |
| `BACKUP_PING_URL` | none | Called after each good backup |
| `BACKUP_AT`, `BACKUP_TZ` | `01:30`, `Africa/Harare` | When, each day |
| `BACKUP_VERIFY` | `full` | `full` restores each backup into a scratch database; `list` only reads it (for a very large database) |
