#!/usr/bin/env bash
# Creates (or recreates) the local development database for the ChimpPOS backend.
#
#   ./scripts/setup_local_db.sh            # create role + database if missing
#   ./scripts/setup_local_db.sh --reset    # DROP and recreate the database (all data lost)
#
# Override with env vars: DB_NAME, DB_USER, DB_PASSWORD, PG_SUPERUSER (default postgres).
# Then start the backend once with RUN_MIGRATIONS=true to create the tables.
set -euo pipefail

DB_NAME="${DB_NAME:-chimp_pos_dev}"
DB_USER="${DB_USER:-shop_backend_user}"
DB_PASSWORD="${DB_PASSWORD:-chimpos}"
PG_SUPERUSER="${PG_SUPERUSER:-postgres}"

psql_su() { sudo -u "$PG_SUPERUSER" psql -v ON_ERROR_STOP=1 -qtA "$@"; }

if [ "$(psql_su -c "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'")" != "1" ]; then
  echo "Creating role $DB_USER"
  psql_su -c "CREATE ROLE \"$DB_USER\" LOGIN PASSWORD '$DB_PASSWORD';"
fi

if [ "${1:-}" = "--reset" ]; then
  echo "Dropping database $DB_NAME"
  psql_su -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE);"
fi

if [ "$(psql_su -c "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'")" != "1" ]; then
  echo "Creating database $DB_NAME owned by $DB_USER"
  psql_su -c "CREATE DATABASE \"$DB_NAME\" OWNER \"$DB_USER\";"
  psql_su -d "$DB_NAME" -c "ALTER SCHEMA public OWNER TO \"$DB_USER\";"
fi

echo
echo "Done. In backend/.env use:"
echo "  DATABASE_URL=postgres://$DB_USER:$DB_PASSWORD@127.0.0.1:5432/$DB_NAME"
