#!/usr/bin/env python3
"""
Selling in a second currency (USD shop that also takes ZiG), end to end (stdlib only).

Usage: python3 scripts/currency_test.py [BASE_URL]
"""
import json, sys, uuid, urllib.request, urllib.error
from decimal import Decimal as D, ROUND_HALF_UP

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
API = BASE + "/api/v1"
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []


def call(method, path, body=None, token=None, expect=None, label=None):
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


def cents(x):
    return D(x).quantize(D("0.01"), rounding=ROUND_HALF_UP)


key = lambda: str(uuid.uuid4())

print("== Shop, product, staff")
s, reg = call("POST", "/auth/register", {"company": {"name": f"Currency Shop {SUFFIX}", "default_currency": "USD", "timezone": "Africa/Harare"},
    "owner": {"name": "Owner", "username": "owner", "email": f"c{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200)[1]["access_token"]
unit = [u for u in call("GET", "/units", token=T)[1] if not u["allows_decimal"]][0]
loc = call("GET", "/locations", token=T)[1][0]["id"]
p = call("POST", "/products", {"name": "Cooking Oil", "variant": {"name": "2L", "sku": f"OIL-{SUFFIX}", "unit_id": unit["id"], "selling_price": "4.50", "cost_price": "3.60"}}, token=T, expect=201)[1]
pid = p.get("id") or p["product"]["id"]
vid = call("GET", f"/products/{pid}/variants", token=T)[1][0]["id"]
call("POST", "/inventory/adjustments", {"location_id": loc, "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "100", "idempotency_key": key()}, token=T, expect=[200, 201])
reg_id = call("POST", "/cash-registers", {"location_id": loc, "code": "T1", "name": "Till 1"}, token=T, expect=201)[1]["id"]
roles = call("GET", "/roles", token=T)[1]
cashier_role = [r for r in roles if r["role_key"] == "cashier"][0]["id"]
call("POST", "/users", {"name": "Cashier", "username": "cash", "initial_password": PW + "x", "role_ids": [cashier_role]}, token=T, expect=201)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW + "x"}, expect=200)[1]["access_token"]
call("POST", "/auth/change-password", {"current_password": PW + "x", "new_password": PW}, token=C, expect=[200, 204])
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW}, expect=200)[1]["access_token"]

print("\n== Currencies and rates")
s, cur = call("GET", "/currencies", token=T, expect=200)
check(cur["base_currency"] == "USD" and [c["currency_code"] for c in cur["currencies"]] == ["USD"], "a new shop accepts only its own currency")
s, js = call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": "120.38"}]}, token=C, expect=400, label="a currency the shop does not accept is refused")
check(code(js) == "CURRENCY_NOT_ACCEPTED", "CURRENCY_NOT_ACCEPTED")
call("POST", "/currencies", {"currency_code": "ZWG"}, token=C, expect=403, label="a cashier cannot add currencies")
s, cur = call("POST", "/currencies", {"currency_code": "zwg"}, token=T, expect=201, label="owner adds ZiG (no rate yet)")
check([c["currency_code"] for c in cur["currencies"]] == ["USD", "ZWG"] and cur["currencies"][1]["rate"] is None, "ZWG listed without a rate")
s, js = call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": "120.38"}]}, token=C, expect=409, label="no ZiG sale before a rate is set")
check(code(js) == "NO_EXCHANGE_RATE", "NO_EXCHANGE_RATE")
call("POST", "/currencies/ZWG/rates", {"rate": "-1"}, token=T, expect=400, label="a negative rate is refused")
call("POST", "/currencies/ZWG/rates", {"rate": "26.7512345"}, token=T, expect=400, label="more than 6 decimals is refused")
call("POST", "/currencies/USD/rates", {"rate": "2"}, token=T, expect=400, label="the shop's own currency has no rate")
s, r = call("POST", "/currencies/ZWG/rates", {"rate": "26.75", "notes": "RBZ interbank"}, token=T, expect=201, label="set the rate: 26.75 ZiG per USD")
check(D(r["rate"]) == D("26.75") and r["created_by_name"] == "Owner", "rate stored with who set it")
s, cur = call("GET", "/currencies", token=C, expect=200, label="the till can read the rates")
check(D(cur["currencies"][1]["rate"]) == D("26.75"), "current ZiG rate 26.75")

print("\n== Selling in ZiG")
zig_price = cents(D("4.50") * D("26.75"))  # 120.38 (120.375 rounds half up)
check(zig_price == D("120.38"), "4.50 USD x 26.75 = ZiG 120.38")
call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": "121.00"}]}, token=C, expect=400, label="a ZiG price above the converted price is refused")
s, sess = call("POST", f"/cash-registers/{reg_id}/sessions", {"opening_float": "20.00", "currency_floats": [{"currency_code": "ZWG", "amount": "500.00"}]}, token=C, expect=201, label="open the till with a USD and a ZiG float")
check(sess["currencies"][0]["currency_code"] == "ZWG" and D(sess["currencies"][0]["opening_float"]) == 500, "ZiG float recorded")
s, sale = call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "2", "unit_price": str(zig_price)}]}, token=C, expect=201, label="ZiG sale: 2 x ZiG 120.38")
check(sale["currency_code"] == "ZWG" and D(sale["exchange_rate"]) == D("26.75") and D(sale["total_amount"]) == D("240.76"), "sale is in ZWG at 26.75, total ZiG 240.76")
s, done = call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(), "register_id": reg_id,
    "payments": [{"payment_method": "cash", "amount": "240.76", "tendered_amount": "300.00"}]}, token=C, expect=200, label="paid in ZiG cash with change")
check(done["payments"][0]["currency_code"] == "ZWG" and D(done["payments"][0]["change_given"]) == D("59.24"), "payment in ZWG, change ZiG 59.24")
s, usd = call("POST", "/sales", {"location_id": loc, "items": [{"variant_id": vid, "quantity": "1", "unit_price": "4.50"}]}, token=C, expect=201, label="a USD sale on the same till")
call("POST", f"/sales/{usd['id']}/checkout", {"expected_version": usd["version"], "idempotency_key": key(), "register_id": reg_id,
    "payments": [{"payment_method": "cash", "amount": "4.50", "tendered_amount": "5.00"}]}, token=C, expect=200)

print("\n== Rate changes")
s, parked = call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": str(zig_price)}]}, token=C, expect=201, label="park a ZiG sale")
call("POST", "/currencies/ZWG/rates", {"rate": "27.00"}, token=T, expect=201, label="manager sets a new rate: 27.00")
s, js = call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "exchange_rate": "26.75", "items": [{"variant_id": vid, "quantity": "1", "unit_price": str(zig_price)}]}, token=T, expect=409, label="a till still pricing at 26.75 is refused (no old-rate prices)")
check(code(js) == "EXCHANGE_RATE_CHANGED", "EXCHANGE_RATE_CHANGED on create")
s, js = call("POST", f"/sales/{parked['id']}/checkout", {"expected_version": parked["version"], "idempotency_key": key(), "register_id": reg_id,
    "payments": [{"payment_method": "cash", "amount": parked["total_amount"], "tendered_amount": parked["total_amount"]}]}, token=C, expect=409, label="a sale priced at the old rate must be re-priced")
check(code(js) == "EXCHANGE_RATE_CHANGED", "EXCHANGE_RATE_CHANGED")
s, rep = call("PUT", f"/sales/{parked['id']}", {"expected_version": parked["version"], "location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": "121.50"}]}, token=C, expect=200, label="re-price at 27.00 (ZiG 121.50)")
check(D(rep["exchange_rate"]) == 27 and D(rep["total_amount"]) == D("121.50"), "re-priced")
call("POST", f"/sales/{parked['id']}/checkout", {"expected_version": rep["version"], "idempotency_key": key(), "payments": [{"payment_method": "mobile_money", "amount": "121.50", "tendered_amount": "121.50", "reference": "MP1"}]}, token=C, expect=200, label="paid by mobile money in ZiG")
check(D(call("GET", f"/sales/{sale['id']}", token=C)[1]["exchange_rate"]) == D("26.75"), "the earlier sale keeps the rate it was sold at")

print("\n== Credit is in USD only")
cust = call("POST", "/customers", {"name": "Account Customer"}, token=T, expect=201)[1]
call("PATCH", f"/customers/{cust['id']}/credit-policy", {"expected_version": cust["version"], "credit_enabled": True, "credit_limit": "1000", "payment_terms_days": 30}, token=T, expect=200)
s, cs = call("POST", "/sales", {"location_id": loc, "customer_id": cust["id"], "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": "121.50"}]}, token=T, expect=201)
s, js = call("POST", f"/sales/{cs['id']}/checkout", {"expected_version": cs["version"], "idempotency_key": key(), "payments": []}, token=T, expect=400, label="a ZiG sale cannot go on account")
check(code(js) == "CREDIT_CURRENCY", "CREDIT_CURRENCY")

print("\n== Refunds and the till")
s, ret = call("POST", f"/sales/{sale['id']}/returns", {"reason": "Leaking", "idempotency_key": key(), "items": [{"sale_item_id": done["items"][0]["id"], "quantity": "1", "item_condition": "damaged"}]}, token=T, expect=201, label="return one bottle of the ZiG sale")
check(D(ret["items"][0]["refundable_amount"]) == D("120.38"), "refund due ZiG 120.38")
call("POST", f"/sales/returns/{ret['id']}/refunds", {"idempotency_key": key(), "payment_method": "cash", "amount": "120.38", "register_id": reg_id}, token=T, expect=201, label="refund ZiG cash from the till")
call("POST", f"/cash-sessions/{sess['id']}/movements", {"movement_type": "cash_drop", "amount": "700.00", "currency_code": "ZWG", "idempotency_key": key()}, token=C, expect=409, label="cannot drop more ZiG than the till holds (620.38)")
call("POST", f"/cash-sessions/{sess['id']}/movements", {"movement_type": "cash_drop", "amount": "100.00", "currency_code": "ZWG", "idempotency_key": key()}, token=C, expect=201, label="ZiG cash drop of 100")
s, sm = call("GET", f"/cash-sessions/{sess['id']}/summary", token=C, expect=200)
check(D(sm["calculated_expected_cash"]) == D("24.50"), f"USD drawer: 20 float + 4.50 = 24.50 (got {sm['calculated_expected_cash']})")
z = sm["currencies"][0] if sm["currencies"] else {}
# 500 float + 240.76 sale - 120.38 refund - 100 drop = 520.38
check(z.get("currency_code") == "ZWG" and D(z.get("calculated_expected_cash", 0)) == D("520.38"), f"ZiG drawer: 500 + 240.76 - 120.38 - 100 = 520.38 (got {z.get('calculated_expected_cash')})")
s, js = call("POST", f"/cash-sessions/{sess['id']}/close", {"closing_cash_count": "24.50"}, token=C, expect=400, label="closing needs the ZiG count too")
check(code(js) == "CURRENCY_COUNT_REQUIRED", "CURRENCY_COUNT_REQUIRED")
s, closed = call("POST", f"/cash-sessions/{sess['id']}/close", {"closing_cash_count": "24.50", "currency_counts": [{"currency_code": "ZWG", "amount": "520.00"}]}, token=C, expect=200, label="close with both counts")
zc = closed["currencies"][0]
check(D(closed["cash_variance"]) == 0 and D(zc["expected_cash"]) == D("520.38") and D(zc["cash_variance"]) == D("-0.38"), "USD balances; ZiG short by 0.38")

print("\n== Reports in USD")
s, dash = call("GET", "/reports/dashboard", token=T, expect=200)
# 240.76/26.75 = 9.0004 ; 4.50 ; 121.50/27 = 4.50  -> 18.0004
check(abs(D(dash["sales_total"]) - D("18.0004")) < D("0.0001"), f"dashboard total converted to USD (got {dash['sales_total']})")
byc = {c["currency_code"]: c for c in dash["sales_by_currency"]}
check(D(byc["ZWG"]["amount"]) == D("362.26") and D(byc["USD"]["amount"]) == D("4.50"), "today's sales per currency: ZiG 362.26, USD 4.50")
s, pm = call("GET", "/reports/sales/by-payment-method", token=T, expect=200)
rows = {(r["payment_method"], r["currency_code"]): r for r in pm["items"]}
check(D(rows[("cash", "ZWG")]["amount_in_currency"]) == D("240.76") and ("cash", "USD") in rows, "payment report keeps ZiG and USD cash apart")
s, vat = call("GET", "/reports/tax/vat", token=T, expect=200)
check(vat["currency_code"] == "USD" and [o["currency_code"] for o in vat["other_currencies_vat"]] == ["ZWG"], "VAT report has a ZiG section")

print("\n== Fiscal receipts in ZiG")
ts = call("GET", "/tax/settings", token=T)[1]
call("PUT", "/tax/settings", {"expected_version": ts["version"], "vat_registered": True, "tin": "2000123456", "vat_number": "220012345", "prices_include_tax": True}, token=T, expect=200)
call("POST", "/fiscal/devices/simulation", {}, token=T, expect=[200, 201], label="start the fiscal simulation")
s, fz = call("POST", "/sales", {"location_id": loc, "currency_code": "ZWG", "items": [{"variant_id": vid, "quantity": "1", "unit_price": "121.50"}]}, token=T, expect=201)
call("POST", f"/sales/{fz['id']}/checkout", {"expected_version": fz["version"], "idempotency_key": key(), "payments": [{"payment_method": "card", "amount": "121.50", "tendered_amount": "121.50", "reference": "POS1"}]}, token=T, expect=200, label="ZiG card sale")
call("POST", "/fiscal/sync", {}, token=T, expect=[200, 204])
import time
for _ in range(20):  # the background sender may still be delivering
    s, docs = call("GET", f"/sales/{fz['id']}/fiscal", token=T, expect=200, label="fiscal documents for the ZiG sale")
    if docs and docs[0]["status"] == "submitted":
        break
    time.sleep(0.5)
check(docs and docs[0]["currency"] == "ZWG" and docs[0]["status"] == "submitted", f"fiscal invoice issued in ZWG and accepted (got {docs and (docs[0]['currency'], docs[0]['status'])})")
check(docs and D(docs[0]["total"]) == D("121.50"), "fiscal total ZiG 121.50")

print()
if failures:
    print(f"{len(failures)} CURRENCY CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL CURRENCY CHECKS PASSED")
