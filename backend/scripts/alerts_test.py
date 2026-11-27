#!/usr/bin/env python3
"""
Reorder levels and the owner alerts report, end to end (stdlib only).

Usage: python3 scripts/alerts_test.py [BASE_URL]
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

print("== Shop")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Alerts Shop {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"a{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200)[1]["access_token"]
shop = call("GET", "/locations", token=T)[1][0]["id"]
units = call("GET", "/units", token=T)[1]
each = [u for u in units if not u["allows_decimal"]][0]

def variant_of(p):
    return call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T, quiet=True)[1][0]
def stock_in(vid, qty):
    call("POST", "/inventory/adjustments", {"location_id": shop, "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": str(qty), "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)

print("\n== Reorder levels on products")
s, js = call("POST", "/products", {"name": "Bad", "variant": {"name": "Default", "unit_id": each["id"], "selling_price": "1", "reorder_level": "-1"}}, token=T, expect=400, label="a negative reorder level is refused")
check(code(js) == "INVALID_REORDER_LEVEL", "INVALID_REORDER_LEVEL")
s, oilp = call("POST", "/products", {"name": "Cooking Oil", "variant": {"name": "2L", "sku": f"OIL-{SUFFIX}", "unit_id": each["id"], "selling_price": "4.50", "cost_price": "3.00", "reorder_level": "6"}}, token=T, expect=201, label="create with a reorder level of 6")
oil = variant_of(oilp)
check(D(oil["reorder_level"]) == 6, "the variant carries reorder_level 6")
pid = oilp.get("id") or oilp["product"]["id"]
s, js = call("PUT", f"/products/{pid}", {"name": "Cooking Oil", "track_inventory": True, "variant": {"name": "2L", "sku": f"OIL-{SUFFIX}", "unit_id": each["id"], "selling_price": "4.60", "cost_price": "3.00"}}, token=T, expect=200, label="update without reorder_level")
check(D(variant_of(oilp)["reorder_level"]) == 6, "left out: unchanged")
s, sugarp = call("POST", "/products", {"name": "Sugar", "variant": {"name": "2kg", "sku": f"SUG-{SUFFIX}", "unit_id": each["id"], "selling_price": "2.35", "cost_price": "1.50"}}, token=T, expect=201, label="create without a reorder level")
sugar = variant_of(sugarp)
check(sugar["reorder_level"] is None, "no reorder level")
s, v = call("PUT", f"/products/{sugarp.get('id') or sugarp['product']['id']}/variants/{sugar['id']}", {"name": "2kg", "sku": f"SUG-{SUFFIX}", "unit_id": each["id"], "selling_price": "2.35", "cost_price": "1.50", "reorder_level": "10", "expected_version": sugar["version"]}, token=T, expect=200, label="set a reorder level on the variant")
sugar = variant_of(sugarp)
check(D(sugar["reorder_level"]) == 10, "sugar reorder level 10")
s, v = call("PUT", f"/products/{sugarp.get('id') or sugarp['product']['id']}/variants/{sugar['id']}", {"name": "2kg", "sku": f"SUG-{SUFFIX}", "unit_id": each["id"], "selling_price": "2.35", "cost_price": "1.50", "reorder_level": None, "expected_version": sugar["version"]}, token=T, expect=200, label="clear it with null")
sugar = variant_of(sugarp)
check(sugar["reorder_level"] is None, "cleared")
s, v = call("PUT", f"/products/{sugarp.get('id') or sugarp['product']['id']}/variants/{sugar['id']}", {"name": "2kg", "sku": f"SUG-{SUFFIX}", "unit_id": each["id"], "selling_price": "2.35", "cost_price": "1.50", "reorder_level": "10", "expected_version": sugar["version"]}, token=T, expect=200, quiet=True)
s, saltp = call("POST", "/products", {"name": "Salt", "variant": {"name": "1kg", "sku": f"SAL-{SUFFIX}", "unit_id": each["id"], "selling_price": "0.80", "reorder_level": "3"}}, token=T, expect=201, quiet=True)
salt = variant_of(saltp)
stock_in(oil["id"], 5)      # 5 <= 6: low
stock_in(sugar["id"], 40)   # fine
stock_in(salt["id"], 1)     # will sell out

print("\n== Selling, a till shortfall and a void")
rid = call("POST", "/cash-registers", {"location_id": shop, "code": "T1", "name": "Till 1"}, token=T, expect=201, quiet=True)[1]["id"]
sess = call("POST", f"/cash-registers/{rid}/sessions", {"opening_float": "10"}, token=T, expect=[200, 201], quiet=True)[1]
def sell(vid, qty, price, void=False):
    s, sale = call("POST", "/sales", {"location_id": shop, "items": [{"variant_id": vid, "quantity": str(qty), "unit_price": price}]}, token=T, expect=[200, 201], quiet=True)
    total = sale["total_amount"]
    s, done = call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(), "register_id": rid,
        "payments": [{"payment_method": "cash", "amount": total, "tendered_amount": total}]}, token=T, expect=200, quiet=True)
    if void:
        call("POST", f"/sales/{sale['id']}/void", {"idempotency_key": key(), "reason": "Rung up twice", "register_id": rid,
             "refunds": [{"payment_method": "cash", "amount": total}]}, token=T, expect=[200, 201], label="void a sale")
    return done
sell(salt["id"], 1, "0.80")
sell(sugar["id"], 2, "2.35", void=True)
s, summ = call("GET", f"/cash-sessions/{sess['id']}/summary", token=T, quiet=True)
expected = D(summ.get("calculated_expected_cash") or summ.get("expected_cash"))
call("POST", f"/cash-sessions/{sess['id']}/close", {"closing_cash_count": str(expected - D("2.00"))}, token=T, expect=200, label="close the till $2 short")

print("\n== Overdue order and a count with a loss")
sup = call("POST", "/suppliers", {"name": "Acme", "payment_terms_days": 30}, token=T, expect=201, quiet=True)[1]
po = call("POST", "/purchases", {"supplier_id": sup["id"], "expected_delivery_date": "2026-01-05", "order_date": "2026-01-01", "items": [{"variant_id": oil["id"], "ordered_quantity": "12", "unit_cost": "3.00"}]}, token=T, expect=201, quiet=True)[1]
call("POST", f"/purchases/{po['id']}/submit", token=T, expect=[200, 204], quiet=True)
call("POST", "/inventory/counts", {"location_id": shop, "idempotency_key": key(), "items": [{"variant_id": sugar["id"], "counted_quantity": "37", "system_quantity": "40"}]}, token=T, expect=201, label="count 3 sugar missing")

print("\n== The alerts report")
s, a = call("GET", "/reports/alerts", token=T, expect=200, label="GET /reports/alerts")
check(a["low_stock"]["count"] == 1 and a["low_stock"]["items"][0]["product_name"] == "Cooking Oil", "low stock: Cooking Oil (5, reorder at 6)")
check(D(a["low_stock"]["items"][0]["quantity_on_hand"]) == 5 and D(a["low_stock"]["items"][0]["reorder_level"]) == 6, "with its quantity and reorder level")
check(a["out_of_stock"]["count"] == 1 and a["out_of_stock"]["items"][0]["product_name"] == "Salt", "out of stock and selling: Salt")
check(len(a["till_variances"]) == 1 and D(a["till_variances"][0]["variance"]) == D("-2") and a["till_variances"][0]["register_name"] == "Till 1", "till variance: Till 1 −2.00")
check(len(a["overdue_orders"]) == 1 and a["overdue_orders"][0]["supplier_name"] == "Acme", "overdue order from Acme")
check(len(a["count_losses"]) == 1 and D(a["count_losses"][0]["variance_value"]) == D("-4.50"), "count loss: 3 × 1.50 = −4.50")
check(a["voids_today"]["count"] == 1 and D(a["voids_today"]["amount"]) == D("4.70") and a["voids_today"]["items"][0]["reason"] == "Rung up twice", "one void today, 4.70")
check(a["tills_open_long"] == [] and a["slow_transfers"] == [] and a["sync_rejected"] == 0, "nothing else to report")
check(a["fiscal"] == {"pending_over_an_hour": 0, "rejected_last_30_days": 0, "days_close_failed": 0}, "no fiscal problems")

print("\n== Low stock in the other reports")
s, dash = call("GET", "/reports/dashboard", token=T, expect=200, quiet=True)
check(dash["low_stock_product_count"] == 1, "dashboard counts 1 product low by its reorder level")
s, low = call("GET", "/reports/inventory/stock?status=low", token=T, expect=200, label="stock report status=low without a threshold uses reorder levels")
check([i["product_name"] for i in low["items"]] == ["Cooking Oil"], "only Cooking Oil")
s, low = call("GET", "/reports/inventory/stock?status=low&threshold=40", token=T, expect=200, quiet=True)
check(sorted(i["product_name"] for i in low["items"]) == ["Cooking Oil", "Sugar"], "an explicit threshold still works (40: oil and sugar)")

print("\n== Permissions")
roles = call("GET", "/roles", token=T)[1]
call("POST", "/users", {"name": "Cash", "username": "cash", "initial_password": PW + "x", "role_ids": [[r for r in roles if r["role_key"] == "cashier"][0]["id"]]}, token=T, expect=201, quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW + "x"}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/auth/change-password", {"current_password": PW + "x", "new_password": PW}, token=C, expect=[200, 204], quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW}, expect=200, quiet=True)[1]["access_token"]
call("GET", "/reports/alerts", token=C, expect=403, label="a cashier cannot see the alerts")

print()
if failures:
    print(f"{len(failures)} ALERTS CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL ALERTS CHECKS PASSED")
