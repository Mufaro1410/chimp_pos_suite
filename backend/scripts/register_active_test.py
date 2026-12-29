#!/usr/bin/env python3
"""Switching cash registers off and on: not while a shift is open; a switched-off register cannot
open a shift and stays listed (is_active false) with its history; managers only.
Usage: python3 scripts/register_active_test.py [BASE_URL]"""
import json, sys, uuid, urllib.request, urllib.error

API = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/") + "/api/v1"
PW = "CorrectHorseBattery!42"
failures = []


def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, method=method)
    if body is not None:
        req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"null")
        except ValueError:
            return e.code, raw.decode(errors="replace")


def check(cond, label):
    print(f"  [{'ok' if cond else 'FAIL'}] {label}")
    if not cond:
        failures.append(label)


sfx = uuid.uuid4().hex[:6]
s, reg = call("POST", "/auth/register", {"company": {"name": f"Registers {sfx}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"rg{sfx}@example.com", "password": PW}})
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW})[1]["access_token"]
O = login("owner")
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O)[1] if r.get("role_key")}
call("POST", "/users", {"name": "Chipo", "username": "chipo", "initial_password": PW, "role_ids": [roles["cashier"]]}, token=O)
C = login("chipo")
loc = call("GET", "/locations", token=O)[1][0]["id"]
till = call("POST", "/cash-registers", {"location_id": loc, "code": "T2", "name": "Back counter"}, token=O)[1]
sess = call("POST", f"/cash-registers/{till['id']}/sessions", {"opening_float": "10.00"}, token=O)[1]

s, js = call("PUT", f"/cash-registers/{till['id']}/active", {"active": False}, token=O)
check(s == 409 and js["error"]["code"] == "REGISTER_SHIFT_OPEN", f"not while its shift is open ({s})")
cnt = call("GET", f"/cash-sessions/{sess['id']}/summary", token=O)[1]["calculated_expected_cash"]
s, closed = call("POST", f"/cash-sessions/{sess['id']}/close", {"closing_cash_count": cnt, "idempotency_key": str(uuid.uuid4())}, token=O)
check(s == 200, f"…the shift is closed ({s})")
check(call("PUT", f"/cash-registers/{till['id']}/active", {"active": False}, token=C)[0] == 403, "a cashier cannot switch it off")
s, r = call("PUT", f"/cash-registers/{till['id']}/active", {"active": False}, token=O)
check(s == 200 and r["is_active"] is False, "the owner switches it off")
s, js = call("POST", f"/cash-registers/{till['id']}/sessions", {"opening_float": "10.00"}, token=C)
check(s == 409 and js["error"]["code"] == "REGISTER_INACTIVE", f"no shift can be opened on it ({s})")
lst = {x["id"]: x for x in call("GET", "/cash-registers", token=C)[1]}
check(lst[till["id"]]["is_active"] is False, "it is still listed, marked switched off")
check(call("GET", f"/cash-sessions/{sess['id']}", token=O)[0] == 200, "its old shift is still there")
s, r = call("PUT", f"/cash-registers/{till['id']}/active", {"active": True}, token=O)
check(s == 200 and r["is_active"] is True, "switched back on")
check(call("POST", f"/cash-registers/{till['id']}/sessions", {"opening_float": "5.00"}, token=C)[0] in (200, 201), "…and a shift opens again")
check(call("PUT", "/cash-registers/999999/active", {"active": False}, token=O)[0] == 404, "an unknown register")

print()
if failures:
    print(f"REGISTER CHECKS FAILED ({len(failures)})")
    sys.exit(1)
print("ALL REGISTER CHECKS PASSED")
