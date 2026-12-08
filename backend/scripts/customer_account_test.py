#!/usr/bin/env python3
"""
What a customer owes, through sales on account, returns, refunds, account payments, credit notes and
voids (stdlib only). A return on a sale with a customer first comes off what they owe; money goes back
only for what they paid beyond the goods they kept.

Usage: python3 scripts/customer_account_test.py [BASE_URL]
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


key = lambda: str(uuid.uuid4())
code = lambda js: (js or {}).get("error", {}).get("code") if isinstance(js, dict) else None

s, reg = call("POST", "/auth/register", {"company": {"name": f"Accounts {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"acc{SUFFIX}@example.com", "password": PW}}, expect=201)
T = call("POST", "/auth/login", {"company_id": reg["company_id"], "username": "owner", "password": PW}, expect=200, quiet=True)[1]["access_token"]
loc = call("GET", "/locations", token=T, quiet=True)[1][0]["id"]
each = [u for u in call("GET", "/units", token=T, quiet=True)[1] if not u["allows_decimal"]][0]
p = call("POST", "/products", {"name": "Rice", "variant": {"name": "2 kg", "sku": f"RICE-{SUFFIX}", "unit_id": each["id"], "selling_price": "10.00"}}, token=T, expect=201, quiet=True)[1]
vid = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T, quiet=True)[1][0]["id"]
call("POST", "/inventory/adjustments", {"location_id": loc, "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": "200", "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)


def customer(name):
    c = call("POST", "/customers", {"name": name}, token=T, expect=201, quiet=True)[1]
    return call("PATCH", f"/customers/{c['id']}/credit-policy", {"expected_version": c["version"], "credit_enabled": True, "credit_limit": "1000", "payment_terms_days": 30}, token=T, expect=200, quiet=True)[1]


def sale(cust, qty, paid="0"):
    s, sa = call("POST", "/sales", {"location_id": loc, "customer_id": cust["id"], "items": [{"variant_id": vid, "quantity": str(qty), "unit_price": "10.00"}]}, token=T, expect=201, quiet=True)
    pays = [{"payment_method": "card", "amount": paid, "tendered_amount": paid}] if D(paid) > 0 else []
    return call("POST", f"/sales/{sa['id']}/checkout", {"expected_version": sa["version"], "idempotency_key": key(), "payments": pays}, token=T, expect=200, quiet=True)[1]


def ret(sa, qty, expect=201):
    return call("POST", f"/sales/{sa['id']}/returns", {"reason": "Brought back", "idempotency_key": key(),
        "items": [{"sale_item_id": sa["items"][0]["id"], "quantity": str(qty), "item_condition": "resellable"}]}, token=T, expect=expect, label=f"return {qty} from sale #{sa['sale_number']}")[1]


def refund(r, amount, expect):
    return call("POST", f"/sales/returns/{r['id']}/refunds", {"idempotency_key": key(), "payment_method": "card", "amount": amount}, token=T, expect=expect, label=f"refund {amount} by card")


def balance(c):
    return D(call("GET", f"/customers/{c['id']}/account", token=T, quiet=True)[1]["balance"])


def unpaid(c):
    o = call("GET", f"/customers/{c['id']}/outstanding-sales", token=T, quiet=True)[1]
    return sum(D(x["outstanding_amount"]) for x in (o["items"] if isinstance(o, dict) else o))


print("== A return on a sale made on account comes off what the customer owes")
c = customer("Mai Tendai")
s1 = sale(c, 3)
s2 = sale(c, 5, "20.00")
check(balance(c) == D("60"), "two sales: $30 and $30 on account → owes $60")
r1 = ret(s1, 1)
check(balance(c) == D("50"), f"after returning $10 of the first sale, owes $50 ({balance(c)})")
check(unpaid(c) == D("50"), "the unpaid sales add up to the same")
acc = call("GET", f"/sales/{s1['id']}/account", token=T, expect=200, label="the sale's account")[1]
check(acc["on_account"] and D(acc["outstanding_amount"]) == D("20") and D(acc["money_due"]) == 0 and D(acc["returned_amount"]) == D("10"), "…owes $20, no money due back")
st, js = refund(r1, "10.00", 409)
check(code(js) == "REFUND_NOT_DUE", "no money is paid back for goods that were never paid for")
lines = call("GET", f"/customers/{c['id']}/statement?limit=100", token=T, quiet=True)[1]
lines = lines["items"] if isinstance(lines, dict) else lines
check(any(l["event_type"] == "sale_return" and D(l["balance_delta"]) == D("-10") for l in lines), "the statement shows the return")
check(D(lines[-1]["balance_after"]) == D("50"), "…and ends at $50")

print("\n== Payments, then a void")
call("POST", f"/customers/{c['id']}/payments", {"amount": "15.00", "payment_method": "card", "idempotency_key": key(),
    "allocations": [{"document_id": s1["id"], "amount": "15.00"}]}, token=T, expect=201, label="the customer pays $15 towards the first sale")
check(balance(c) == D("35") and unpaid(c) == D("35"), f"owes $35 ({balance(c)})")
call("POST", f"/customers/{c['id']}/payments", {"amount": "6.00", "payment_method": "card", "idempotency_key": key(),
    "allocations": [{"document_id": s1["id"], "amount": "6.00"}]}, token=T, expect=409, label="more than is left on that sale ($5) cannot be allocated to it")
call("POST", f"/sales/{s2['id']}/void", {"reason": "Wrong customer", "idempotency_key": key(), "refunds": [{"payment_method": "card", "amount": "50.00"}]}, token=T, expect=422, label="a void cannot refund the part on account")
call("POST", f"/sales/{s2['id']}/void", {"reason": "Wrong customer", "idempotency_key": key(), "refunds": [{"payment_method": "card", "amount": "20.00"}]}, token=T, expect=201, label="void the second sale: refund the $20 paid by card")
check(balance(c) == D("5"), f"the $30 on account is cancelled: owes $5 ({balance(c)})")
s3 = sale(c, 2)
call("POST", f"/sales/{s3['id']}/void", {"reason": "Not taken", "idempotency_key": key(), "refunds": []}, token=T, expect=201, label="a sale entirely on account is voided with no refund")
check(balance(c) == D("5"), "still owes $5")

print("\n== Paid sales: money goes back only for what was paid beyond the goods kept")
c2 = customer("Baba Farai")
paid = sale(c2, 4, "40.00")
r = ret(paid, 1)
check(D(call("GET", f"/sales/{paid['id']}/account", token=T, quiet=True)[1]["money_due"]) == D("10"), "fully paid: $10 is due back")
refund(r, "10.00", 201)
check(balance(c2) == 0, "nothing owed either way")
part = sale(c2, 5, "20.00")
r = ret(part, 4)
check(balance(c2) == D("-10"), f"returned $40 of a $50 sale with $20 paid: the customer is $10 in credit ({balance(c2)})")
st, js = refund(r, "15.00", 409)
check(code(js) == "REFUND_NOT_DUE" and "10" in js["error"]["message"], "at most $10 can be paid back")
refund(r, "10.00", 201)
check(balance(c2) == 0, "paid back $10: square")

print("\n== Credit notes")
c3 = customer("Sekuru Jonah")
s4 = sale(c3, 3)
ret(s4, 1)
call("POST", f"/customers/{c3['id']}/credit-notes", {"document_id": s4["id"], "amount": "25.00", "reason": "Goodwill", "idempotency_key": key()}, token=T, expect=409, label="a credit note bigger than what is left after the return ($20) is refused")
call("POST", f"/customers/{c3['id']}/credit-notes", {"document_id": s4["id"], "amount": "5.00", "reason": "Goodwill", "idempotency_key": key()}, token=T, expect=201, label="a $5 credit note")
check(balance(c3) == D("15"), f"owes $15 ({balance(c3)})")
s5 = sale(c3, 2)
call("POST", f"/customers/{c3['id']}/credit-notes", {"document_id": s5["id"], "amount": "5.00", "reason": "Goodwill", "idempotency_key": key()}, token=T, expect=201, quiet=True)
st, js = call("POST", f"/sales/{s5['id']}/void", {"reason": "x", "idempotency_key": key(), "refunds": []}, token=T, expect=409, label="a sale with a credit note cannot be voided")
check(code(js) == "SALE_HAS_CREDIT_NOTES", "…reverse the credit note first")
walk_in = call("POST", "/sales", {"location_id": loc, "items": [{"variant_id": vid, "quantity": "1", "unit_price": "10.00"}]}, token=T, expect=201, quiet=True)[1]
check(call("GET", f"/sales/{walk_in['id']}/account", token=T, quiet=True)[1] == {"on_account": False}, "a sale without a customer has no account")

print("Money received but not applied to a sale")
c4 = customer(f"Canteen {SUFFIX}")
a1, a2, a3 = sale(c4, 3), sale(c4, 2), sale(c4, 4)          # $30, $20, $40 on account
call("POST", f"/customers/{c4['id']}/payments", {"amount": "25.00", "payment_method": "other", "reference": "EFT 1", "idempotency_key": key(), "allocations": []}, token=T, expect=201, label="$25 EFT recorded without applying it")
call("POST", f"/customers/{c4['id']}/payments", {"amount": "30.00", "payment_method": "other", "idempotency_key": key(), "allocations": [{"document_id": a1["id"], "amount": "10.00"}]}, token=T, expect=201, label="$30 with only $10 applied to the first sale")
accnt = call("GET", f"/customers/{c4['id']}/account", token=T, quiet=True)[1]
check(D(accnt["balance"]) == D("35") and D(accnt["unapplied_amount"]) == D("45") and D(accnt["credit_not_on_sales"]) == 0, f"owes $35, $45 not applied ({accnt})")
check(unpaid(c4) == D("80"), "…so the unpaid sales still add up to $80")
st, js = call("POST", f"/customers/{c4['id']}/apply-payments", {"unapplied_amount": "40.00", "allocations": [{"document_id": a2["id"], "amount": "20.00"}]}, token=T, expect=409, label="refused when the money not applied has changed since the screen loaded")
call("POST", f"/customers/{c4['id']}/apply-payments", {"unapplied_amount": "45.00", "allocations": [{"document_id": a2["id"], "amount": "25.00"}]}, token=T, expect=409, label="refused: more than the sale still owes")
call("POST", f"/customers/{c4['id']}/apply-payments", {"unapplied_amount": "45.00", "allocations": [{"document_id": a2["id"], "amount": "30.00"}, {"document_id": a3["id"], "amount": "20.00"}]}, token=T, expect=[400, 409], label="refused: more than the money not applied")
st, res = call("POST", f"/customers/{c4['id']}/apply-payments", {"unapplied_amount": "45.00", "allocations": [{"document_id": a1["id"], "amount": "20.00"}, {"document_id": a2["id"], "amount": "20.00"}, {"document_id": a3["id"], "amount": "5.00"}]}, token=T, expect=200, label="apply $45 to the three sales")
check(res and D(res["applied_amount"]) == D("45") and D(res["unapplied_amount"]) == 0, "…all of it applied")
# sale 1: the second receipt already has a row for it, so its $20 comes from the oldest receipt (EFT 1)
first = [x for x in (res or {}).get("allocations", []) if x["sale_id"] == a1["id"]]
check(len(first) == 1 and D(first[0]["amount"]) == D("20"), f"…the first sale's $20 came from one receipt ({first})")
accnt = call("GET", f"/customers/{c4['id']}/account", token=T, quiet=True)[1]
check(D(accnt["balance"]) == D("35") and D(accnt["unapplied_amount"]) == 0 and unpaid(c4) == D("35"), "balance unchanged at $35, and now the unpaid sales add up to $35 too")
call("POST", f"/customers/{c4['id']}/apply-payments", {"unapplied_amount": "0", "allocations": [{"document_id": a3["id"], "amount": "1.00"}]}, token=T, expect=[400, 409], label="nothing left to apply")

print()
if failures:
    print(f"FAILED ({len(failures)}):", *failures, sep="\n  - ")
    sys.exit(1)
print("ALL CUSTOMER ACCOUNT CHECKS PASSED")
