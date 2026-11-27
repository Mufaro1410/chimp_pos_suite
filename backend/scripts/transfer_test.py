#!/usr/bin/env python3
"""
Stock transfers between locations, end to end (stdlib only).

Usage: python3 scripts/transfer_test.py [BASE_URL]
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

print("== Shop with a storeroom and a shop floor")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Transfer Shop {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"t{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200)[1]["access_token"]
shop = call("GET", "/locations", token=T)[1][0]["id"]
store = call("POST", "/locations", {"name": "Storeroom", "code": "STORE", "location_type": "warehouse"}, token=T, expect=201)[1]["id"]
units = call("GET", "/units", token=T)[1]
each = [u for u in units if not u["allows_decimal"]][0]
kg = [u for u in units if u["allows_decimal"]][0]
def product(name, unit, qty):
    p = call("POST", "/products", {"name": name, "variant": {"name": "Default", "sku": f"{name[:3].upper()}-{SUFFIX}", "unit_id": unit["id"], "selling_price": "2.00"}}, token=T, expect=201)[1]
    vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T)[1][0]["id"]
    call("POST", "/inventory/adjustments", {"location_id": store, "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": str(qty), "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
    return vid
oil = product("Cooking Oil", each, 20)
rice = product("Rice", kg, "50")

def stock(loc, vid):
    rows = call("GET", f"/inventory/stock?location_id={loc}", token=T, quiet=True)[1]
    rows = rows.get("items", rows) if isinstance(rows, dict) else rows
    r = [x for x in rows if x["variant_id"] == vid and x["location_id"] == loc]
    return D(r[0]["quantity_on_hand"]) if r else D(0)

print("\n== Validation")
s, js = call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": store, "items": [{"variant_id": oil, "quantity": "1"}], "idempotency_key": key()}, token=T, expect=400, label="same location is refused")
check(code(js) == "SAME_LOCATION", "SAME_LOCATION")
s, js = call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": shop, "items": [{"variant_id": oil, "quantity": "1.5"}], "idempotency_key": key()}, token=T, expect=400, label="half a bottle is refused")
check(code(js) == "DECIMAL_QUANTITY_NOT_ALLOWED", "DECIMAL_QUANTITY_NOT_ALLOWED")
s, js = call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": shop, "items": [{"variant_id": oil, "quantity": "25"}], "idempotency_key": key()}, token=T, expect=409, label="more than the storeroom holds is refused")
check(code(js) == "INSUFFICIENT_STOCK" and "Cooking Oil" in js["error"]["message"], "INSUFFICIENT_STOCK names the product")
call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": shop, "items": [{"variant_id": oil, "quantity": "1"}, {"variant_id": oil, "quantity": "2"}], "idempotency_key": key()}, token=T, expect=400, label="the same product twice is refused")
check(stock(store, oil) == 20 and stock(shop, oil) == 0, "refused transfers moved nothing")

print("\n== Send, then receive with a shortfall")
k = key()
body = {"from_location_id": store, "to_location_id": shop, "notes": "Weekly restock", "items": [{"variant_id": oil, "quantity": "8"}, {"variant_id": rice, "quantity": "12.5"}], "idempotency_key": k}
s, t1 = call("POST", "/inventory/transfers", body, token=T, expect=201, label="send 8 oil + 12.5 kg rice")
check(t1["status"] == "in_transit" and t1["transfer_number"] == 1 and t1["from_location_name"] == "Storeroom", "transfer #1 is in transit")
check(stock(store, oil) == 12 and stock(shop, oil) == 0, "stock left the storeroom (12) and is not yet in the shop (0)")
s, again = call("POST", "/inventory/transfers", body, token=T, expect=200, label="the same request again (lost response) is replayed")
check(again["id"] == t1["id"] and stock(store, oil) == 12, "replay did not move stock twice")
call("POST", "/inventory/transfers", {**body, "items": [{"variant_id": oil, "quantity": "9"}]}, token=T, expect=409, label="same key, different details")
oil_line = [i for i in t1["items"] if i["variant_id"] == oil][0]
call("POST", f"/inventory/transfers/{t1['id']}/receive", {"expected_version": t1["version"], "items": [{"item_id": oil_line["id"], "quantity_received": "9"}]}, token=T, expect=400, label="cannot receive more than was sent")
s, r1 = call("POST", f"/inventory/transfers/{t1['id']}/receive", {"expected_version": t1["version"], "items": [{"item_id": oil_line["id"], "quantity_received": "7"}], "notes": "One bottle broken"}, token=T, expect=200, label="receive: 7 of 8 oil arrived, rice in full")
check(r1["status"] == "received" and D(r1["quantity_short"]) == 1, "received with 1 short")
check(stock(shop, oil) == 7 and stock(shop, rice) == D("12.5") and stock(store, rice) == D("37.5"), "shop has 7 oil and 12.5 kg rice; storeroom 37.5 kg")
call("POST", f"/inventory/transfers/{t1['id']}/receive", {"expected_version": r1["version"]}, token=T, expect=409, label="a received transfer cannot be received again")
call("POST", f"/inventory/transfers/{t1['id']}/cancel", {"expected_version": r1["version"], "reason": "x"}, token=T, expect=409, label="or cancelled")
mv = call("GET", f"/inventory/movements?variant_id={oil}", token=T, quiet=True)[1]
mv = mv.get("items", mv) if isinstance(mv, dict) else mv
types = sorted(m["movement_type"] for m in mv if m.get("reference_type") == "stock_transfer" or m["movement_type"].startswith("transfer"))
check(types == ["transfer_in", "transfer_out"], f"audit trail: one transfer_out and one transfer_in (got {types})")

print("\n== Cancel while in transit")
s, t2 = call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": shop, "items": [{"variant_id": oil, "quantity": "5"}], "idempotency_key": key()}, token=T, expect=201)
check(stock(store, oil) == 7, "storeroom down to 7")
call("POST", f"/inventory/transfers/{t2['id']}/cancel", {"expected_version": t2["version"], "reason": " "}, token=T, expect=400, label="cancelling needs a reason")
s, c2 = call("POST", f"/inventory/transfers/{t2['id']}/cancel", {"expected_version": t2["version"], "reason": "Van broke down"}, token=T, expect=200, label="cancel")
check(c2["status"] == "cancelled" and stock(store, oil) == 12, "stock is back in the storeroom (12)")

print("\n== One-step move")
s, t3 = call("POST", "/inventory/transfers", {"from_location_id": shop, "to_location_id": store, "receive_now": True, "items": [{"variant_id": oil, "quantity": "2"}], "idempotency_key": key()}, token=T, expect=201, label="shop floor → storeroom in one step")
check(t3["status"] == "received" and stock(shop, oil) == 5 and stock(store, oil) == 14, "moved at once: shop 5, storeroom 14")

print("\n== Two transfers racing for the same stock")
results = []
def race():
    results.append(call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": shop, "items": [{"variant_id": oil, "quantity": "10"}], "idempotency_key": key()}, token=T, quiet=True)[0])
ths = [threading.Thread(target=race) for _ in range(4)]
[t.start() for t in ths]; [t.join() for t in ths]
check(sorted(results) == [201, 409, 409, 409], f"only one of four 10-bottle transfers fits in 14 (got {sorted(results)})")
check(stock(store, oil) == 4, "storeroom never goes below zero (4 left)")

print("\n== Lists and permissions")
s, lst = call("GET", "/inventory/transfers?status=in_transit", token=T, expect=200)
check(len(lst) == 1, "one transfer in transit")
s, lst = call("GET", f"/inventory/transfers?location_id={store}", token=T, expect=200)
check(len(lst) == 4, "four transfers involve the storeroom")
roles = call("GET", "/roles", token=T)[1]
call("POST", "/users", {"name": "Cash", "username": "cash", "initial_password": PW + "x", "role_ids": [[r for r in roles if r["role_key"] == "cashier"][0]["id"]]}, token=T, expect=201, quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW + "x"}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/auth/change-password", {"current_password": PW + "x", "new_password": PW}, token=C, expect=[200, 204], quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/inventory/transfers", {"from_location_id": store, "to_location_id": shop, "items": [{"variant_id": oil, "quantity": "1"}], "idempotency_key": key()}, token=C, expect=403, label="a cashier cannot send stock")

print()
if failures:
    print(f"{len(failures)} TRANSFER CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL TRANSFER CHECKS PASSED")
