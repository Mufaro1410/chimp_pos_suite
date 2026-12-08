#!/usr/bin/env python3
"""
The shop's own logo (stdlib only): every signed-in user can read it (the sidebar shows it);
only settings.manage can set or remove it; only small PNG, JPEG or WebP images are accepted.

Usage: python3 scripts/shop_logo_test.py [BASE_URL]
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


import base64, struct, zlib

def png(w=4, h=4):
    raw = b"".join(b"\x00" + b"\x1d\x6f\xdc" * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")

url = lambda b, t="image/png": f"data:{t};base64," + base64.b64encode(b).decode()

s, reg = call("POST", "/auth/register", {"company": {"name": f"Logo {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"logo{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
login = lambda u: call("POST", "/auth/login", {"company_id": cid, "username": u, "password": PW}, expect=200, quiet=True)[1]["access_token"]
O = login("owner")
roles = {r["role_key"]: r["id"] for r in call("GET", "/roles", token=O, quiet=True)[1] if r.get("role_key")}
call("POST", "/users", {"name": "Chipo", "username": "chipo", "initial_password": PW, "role_ids": [roles["cashier"]]}, token=O, expect=201, quiet=True)
C = login("chipo")

print("== No logo yet")
me = call("GET", "/auth/me", token=C, quiet=True)[1]
check(me["company"]["logo_version"] == 0, "/me says logo_version 0")
s, js = call("GET", "/shop/logo", token=C, expect=200, label="a cashier can read the logo")
check(js == {"data_url": None, "version": 0}, "…and there is none")

print("== Setting it")
call("PUT", "/shop/logo", {"data_url": url(png())}, token=C, expect=403, label="a cashier cannot set it")
s, js = call("PUT", "/shop/logo", {"data_url": url(png())}, token=O, expect=200, label="the owner sets a PNG")
check(js["version"] == 1 and js["data_url"] == url(png()), "…returned as it was sent, version 1")
check(call("GET", "/auth/me", token=C, quiet=True)[1]["company"]["logo_version"] == 1, "/me now says version 1")
check(call("GET", "/shop/logo", token=C, quiet=True)[1]["data_url"] == url(png()), "the cashier sees it")
s, js = call("PUT", "/shop/logo", {"data_url": url(png(8, 8))}, token=O, expect=200, label="changing it")
check(js["version"] == 2, "…bumps the version")
shop = call("GET", "/shop", token=O, quiet=True)[1]
check(shop["version"] == 1, "the shop record's own version is untouched")

print("== Refused")
call("PUT", "/shop/logo", {"data_url": url(b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml")}, token=O, expect=400, label="SVG")
call("PUT", "/shop/logo", {"data_url": url(b"GIF89a....", "image/gif")}, token=O, expect=400, label="GIF")
call("PUT", "/shop/logo", {"data_url": url(b"not a png at all")}, token=O, expect=400, label="says PNG but is not")
call("PUT", "/shop/logo", {"data_url": "data:image/png;base64,@@@"}, token=O, expect=400, label="broken base64")
call("PUT", "/shop/logo", {"data_url": url(png() + b"\x00" * 270000)}, token=O, expect=400, label="bigger than 256 KB")
call("PUT", "/shop/logo", {"data_url": "https://example.com/logo.png"}, token=O, expect=400, label="a link instead of an image")

print("== Removing it")
call("DELETE", "/shop/logo", token=C, expect=403, label="a cashier cannot remove it")
call("DELETE", "/shop/logo", token=O, expect=204, label="the owner removes it")
check(call("GET", "/shop/logo", token=C, quiet=True)[1]["data_url"] is None, "gone")
check(call("GET", "/auth/me", token=C, quiet=True)[1]["company"]["logo_version"] == 0, "/me back to 0")

print("== Other shops")
s, other = call("POST", "/auth/register", {"company": {"name": f"Other {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"logo2{SUFFIX}@example.com", "password": PW}}, expect=201, quiet=True)
call("PUT", "/shop/logo", {"data_url": url(png())}, token=O, expect=200, quiet=True)
O2 = call("POST", "/auth/login", {"company_id": other["company_id"], "username": "owner", "password": PW}, expect=200, quiet=True)[1]["access_token"]
check(call("GET", "/shop/logo", token=O2, quiet=True)[1]["data_url"] is None, "another shop does not see this logo")

print()
if failures:
    print(f"{len(failures)} SHOP LOGO CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL SHOP LOGO CHECKS PASSED")
