#!/usr/bin/env python3
"""
Stock counts (stock takes), end to end (stdlib only).

Usage: python3 scripts/count_test.py [BASE_URL]
"""
import json, sys, uuid, threading, urllib.request, urllib.error
from decimal import Decimal as D

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
API = BASE + "/api/v1"
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []


def call(method, path, body=None, token=None, expect=None, label=None, quiet=False):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, method=method)
    req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            status, data = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, data = e.code, e.read()
    js = json.loads(data) if data else None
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


def code(js):
    return (js or {}).get("error", {}).get("code") if isinstance(js, dict) else None


key = lambda: str(uuid.uuid4())

print("== Shop with stock")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Count Shop {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"c{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200)[1]["access_token"]
shop = call("GET", "/locations", token=T)[1][0]["id"]
store = call("POST", "/locations", {"name": "Storeroom", "code": "STORE", "location_type": "warehouse"}, token=T, expect=201)[1]["id"]
units = call("GET", "/units", token=T)[1]
each = [u for u in units if not u["allows_decimal"]][0]
kg = [u for u in units if u["allows_decimal"]][0]
def product(name, unit, qty, cost="1.50"):
    p = call("POST", "/products", {"name": name, "variant": {"name": "Default", "sku": f"{name[:3].upper()}-{SUFFIX}", "unit_id": unit["id"], "selling_price": "2.00", "cost_price": cost}}, token=T, expect=201)[1]
    vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T)[1][0]["id"]
    if D(qty) > 0:
        call("POST", "/inventory/adjustments", {"location_id": shop, "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": str(qty), "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
    return vid
oil = product("Cooking Oil", each, 20, "3.00")
rice = product("Rice", kg, "50", "0.80")
soap = product("Soap", each, 10)
salt = product("Salt", each, 0)

def stock(loc, vid):
    rows = call("GET", f"/inventory/stock?location_id={loc}&variant_id={vid}", token=T, quiet=True)[1]
    rows = rows.get("items", rows) if isinstance(rows, dict) else rows
    r = [x for x in rows if x["variant_id"] == vid and x["location_id"] == loc]
    return D(r[0]["quantity_on_hand"]) if r else D(0)

def count(items, k=None, loc=None, expect=201, label=None, token=None):
    return call("POST", "/inventory/counts", {"location_id": loc or shop, "notes": "Month end", "items": items, "idempotency_key": k or key()}, token=token or T, expect=expect, label=label)

print("\n== Validation")
s, js = count([{"variant_id": oil, "counted_quantity": "-1"}], expect=400, label="a negative count is refused")
check(code(js) == "INVALID_QUANTITY", "INVALID_QUANTITY")
s, js = count([{"variant_id": oil, "counted_quantity": "2.5"}], expect=400, label="half a bottle is refused")
check(code(js) == "DECIMAL_QUANTITY_NOT_ALLOWED", "DECIMAL_QUANTITY_NOT_ALLOWED")
s, js = count([{"variant_id": oil, "counted_quantity": "1"}, {"variant_id": oil, "counted_quantity": "2"}], expect=400, label="the same product twice is refused")
check(code(js) == "DUPLICATE_ITEM", "DUPLICATE_ITEM")
s, js = count([], expect=400, label="an empty count is refused")
check(code(js) == "INVALID_ITEMS", "INVALID_ITEMS")
check(stock(shop, oil) == 20, "refused counts changed nothing")

print("\n== A count while the shop keeps selling")
# Oil counted at 18 while the system showed 20 (2 missing). Then 3 more are sold before posting.
call("POST", "/inventory/adjustments", {"location_id": shop, "variant_id": oil, "movement_type": "adjustment_out", "quantity_delta": "-3", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
k = key()
items = [
    {"variant_id": oil, "counted_quantity": "18", "system_quantity": "20", "counted_at": "2026-11-27T08:00:00Z"},
    {"variant_id": rice, "counted_quantity": "51.25", "system_quantity": "50"},
    {"variant_id": soap, "counted_quantity": "10", "system_quantity": "10"},
    {"variant_id": salt, "counted_quantity": "4"},
]
s, c1 = count(items, k=k, label="post the count")
check(c1["count_number"] == 1 and c1["counted_by_name"] == "Owner", "count #1, counted by Owner")
check(stock(shop, oil) == 15, f"oil: 20 − 3 sold − 2 missing = 15 (got {stock(shop, oil)})")
check(stock(shop, rice) == D("51.25"), "rice: set to the 51.25 kg counted")
check(stock(shop, soap) == 10, "soap matched: unchanged")
check(stock(shop, salt) == 4, "salt with no system quantity sent: set to the 4 counted")
check(c1["item_count"] == 4 and c1["items_with_variance"] == 3, "4 products counted, 3 with a variance")
by = {i["variant_id"]: i for i in c1["items"]}
check(D(by[oil]["variance"]) == -2 and D(by[oil]["quantity_after"]) == 15, "oil line: variance −2, 15 after")
check(D(by[soap]["variance"]) == 0, "soap line recorded with variance 0")
check(D(c1["variance_value"]) == D("-6.00") + D("1.00") + D("6.00"), f"variance valued at cost: −6.00 + 1.00 + 6.00 (got {c1['variance_value']})")
check(c1["items"][-1]["variant_id"] == soap, "matching products are listed last")
s, mv = call("GET", f"/inventory/movements?location_id={shop}&variant_id={oil}", token=T, quiet=True)
mv = mv.get("items", mv) if isinstance(mv, dict) else mv
check(mv[0]["movement_type"] == "count_adjustment" and D(mv[0]["quantity_delta"]) == -2, "a count_adjustment movement of −2 for oil")
s, mv = call("GET", f"/inventory/movements?location_id={shop}&variant_id={soap}", token=T, quiet=True)
mv = mv.get("items", mv) if isinstance(mv, dict) else mv
check(all(m["movement_type"] != "count_adjustment" for m in mv), "no movement for the product that matched")

print("\n== Replays")
s, again = count(items, k=k, expect=200, label="the same request again (lost response) is replayed")
check(again["id"] == c1["id"] and stock(shop, oil) == 15, "replay changed nothing")
s, js = count(items[:1], k=k, expect=409, label="the same key with different lines is refused")
check(code(js) == "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT")

print("\n== More sold after counting than was on the shelf")
# counted 0 while the system showed 15, then 1 more sold: stock cannot go below zero
call("POST", "/inventory/adjustments", {"location_id": shop, "variant_id": oil, "movement_type": "adjustment_out", "quantity_delta": "-1", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
s, c2 = count([{"variant_id": oil, "counted_quantity": "0", "system_quantity": "15"}], label="post a count of 0")
check(stock(shop, oil) == 0 and D(c2["items"][0]["quantity_after"]) == 0, "stock stops at zero; the line shows 0 after")

print("\n== A count racing a transfer for the same stock")
call("POST", "/inventory/adjustments", {"location_id": shop, "variant_id": soap, "movement_type": "adjustment_in", "quantity_delta": "10", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
res = []
def do_count():
    res.append(count([{"variant_id": soap, "counted_quantity": "18", "system_quantity": "20"}, {"variant_id": rice, "counted_quantity": "51.25", "system_quantity": "51.25"}], label="race: count", expect=201)[0])
def do_transfer():
    res.append(call("POST", "/inventory/transfers", {"from_location_id": shop, "to_location_id": store, "items": [{"variant_id": rice, "quantity": "1"}, {"variant_id": soap, "quantity": "5"}], "idempotency_key": key(), "receive_now": True}, token=T, expect=201, label="race: transfer")[0])
ths = [threading.Thread(target=do_count), threading.Thread(target=do_transfer)]
[t.start() for t in ths]; [t.join() for t in ths]
check(sorted(res) == [201, 201], "both went through (no deadlock)")
check(stock(shop, soap) == 13, f"soap: 20 − 5 moved − 2 missing = 13 (got {stock(shop, soap)})")

print("\n== Lists, other locations and permissions")
s, lst = call("GET", "/inventory/counts", token=T, expect=200)
check([c["count_number"] for c in lst][:3] == [3, 2, 1], "newest first")
s, one = call("GET", f"/inventory/counts/{c1['id']}", token=T, expect=200)
check(len(one["items"]) == 4, "a count with its lines")
call("GET", "/inventory/counts/999999", token=T, expect=404, label="an unknown count is 404")
s, cs = count([{"variant_id": oil, "counted_quantity": "6"}], loc=store, label="count the storeroom")
check(stock(store, oil) == 6 and stock(shop, oil) == 0, "only the storeroom changed")
s, lst = call("GET", f"/inventory/counts?location_id={store}", token=T, expect=200)
check(len(lst) == 1, "one count at the storeroom")
roles = call("GET", "/roles", token=T)[1]
call("POST", "/users", {"name": "Cash", "username": "cash", "initial_password": PW + "x", "role_ids": [[r for r in roles if r["role_key"] == "cashier"][0]["id"]]}, token=T, expect=201, quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW + "x"}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/auth/change-password", {"current_password": PW + "x", "new_password": PW}, token=C, expect=[200, 204], quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW}, expect=200, quiet=True)[1]["access_token"]
count([{"variant_id": oil, "counted_quantity": "1"}], token=C, expect=403, label="a cashier cannot post a count")

print()
if failures:
    print(f"{len(failures)} COUNT CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL COUNT CHECKS PASSED")
