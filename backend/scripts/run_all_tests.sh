#!/usr/bin/env bash
# Runs every end-to-end suite against a running server. Use a DEVELOPMENT/STAGING server, never production:
# the suites create throw-away companies.
#
# Start the server like this (the settings the suites rely on):
#   REFRESH_ROTATION_GRACE_SECONDS=2 PASSWORD_RESET_DELIVERY=log AUTH_RATE_LIMIT_PER_MINUTE=100000 \
#   EXPO_PUSH_URL=http://127.0.0.1:18765/push \
#   RUN_MIGRATIONS=true cargo run 2>&1 | tee /tmp/server.log
#
# then:   ./scripts/run_all_tests.sh [BASE_URL] [SERVER_LOG]
set -u
BASE="${1:-http://127.0.0.1:3000}"
LOG="${2:-/tmp/server.log}"
cd "$(dirname "$0")/.."
# The suites create throw-away shops: refuse a hosted database or server unless asked (ALLOW_HOSTED_TESTS=1).
if [ "${ALLOW_HOSTED_TESTS:-0}" != 1 ]; then
  if ! python3 - "$BASE" "${ENV_FILE:-.env}" <<'PY'
import os, sys, urllib.parse
local = {"", "localhost", "127.0.0.1", "::1"}
url = os.environ.get("DATABASE_URL", "")
if not url and os.path.exists(sys.argv[2]):
    for line in open(sys.argv[2]):
        if line.startswith("DATABASE_URL="):
            url = line.split("=", 1)[1].strip().strip("'\"")
            break
db = urllib.parse.urlsplit(url).hostname or ""
api = urllib.parse.urlsplit(sys.argv[1]).hostname or ""
sys.exit(0 if db in local and api in local else 1)
PY
  then
    echo "Refusing to run: the database or server is not on this computer (DATABASE_URL host or $BASE)."
    echo "The suites create test shops. For a staging copy run again with ALLOW_HOSTED_TESTS=1; never against production."
    exit 2
  fi
fi
rc=0
for t in smoke_test offline_sync_test auth_test concurrency_test currency_test transfer_test count_test alerts_test push_test web_test platform_test fiscal_branch_test branch_staff_test customer_account_test shop_logo_test branch_reports_test cost_test fiscal_auto_close_test till_customer_test product_import_test quote_test payment_methods_test layby_test register_active_test; do
  echo "================ $t"
  if [ "$t" = auth_test ]; then python3 scripts/$t.py "$BASE" "$LOG" || rc=1; else python3 scripts/$t.py "$BASE" || rc=1; fi
done
echo
[ $rc -eq 0 ] && echo "ALL SUITES PASSED" || echo "SOME SUITES FAILED"
exit $rc
