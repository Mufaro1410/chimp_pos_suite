#!/usr/bin/env python3
"""
Back-office cash and bank transfers (stdlib only): customer payments, supplier payments, their
reversals and expenses can be "cash_office" (cash from or into the office / safe) or
"bank_transfer" without a till; "cash" still needs an open till shift and still counts in it;
till sales do not take the new methods. Reports → cash/by-method splits the money by method.

Usage: python3 scripts/payment_methods_test.py [BASE_URL]
"""
import json, sys, uuid, urllib.request, urllib.error, datetime
from decimal import Decimal

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
API = BASE + "/api/v1"
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []
D = Decimal
key = lambda: str(uuid.uuid4())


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


s, reg = call("POST", "/auth/register", {"company": {"name": f"Methods {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"m{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
T = call("POST", "/auth/login", {"company_id": reg["company_id"], "username": "owner", "password": PW}, expect=200, quiet=True)[1]["access_token"]
loc = call("GET", "/locations", token=T, quiet=True)[1][0]["id"]
till = call("POST", "/cash-registers", {"location_id": loc, "code": "T1", "name": "Till 1"}, token=T, expect=[200, 201], quiet=True)[1]
sess = call("POST", f"/cash-registers/{till['id']}/sessions", {"opening_float": "50.00"}, token=T, expect=[200, 201], quiet=True)[1]
cust = call("POST", "/customers", {"name": "Moyo Builders"}, token=T, expect=201, quiet=True)[1]
sup = call("POST", "/suppliers", {"name": "Cement Co"}, token=T, expect=201, quiet=True)[1]

print("== Without a till")
made = {}
for m in ("cash_office", "bank_transfer"):
    call("POST", f"/customers/{cust['id']}/payments", {"amount": "100.00", "payment_method": m, "reference": f"{m} in", "idempotency_key": key(), "allocations": []},
         token=T, expect=201, label=f"customer pays 100 by {m}, no till")
    made[m] = call("POST", f"/suppliers/{sup['id']}/payments", {"amount": "30.00", "payment_method": m, "idempotency_key": key(), "allocations": []},
                   token=T, expect=201, label=f"pay the supplier 30 by {m}, no till")[1]
    call("POST", "/expenses", {"idempotency_key": key(), "category": "Transport", "description": f"Delivery ({m})", "amount": "5.00", "payment_method": m},
         token=T, expect=201, label=f"an expense of 5 by {m}, no till")
call("POST", f"/suppliers/{sup['id']}/payments", {"amount": "30.00", "payment_method": "cash_office", "cash_session_id": sess["id"], "idempotency_key": key(), "allocations": []},
     token=T, expect=400, label="back-office cash cannot be tied to a till shift")
call("POST", f"/suppliers/{sup['id']}/payments", {"amount": "30.00", "payment_method": "cash", "idempotency_key": key(), "allocations": []},
     token=T, expect=400, label="till cash still needs an open shift")
call("POST", f"/suppliers/{sup['id']}/payments", {"amount": "30.00", "payment_method": "safe", "idempotency_key": key(), "allocations": []},
     token=T, expect=400, label="an unknown method is refused")

print("\n== Till cash still counts in the shift; back-office cash does not")
call("POST", f"/suppliers/{sup['id']}/payments", {"amount": "20.00", "payment_method": "cash", "cash_session_id": sess["id"], "idempotency_key": key(), "allocations": []},
     token=T, expect=201, label="pay the supplier 20 from the till")
rows = call("GET", f"/reports/cash/sessions?from={datetime.date.today()}&to={datetime.date.today()}", token=T, quiet=True)[1]["items"]
shift = [r for r in rows if r["id"] == sess["id"]][0]
check(D(shift["supplier_payments"]) == D("20.00") and D(shift["calculated_expected_cash"]) == D("30.00"), f"the shift: 50 float − 20 = 30 expected ({shift['calculated_expected_cash']})")

print("\n== Reversals")
o = made["cash_office"]
office_id = o.get("id") or o.get("payment_id") or (o.get("payment") or {}).get("id")
call("POST", f"/supplier-payments/{office_id}/reversals", {"idempotency_key": key(), "amount": "30.00", "reason": "paid twice", "payment_method": "cash_office", "allocations": []},
     token=T, expect=[200, 201], label="a back-office cash payment is reversed back to the office")

print("\n== Report: money by method")
r = call("GET", f"/reports/cash/by-method?from={datetime.date.today()}&to={datetime.date.today()}", token=T, expect=200, label="the by-method report")[1]
by = {i["payment_method"]: i for i in r["items"]}
check(set(by) == {"cash", "cash_office", "bank_transfer"}, f"…cash, back-office cash and bank transfer ({sorted(by)})")
o, b, c = by.get("cash_office", {}), by.get("bank_transfer", {}), by.get("cash", {})
check(D(o.get("received_from_customers", "0")) == 100 and D(o.get("paid_to_suppliers", "0")) == 0 and D(o.get("expenses", "0")) == 5 and D(o.get("net", "0")) == 95,
      f"…back office: 100 in, 30 out reversed, 5 expenses → net 95 ({o})")
check(D(b.get("net", "0")) == 65, f"…bank: 100 − 30 − 5 = 65 ({b.get('net')})")
check(D(c.get("paid_to_suppliers", "0")) == 20 and D(c.get("net", "0")) == -20, "…till cash: 20 to the supplier")

print("\n== A reversed supplier payment leaves its invoice unpaid again")
sup2 = call("POST", "/suppliers", {"name": "Paint Co"}, token=T, expect=201, quiet=True)[1]
inv = call("POST", f"/suppliers/{sup2['id']}/invoices", {"idempotency_key": key(), "invoice_number": f"PC-{SUFFIX}", "invoice_date": str(datetime.date.today()),
     "currency_code": "USD", "additional_charges": "0", "lines": [{"description": "Paint", "quantity": "4", "unit_cost": "20.00", "tax_amount": "0", "discount_amount": "0"}]},
     token=T, expect=[200, 201], label="supplier invoice of 80")[1]
outstanding = lambda: {r["id"]: D(r["outstanding_amount"]) for r in call("GET", f"/suppliers/{sup2['id']}/outstanding-invoices", token=T, quiet=True)[1]["items"]}
pay = call("POST", f"/suppliers/{sup2['id']}/payments", {"amount": "50.00", "payment_method": "bank_transfer", "idempotency_key": key(), "allocations": [{"document_id": inv["id"], "amount": "50.00"}]},
           token=T, expect=201, label="pay 50 against it")[1]
check(outstanding().get(inv["id"]) == 30, "…30 left on the invoice")
detail = call("GET", f"/supplier-payments/{pay['id']}", token=T, quiet=True)[1]
call("POST", f"/supplier-payments/{pay['id']}/reversals", {"idempotency_key": key(), "amount": "50.00", "reason": "bounced", "payment_method": "bank_transfer",
     "allocations": [{"allocation_id": a["allocation_id"], "amount": a["amount"], "idempotency_key": key()} for a in detail["allocations"]]},
     token=T, expect=[200, 201], label="the payment bounces and is reversed")
check(outstanding().get(inv["id"]) == 80, f"…the invoice shows 80 unpaid again ({outstanding().get(inv['id'])})")
bal = call("GET", f"/suppliers/{sup2['id']}/account", token=T, quiet=True)[1]
check(D(bal.get("balance", bal.get("outstanding_amount", "0"))) == 80, f"…and the balance agrees ({bal})")
call("POST", f"/suppliers/{sup2['id']}/payments", {"amount": "80.00", "payment_method": "cash_office", "idempotency_key": key(), "allocations": [{"document_id": inv["id"], "amount": "80.00"}]},
     token=T, expect=201, label="it can be paid in full again (80)")
check(inv["id"] not in outstanding(), "…and is no longer unpaid")
inv2 = call("POST", f"/suppliers/{sup2['id']}/invoices", {"idempotency_key": key(), "invoice_number": f"PC2-{SUFFIX}", "invoice_date": str(datetime.date.today()),
     "currency_code": "USD", "additional_charges": "0", "lines": [{"description": "Brushes", "quantity": "1", "unit_cost": "10.00", "tax_amount": "0", "discount_amount": "0"}]},
     token=T, expect=[200, 201], quiet=True)[1]
cn = call("POST", f"/suppliers/{sup2['id']}/credit-notes", {"idempotency_key": key(), "document_id": inv2["id"], "amount": "10.00", "reason": "damaged"}, token=T, expect=[200, 201], label="a credit note clears a 10 invoice")[1]
check(inv2["id"] not in outstanding(), "…nothing left on it")
call("POST", f"/supplier-credit-notes/{cn['id']}/reversals", {"idempotency_key": key(), "amount": "10.00", "reason": "issued in error"}, token=T, expect=[200, 201], label="the credit note is reversed")
check(outstanding().get(inv2["id"]) == 10, "…the invoice is unpaid again")
call("POST", f"/suppliers/{sup2['id']}/credit-notes", {"idempotency_key": key(), "document_id": inv2["id"], "amount": "10.00", "reason": "damaged, again"}, token=T, expect=[200, 201], label="…and can take a new credit note")

print("\n== Till sales are unchanged")
each = [u for u in call("GET", "/units", token=T, quiet=True)[1] if u["code"] == "each"][0]
p = call("POST", "/products", {"name": "Nails", "variant": {"name": "Each", "sku": f"N-{SUFFIX}", "unit_id": each["id"], "selling_price": "2.00"}}, token=T, expect=201, quiet=True)[1]
v = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T, quiet=True)[1][0]
call("POST", "/inventory/adjustments", {"location_id": loc, "variant_id": v["id"], "movement_type": "adjustment_in", "quantity_delta": "10", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)
sale = call("POST", "/sales", {"location_id": loc, "items": [{"variant_id": v["id"], "quantity": "1", "unit_price": "2.00"}]}, token=T, expect=201, quiet=True)[1]
call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(), "payments": [{"payment_method": "cash_office", "amount": "2.00"}]},
     token=T, expect=[400, 422], label="a till sale cannot be paid as back-office cash")

print()
if failures:
    print(f"{len(failures)} PAYMENT METHOD CHECKS FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL PAYMENT METHOD CHECKS PASSED")
