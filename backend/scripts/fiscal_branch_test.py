#!/usr/bin/env python3
"""
One fiscal device per branch, end to end with the built-in FDMS simulator (stdlib only).

A shop with three branches: Harare and Bulawayo fiscalise with their own devices, Mutare does not.
Checks that each sale is signed by its own branch's device (and printed with that branch's name),
that returns are credit notes from the original branch's device, and that days, receipts, closing
and retiring work per branch.

Usage: python3 scripts/fiscal_branch_test.py [BASE_URL]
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

print("== A VAT-registered shop with three branches")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Branches {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"b{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200)[1]["access_token"]
harare = call("GET", "/locations", token=T)[1][0]
byo = call("POST", "/locations", {"name": "Bulawayo Branch", "code": "BYO", "location_type": "store", "address": "12 Fife Street, Bulawayo"}, token=T, expect=201)[1]
mutare = call("POST", "/locations", {"name": "Mutare Branch", "code": "MUT", "location_type": "store"}, token=T, expect=201)[1]
ts = call("GET", "/tax/settings", token=T)[1]
call("PUT", "/tax/settings", {"expected_version": ts["version"], "vat_registered": True, "tin": "2000123456", "vat_number": "220012345", "prices_include_tax": True}, token=T, expect=200, label="VAT registered")
each = [u for u in call("GET", "/units", token=T)[1] if not u["allows_decimal"]][0]
p = call("POST", "/products", {"name": "Soap", "variant": {"name": "Default", "sku": f"SOAP-{SUFFIX}", "unit_id": each["id"], "selling_price": "1.55"}}, token=T, expect=201)[1]
vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T)[1][0]["id"]
for loc in (harare, byo, mutare):
    call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "20", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)


def status():
    return call("GET", "/fiscal/status", token=T, quiet=True)[1]


def branch(st, loc):
    return next(b for b in st["branches"] if b["location_id"] == loc["id"])


st = status()
check(st["enabled"] is False and len(st["branches"]) == 3 and all(b["device"] is None for b in st["branches"]), "no devices yet; all three branches listed")

print("\n== A device per branch")
s, st = call("POST", "/fiscal/devices/simulation", token=T, expect=201, label="no branch given: the default location (Harare) gets a device")
hd = branch(st, harare)["device"]
check(hd is not None and branch(st, byo)["device"] is None, "only Harare has a device")
check(hd["branch_name"] == harare["name"], f"the device carries the branch's name ({hd['branch_name']})")
check(st["device_id"] == hd["device_id"] and st["enabled"] is True, "older clients still read the device at the top level")
s, js = call("POST", "/fiscal/devices/simulation", {"location_id": harare["id"]}, token=T, expect=409, label="a second device for Harare is refused")
check(harare["name"] in msg(js), "the message names the branch")
s, st = call("POST", "/fiscal/devices/simulation", {"location_id": byo["id"]}, token=T, expect=201, label="Bulawayo gets its own device")
bd = branch(st, byo)["device"]
check(bd["device_id"] != hd["device_id"] and bd["branch_name"] == "Bulawayo Branch" and bd["branch_address"] == "12 Fife Street, Bulawayo", "a different device, with Bulawayo's name and address")
check(st["device_count"] == 2 and branch(st, mutare)["device"] is None, "two devices; Mutare has none")
call("POST", "/fiscal/devices/simulation", {"location_id": 999999999}, token=T, expect=409, label="an unknown branch is refused")
call("POST", "/fiscal/devices/simulation", {"location_id": byo["id"], "extra": 1}, token=T, expect=[400, 422], label="unknown fields are refused")

print("\n== Each sale is signed by its own branch's device")


def sell(loc):
    s, sale = call("POST", "/sales", {"location_id": loc["id"], "items": [{"variant_id": vid, "quantity": "2", "unit_price": "1.55"}]}, token=T, expect=201, quiet=True)
    s, done = call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(),
        "payments": [{"payment_method": "card", "amount": "3.10", "tendered_amount": "3.10", "reference": "C1"}]}, token=T, expect=200, label=f"card sale at {loc['name']}")
    return done


h_sale, b_sale, m_sale = sell(harare), sell(byo), sell(mutare)
hf = call("GET", f"/sales/{h_sale['id']}/fiscal", token=T)[1]
bf = call("GET", f"/sales/{b_sale['id']}/fiscal", token=T)[1]
mf = call("GET", f"/sales/{m_sale['id']}/fiscal", token=T)[1]
check(len(hf) == 1 and hf[0]["device_id"] == hd["device_id"] and hf[0]["branch_name"] == harare["name"] and hf[0]["location_id"] == harare["id"], "Harare's sale: Harare's device and name")
check(len(bf) == 1 and bf[0]["device_id"] == bd["device_id"] and bf[0]["branch_name"] == "Bulawayo Branch", "Bulawayo's sale: Bulawayo's device and name")
check(bf[0]["receipt_global_no"] == 1 and hf[0]["receipt_global_no"] == 1, "each device numbers its own receipts from 1")
check(mf == [], "Mutare has no device, so its sale is not fiscalised")

s, ret = call("POST", f"/sales/{b_sale['id']}/returns", {"reason": "Wrong scent", "idempotency_key": key(),
    "items": [{"sale_item_id": b_sale["items"][0]["id"], "quantity": "1", "item_condition": "resellable"}]}, token=T, expect=201, label="return one soap at Bulawayo")
bf = call("GET", f"/sales/{b_sale['id']}/fiscal", token=T)[1]
cn = [d for d in bf if d["receipt_type"] == "CREDITNOTE"]
check(len(cn) == 1 and cn[0]["device_id"] == bd["device_id"] and cn[0]["credit_note_for"]["deviceID"] == bd["device_id"], "the credit note comes from Bulawayo's device and points at its invoice")

print("\n== Receipts and days per branch")
rb = call("GET", f"/fiscal/receipts?location_id={byo['id']}", token=T)[1]
check(len(rb) == 2 and all(r["location_id"] == byo["id"] and r["location_name"] == "Bulawayo Branch" for r in rb), "Bulawayo's receipts: its invoice and credit note")
check(len(call("GET", "/fiscal/receipts", token=T)[1]) == 3, "all branches: 3 receipts")
st = status()
check(branch(st, harare)["device"]["current_day"]["status"] == "open" and branch(st, byo)["device"]["current_day"]["status"] == "open", "each branch has its own open day")
s, js = call("POST", "/fiscal/days/close", token=T, expect=409, label="closing without choosing a branch is refused")
check("more than one branch" in msg(js), "…and says to choose the branch")
s, st = call("POST", "/fiscal/days/close", {"location_id": byo["id"]}, token=T, expect=200, label="close Bulawayo's day")
check(branch(st, byo)["device"]["current_day"]["status"] == "closed" and branch(st, harare)["device"]["current_day"]["status"] == "open", "Bulawayo closed, Harare still open")
days = call("GET", f"/fiscal/days?location_id={byo['id']}", token=T)[1]
check(len(days) == 1 and days[0]["location_name"] == "Bulawayo Branch" and days[0]["status"] == "closed", "Bulawayo's days")
z = call("GET", f"/fiscal/days/{days[0]['id']}", token=T)[1]
check(z["location_id"] == byo["id"] and z["branch_name"] == "Bulawayo Branch", "the Z report is Bulawayo's")
call("POST", "/fiscal/days/close", {"location_id": mutare["id"]}, token=T, expect=409, label="Mutare has no device to close")
call("POST", "/fiscal/sync", token=T, expect=200, label="send now (every branch)")

print("\n== Retiring one branch's device")
call("POST", "/fiscal/devices/retire", token=T, expect=409, label="retiring without choosing a branch is refused")
call("POST", "/fiscal/devices/retire", {"location_id": harare["id"]}, token=T, expect=409, label="Harare's day is still open")
s, st = call("POST", "/fiscal/devices/retire", {"location_id": byo["id"]}, token=T, expect=200, label="retire Bulawayo's device")
check(branch(st, byo)["device"] is None and branch(st, harare)["device"] is not None and st["device_count"] == 1, "Harare keeps fiscalising")
check(st["device_id"] == hd["device_id"], "the top-level device is now Harare's")
after = sell(byo)
check(call("GET", f"/sales/{after['id']}/fiscal", token=T)[1] == [], "Bulawayo sales are no longer fiscalised")
req = urllib.request.Request(API + "/fiscal/days/close", data=b"", method="POST", headers={"content-type": "application/json", "authorization": f"Bearer {T}"})
with urllib.request.urlopen(req, timeout=30) as r:
    check(r.status == 200, "with one device left, closing needs no branch (empty body, as older apps send)")
s, st = call("POST", "/fiscal/devices/retire", token=T, expect=200, label="…and neither does retiring")
check(st["enabled"] is False, "no devices left")

print("\n== Another shop's branch")
s, reg2 = call("POST", "/auth/register", {"company": {"name": f"Other {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"o{SUFFIX}@example.com", "password": PW}}, expect=201)
T2 = call("POST", "/auth/login", {"company_id": reg2["company_id"], "username": "owner", "password": PW}, expect=200)[1]["access_token"]
ts2 = call("GET", "/tax/settings", token=T2)[1]
call("PUT", "/tax/settings", {"expected_version": ts2["version"], "vat_registered": True, "tin": "2000654321", "vat_number": "220054321", "prices_include_tax": True}, token=T2, expect=200, quiet=True)
s, js = call("POST", "/fiscal/devices/simulation", {"location_id": byo["id"]}, token=T2, expect=409, label="cannot put a device on another shop's branch")
check("does not exist" in msg(js), "…it does not exist for them")

print()
if failures:
    print(f"FAILED ({len(failures)}):", *failures, sep="\n  - ")
    sys.exit(1)
print("ALL FISCAL BRANCH CHECKS PASSED")
