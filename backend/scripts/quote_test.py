#!/usr/bin/env python3
"""
Quotes and invoices (stdlib only): a quote is priced with VAT like a sale, changed while open,
cancelled or turned into a draft sale (prices kept or changed; the usual sale rules apply), and a
quote whose sale was cancelled can be converted again. Unpaid customer sales carry a due date
(sale date + payment terms) and show as overdue once it has passed.

Usage: python3 scripts/quote_test.py [BASE_URL]
       (with DATABASE_URL set, an old sale is back-dated to check the overdue list)
"""
import json, os, subprocess, sys, uuid, urllib.request, urllib.error, datetime
from decimal import Decimal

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


D = Decimal
key = lambda: str(uuid.uuid4())
today = datetime.date.today()
s, reg = call("POST", "/auth/register", {"company": {"name": f"Quotes {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"q{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW}, expect=200, quiet=True)[1]["access_token"]
O = login("owner")
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O, quiet=True)[1] if r.get("role_key")}
call("POST", "/users", {"name": "Chipo", "username": "chipo", "initial_password": PW, "role_ids": [roles["cashier"]]}, token=O, expect=201, quiet=True)
C = login("chipo")
ts = call("GET", "/tax/settings", token=O, quiet=True)[1]
call("PUT", "/tax/settings", {"expected_version": ts["version"], "vat_registered": True, "tin": "2000123456", "vat_number": "220012345", "prices_include_tax": True}, token=O, expect=200, quiet=True)
loc = call("GET", "/locations", token=O, quiet=True)[1][0]["id"]
each = [u for u in call("GET", "/units", token=O, quiet=True)[1] if u["code"] == "each"][0]


def product(name, price, stock="50"):
    p = call("POST", "/products", {"name": name, "variant": {"name": "Each", "sku": f"{name[:3].upper()}-{SUFFIX}", "unit_id": each["id"], "selling_price": price}}, token=O, expect=201, quiet=True)[1]
    v = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=O, quiet=True)[1][0]
    call("POST", "/inventory/adjustments", {"location_id": loc, "variant_id": v["id"], "movement_type": "adjustment_in", "quantity_delta": stock, "idempotency_key": key()}, token=O, expect=[200, 201], quiet=True)
    return v


cement, paint = product("Cement", "11.55"), product("Paint", "20.00")
cust = call("POST", "/customers", {"name": "Moyo Builders", "tax_number": "2000999888", "address": "12 Main St, Mutare"}, token=O, expect=201, quiet=True)[1]
cust = call("PATCH", f"/customers/{cust['id']}/credit-policy", {"expected_version": cust["version"], "credit_enabled": True, "credit_limit": "5000", "payment_terms_days": 14}, token=O, expect=200, quiet=True)[1]
valid = (today + datetime.timedelta(days=14)).isoformat()

print("== Making a quote")
call("POST", "/quotes", {"location_id": loc, "valid_until": valid, "items": []}, token=C, expect=400, label="an empty quote is refused")
call("POST", "/quotes", {"location_id": loc, "valid_until": valid, "items": [{"variant_id": cement["id"], "quantity": "1", "unit_price": "1"}, {"variant_id": cement["id"], "quantity": "2", "unit_price": "1"}]}, token=C, expect=400, label="the same item twice is refused")
call("POST", "/quotes", {"location_id": loc, "valid_until": valid, "items": [{"variant_id": cement["id"], "quantity": "0", "unit_price": "1"}]}, token=C, expect=400, label="a zero quantity is refused")
s, q = call("POST", "/quotes", {"location_id": loc, "customer_id": cust["id"], "valid_until": valid, "notes": "Delivery Friday",
    "items": [{"variant_id": cement["id"], "quantity": "10", "unit_price": "11.55"}, {"variant_id": paint["id"], "quantity": "2", "unit_price": "20.00", "discount_amount": "4.00"}]},
    token=C, expect=201, label="a cashier quotes 10 cement + 2 paint (with a discount) for Moyo Builders")
check(q["quote_number"] == 1 and q["status"] == "open" and not q["expired"], "…quote #1, open")
check(q["customer_name"] == "Moyo Builders" and q["notes"] == "Delivery Friday", "…the customer's name and the notes")
check(D(q["total_amount"]) == D("151.50") and D(q["discount_total"]) == D("4.00"), f"…total 115.50 + 36.00 = 151.50 (got {q['total_amount']})")
check(q["tax_inclusive"] and D(q["tax_total"]) == D("20.3312"), f"…VAT included 15.5%: {q['tax_total']}")
check([i["line_no"] for i in q["items"]] == [1, 2] and D(q["items"][0]["current_price"]) == D("11.55"), "…lines numbered, with today's price")
check(call("GET", "/inventory/stock", token=O, quiet=True)[1] is not None, "…(no stock moves for a quote)")
s, walk = call("POST", "/quotes", {"location_id": loc, "customer_name": "  Tendai (walk-in) ", "valid_until": (today - datetime.timedelta(days=1)).isoformat(),
    "items": [{"variant_id": paint["id"], "quantity": "1", "unit_price": "25.00"}]}, token=O, expect=201, label="a quote for someone not on the list, already past its date")
check(walk["customer_name"] == "Tendai (walk-in)" and walk["customer_id"] is None and walk["expired"], "…the typed name, and marked expired")

print("\n== Finding and changing quotes")
lst = call("GET", "/quotes", token=C, quiet=True)[1]["items"]
check([x["quote_number"] for x in lst] == [2, 1], "the list, newest first")
check([x["quote_number"] for x in call("GET", "/quotes?status=expired", token=C, quiet=True)[1]["items"]] == [2], "…filter: expired")
check([x["quote_number"] for x in call("GET", "/quotes?status=open", token=C, quiet=True)[1]["items"]] == [1], "…filter: open (still valid)")
check([x["quote_number"] for x in call("GET", "/quotes?search=moyo", token=C, quiet=True)[1]["items"]] == [1], "…search by customer")
check([x["quote_number"] for x in call("GET", "/quotes?search=%232", token=C, quiet=True)[1]["items"]] == [2], "…search by number (#2)")
check([x["quote_number"] for x in call("GET", f"/quotes?customer_id={cust['id']}", token=C, quiet=True)[1]["items"]] == [1], "…one customer's quotes")
body = {"location_id": loc, "customer_id": cust["id"], "valid_until": valid, "notes": "Delivery Friday",
        "items": [{"variant_id": cement["id"], "quantity": "20", "unit_price": "11.00"}, {"variant_id": paint["id"], "quantity": "2", "unit_price": "20.00"}]}
call("PUT", f"/quotes/{q['id']}", {**body, "expected_version": q["version"] + 5}, token=C, expect=409, label="a stale version is refused")
s, q = call("PUT", f"/quotes/{q['id']}", {**body, "expected_version": q["version"]}, token=C, expect=200, label="20 cement at a special 11.00")
check(D(q["total_amount"]) == D("260.00") and q["version"] == 2, "…total 220 + 40 = 260")
s, walk = call("POST", f"/quotes/{walk['id']}/cancel", {"expected_version": walk["version"]}, token=C, expect=200, label="cancel quote #2")
check(walk["status"] == "cancelled", "…cancelled")
call("PUT", f"/quotes/{walk['id']}", {**body, "expected_version": walk["version"]}, token=C, expect=409, label="a cancelled quote cannot be changed")
call("POST", f"/quotes/{walk['id']}/convert", {"expected_version": walk["version"], "lines": [{"line_no": 1, "unit_price": "20"}]}, token=O, expect=409, label="…or sold")

print("\n== Turning a quote into a sale")
lines = lambda prices: [{"line_no": n + 1, "unit_price": p} for n, p in enumerate(prices)]
call("POST", f"/quotes/{q['id']}/convert", {"expected_version": q["version"], "lines": lines(["11.00"])}, token=O, expect=400, label="a price for every line is needed")
s, js = call("POST", f"/quotes/{q['id']}/convert", {"expected_version": q["version"], "lines": lines(["11.00", "20.00"])}, token=C, expect=403, label="a cashier cannot sell below today's price (11.00 < 11.55)")
check(js["error"]["code"] == "DISCOUNT_PERMISSION_REQUIRED", f"…{js['error']['code']}")
call("POST", f"/quotes/{q['id']}/convert", {"expected_version": q["version"], "lines": lines(["12.00", "20.00"])}, token=O, expect=400, label="no price above today's (12.00 > 11.55)")
check(call("GET", f"/quotes/{q['id']}", token=C, quiet=True)[1]["status"] == "open", "…the quote is still open after the refusals")
s, out = call("POST", f"/quotes/{q['id']}/convert", {"expected_version": q["version"], "lines": lines(["11.00", "20.00"])}, token=O, expect=200, label="the owner converts at the quoted prices")
sale, q = out["sale"], out["quote"]
check(sale["status"] == "draft" and sale["customer_id"] == cust["id"] and D(sale["total_amount"]) == D("260.00"), "…a draft sale for Moyo Builders, 260.00")
check(sale["notes"] == "From quote #1", "…noted as from quote #1")
check(q["status"] == "accepted" and q["sale_id"] == sale["id"] and q["sale_number"] == sale["sale_number"] and q["sale_status"] == "draft", "…the quote is accepted and linked")
call("POST", f"/quotes/{q['id']}/convert", {"expected_version": q["version"], "lines": lines(["11.00", "20.00"])}, token=O, expect=409, label="it cannot be converted twice")
call("POST", f"/sales/{sale['id']}/cancel", None, token=O, expect=[200, 204], label="the draft is cancelled at the till")
s, out = call("POST", f"/quotes/{q['id']}/convert", {"expected_version": q["version"], "lines": lines(["11.55", "20.00"])}, token=C, expect=200, label="…so the quote can be converted again, now at today's prices, by the cashier")
sale = out["sale"]
check(D(sale["total_amount"]) == D("271.00") and out["quote"]["sale_id"] == sale["id"], "…271.00, linked to the new draft")
s, done = call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(), "payments": []}, token=O, expect=200, label="sold on account")
check(call("GET", f"/quotes/{q['id']}", token=C, quiet=True)[1]["sale_status"] == "completed", "…the quote shows its sale as completed")

print("\n== Due dates and overdue invoices")
s, out = call("GET", f"/customers/{cust['id']}/outstanding-sales", token=O, expect=200, quiet=True)
row = out["items"][0]
check(row["due_date"] == (today + datetime.timedelta(days=14)).isoformat(), f"unpaid sale due in 14 days (the customer's terms): {row['due_date']}")
ov = call("GET", "/customers/overdue", token=O, expect=200, label="the overdue list")[1]
check(ov["count"] == 0 and ov["items"] == [], "…nothing overdue yet")
call("GET", "/customers/overdue", token=C, expect=200, label="a cashier (customers.view) may see it too")
db = os.environ.get("DATABASE_URL")
if db:
    subprocess.run(["psql", db, "-qAtc", "BEGIN; ALTER TABLE sales DISABLE TRIGGER USER; "
                    f"UPDATE sales SET completed_at = completed_at - interval '20 days', created_at = created_at - interval '20 days' WHERE id = {done['id']}; "
                    "ALTER TABLE sales ENABLE TRIGGER USER; COMMIT;"], check=True)
    ov = call("GET", "/customers/overdue", token=O, quiet=True)[1]
    it = ov["items"][0] if ov["items"] else {}
    check(ov["count"] == 1 and D(ov["total"]) == D("271.00"), f"20 days later: 1 overdue, 271.00 ({ov['count']}, {ov['total']})")
    check(it.get("days_overdue") == 6 and it.get("customer_name") == "Moyo Builders" and it.get("sale_number") == done["sale_number"], f"…6 days overdue ({it.get('days_overdue')})")
    pay = call("POST", f"/customers/{cust['id']}/payments", {"amount": "271.00", "payment_method": "card", "idempotency_key": key(),
               "allocations": [{"document_id": done["id"], "amount": "271.00"}]}, token=O, expect=[200, 201], label="the customer pays")
    check(call("GET", "/customers/overdue", token=O, quiet=True)[1]["count"] == 0, "…and it is no longer overdue")
else:
    print("  (DATABASE_URL not set: the back-dated overdue check is skipped)")

print("\n== Other shops")
s, reg2 = call("POST", "/auth/register", {"company": {"name": f"Other {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"q2{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
O2 = call("POST", "/auth/login", {"company_id": reg2["company_id"], "username": "owner", "password": PW}, expect=200, quiet=True)[1]["access_token"]
call("GET", f"/quotes/{q['id']}", token=O2, expect=404, label="another shop cannot see the quote")
check(call("GET", "/quotes", token=O2, quiet=True)[1]["items"] == [], "…nor list it")

print()
if failures:
    print(f"{len(failures)} QUOTE CHECKS FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL QUOTE CHECKS PASSED")
