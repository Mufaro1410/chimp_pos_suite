#!/usr/bin/env python3
"""
Staff per branch, end to end (stdlib only).

A shop with two branches, Harare (default) and Bulawayo. Chipo (cashier) works only at Harare,
Tinashe (manager) only at Bulawayo. Checks that each sees and uses only their own branch's
locations, tills, sales, stock, transfers, counts and offline operations, and that the owner
(every branch) is unaffected.

Usage: python3 scripts/branch_staff_test.py [BASE_URL]
"""
import json, sys, uuid, urllib.parse, urllib.request, urllib.error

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
        js = {"text": data.decode(errors="replace")}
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


def denied(status, js):
    return status == 403 and code(js) == "LOCATION_NOT_ALLOWED"


key = lambda: str(uuid.uuid4())

print("== A shop with two branches and staff at each")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Two branches {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"t{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW}, expect=200, quiet=True)[1]["access_token"]
O = login("owner")
me = call("GET", "/auth/me", token=O, quiet=True)[1]
hre = call("GET", "/locations", token=O)[1][0]
byo = call("POST", "/locations", {"name": "Bulawayo", "code": "BYO", "location_type": "store"}, token=O, expect=201)[1]
each = [u for u in call("GET", "/units", token=O, quiet=True)[1] if not u["allows_decimal"]][0]
p = call("POST", "/products", {"name": "Bread", "variant": {"name": "Loaf", "sku": f"BREAD-{SUFFIX}", "unit_id": each["id"], "selling_price": "1.20"}}, token=O, expect=201, quiet=True)[1]
vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=O, quiet=True)[1][0]["id"]
for loc in (hre, byo):
    call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "50", "idempotency_key": key()}, token=O, expect=[200, 201], quiet=True)
till_h = call("POST", "/cash-registers", {"location_id": hre["id"], "code": "H1", "name": "Harare till"}, token=O, expect=201, quiet=True)[1]
till_b = call("POST", "/cash-registers", {"location_id": byo["id"], "code": "B1", "name": "Bulawayo till"}, token=O, expect=201, quiet=True)[1]
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O, quiet=True)[1] if r.get("role_key")}
chipo = call("POST", "/users", {"name": "Chipo", "username": "chipo", "initial_password": PW, "role_ids": [roles["cashier"]]}, token=O, expect=201, quiet=True)[1]
tinashe = call("POST", "/users", {"name": "Tinashe", "username": "tinashe", "initial_password": PW, "role_ids": [roles["manager"]]}, token=O, expect=201, quiet=True)[1]
check(chipo["all_locations"] is True and chipo["location_ids"] == [], "new users work at every branch")

print("\n== Assigning branches")
s, u = call("PUT", f"/users/{chipo['id']}/locations", {"all_locations": False, "location_ids": [hre["id"]]}, token=O, expect=200, label="Chipo: Harare only")
check(u["all_locations"] is False and u["location_ids"] == [hre["id"]], "Chipo's branches are saved")
call("PUT", f"/users/{tinashe['id']}/locations", {"all_locations": False, "location_ids": [byo["id"]]}, token=O, expect=200, label="Tinashe: Bulawayo only")
call("PUT", f"/users/{chipo['id']}/locations", {"all_locations": False, "location_ids": []}, token=O, expect=400, label="no branch at all is refused")
call("PUT", f"/users/{chipo['id']}/locations", {"all_locations": True, "location_ids": [hre["id"]]}, token=O, expect=400, label="'every branch' plus a list is refused")
call("PUT", f"/users/{chipo['id']}/locations", {"all_locations": False, "location_ids": [999999999]}, token=O, expect=400, label="an unknown branch is refused")
call("PUT", f"/users/{me['user_id']}/locations", {"all_locations": False, "location_ids": [hre["id"]]}, token=O, expect=400, label="you cannot limit your own branches")
C, M = login("chipo"), login("tinashe")
call("PUT", f"/users/{chipo['id']}/locations", {"all_locations": True}, token=C, expect=403, label="a cashier cannot change branches")

print("\n== Each person sees only their branches")
check([l["id"] for l in call("GET", "/locations", token=C)[1]] == [hre["id"]], "Chipo's locations: Harare")
check([l["id"] for l in call("GET", "/locations", token=M)[1]] == [byo["id"]], "Tinashe's locations: Bulawayo")
check(len(call("GET", "/locations", token=O)[1]) == 2, "the owner still sees both")
check(len(call("GET", "/locations?all=true", token=M)[1]) == 2, "?all=true lists every branch (where stock can be sent)")
check([r["id"] for r in call("GET", "/cash-registers", token=C)[1]] == [till_h["id"]], "Chipo's tills: Harare's")
stock_m = call("GET", f"/inventory/stock?variant_id={vid}", token=M)[1]
check({r["location_id"] for r in stock_m} == {byo["id"]}, "Tinashe's stock: Bulawayo's")
check({r["location_id"] for r in call("GET", "/inventory/movements", token=M)[1]} == {byo["id"]}, "Tinashe's movements: Bulawayo's")

print("\n== Selling")


def sale(token, loc, label, expect=201):
    return call("POST", "/sales", {"location_id": loc["id"], "items": [{"variant_id": vid, "quantity": "1", "unit_price": "1.20"}]}, token=token, expect=expect, label=label)


s, js = sale(C, byo, "Chipo cannot start a sale at Bulawayo", expect=403)
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
s, hs = sale(C, hre, "Chipo sells at Harare")
call("POST", f"/sales/{hs['id']}/checkout", {"expected_version": hs["version"], "idempotency_key": key(),
    "payments": [{"payment_method": "card", "amount": "1.20", "tendered_amount": "1.20"}]}, token=C, expect=200, label="…and takes payment")
s, js = call("POST", f"/cash-registers/{till_b['id']}/sessions", {"opening_float": "10"}, token=C, expect=403, label="Chipo cannot open Bulawayo's till")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
s, sess = call("POST", f"/cash-registers/{till_h['id']}/sessions", {"opening_float": "10"}, token=C, expect=[200, 201], label="Chipo opens Harare's till")
s, bs = sale(O, byo, "the owner sells at Bulawayo")
call("POST", f"/sales/{bs['id']}/checkout", {"expected_version": bs["version"], "idempotency_key": key(),
    "payments": [{"payment_method": "card", "amount": "1.20", "tendered_amount": "1.20"}]}, token=O, expect=200, quiet=True)
s, js = call("GET", f"/sales/{bs['id']}", token=C, expect=403, label="Chipo cannot open a Bulawayo sale")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
call("GET", f"/sales/{bs['id']}/receipt", token=C, expect=403, label="…nor its receipt")
call("POST", f"/sales/{bs['id']}/void", {"reason": "Rung up twice", "idempotency_key": key(), "refunds": [{"payment_method": "card", "amount": "1.20"}]}, token=M, expect=[200, 201], label="Tinashe (Bulawayo) can void it")
check([x["id"] for x in call("GET", "/sales?status=completed", token=C)[1]] == [hs["id"]], "Chipo's sales list: Harare's only")
check({x["id"] for x in call("GET", "/sales", token=O)[1]} >= {hs["id"], bs["id"]}, "the owner's list has both")
call("GET", f"/sales/{hs['id']}", token=O, expect=200, label="the owner opens any sale")

print("\n== Stock work")
s, js = call("POST", "/inventory/adjustments", {"location_id": hre["id"], "variant_id": vid, "movement_type": "adjustment_out", "quantity_delta": "-1", "idempotency_key": key()}, token=M, expect=403, label="Tinashe cannot adjust Harare's stock")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
call("POST", "/inventory/adjustments", {"location_id": byo["id"], "variant_id": vid, "movement_type": "adjustment_out", "quantity_delta": "-1", "idempotency_key": key()}, token=M, expect=[200, 201], label="…but can adjust Bulawayo's")
call("POST", "/inventory/transfers", {"from_location_id": hre["id"], "to_location_id": byo["id"], "idempotency_key": key(), "items": [{"variant_id": vid, "quantity": "2"}]}, token=M, expect=403, label="Tinashe cannot send stock out of Harare")
call("POST", "/inventory/transfers", {"from_location_id": byo["id"], "to_location_id": hre["id"], "receive_now": True, "idempotency_key": key(), "items": [{"variant_id": vid, "quantity": "1"}]}, token=M, expect=403, label="…nor mark it received at Harare straight away")
s, t = call("POST", "/inventory/transfers", {"from_location_id": byo["id"], "to_location_id": hre["id"], "idempotency_key": key(), "items": [{"variant_id": vid, "quantity": "2"}]}, token=M, expect=201, label="Tinashe sends 2 loaves to Harare")
call("GET", f"/inventory/transfers/{t['id']}", token=M, expect=200, label="…sees the transfer (from his branch)")
recv = {"expected_version": t["version"], "items": [{"item_id": t["items"][0]["id"], "quantity_received": "2"}]}
s, js = call("POST", f"/inventory/transfers/{t['id']}/receive", recv, token=M, expect=403, label="…but cannot receive it at Harare")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
check(len(call("GET", "/inventory/transfers", token=M)[1]) == 1, "Tinashe's transfers list shows it")
call("POST", f"/inventory/transfers/{t['id']}/receive", recv, token=O, expect=200, label="the owner receives it at Harare")
call("POST", "/inventory/counts", {"location_id": hre["id"], "idempotency_key": key(), "items": [{"variant_id": vid, "counted_quantity": "1"}]}, token=M, expect=403, label="Tinashe cannot count Harare")
s, cnt = call("POST", "/inventory/counts", {"location_id": byo["id"], "idempotency_key": key(), "items": [{"variant_id": vid, "counted_quantity": "46"}]}, token=M, expect=201, label="…but can count Bulawayo")
call("GET", f"/inventory/counts/{cnt['id']}", token=C, expect=[403], label="Chipo cannot open Bulawayo's count")

print("\n== Offline")
pulled = call("GET", "/sync/pull/locations", token=C, expect=200)[1]["items"]
check([x["id"] for x in pulled] == [hre["id"]], "Chipo's offline copy has only Harare")
regs = call("GET", "/sync/pull/registers", token=C, expect=200)[1]["items"]
check([x["id"] for x in regs] == [till_h["id"]], "…and only Harare's till")
s, many = call("POST", "/sync/pull", {"feeds": {"locations": None, "registers": None, "products": None}, "tax_rates": True}, token=C, expect=200, label="the whole catalogue in one request (POST /sync/pull)")
check([x["id"] for x in many["feeds"]["locations"]["items"]] == [hre["id"]] and [x["id"] for x in many["feeds"]["registers"]["items"]] == [till_h["id"]], "…limited to Chipo's branch")
check(len(many["feeds"]["products"]["items"]) >= 1 and isinstance(many.get("tax_rates"), list), "…with products and VAT rates")
again = call("POST", "/sync/pull", {"feeds": {"products": many["feeds"]["products"]["next_cursor"]}}, token=C, expect=200, quiet=True)[1]
single = call("GET", "/sync/pull/products?cursor=" + urllib.parse.quote(many["feeds"]["products"]["next_cursor"]), token=C, quiet=True)[1]
# (a caught-up cursor stays a minute behind, so very recent rows come again: same as the single-feed pull)
check(len(again["feeds"]["products"]["items"]) == len(single["items"]) and "tax_rates" not in again, "with its cursor it answers like the single-feed pull, without VAT rates")
call("POST", "/sync/pull", {"feeds": {"nonsense": None}}, token=C, expect=404, label="an unknown feed is refused")
call("POST", "/sync/pull", {"feeds": {}}, token=C, expect=400, label="no feeds is refused")
op = str(uuid.uuid4())
s, res = call("POST", "/sync/push", {"device_id": "chipo-phone", "operations": [{"client_op_id": op, "op_type": "sale.checkout",
    "payload": {"location_id": byo["id"], "items": [{"variant_id": vid, "quantity": "1", "unit_price": "1.20"}],
                "payments": [{"payment_method": "card", "amount": "1.20", "tendered_amount": "1.20"}]}}]}, token=C, expect=200, label="an offline sale recorded at Bulawayo")
r0 = res["results"][0]
check(r0["status"] == "rejected" and r0.get("error", {}).get("code") == "LOCATION_NOT_ALLOWED", f"…is rejected for a manager to look at ({r0['status']})")

print("\n== Today's sales only (?today=true)")
import datetime
old = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=2)).isoformat()
s, res = call("POST", "/sync/push", {"device_id": "owner-laptop", "operations": [{"client_op_id": str(uuid.uuid4()), "op_type": "sale.checkout", "client_created_at": old,
    "payload": {"location_id": hre["id"], "items": [{"variant_id": vid, "quantity": "1", "unit_price": "1.20"}],
                "payments": [{"payment_method": "card", "amount": "1.20", "tendered_amount": "1.20"}]}}]}, token=O, expect=200, label="a sale made offline two days ago syncs")
old_id = res["results"][0]["result"]["sale_id"]
check(res["results"][0]["status"] == "applied", "…applied")
all_ids = {x["id"] for x in call("GET", "/sales?status=completed", token=O)[1]}
today_ids = {x["id"] for x in call("GET", "/sales?status=completed&today=true", token=O)[1]}
check(old_id in all_ids and old_id not in today_ids and hs["id"] in today_ids, "today=true leaves out the sale from two days ago")

print("\n== Back to every branch")
call("PUT", f"/users/{chipo['id']}/locations", {"all_locations": True}, token=O, expect=200, label="Chipo: every branch again")
check(len(call("GET", "/locations", token=C)[1]) == 2, "Chipo now sees both branches, straight away")
call("GET", f"/sales/{bs['id']}", token=C, expect=200, label="…and can open the Bulawayo sale")

print()
if failures:
    print(f"FAILED ({len(failures)}):", *failures, sep="\n  - ")
    sys.exit(1)
print("ALL BRANCH STAFF CHECKS PASSED")
