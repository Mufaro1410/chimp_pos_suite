#!/usr/bin/env python3
"""
Cashiers adding customers at the till (stdlib only): off unless the shop switches it on; then a
cashier can add a name, phone and tax number and sell to that customer, but not edit customers or
give credit.

Usage: python3 scripts/till_customer_test.py [BASE_URL]
"""
import json, sys, uuid, urllib.request, urllib.error
from decimal import Decimal as D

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


D = lambda v: float(v)
key = lambda: str(uuid.uuid4())
s, reg = call("POST", "/auth/register", {"company": {"name": f"Till customers {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"tc{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW}, expect=200, quiet=True)[1]["access_token"]
O = login("owner")
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O, quiet=True)[1] if r.get("role_key")}
call("POST", "/users", {"name": "Chipo", "username": "chipo", "initial_password": PW, "role_ids": [roles["cashier"]]}, token=O, expect=201, quiet=True)
C = login("chipo")
loc = call("GET", "/locations", token=O, quiet=True)[1][0]
each = [u for u in call("GET", "/units", token=O, quiet=True)[1] if u["code"] == "each"][0]
p = call("POST", "/products", {"name": "Bread", "variant": {"name": "Loaf", "sku": f"BR-{SUFFIX}", "unit_id": each["id"], "selling_price": "1.20"}}, token=O, expect=201, quiet=True)[1]
vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=O, quiet=True)[1][0]["id"]
call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "10", "idempotency_key": key()}, token=O, expect=[200, 201], quiet=True)

print("== Off unless the shop switches it on")
check(call("GET", "/auth/me", token=C, quiet=True)[1]["company"]["till_can_add_customers"] is False, "/me says cashiers may not add customers")
s, js = call("POST", "/customers/till", {"name": "Rudo Moyo", "phone": "0772 000 111"}, token=C, expect=403, label="a cashier tries to add a customer")
check(js["error"]["code"] == "TILL_CUSTOMERS_OFF", "…TILL_CUSTOMERS_OFF")
call("PUT", "/shop/till-customers", {"enabled": True}, token=C, expect=403, label="a cashier cannot switch it on")
call("PUT", "/shop/till-customers", {"enabled": True}, token=O, expect=200, label="the owner switches it on")
check(call("GET", "/auth/me", token=C, quiet=True)[1]["company"]["till_can_add_customers"] is True, "/me now says yes")

print("\n== A cashier adds a customer and sells to them")
s, cust = call("POST", "/customers/till", {"name": "  Rudo Moyo ", "phone": "0772 000 111", "tax_number": "2000999888"}, token=C, expect=201, label="Chipo adds Rudo at the till")
check(cust["name"] == "Rudo Moyo" and cust["phone"] == "0772 000 111" and cust["tax_number"] == "2000999888", "…name, phone and tax number kept")
check(D(cust.get("credit_limit") or 0) == 0, "…with no credit")
s, sale = call("POST", "/sales", {"location_id": loc["id"], "customer_id": cust["id"], "items": [{"variant_id": vid, "quantity": "1", "unit_price": "1.20"}]}, token=C, expect=201, label="a sale for Rudo")
call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(), "payments": [{"payment_method": "cash", "amount": "1.20", "tendered_amount": "2.00"}]}, token=C, expect=[200, 409], quiet=True)
check(call("GET", f"/sales/{sale['id']}", token=C, quiet=True)[1]["customer_id"] == cust["id"], "…the sale carries Rudo (her name goes on the receipt)")

print("\n== But no more than that")
call("POST", "/customers/till", {"name": "  "}, token=C, expect=400, label="a customer needs a name")
call("POST", "/customers/till", {"name": "X", "credit_limit": "500"}, token=C, expect=[400, 422], label="no credit from the till")
call("POST", "/customers", {"name": "Full customer"}, token=C, expect=403, label="the full customer form stays a manager's")
call("PUT", f"/customers/{cust['id']}", {"expected_version": cust["version"], "name": "Changed", "is_active": True}, token=C, expect=403, label="a cashier cannot edit a customer")
call("PUT", "/shop/till-customers", {"enabled": False}, token=O, expect=200, label="the owner switches it off again")
call("POST", "/customers/till", {"name": "Tendai"}, token=C, expect=403, label="…and cashiers cannot add customers any more")

print()
if failures:
    print(f"{len(failures)} TILL CUSTOMER CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL TILL CUSTOMER CHECKS PASSED")
