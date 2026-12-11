#!/bin/sh
# ChimpPOS database backups: a nightly pg_dump, checked by restoring it, encrypted, and kept in
# Amazon S3 (or a folder, for trying it out). Guide: backend/docs/BACKUPS.md
#
#   backup.sh schedule        wait for BACKUP_AT each day and back up (what the container runs)
#   backup.sh run             back up now
#   backup.sh list            the backups that are kept
#   backup.sh fetch KEY FILE  download one backup
#   backup.sh restore FILE URL  put a backup into an empty database (BACKUP_AGE_KEY_FILE decrypts .age)
#
# Settings (environment):
#   DATABASE_URL             the database to back up (required)
#   BACKUP_S3_BUCKET         S3 bucket; without it backups go to BACKUP_DIR (default /backups)
#   BACKUP_S3_PREFIX         folder in the bucket (default chimppos)
#   AWS_REGION               the bucket's region (default eu-west-1); credentials come from the EC2 role
#   BACKUP_AGE_RECIPIENT     age public key (age1…): backups are encrypted to it; the private key never
#                            goes on the server. Strongly recommended. Without it S3's own encryption only.
#   BACKUP_AT                time of day, HH:MM (default 01:30), in TZ (default Africa/Harare)
#   BACKUP_VERIFY            full (restore into a scratch database and count rows; default) or list
#   BACKUP_KEEP_DAILY        local folder only: daily copies kept (default 30). S3 uses lifecycle rules.
#   BACKUP_KEEP_MONTHLY      local folder only: monthly copies kept (default 12)
#   BACKUP_SNS_TOPIC_ARN     SNS topic that emails when a backup fails
#   BACKUP_PING_URL          optional: called after each good backup (e.g. healthchecks.io), so a
#                            backup that never ran is noticed too
set -eu

PREFIX="${BACKUP_S3_PREFIX:-chimppos}"
DIR="${BACKUP_DIR:-/backups}"
export AWS_REGION="${AWS_REGION:-eu-west-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export TZ="${TZ:-Africa/Harare}"
WORK="${BACKUP_WORK:-/tmp/chimppos-backup}"

log() { printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "FAILED: $*"; alert "$*"; exit 1; }

aws_s3() {
  # AWS_ENDPOINT_URL lets the tests use a local stand-in for S3
  if [ -n "${AWS_ENDPOINT_URL:-}" ]; then aws --endpoint-url "$AWS_ENDPOINT_URL" "$@"; else aws "$@"; fi
}

alert() {
  [ -n "${BACKUP_SNS_TOPIC_ARN:-}" ] || return 0
  host=$(hostname 2>/dev/null || echo server)
  aws_s3 sns publish --topic-arn "$BACKUP_SNS_TOPIC_ARN" --subject "ChimpPOS backup FAILED on $host" \
    --message "The ChimpPOS database backup failed at $(date '+%Y-%m-%d %H:%M %Z'): $1

Check the backup container's log on the server:  docker compose logs --tail 100 backup
Then run one by hand:  docker compose run --rm backup run" >/dev/null 2>&1 || log "could not send the failure email"
}

# The connection string without its password, for the log.
safe_url() { printf '%s' "$DATABASE_URL" | sed -E 's#(://[^:/@]+):[^@]*@#\1:***@#'; }

# Every entry of the dump except creating and commenting the "public" schema: a new database already
# has it, and on a hosted database the restoring user does not own it.
restore_list() { pg_restore --list "$1" | grep -v -E '^[0-9]+; [0-9]+ [0-9]+ (SCHEMA - public|COMMENT - SCHEMA public) '; }

verify() {
  dump="$1"
  pg_restore --list "$dump" >/dev/null || die "the dump cannot be read"
  [ "${BACKUP_VERIFY:-full}" = full ] || { log "dump readable (list check)"; return 0; }
  # Restore it into a throwaway database server inside this container, then compare row counts.
  pgdata="$WORK/verify-db"
  sock="$WORK"
  rm -rf "$pgdata"
  initdb -D "$pgdata" -U verify --auth=trust --no-sync >/dev/null || die "could not start the check database"
  pg_ctl -D "$pgdata" -o "-k $sock -c listen_addresses='' -c fsync=off -p 54329" -w -l "$WORK/verify.log" start >/dev/null \
    || die "could not start the check database"
  ok=1
  restore_list "$dump" > "$WORK/restore.list"
  if ! pg_restore -h "$sock" -p 54329 -U verify -d postgres --no-owner --no-privileges --exit-on-error \
      -L "$WORK/restore.list" "$dump" 2>"$WORK/restore.err"; then
    ok=0
    log "restore errors: $(head -c 600 "$WORK/restore.err")"
  fi
  if [ "$ok" = 1 ]; then
    q="SELECT (SELECT count(*) FROM companies)||' shops, '||(SELECT count(*) FROM sales)||' sales, '||(SELECT count(*) FROM products)||' products, '||(SELECT count(*) FROM _sqlx_migrations)||' migrations'"
    restored=$(psql -h "$sock" -p 54329 -U verify -d postgres -Atc "$q" 2>/dev/null || echo "")
    live=$(psql "$DATABASE_URL" -Atc "$q" 2>/dev/null || echo "")
    log "restored copy: $restored (live: $live)"
    # rows keep arriving while the dump runs, so only the migrations must match exactly
    [ -n "$restored" ] || ok=0
    [ "${restored##*, }" = "${live##*, }" ] || { log "the restored copy has a different schema version"; ok=0; }
  fi
  pg_ctl -D "$pgdata" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$pgdata"
  [ "$ok" = 1 ] || die "the backup did not restore cleanly"
}

run() {
  [ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL is not set"
  mkdir -p "$WORK"
  chmod 700 "$WORK"
  # never leave a copy of the data behind, even when something fails
  trap 'rm -rf "$WORK"/chimppos-*.dump "$WORK"/chimppos-*.dump.age "$WORK/verify-db" "$WORK/verify.log" "$WORK/restore.err" "$WORK/restore.list" "$WORK/last-success.json"' EXIT
  stamp=$(date -u +%Y-%m-%dT%H%MZ)
  month=$(date -u +%Y-%m)
  dump="$WORK/chimppos-$stamp.dump"
  log "dumping $(safe_url)"
  # public holds every ChimpPOS table; a hosted database's own schemas (auth, storage…) are left out
  pg_dump "$DATABASE_URL" --format=custom --compress=6 --schema=public --no-owner --no-privileges \
    --file "$dump" || { rm -f "$dump"; die "pg_dump failed"; }
  size=$(du -h "$dump" | cut -f1)
  log "dump $size; checking it restores"
  verify "$dump"

  file="$dump"; ext=dump
  if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
    age -r "$BACKUP_AGE_RECIPIENT" -o "$dump.age" "$dump" || die "encryption failed"
    rm -f "$dump"; file="$dump.age"; ext=dump.age
  fi
  sum=$(sha256sum "$file" | cut -d' ' -f1)
  name="chimppos-$stamp.$ext"

  if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
    base="s3://$BACKUP_S3_BUCKET/$PREFIX"
    aws_s3 s3 cp "$file" "$base/daily/$name" --only-show-errors --sse AES256 \
      --metadata "sha256=$sum" || die "upload to S3 failed"
    # the first backup of each month is kept for a year (lifecycle rules do the deleting)
    if ! aws_s3 s3 ls "$base/monthly/$month/" >/dev/null 2>&1; then
      aws_s3 s3 cp "$base/daily/$name" "$base/monthly/$month/$name" --only-show-errors --sse AES256 \
        --metadata "sha256=$sum" --metadata-directive REPLACE || die "monthly copy failed"
      log "kept as this month's copy too"
    fi
    printf '{"at":"%s","key":"%s/daily/%s","sha256":"%s","size":"%s"}\n' "$stamp" "$PREFIX" "$name" "$sum" "$size" \
      > "$WORK/last-success.json"
    aws_s3 s3 cp "$WORK/last-success.json" "$base/last-success.json" --only-show-errors --sse AES256 || true
    log "saved $base/daily/$name"
  else
    mkdir -p "$DIR/daily" "$DIR/monthly"
    cp "$file" "$DIR/daily/$name"
    [ -n "$(ls "$DIR/monthly" | grep "^chimppos-$month" || true)" ] || cp "$file" "$DIR/monthly/$name"
    printf '%s  %s\n' "$sum" "$name" >> "$DIR/SHA256SUMS"
    # keep the newest N of each
    ls -1 "$DIR/daily" | sort -r | tail -n +"$(( ${BACKUP_KEEP_DAILY:-30} + 1 ))" | while read -r f; do rm -f "$DIR/daily/$f"; done
    ls -1 "$DIR/monthly" | sort -r | tail -n +"$(( ${BACKUP_KEEP_MONTHLY:-12} + 1 ))" | while read -r f; do rm -f "$DIR/monthly/$f"; done
    log "saved $DIR/daily/$name"
  fi
  rm -f "$file"
  if [ -n "${BACKUP_PING_URL:-}" ]; then curl -fsS -m 10 --retry 3 "$BACKUP_PING_URL" >/dev/null || log "could not call BACKUP_PING_URL"; fi
  log "done"
}

list() {
  if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
    for k in daily monthly; do echo "== $k"; aws_s3 s3 ls "s3://$BACKUP_S3_BUCKET/$PREFIX/$k/" --recursive; done
  else
    for k in daily monthly; do echo "== $k"; ls -l "$DIR/$k" 2>/dev/null || true; done
  fi
}

fetch() {
  [ $# -eq 2 ] || { echo "usage: backup.sh fetch KEY FILE   (KEY as shown by list)" >&2; exit 2; }
  if [ -n "${BACKUP_S3_BUCKET:-}" ]; then aws_s3 s3 cp "s3://$BACKUP_S3_BUCKET/$1" "$2" --only-show-errors
  else cp "$DIR/$1" "$2"; fi
  echo "saved $2"
}

# Put a backup into an EMPTY database (a new one, or a new Supabase/RDS database), never the live one.
restore() {
  [ $# -eq 2 ] || { echo "usage: backup.sh restore FILE TARGET_DATABASE_URL" >&2; exit 2; }
  file="$1"; target="$2"
  [ "$target" != "${DATABASE_URL:-}" ] || { echo "Refusing: that is the live database. Restore into a new, empty one." >&2; exit 2; }
  mkdir -p "$WORK"
  chmod 700 "$WORK"
  trap 'rm -f "$WORK/restore.dump" "$WORK/restore.list"' EXIT
  case "$file" in
    *.age)
      [ -n "${BACKUP_AGE_KEY_FILE:-}" ] || { echo "Set BACKUP_AGE_KEY_FILE to your private key file to decrypt." >&2; exit 2; }
      age -d -i "$BACKUP_AGE_KEY_FILE" -o "$WORK/restore.dump" "$file"; file="$WORK/restore.dump" ;;
  esac
  tables=$(psql "$target" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname='public'") || exit 1
  [ "$tables" = 0 ] || { echo "Refusing: the target database already has $tables tables." >&2; exit 2; }
  restore_list "$file" > "$WORK/restore.list"
  pg_restore -d "$target" --no-owner --no-privileges --exit-on-error -L "$WORK/restore.list" "$file"
  psql "$target" -Atc "SELECT 'restored: '||(SELECT count(*) FROM companies)||' shops, '||(SELECT count(*) FROM sales)||' sales'"
  rm -f "$WORK/restore.dump" "$WORK/restore.list"
}

schedule() {
  at="${BACKUP_AT:-01:30}"
  case "$at" in [01][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;; *) die "BACKUP_AT must be a time like 01:30, not $at" ;; esac
  log "backing up every day at $at ($TZ)"
  last=""
  while true; do
    now=$(date +%H:%M); today=$(date +%Y-%m-%d)
    if [ "$now" = "$at" ] && [ "$last" != "$today" ]; then
      last="$today"
      # a failure is reported (alert) and the next day tries again
      ( run ) || true
    fi
    sleep 20
  done
}

cmd="${1:-schedule}"
[ $# -gt 0 ] && shift
case "$cmd" in
  schedule) schedule ;;
  run) run ;;
  list) list ;;
  fetch) fetch "$@" ;;
  restore) restore "$@" ;;
  *) echo "usage: backup.sh schedule | run | list | fetch KEY FILE | restore FILE TARGET_URL" >&2; exit 2 ;;
esac
