#!/usr/bin/env python3
"""
Bulk product import and export (stdlib only).

Usage: python3 scripts/product_import_test.py [BASE_URL]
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
s, reg = call("POST", "/auth/register", {"company": {"name": f"Import {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"imp{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW}, expect=200, quiet=True)[1]["access_token"]
O = login("owner")
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O, quiet=True)[1] if r.get("role_key")}
call("POST", "/users", {"name": "Chipo", "username": "chipo", "initial_password": PW, "role_ids": [roles["cashier"]]}, token=O, expect=201, quiet=True)
C = login("chipo")
loc = call("GET", "/locations", token=O, quiet=True)[1][0]


def imp(mode, rows, token=O, expect=200, label=None, location=True):
    body = {"mode": mode, "rows": rows}
    if location:
        body["location_id"] = loc["id"]
    return call("POST", "/products/import", body, token=token, expect=expect, label=label or f"{mode} {len(rows)} rows")[1]


def stock_of(sku):
    items = call("GET", f"/inventory/stock?search={sku}", token=O, quiet=True)[1]
    items = items.get("items", items) if isinstance(items, dict) else items
    return sum(D(i["quantity_on_hand"]) for i in items if (i.get("sku") or "").lower() == sku.lower())


def product_by_sku(sku):
    for p in call("GET", f"/products?search={sku}&limit=50", token=O, quiet=True)[1]["items"] if isinstance(call("GET", f"/products?search={sku}&limit=50", token=O, quiet=True)[1], dict) else call("GET", f"/products?search={sku}&limit=50", token=O, quiet=True)[1]:
        for v in p["variants"]:
            if (v.get("sku") or "").lower() == sku.lower():
                return p, v
    return None, None


S = SUFFIX.upper()
rows = [
    {"line": 2, "product": "Cement 50kg", "sku": f"CEM-{S}", "barcode": f"600{SUFFIX}01", "category": "Building", "unit": "each", "price": "12.50", "cost": "9.80", "vat": "A", "reorder_level": "20", "opening_stock": "100"},
    {"line": 3, "product": "Golf shirt", "variant": "Navy M", "sku": f"GS-NM-{S}", "category": "Shirts", "unit": "pcs", "price": "$15", "cost": "8", "vat": "a", "opening_stock": "12"},
    {"line": 4, "product": "Golf shirt", "variant": "Navy L", "sku": f"GS-NL-{S}", "category": "Shirts", "unit": "Pieces", "price": "15.00", "cost": "8.00", "opening_stock": "6"},
    {"line": 5, "product": "Binding wire", "sku": f"BW-{S}", "category": "Building", "unit": "kg", "price": "3.20", "cost": "2.10", "opening_stock": "25.5"},
    {"line": 6, "product": "Rice 2kg", "sku": f"RC-{S}", "category": "groceries", "price": "1,234.50"},
]

print("== Validate changes nothing")
r = imp("validate", rows)
check(r["applied"] is False, "validate saves nothing")
sm = r["summary"]
check(sm["new_products"] == 4 and sm["new_variants"] == 1 and sm["errors"] == 0, f"…4 new products, 1 new variant, no errors ({sm})")
check(sorted(sm["categories_created"]) == ["Building", "Shirts", "groceries"], "…three new categories")
check(product_by_sku(f"CEM-{S}")[0] is None, "…the cement is not in the shop yet")

print("\n== Apply")
r = imp("apply", rows)
check(r["applied"] is True, "applied")
p, v = product_by_sku(f"CEM-{S}")
check(p is not None and D(v["selling_price"]) == 12.5 and D(v["cost_price"]) == 9.8 and D(v["reorder_level"]) == 20, "cement: price, cost and reorder level")
check(stock_of(f"CEM-{S}") == 100, "…100 bags in stock")
check(stock_of(f"BW-{S}") == 25.5, "binding wire: 25.5 kg in stock")
shirt = product_by_sku(f"GS-NM-{S}")[0]
check(shirt is not None and len(shirt["variants"]) == 2, "golf shirt: one product with two variants")
check(D(product_by_sku(f"RC-{S}")[1]["selling_price"]) == 1234.5, "1,234.50 read as 1234.50")
ch = call("GET", f"/reports/inventory/cost-changes?variant_id={v['id']}", token=O, quiet=True)[1]["items"]
check(len(ch) == 1 and ch[0]["reason"] == "new_product" or ch[0]["reason"] == "import", f"cement cost history: {[c['reason'] for c in ch]}")
mv = call("GET", f"/inventory/movements?variant_id={v['id']}", token=O, quiet=True)[1]
mv = mv.get("items", mv) if isinstance(mv, dict) else mv
check(any(m["movement_type"] == "opening_balance" for m in mv), "…an opening-balance stock movement")

print("\n== Import again: updates, nothing doubled")
again = [dict(rows[0], price="13.00", cost="10.20", opening_stock="100"), dict(rows[1]), {"product": "Golf shirt", "variant": "Navy XL", "sku": f"GS-NXL-{S}", "price": "16", "unit": "each"}]
r = imp("apply", again)
acts = [x["action"] for x in r["rows"]]
check(acts == ["update", "unchanged", "new_variant"], f"update / unchanged / new variant ({acts})")
check("price 12.50 → 13.00" in r["rows"][0]["changes"] and "cost 9.80 → 10.20" in r["rows"][0]["changes"], "…changes listed")
check(any("Opening stock" in w for w in r["rows"][0]["warnings"]), "…opening stock on an existing item is a warning")
check(stock_of(f"CEM-{S}") == 100, "…stock not doubled")
ch = call("GET", f"/reports/inventory/cost-changes?variant_id={v['id']}", token=O, quiet=True)[1]["items"]
check(any(c["reason"] == "import" and D(c["new_cost"]) == 10.2 for c in ch), "…the cost change is logged as an import")
check(len(product_by_sku(f"GS-NM-{S}")[0]["variants"]) == 3, "golf shirt now has three variants")

print("\n== Match by barcode and by name; blank cells keep what is there")
r = imp("apply", [{"barcode": f"600{SUFFIX}01", "price": "13.50"}, {"product": "binding wire", "vat": "B"}])
check([x["action"] for x in r["rows"]] == ["update", "update"], f"matched ({[x['action'] for x in r['rows']]})")
p, v = product_by_sku(f"CEM-{S}")
check(D(v["selling_price"]) == 13.5 and D(v["cost_price"]) == 10.2, "cement price changed, cost kept")

print("\n== Errors: nothing saved")
bad = [
    {"line": 2, "product": "Paint 5L", "sku": f"PT-{S}", "price": "25"},
    {"line": 3, "product": "Nails", "price": "abc"},
    {"line": 4, "product": "Screws", "unit": "bucket", "price": "2"},
    {"line": 5, "product": "Tiles", "price": "4", "vat": "Z"},
    {"line": 6, "product": "Bolts", "sku": f"PT-{S}", "price": "1"},
    {"line": 7, "product": "Washers", "barcode": f"600{SUFFIX}01", "sku": "NEW-1", "price": "1"},
    {"line": 8, "product": "Hinges", "price": "3", "opening_stock": "2.5"},
    {"line": 9, "product": "Glue"},
    {"line": 10, "variant": "Big"},
]
r = imp("apply", bad)
check(r["applied"] is False and r["summary"]["errors"] == 8, f"8 rows with errors, nothing saved ({r['summary']['errors']})")
for x in r["rows"]:
    print("        ", x["line"], x["action"], "; ".join(x["errors"]))
check(product_by_sku(f"PT-{S}")[0] is None, "…the good row (paint) was not saved either")

print("\n== Opening stock needs a branch and stock rights")
r = imp("validate", [{"product": "Sand", "price": "30", "opening_stock": "5"}], location=False)
check(r["rows"][0]["errors"] == ["Choose the branch the opening stock goes into."], "no branch → asked for one")
call("POST", "/products/import", {"mode": "validate", "rows": [{"product": "x", "price": "1"}], "location_id": 999999}, token=O, expect=400, label="an unknown branch")
call("POST", "/products/import", {"mode": "go", "rows": [{"product": "x", "price": "1"}]}, token=O, expect=400, label="a bad mode")
call("POST", "/products/import", {"mode": "validate", "rows": []}, token=O, expect=400, label="no rows")
call("POST", "/products/import", {"mode": "validate", "rows": [{"product": "x", "price": "1", "colour": "red"}]}, token=O, expect=422, label="an unknown column")
imp("validate", [{"product": "x", "price": "1"}], token=C, expect=403, label="a cashier cannot import")

print("\n== Export in the same layout")
ex = call("GET", "/products/export", token=O, expect=200, label="export")[1]["items"]
check(len(ex) == 6, f"six items ({len(ex)})")
cem = [e for e in ex if e["sku"] == f"CEM-{S}"][0]
check(cem["product"] == "Cement 50kg" and cem["variant"] == "" and cem["price"] == "13.50" and cem["cost"] == "10.2" and cem["vat"] == "A" and cem["category"] == "Building" and cem["unit"] == "each", f"cement row ({cem})")
rt = [{k: (str(v) if v is not None else None) for k, v in e.items() if k != "on_hand"} for e in ex]
r = imp("validate", rt)
check(all(x["action"] == "unchanged" for x in r["rows"]), f"re-importing the export changes nothing ({[x['action'] for x in r['rows']]})")

print()
if failures:
    print(f"{len(failures)} FAILED:", *failures, sep="\n  ")
    sys.exit(1)
print("ALL IMPORT CHECKS PASSED")
