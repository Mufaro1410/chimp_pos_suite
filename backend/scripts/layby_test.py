#!/usr/bin/env python3
"""
Lay-by (stdlib only): the customer picks goods and pays a deposit (at least the shop's minimum);
the goods leave stock at once; payments come in over time (cash into the till's shift); when it is
all paid the goods are handed over and the lay-by becomes a completed, fiscalised sale paid
"by lay-by" (no second stock movement, no second cash count). Cancelling refunds everything paid
and puts the goods back. Overdue lay-bys show in the list; the shop sets its own rules.

Usage: python3 scripts/layby_test.py [BASE_URL]
       (with DATABASE_URL set, a lay-by is back-dated to check the overdue list)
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
s, reg = call("POST", "/auth/register", {"company": {"name": f"Lay-by {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"lb{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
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
call("POST", "/fiscal/devices/simulation", token=O, expect=201, quiet=True)


def product(name, price, stock="10", track=True):
    body = {"name": name, "track_inventory": track, "variant": {"name": "Each", "sku": f"{name[:3].upper()}-{SUFFIX}", "unit_id": each["id"], "selling_price": price}}
    p = call("POST", "/products", body, token=O, expect=201, quiet=True)[1]
    v = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=O, quiet=True)[1][0]
    if track:
        call("POST", "/inventory/adjustments", {"location_id": loc, "variant_id": v["id"], "movement_type": "adjustment_in", "quantity_delta": stock, "idempotency_key": key()}, token=O, expect=[200, 201], quiet=True)
    return v


def on_hand(v):
    rows = call("GET", f"/inventory/stock?location_id={loc}&limit=200", token=O, quiet=True)[1]
    rows = rows["items"] if isinstance(rows, dict) else rows
    return D(next((r["quantity_on_hand"] for r in rows if r["variant_id"] == v["id"]), "0"))


sofa, lamp = product("Sofa", "450.00", "3"), product("Lamp", "25.00", "10")
delivery = product("Delivery", "20.00", track=False)
cust = call("POST", "/customers", {"name": "Rudo Moyo", "phone": "0772000111"}, token=O, expect=201, quiet=True)[1]
till = call("POST", "/cash-registers", {"location_id": loc, "code": "T1", "name": "Till 1"}, token=O, expect=[200, 201], quiet=True)[1]
sess = call("POST", f"/cash-registers/{till['id']}/sessions", {"opening_float": "50.00"}, token=C, expect=[200, 201], quiet=True)[1]
summary = lambda: call("GET", f"/cash-sessions/{sess['id']}/summary", token=O, quiet=True)[1]

print("== The shop's rules")
me = call("GET", "/auth/me", token=C, quiet=True)[1]
check(D(me["company"]["layby_min_deposit_percent"]) == 10 and me["company"]["layby_term_days"] == 90, "defaults: 10% deposit, 90 days (in /me for the till)")
call("PUT", "/shop/layby", {"min_deposit_percent": "20", "term_days": 60}, token=C, expect=403, label="a cashier cannot change them")
call("PUT", "/shop/layby", {"min_deposit_percent": "120", "term_days": 60}, token=O, expect=400, label="more than 100% is refused")
s, st = call("PUT", "/shop/layby", {"min_deposit_percent": "10", "term_days": 90}, token=O, expect=200, label="the owner saves 10% / 90 days")

print("\n== Opening a lay-by")
items = [{"variant_id": sofa["id"], "quantity": "1", "unit_price": "450.00"}, {"variant_id": lamp["id"], "quantity": "2", "unit_price": "25.00"}]
dep = lambda amount, method="cash", **kw: {"payment_method": method, "amount": amount, "idempotency_key": key(), **({"register_id": till["id"]} if method == "cash" else {}), **kw}
base = {"location_id": loc, "customer_id": cust["id"], "items": items}
call("POST", "/laybys", {**base, "items": [], "deposit": dep("50")}, token=C, expect=400, label="no items is refused")
s, js = call("POST", "/laybys", {**base, "deposit": dep("49.99")}, token=C, expect=400, label="a deposit under 10% of 500 is refused")
check(js["error"]["code"] == "DEPOSIT_TOO_SMALL", f"…{js['error']['code']}: {js['error']['message']}")
call("POST", "/laybys", {**base, "deposit": dep("50", register_id=None)}, token=C, expect=400, label="cash needs the till")
call("POST", "/laybys", {**base, "items": [{"variant_id": sofa["id"], "quantity": "4", "unit_price": "450.00"}], "deposit": dep("200")}, token=C, expect=409, label="more sofas than in stock is refused")
call("POST", "/laybys", {**base, "items": [{"variant_id": sofa["id"], "quantity": "1", "unit_price": "400.00"}], "deposit": dep("50")}, token=C, expect=403, label="a cashier cannot lower the price")
call("POST", "/laybys", {**base, "deposit": dep("600")}, token=C, expect=400, label="a deposit larger than the lay-by is refused")
check(on_hand(sofa) == 3 and on_hand(lamp) == 10, "…nothing left stock for the refused ones")
d1 = dep("100.00", tendered_amount="120.00")
s, lb = call("POST", "/laybys", {**base, "notes": "Collect after payday", "deposit": d1}, token=C, expect=201, label="Chipo opens a lay-by: sofa + 2 lamps, $100 cash deposit (paid with $120)")
check(lb["layby_number"] == 1 and lb["status"] == "open" and lb["customer_name"] == "Rudo Moyo", "…lay-by #1 for Rudo Moyo, open")
check(D(lb["total_amount"]) == 500 and D(lb["paid_amount"]) == 100 and D(lb["balance_due"]) == 400, f"…500 total, 100 paid, 400 to go ({lb['balance_due']})")
check(lb["due_date"] == (today + datetime.timedelta(days=90)).isoformat() and not lb["overdue"], "…last day to pay: 90 days from today")
check(lb["tax_inclusive"] and D(lb["tax_total"]) == D("67.0996"), f"…VAT worked out as at the till ({lb['tax_total']})")
check(D(lb["payments"][0]["change_given"]) == 20, "…$20 change")
check(on_hand(sofa) == 2 and on_hand(lamp) == 8, "…the goods left stock (sofa 3→2, lamps 10→8)")
s, again = call("POST", "/laybys", {**base, "notes": "Collect after payday", "deposit": d1}, token=C, expect=200, label="the same request again (lost answer) …")
check(again["id"] == lb["id"] and on_hand(sofa) == 2, "…returns the same lay-by, nothing twice")
sm = summary()
check(D(sm["total_layby_payments"]) == 100 and D(sm["calculated_expected_cash"]) == 150, f"the till expects 50 float + 100 deposit = 150 ({sm['calculated_expected_cash']})")
s, sale_check = call("GET", f"/sales?limit=5", token=O, quiet=True)
check(not (sale_check.get("items") if isinstance(sale_check, dict) else sale_check), "…and no sale yet")

print("\n== Paying it off")
call("POST", f"/laybys/{lb['id']}/payments", dep("400.01", "card"), token=C, expect=400, label="more than is owed is refused")
p1 = dep("150.00", "mobile_money", reference="EcoCash 123")
s, lb = call("POST", f"/laybys/{lb['id']}/payments", p1, token=C, expect=201, label="$150 by EcoCash")
call("POST", f"/laybys/{lb['id']}/payments", p1, token=C, expect=200, label="…sent twice, kept once")
lb = call("GET", f"/laybys/{lb['id']}", token=C, quiet=True)[1]
check(D(lb["balance_due"]) == 250 and len(lb["payments"]) == 2, f"…250 to go, 2 payments ({lb['balance_due']})")
s, js = call("POST", f"/laybys/{lb['id']}/collect", {"expected_version": lb["version"]}, token=C, expect=409, label="the goods cannot go before it is all paid")
check(js["error"]["code"] == "LAYBY_NOT_PAID", f"…{js['error']['code']}")
s, lb = call("POST", f"/laybys/{lb['id']}/payments", dep("250.00"), token=C, expect=201, label="the last $250 in cash")
check(D(lb["balance_due"]) == 0, "…paid up")
sm = summary()
check(D(sm["calculated_expected_cash"]) == 400, f"…the till expects 50 + 100 + 250 = 400 cash ({sm['calculated_expected_cash']})")

print("\n== Handing over the goods")
s, out = call("POST", f"/laybys/{lb['id']}/collect", {"expected_version": lb["version"]}, token=C, expect=200, label="Rudo collects: the lay-by becomes a sale")
sale, lb = out["sale"], out["layby"]
check(lb["status"] == "completed" and lb["sale_id"] == sale["id"], "…lay-by completed, linked to the sale")
check(sale["status"] == "completed" and D(sale["total_amount"]) == 500 and sale["customer_id"] == cust["id"], "…a completed $500 sale for Rudo")
check([p["payment_method"] for p in sale["payments"]] == ["layby"] and D(sale["payments"][0]["amount"]) == 500, "…paid 'by lay-by'")
check(sale.get("notes") == "Lay-by #1", "…noted as Lay-by #1")
check(on_hand(sofa) == 2 and on_hand(lamp) == 8, "…no second stock movement")
check(D(summary()["calculated_expected_cash"]) == 400, "…and no second cash count")
fis = call("GET", f"/sales/{sale['id']}/fiscal", token=O, quiet=True)[1]
check(len(fis) == 1 and fis[0]["receipt_type"] == "FISCALINVOICE", "…with its fiscal receipt, issued at hand-over")
acct = call("GET", f"/customers/{cust['id']}/account", token=O, quiet=True)[1]
check(D(acct.get("balance", acct.get("outstanding_amount", "0")) or 0) == 0, "…Rudo owes nothing on account")
lamp_line = next(i for i in sale["items"] if i["variant_id"] == lamp["id"])
s, rt = call("POST", f"/sales/{sale['id']}/returns", {"reason": "One lamp was broken", "idempotency_key": key(),
    "items": [{"sale_item_id": lamp_line["id"], "quantity": "1", "item_condition": "resellable"}]}, token=O, expect=201, label="later, Rudo brings one lamp back (an ordinary return)")
call("POST", f"/sales/returns/{rt['id']}/refunds", {"idempotency_key": key(), "payment_method": "card", "amount": "25.00"}, token=O, expect=201, label="…refunded $25 by card")
check(on_hand(lamp) == 9, "…the lamp is back on stock (8→9)")
call("POST", f"/sales/returns/{rt['id']}/refunds", {"idempotency_key": key(), "payment_method": "card", "amount": "0.01"}, token=O, expect=[400, 409], label="…and no more than the lamp is refunded")
call("POST", f"/laybys/{lb['id']}/payments", dep("1.00", "card"), token=C, expect=409, label="no payments after hand-over")
call("POST", f"/laybys/{lb['id']}/collect", {"expected_version": lb["version"]}, token=C, expect=409, label="…and only one hand-over")

print("\n== Cancelling")
s, lb2 = call("POST", "/laybys", {"location_id": loc, "customer_id": cust["id"], "no_due_date": True,
    "items": [{"variant_id": lamp["id"], "quantity": "3", "unit_price": "25.00"}, {"variant_id": delivery["id"], "quantity": "1", "unit_price": "20.00"}],
    "deposit": dep("10.00", "card")}, token=C, expect=201, label="lay-by #2: 3 lamps + delivery, no time limit, $10 card deposit")
check(lb2["due_date"] is None and D(lb2["total_amount"]) == 95 and on_hand(lamp) == 6, "…no due date, $95, lamps 9→6 (delivery has no stock)")
s, lb2 = call("POST", f"/laybys/{lb2['id']}/payments", dep("30.00"), token=C, expect=201, label="…then $30 cash")
cancel = {"expected_version": lb2["version"], "reason": "Customer changed her mind", "refund_method": "cash", "register_id": till["id"], "idempotency_key": key()}
call("POST", f"/laybys/{lb2['id']}/cancel", cancel, token=C, expect=403, label="a cashier cannot cancel (it gives money back)")
call("POST", f"/laybys/{lb2['id']}/cancel", {**cancel, "reason": " "}, token=O, expect=400, label="a reason is needed")
s, lb2 = call("POST", f"/laybys/{lb2['id']}/cancel", cancel, token=O, expect=200, label="the owner cancels it, refunding in cash")
check(lb2["status"] == "cancelled" and D(lb2["paid_amount"]) == 0 and lb2["cancel_reason"] == "Customer changed her mind", "…cancelled, nothing held any more")
check([p["kind"] for p in lb2["payments"]] == ["payment", "payment", "refund"] and D(lb2["payments"][-1]["amount"]) == 40, "…the full $40 refunded (deposit + payment)")
check(on_hand(lamp) == 9, "…the lamps are back on stock")
sm = summary()
check(D(sm["total_layby_refunds"]) == 40 and D(sm["calculated_expected_cash"]) == 390, f"…the till expects 400 + 30 − 40 = 390 ({sm['calculated_expected_cash']})")
call("POST", f"/laybys/{lb2['id']}/cancel", cancel, token=O, expect=200, label="…the same cancel again changes nothing")
check(on_hand(lamp) == 9 and len(call("GET", f"/laybys/{lb2['id']}", token=O, quiet=True)[1]["payments"]) == 3, "…no second refund or stock return")

print("\n== Finding lay-bys, overdue ones and totals")
s, lb3 = call("POST", "/laybys", {"location_id": loc, "customer_id": cust["id"], "due_date": (today + datetime.timedelta(days=7)).isoformat(),
    "items": [{"variant_id": sofa["id"], "quantity": "1", "unit_price": "450.00"}], "deposit": dep("45.00", "bank_transfer", reference="FBC 998")}, token=C, expect=201, label="lay-by #3: a sofa, due in a week, bank transfer deposit")
call("POST", "/laybys", {"location_id": loc, "customer_id": cust["id"], "due_date": (today - datetime.timedelta(days=1)).isoformat(),
    "items": [{"variant_id": lamp["id"], "quantity": "1", "unit_price": "25.00"}], "deposit": dep("5.00", "card")}, token=C, expect=400, label="a due date in the past is refused")
nums = lambda q: [x["layby_number"] for x in call("GET", f"/laybys{q}", token=C, quiet=True)[1]["items"]]
check(nums("?status=open") == [3], "open: #3")
check(nums("?status=completed") == [1] and nums("?status=cancelled") == [2], "completed: #1, cancelled: #2")
check(nums("?search=rudo") == [3, 2, 1] or sorted(nums("?search=rudo")) == [1, 2, 3], "search by name finds all three")
check(nums("?search=0772000") != [] and nums("?search=%233") == [3], "…by phone, and by number (#3)")
if os.environ.get("DATABASE_URL"):
    subprocess.run(["psql", os.environ["DATABASE_URL"], "-qc", f"UPDATE laybys SET due_date = CURRENT_DATE - 3 WHERE id = {lb3['id']}"], check=True)
    check(nums("?status=overdue") == [3], "#3 now past its date: overdue")
    t = call("GET", "/laybys/totals", token=C, quiet=True)[1]
    check(t["open_count"] == 1 and t["overdue_count"] == 1 and D(t["held_amount"]) == 45 and D(t["balance_due"]) == 405, f"totals: 1 open, 1 overdue, $45 held, $405 to come ({t})")
else:
    print("  (DATABASE_URL not set: overdue check skipped)")
bym = {r["payment_method"]: D(r["layby"]) for r in call("GET", f"/reports/cash/by-method?from={today}&to={today}", token=O, quiet=True)[1]["items"]}
check(bym.get("cash") == 340 and bym.get("mobile_money") == 150 and bym.get("card") == 10 and bym.get("bank_transfer") == 45,
      f"Reports → Cash by method: lay-by cash 100+250+30−40 = 340, EcoCash 150, card 10, bank 45 ({bym})")
call("GET", "/laybys/999999", token=C, expect=404, label="an unknown lay-by")

print()
if failures:
    print(f"LAY-BY TESTS FAILED ({len(failures)}):")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL LAY-BY TESTS PASSED")
