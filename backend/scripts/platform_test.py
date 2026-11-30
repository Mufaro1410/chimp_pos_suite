#!/usr/bin/env python3
"""
Many shops on one server: suspending a shop and restoring it with the `shops` command.
Run from backend/ (the command reads DATABASE_URL like the server does):
    python3 scripts/platform_test.py [BASE_URL]
The command used is ./target/debug/chimpPOS_backend, or CHIMP_BIN.
"""
import json, os, subprocess, sys, uuid, urllib.request, urllib.error

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
API = BASE + "/api/v1"
BIN = os.environ.get("CHIMP_BIN", "./target/debug/chimpPOS_backend")
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []


def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, method=method)
    req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            data = r.read()
            return r.status, json.loads(data) if data else None
    except urllib.error.HTTPError as e:
        data = e.read()
        try:
            return e.code, json.loads(data) if data else None
        except ValueError:
            return e.code, data.decode(errors="replace")


def check(cond, label):
    print(f"  [{'ok' if cond else 'FAIL'}] {label}")
    if not cond:
        failures.append(label)


def shops(*args):
    r = subprocess.run([BIN, "shops", *args], capture_output=True, text=True, timeout=60)
    return r.returncode, r.stdout + r.stderr


code = lambda js: (js or {}).get("error", {}).get("code") if isinstance(js, dict) else None

print("== A shop signs up")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Platform Shop {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"pl{SUFFIX}@example.com", "password": PW}})
check(s == 201, "registered")
cid = reg["company_id"]
login = {"company_id": cid, "username": "owner", "password": PW}
s, tok = call("POST", "/auth/login", login)
check(s == 200, "the owner signs in")
access, refresh = tok["access_token"], tok["refresh_token"]

print("\n== The operator's list of shops")
rc, out = shops("list", f"pl{SUFFIX}@example.com")
check(rc == 0 and cid in out and f"Platform Shop {SUFFIX}" in out and "active" in out, "shops list finds it by the owner's email")
rc, out = shops("list", cid)
check(rc == 0 and out.strip().endswith("1 shop"), "and by its ID")

print("\n== Suspending the shop")
rc, out = shops("suspend", cid, "unpaid", "November")
check(rc == 0 and "Suspended" in out, "shops suspend")
s, _ = call("GET", "/auth/me", token=access)
check(s == 401, "a token issued before is refused at once")
s, _ = call("POST", "/auth/refresh", {"refresh_token": refresh})
check(s == 401, "the session cannot be refreshed")
s, js = call("POST", "/auth/login", login)
check(s == 403 and code(js) == "SHOP_SUSPENDED" and "unpaid November" in js["error"]["message"], f"signing in says the shop is suspended, and why ({js})")
s, js = call("POST", "/auth/login", {**login, "password": PW + "wrong"})
check(s == 401 and code(js) == "INVALID_CREDENTIALS", "a wrong password learns nothing about the shop")
rc, out = shops("list", cid)
check("suspended (unpaid November)" in out, "the list shows it suspended, with the reason")

print("\n== Restoring it")
rc, out = shops("resume", cid)
check(rc == 0 and "active again" in out, "shops resume")
s, tok = call("POST", "/auth/login", login)
check(s == 200, "the owner signs in again")
s, _ = call("POST", "/auth/refresh", {"refresh_token": refresh})
check(s == 401, "the sessions ended by the suspension stay ended")

print("\n== Mistakes")
rc, out = shops("suspend", "not-a-uuid")
check(rc == 2 and "shops list" in out, "a bad ID is explained")
rc, out = shops("resume", str(uuid.uuid4()))
check(rc == 1 and "No shop" in out, "an unknown shop is reported")

print()
if failures:
    print(f"{len(failures)} PLATFORM CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL PLATFORM CHECKS PASSED")
