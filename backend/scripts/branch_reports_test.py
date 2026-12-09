#!/usr/bin/env python3
"""
Reports and the dashboard per branch (stdlib only).

A shop with two branches, Harare (default) and Bulawayo, with sales, stock and tills at each.
Every report takes ?location_id=; without it the owner sees the whole business and staff who
work at some branches only see those branches. Asking for a branch you do not work at is refused.

Usage: python3 scripts/branch_reports_test.py [BASE_URL]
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

import datetime
D = lambda v: round(float(v or 0), 4)

print("== A shop with two branches")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Branch reports {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"r{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW}, expect=200, quiet=True)[1]["access_token"]
O = login("owner")
hre = call("GET", "/locations", token=O, quiet=True)[1][0]
byo = call("POST", "/locations", {"name": "Bulawayo", "code": "BYO", "location_type": "store"}, token=O, expect=201, quiet=True)[1]
H, Bq = f"location_id={hre['id']}", f"location_id={byo['id']}"
each = [u for u in call("GET", "/units", token=O, quiet=True)[1] if not u["allows_decimal"]][0]
p = call("POST", "/products", {"name": "Bread", "variant": {"name": "Loaf", "sku": f"BREAD-{SUFFIX}", "unit_id": each["id"], "selling_price": "1.20", "cost_price": "0.70"}}, token=O, expect=201, quiet=True)[1]
vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=O, quiet=True)[1][0]["id"]
for loc in (hre, byo):
    call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "50", "idempotency_key": key()}, token=O, expect=[200, 201], quiet=True)
till_h = call("POST", "/cash-registers", {"location_id": hre["id"], "code": "H1", "name": "Harare till"}, token=O, expect=201, quiet=True)[1]
till_b = call("POST", "/cash-registers", {"location_id": byo["id"], "code": "B1", "name": "Bulawayo till"}, token=O, expect=201, quiet=True)[1]
for t in (till_h, till_b):
    call("POST", f"/cash-registers/{t['id']}/sessions", {"opening_float": "10"}, token=O, expect=[200, 201], quiet=True)
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O, quiet=True)[1] if r.get("role_key")}
tinashe = call("POST", "/users", {"name": "Tinashe", "username": "tinashe", "initial_password": PW, "role_ids": [roles["manager"]]}, token=O, expect=201, quiet=True)[1]
call("PUT", f"/users/{tinashe['id']}/locations", {"all_locations": False, "location_ids": [byo["id"]]}, token=O, expect=200, quiet=True)
M = login("tinashe")


def sell(loc, qty, method="card"):
    total = f"{1.2 * qty:.2f}"
    s, sale = call("POST", "/sales", {"location_id": loc["id"], "items": [{"variant_id": vid, "quantity": str(qty), "unit_price": "1.20"}]}, token=O, expect=201, quiet=True)
    s, done = call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(),
        "payments": [{"payment_method": method, "amount": total, "tendered_amount": total}]}, token=O, expect=200, quiet=True)
    return sale


sell(hre, 2)                       # Harare: 2 loaves, $2.40
b1 = sell(byo, 1)                  # Bulawayo: 1 loaf, $1.20
b2 = sell(byo, 3)                  # Bulawayo: 3 loaves, $3.60, voided below
call("POST", f"/sales/{b2['id']}/void", {"reason": "Rung up twice", "idempotency_key": key(), "refunds": [{"payment_method": "card", "amount": "3.60"}]}, token=O, expect=[200, 201], quiet=True)
today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
R = lambda name, q="", t=O, **kw: call("GET", f"/reports/{name}?from={today}&to={today}" + (f"&{q}" if q else ""), token=t, **kw)

print("\n== Dashboard")
d = call("GET", "/reports/dashboard", token=O, expect=200, label="the owner's dashboard: whole business")[1]
check(D(d["sales_total"]) == 3.60 and d["sales_transaction_count"] == 2, f"…$3.60 in 2 sales ({d['sales_total']}, {d['sales_transaction_count']})")
check(d["location_ids"] is None and len(d["cash_registers"]) == 2, "…both tills, no branch filter")
d = call("GET", f"/reports/dashboard?{H}", token=O, expect=200, label="Harare only")[1]
check(D(d["sales_total"]) == 2.40 and d["sales_transaction_count"] == 1 and [r["register_id"] for r in d["cash_registers"]] == [till_h["id"]], "…$2.40, 1 sale, Harare's till")
check(all(m.get("location_id") == hre["id"] for m in d["recent_stock_movements"]), "…only Harare's stock movements")
d = call("GET", "/reports/dashboard", token=M, expect=200, label="Tinashe (Bulawayo only), no branch given")[1]
check(D(d["sales_total"]) == 1.20 and d["location_ids"] == [byo["id"]], "…sees Bulawayo only ($1.20)")
s, js = call("GET", f"/reports/dashboard?{H}", token=M, expect=403, label="Tinashe asks for Harare")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
call("GET", f"/reports/dashboard?{Bq}", token=M, expect=200, label="…but may ask for Bulawayo")

print("\n== Sales reports")
check(D(R("sales/summary", expect=200, label="summary, whole business")[1]["gross_sales"]) == 3.60, "…$3.60")
check(D(R("sales/summary", H, expect=200, label="summary, Harare")[1]["gross_sales"]) == 2.40, "…$2.40")
check(D(R("sales/summary", t=M, expect=200, label="summary for Tinashe")[1]["gross_sales"]) == 1.20, "…$1.20")
items = R("sales/by-product", Bq, expect=200, label="by product, Bulawayo")[1]["items"]
check(len(items) == 1 and D(items[0]["quantity_sold"]) == 1, "…1 loaf")
items = R("sales/by-product", expect=200, label="by product, whole business")[1]["items"]
check(D(items[0]["quantity_sold"]) == 3, "…3 loaves")
pm = R("sales/by-payment-method", H, expect=200, label="by payment method, Harare")[1]["items"]
check([(x["payment_method"], D(x["amount"])) for x in pm] == [("card", 2.40)], f"…card $2.40 ({pm})")
cat = R("sales/by-category", Bq, expect=200, label="by category, Bulawayo")[1]["items"]
check(sum(D(x["gross_sales"]) for x in cat) == 1.20, "…$1.20")
gp = R("sales/gross-profit", H, expect=200, label="gross profit, Harare")[1]
check(D(gp["revenue"]) == 2.40 and D(gp["cost_of_goods_sold"]) == 1.40, f"…revenue $2.40, cost $1.40 ({gp['revenue']}, {gp['cost_of_goods_sold']})")
rt = R("sales/returns", H, expect=200, label="returns and voids, Harare")[1]
check(rt["voids"]["count"] == 0 and rt["refunds"]["count"] == 0, "…no voids at Harare")
rt = R("sales/returns", Bq, expect=200, label="returns and voids, Bulawayo")[1]
check(rt["voids"]["count"] == 1 and D(rt["voids"]["value"]) == 3.60, "…the $3.60 void is Bulawayo's")
tx = R("sales/transactions", t=M, expect=200, label="transactions for Tinashe")[1]["items"]
check({x["location_id"] for x in tx} == {byo["id"]} and len(tx) == 2, "…Bulawayo's two sales")

print("\n== VAT")
v = R("tax/vat", expect=200, label="VAT, whole business")[1]
check(v["vat_payable"] is not None and v["input_is_whole_business_only"] is False, "…VAT payable worked out")
v = R("tax/vat", Bq, expect=200, label="VAT, Bulawayo")[1]
check(v["vat_payable"] is None and v["input_is_whole_business_only"] is True, "…output VAT only: no VAT payable for one branch")

print("\n== Stock")
st = R("inventory/stock", H, expect=200, label="stock, Harare")[1]["items"]
check(D(st[0]["quantity_on_hand"]) == 48, f"…48 loaves ({st[0]['quantity_on_hand']})")
st = R("inventory/stock", expect=200, label="stock, whole business")[1]["items"]
check(D(st[0]["quantity_on_hand"]) == 97, f"…97 loaves ({st[0]['quantity_on_hand']})")
st = R("inventory/stock", t=M, expect=200, label="stock for Tinashe")[1]["items"]
check(D(st[0]["quantity_on_hand"]) == 49, "…Bulawayo's 49")
val = R("inventory/valuation", Bq, expect=200, label="stock value, Bulawayo")[1]
check(D(val["valued_stock"]) == round(49 * 0.7, 4), f"…49 × $0.70 ({val['valued_stock']})")
act = R("inventory/activity", H, expect=200, label="stock activity, Harare")[1]
check(D(act["sold_quantity"]) == 2, "…2 sold")
mv = R("inventory/movements", t=M, expect=200, label="movements for Tinashe")[1]["items"]
check({x["location_id"] for x in mv} == {byo["id"]}, "…Bulawayo's only")

print("\n== Cash and purchasing")
regs = call("GET", "/reports/cash/registers", token=M, expect=200, label="tills for Tinashe")[1]
check([r["id"] for r in regs] == [till_b["id"]], "…Bulawayo's till")
ses = R("cash/sessions", t=M, expect=200, label="shifts for Tinashe")[1]["items"]
check([x["register_code"] for x in ses] == ["B1"], "…Bulawayo's shift only")
ses = R("cash/sessions", expect=200, label="shifts, whole business")[1]["items"]
check(sorted(x["register_code"] for x in ses) == ["B1", "H1"], "…both shifts")
ps = R("purchasing/summary", Bq, expect=200, label="purchasing, Bulawayo")[1]
check(ps["orders_and_invoices_are_whole_business"] is True, "…says orders and invoices are for the whole business")
ps = R("purchasing/summary", expect=200, label="purchasing, whole business")[1]
check(ps["orders_and_invoices_are_whole_business"] is False, "…no note")

print("\n== Alerts")
sup = call("POST", "/suppliers", {"name": "Late Supplies", "payment_terms_days": 7}, token=O, expect=201, quiet=True)[1]
po = call("POST", "/purchases", {"supplier_id": sup["id"], "order_date": "2026-01-01", "expected_delivery_date": "2026-01-05", "items": [{"variant_id": vid, "ordered_quantity": "10", "unit_cost": "0.70"}]}, token=O, expect=201, quiet=True)[1]
call("POST", f"/purchases/{po['id']}/submit", token=O, expect=[200, 201, 204], quiet=True)
al = call("GET", f"/reports/alerts?{Bq}", token=O, expect=200, label="the owner's alerts for Bulawayo")[1]
check(len(al["overdue_orders"]) == 1, "…still list the late delivery (orders are not tied to a branch; the owner works at every branch)")
al = call("GET", "/reports/alerts", token=M, expect=200, label="alerts for Tinashe")[1]
check(al["location_ids"] == [byo["id"]] and al["voids_today"]["count"] == 1, "…Bulawayo's: the void")
check(al["overdue_orders"] == [], "…but not the business's purchase orders")
al = call("GET", f"/reports/alerts?{H}", token=O, expect=200, label="alerts, Harare")[1]
check(al["voids_today"]["count"] == 0, "…no voids at Harare")
s, js = call("GET", f"/reports/alerts?{H}", token=M, expect=403, label="Tinashe asks for Harare's alerts")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")
s, js = call("GET", f"/reports/inventory/stock?{H}", token=M, expect=403, label="…or Harare's stock")
check(denied(s, js), "…LOCATION_NOT_ALLOWED")

print()
if failures:
    print(f"{len(failures)} BRANCH REPORT CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL BRANCH REPORT CHECKS PASSED")
