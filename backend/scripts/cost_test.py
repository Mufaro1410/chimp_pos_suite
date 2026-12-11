#!/usr/bin/env python3
"""
Weighted average cost (stdlib only).

Deliveries and goods coming back from customers blend into a product's cost; counts and adjustments
do not. Every change is in the cost history with why; sales keep the cost they were made at; big cost
rises and selling below cost show in the alerts.

Usage: python3 scripts/cost_test.py [BASE_URL]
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

D = lambda v: round(float(v), 4) if v is not None else None

print("== A product at $8.50")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Cost {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"c{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
cid = reg["company_id"]
O = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200, quiet=True)[1]["access_token"]
loc = call("GET", "/locations", token=O, quiet=True)[1][0]
each = [u for u in call("GET", "/units", token=O, quiet=True)[1] if u["code"] == "each"][0]
p = call("POST", "/products", {"name": "Cement", "variant": {"name": "50kg", "sku": f"CEM-{SUFFIX}", "unit_id": each["id"], "selling_price": "11.50", "cost_price": "8.50"}}, token=O, expect=201, quiet=True)[1]
pid = p.get("id") or p["product"]["id"]
vid = call("GET", f"/products/{pid}/variants", token=O, quiet=True)[1][0]["id"]
cost = lambda: D(call("GET", f"/products/{pid}/variants", token=O, quiet=True)[1][0]["cost_price"])
hist = lambda: call("GET", f"/reports/inventory/cost-changes?variant_id={vid}", token=O, expect=200, quiet=True)[1]["items"]
h = hist()
check(len(h) == 1 and h[0]["reason"] == "new_product" and D(h[0]["new_cost"]) == 8.5 and h[0]["changed_by_name"] == "Owner", f"history starts with the new product at $8.50 by Owner ({h})")

call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "100", "idempotency_key": key()}, token=O, expect=[200, 201], label="100 bags counted in (an adjustment)")
check(cost() == 8.5 and len(hist()) == 1, "…cost unchanged: adjustments move stock at the current cost")

print("\n== Deliveries blend in")
sup = call("POST", "/suppliers", {"name": "Zimcem", "payment_terms_days": 30}, token=O, expect=201, quiet=True)[1]
def deliver(qty, unit_cost, received_cost=None):
    po = call("POST", "/purchases", {"supplier_id": sup["id"], "order_date": "2026-12-01", "items": [{"variant_id": vid, "ordered_quantity": str(qty), "unit_cost": unit_cost}]}, token=O, expect=201, quiet=True)[1]
    call("POST", f"/purchases/{po['id']}/submit", token=O, expect=[200, 201, 204], quiet=True)
    po = call("GET", f"/purchases/{po['id']}", token=O, quiet=True)[1]
    item = {"purchase_order_item_id": po["items"][0]["id"], "quantity_received": str(qty)}
    if received_cost:
        item["unit_cost"] = received_cost
    return call("POST", f"/purchases/{po['id']}/receipts", {"location_id": loc["id"], "idempotency_key": key(), "items": [item]}, token=O, expect=[200, 201], quiet=True)[1]

deliver(50, "9.20")
check(cost() == round((100 * 8.5 + 50 * 9.2) / 150, 4), f"50 more at $9.20: (100×8.50 + 50×9.20) / 150 = $8.7333 ({cost()})")
h = hist()[0]
check(h["reason"] == "delivery" and D(h["old_cost"]) == 8.5 and D(h["unit_cost"]) == 9.2 and D(h["quantity"]) == 50 and D(h["on_hand_before"]) == 100 and h["reference_type"] == "goods_receipt",
      "…the history says: delivery, was $8.50, 50 at $9.20, 100 on hand before")

print("\n== Sales keep the cost they were made at")
def sell(qty):
    sa = call("POST", "/sales", {"location_id": loc["id"], "items": [{"variant_id": vid, "quantity": str(qty), "unit_price": "11.50"}]}, token=O, expect=201, quiet=True)[1]
    total = f"{11.5 * qty:.2f}"
    call("POST", f"/sales/{sa['id']}/checkout", {"expected_version": sa["version"], "idempotency_key": key(), "payments": [{"payment_method": "card", "amount": total, "tendered_amount": total}]}, token=O, expect=200, quiet=True)
    return call("GET", f"/sales/{sa['id']}", token=O, quiet=True)[1]
import datetime
today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
cogs = lambda: D(call("GET", f"/reports/sales/gross-profit?from={today}&to={today}", token=O, quiet=True)[1]["cost_of_goods_sold"])
sale = sell(10)
line = sale["items"][0]
check(cogs() == round(10 * 8.7333, 4), f"a sale of 10: cost of goods sold 10 × $8.7333 ({cogs()})")
deliver(40, "8.00")
check(cogs() == round(10 * 8.7333, 4), "…a later delivery does not change that sale's cost")
expected = round((140 * 8.7333 + 40 * 8.0) / 180, 4)
check(cost() == expected, f"40 more at $8.00 → ${expected} ({cost()})")

print("\n== Goods coming back from customers")
before = cost()
call("POST", f"/sales/{sale['id']}/returns", {"idempotency_key": key(), "reason": "Too many", "items": [{"sale_item_id": line["id"], "quantity": "2", "item_condition": "resellable"}]}, token=O, expect=201, label="2 bags returned to stock")
exp = round((180 * before + 2 * 8.7333) / 182, 4)
check(cost() == exp, f"…back at the $8.7333 they were sold at: ${exp} ({cost()})")
check(hist()[0]["reason"] == "customer_return", "…history: customer return")
sale2 = sell(5)
before = cost()
call("POST", f"/sales/{sale2['id']}/void", {"reason": "Rung up twice", "idempotency_key": key(), "refunds": [{"payment_method": "card", "amount": "57.50"}]}, token=O, expect=[200, 201], label="a sale of 5 voided")
check(abs(cost() - before) < 0.0002 and hist()[0]["reason"] == "sale_void", f"…the 5 bags go back at their own cost (≈ unchanged, {cost()}); history: sale void")

print("\n== Editing the cost by hand")
v = call("GET", f"/products/{pid}/variants", token=O, quiet=True)[1][0]
call("PUT", f"/products/{pid}/variants/{vid}", {"name": v["name"], "sku": v["sku"], "barcode": v.get("barcode"), "unit_id": v["unit_id"], "selling_price": "11.50", "cost_price": "9.00", "expected_version": v["version"]}, token=O, expect=200, label="owner sets the cost to $9.00")
h = hist()[0]
check(h["reason"] == "manual" and D(h["new_cost"]) == 9.0 and h["changed_by_name"] == "Owner", "…history: manual, by Owner")

print("\n== Alerts")
deliver(20, "11.00")
al = call("GET", "/reports/alerts", token=O, expect=200, quiet=True)[1]
rise = [x for x in al["cost_rises"] if x["variant_id"] == vid]
check(len(rise) == 1 and D(rise[0]["delivery_cost"]) == 11.0, f"a delivery at $11.00 against ~$9 shows as a cost rise ({rise})")
check(al["selling_below_cost"] == [], "nothing is selling below cost yet")
deliver(200, "14.00")
al = call("GET", "/reports/alerts", token=O, expect=200, quiet=True)[1]
below = [x for x in al["selling_below_cost"] if x["variant_id"] == vid]
check(len(below) == 1, f"after 200 bags at $14.00 the average is above the $11.50 price: selling below cost ({below})")

print("\n== Nothing on hand: the next delivery sets the cost")
stock = call("GET", "/reports/inventory/stock", token=O, quiet=True)[1]["items"]
q = D([x for x in stock if x["variant_id"] == vid][0]["quantity_on_hand"])
call("POST", "/inventory/adjustments", {"location_id": loc["id"], "variant_id": vid, "movement_type": "adjustment_out", "quantity_delta": f"-{q}", "idempotency_key": key(), "notes": "written off"}, token=O, expect=[200, 201], quiet=True)
deliver(10, "10.00")
check(cost() == 10.0, f"stock written off to zero, then 10 at $10.00 → cost $10.00 ({cost()})")

print()
if failures:
    print(f"{len(failures)} COST CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL COST CHECKS PASSED")
