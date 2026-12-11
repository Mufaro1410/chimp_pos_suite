#!/usr/bin/env python3
"""Closing the fiscal day by itself at a set time (stdlib only).

Each branch's day closes automatically at its close time (shop time), 23:30 unless changed; a branch
can switch it off; a day closed by hand is left alone; a day opened after the close time waits for the
next day's.

Usage: python3 scripts/fiscal_auto_close_test.py [BASE_URL]
"""
import json, sys, uuid, urllib.request, urllib.error

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
API = BASE + "/api/v1"
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []


def call(method, path, body=None, token=None, expect=None, label=None, quiet=False):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, method=method)
    if body is not None:
        req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            status, data = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, data = e.code, e.read()
    try:
        js = json.loads(data) if data else None
    except ValueError:
        js = {"text": data.decode(errors="replace")}  # axum's own rejection of a malformed body
    exp = expect if isinstance(expect, (list, tuple)) else [expect]
    ok = expect is None or status in exp
    if not quiet or not ok:
        print(f"  [{'ok' if ok else 'FAIL'}] {status} {label or method + ' ' + path}")
    if not ok:
        failures.append(label or path)
        print("        ->", json.dumps(js)[:300])
    return status, js


def check(cond, label):
    print(f"  [{'ok' if cond else 'FAIL'}] {label}")
    if not cond:
        failures.append(label)


def msg(js):
    return (js or {}).get("error", {}).get("message", "") if isinstance(js, dict) else ""


key = lambda: str(uuid.uuid4())

import datetime, time
from zoneinfo import ZoneInfo

print("== A shop with two branches and a simulated fiscal device at each")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Auto close {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"ac{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200, quiet=True)[1]["access_token"]
harare = call("GET", "/locations", token=T, quiet=True)[1][0]
byo = call("POST", "/locations", {"name": "Bulawayo Branch", "code": "BYO", "location_type": "store"}, token=T, expect=201, quiet=True)[1]
ts = call("GET", "/tax/settings", token=T, quiet=True)[1]
call("PUT", "/tax/settings", {"expected_version": ts["version"], "vat_registered": True, "tin": "2000123456", "vat_number": "220012345", "prices_include_tax": True}, token=T, expect=200, quiet=True)
each = [u for u in call("GET", "/units", token=T, quiet=True)[1] if u["code"] == "each"][0]
p = call("POST", "/products", {"name": "Soap", "variant": {"name": "Default", "sku": f"SOAP-{SUFFIX}", "unit_id": each["id"], "selling_price": "1.55"}}, token=T, expect=201, quiet=True)[1]
vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T, quiet=True)[1][0]["id"]
for loc in (harare, byo):
    call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "20", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
    call("POST", "/fiscal/devices/simulation", {"location_id": loc["id"]}, token=T, expect=201, quiet=True)
tz = ZoneInfo(call("GET", "/shop", token=T, quiet=True)[1].get("timezone") or "Africa/Harare")

def sell(loc):
    s, sale = call("POST", "/sales", {"location_id": loc["id"], "items": [{"variant_id": vid, "quantity": "1", "unit_price": "1.55"}]}, token=T, expect=201, quiet=True)
    call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(),
        "payments": [{"payment_method": "card", "amount": "1.55", "tendered_amount": "1.55", "reference": "C1"}]}, token=T, expect=200, quiet=True)
branch = lambda st, loc: [b for b in st["branches"] if b["location_id"] == loc["id"]][0]
days = lambda loc: call("GET", f"/fiscal/days?location_id={loc['id']}", token=T, quiet=True)[1]
def wait_for(cond, seconds=45):
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(2)
    return False

st = call("GET", "/fiscal/status", token=T, expect=200, label="fiscal status")[1]
check(branch(st, harare)["auto_close"] == {"enabled": True, "time": "23:30"} and branch(st, byo)["auto_close"]["enabled"], "every branch closes by itself at 23:30 unless changed")

print("\n== Bad settings")
call("POST", "/fiscal/auto-close", {"enabled": True, "time": "23:30"}, token=T, expect=409, label="no branch given with two branches")
call("POST", "/fiscal/auto-close", {"location_id": harare["id"], "enabled": True, "time": "half past eleven"}, token=T, expect=409, label="a time that is not HH:MM")
call("POST", "/fiscal/auto-close", {"location_id": 999999999, "enabled": True, "time": "23:30"}, token=T, expect=409, label="an unknown branch")

print("\n== The day closes by itself at the set time")
sell(harare); sell(byo)
check(days(harare)[0]["status"] == "open" and days(byo)[0]["status"] == "open", "a sale at each branch opens its day")
soon = (datetime.datetime.now(tz) + datetime.timedelta(seconds=4)).strftime("%H:%M:%S")
st = call("POST", "/fiscal/auto-close", {"location_id": harare["id"], "enabled": True, "time": soon}, token=T, expect=200, label=f"Harare closes at {soon}")[1]
call("POST", "/fiscal/auto-close", {"location_id": byo["id"], "enabled": False, "time": soon}, token=T, expect=200, label="Bulawayo trades late: automatic closing off")
check(branch(st, harare)["auto_close"]["enabled"], "…saved")
ok = wait_for(lambda: days(harare)[0]["status"] == "closed")
d = days(harare)[0]
check(ok and d["closed_automatically"] is True and d["close_error"] is None, f"Harare's day closed by itself ({d['status']}, automatically={d.get('closed_automatically')})")
z = call("GET", f"/fiscal/days/{d['id']}", token=T, expect=200, label="its Z report")[1]
check(days(byo)[0]["status"] == "open", "Bulawayo's day stays open (switched off)")

print("\n== After the close time")
sell(harare)
d2 = days(harare)[0]
check(d2["id"] != d["id"] and d2["status"] == "open", "the next sale opens a new day")
time.sleep(20)
check(days(harare)[0]["status"] == "open", "…which waits for tomorrow's close time (it opened after today's)")

print("\n== Closed by hand first")
call("POST", "/fiscal/days/close", {"location_id": byo["id"]}, token=T, expect=200, label="Bulawayo's manager closes the day")
call("POST", "/fiscal/auto-close", {"location_id": byo["id"], "enabled": True, "time": (datetime.datetime.now(tz) + datetime.timedelta(seconds=3)).strftime("%H:%M:%S")}, token=T, expect=200, quiet=True)
time.sleep(20)
bd = days(byo)
check(len(bd) == 1 and bd[0]["status"] == "closed" and bd[0]["closed_automatically"] is False, "…automatic closing on again later: nothing more happens to it")

print()
if failures:
    print(f"{len(failures)} AUTO CLOSE CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL AUTO CLOSE CHECKS PASSED")
