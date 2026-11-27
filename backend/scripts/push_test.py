#!/usr/bin/env python3
"""
Push notifications for alerts, end to end, against a stand-in for Expo's push service (stdlib only).

The server must send to the stand-in:   EXPO_PUSH_URL=http://127.0.0.1:18765/push
With the usual check every 5 minutes this tests everything but the background check itself. Started
with PUSH_CHECK_SECONDS=5 as well, it tests only the background check (which would otherwise race
with the checks this suite asks for).

Usage: python3 scripts/push_test.py [BASE_URL]
"""
import json, sys, time, uuid, threading, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
API = BASE + "/api/v1"
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []

# ------------------------------------------------------------------ the stand-in push service
received = []          # every message, in order
lock = threading.Lock()


class Push(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"[]")
        msgs = body if isinstance(body, list) else [body]
        if any("Boom" in m.get("to", "") for m in msgs):
            self.send_response(500)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"errors": [{"code": "INTERNAL", "message": "push service is down"}]}).encode())
            return
        tickets = []
        with lock:
            for m in msgs:
                if SUFFIX not in m.get("to", ""):  # another suite's phone: answer, don't record
                    tickets.append({"status": "ok", "id": str(uuid.uuid4())})
                    continue
                received.append(m)
                if "Gone" in m["to"]:
                    tickets.append({"status": "error", "message": f"\"{m['to']}\" is not a registered push notification recipient", "details": {"error": "DeviceNotRegistered"}})
                else:
                    tickets.append({"status": "ok", "id": str(uuid.uuid4())})
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"data": tickets}).encode())


server = ThreadingHTTPServer(("127.0.0.1", 18765), Push)
threading.Thread(target=server.serve_forever, daemon=True).start()


def take():
    with lock:
        out = list(received)
        received.clear()
    return out


# ------------------------------------------------------------------ helpers
def call(method, path, body=None, token=None, expect=None, label=None, quiet=False):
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


key = lambda: str(uuid.uuid4())
tok = lambda name: f"ExponentPushToken[{name}{SUFFIX}xxxxxxxx]"

print("== Shop")
SHOP = f"Push Shop {SUFFIX}"
s, reg = call("POST", "/auth/register", {"company": {"name": SHOP, "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"p{SUFFIX}@example.com", "password": PW}}, expect=201)
cid = reg["company_id"]
T = call("POST", "/auth/login", {"company_id": cid, "username": "owner", "password": PW}, expect=200)[1]["access_token"]
loc = call("GET", "/locations", token=T)[1][0]["id"]
each = [u for u in call("GET", "/units", token=T)[1] if not u["allows_decimal"]][0]


def product(name, reorder, qty):
    s, p = call("POST", "/products", {"name": name, "variant": {"name": "Default", "sku": f"{name[:3].upper()}-{SUFFIX}", "unit_id": each["id"], "selling_price": "1.00", "cost_price": "0.50", "reorder_level": reorder}}, token=T, expect=201, quiet=True)
    v = call("GET", f"/products/{p.get('id') or p['product']['id']}/variants", token=T, quiet=True)[1][0]
    if qty:
        stock_in(v["id"], qty)
    return v


def stock_in(vid, qty):
    call("POST", "/inventory/adjustments", {"location_id": loc, "variant_id": vid, "movement_type": "adjustment_in", "quantity_delta": str(qty), "idempotency_key": key()}, token=T, expect=[200, 201], quiet=True)


def sell(vid, qty):
    s, sale = call("POST", "/sales", {"location_id": loc, "items": [{"variant_id": vid, "quantity": str(qty), "unit_price": "1.00"}]}, token=T, expect=[200, 201], quiet=True)
    s, done = call("POST", f"/sales/{sale['id']}/checkout", {"expected_version": sale["version"], "idempotency_key": key(),
        "payments": [{"payment_method": "card", "amount": sale["total_amount"], "tendered_amount": sale["total_amount"]}]}, token=T, expect=200, quiet=True)
    return done


def check_now(label):
    return call("POST", "/notifications/check", token=T, expect=200, label=label)[1]


bread = product("Bread", "3", 2)    # low before any phone asks for alerts
oil = product("Cooking Oil", "6", 10)
salt = product("Salt", None, 1)
sugar = product("Sugar", "4", 6)

print("\n== Registering a phone")
s, js = call("POST", "/notifications/devices", {"token": "fcm:not-expo", "platform": "android"}, token=T, expect=400, label="a token that is not Expo's is refused")
check(code(js) == "INVALID_PUSH_TOKEN", "INVALID_PUSH_TOKEN")
s, js = call("POST", "/notifications/devices", {"token": tok("Phone"), "platform": "windows"}, token=T, expect=400, label="an unknown platform is refused")
check(code(js) == "INVALID_PLATFORM", "INVALID_PLATFORM")
s, dev = call("POST", "/notifications/devices", {"token": tok("Phone"), "platform": "ios", "device_name": "Owner's iPhone"}, token=T, expect=200, label="the owner's phone asks for alerts")
check(dev["push_enabled"] is True and dev["platform"] == "ios" and dev["device_name"] == "Owner's iPhone", "registered, and the server sends notifications")
every = dev["check_every_seconds"]
s, dev2 = call("POST", "/notifications/devices", {"token": tok("Phone"), "platform": "ios", "device_name": "Owner's iPhone"}, token=T, expect=200, label="registering again is fine")
check(dev2["id"] == dev["id"], "same phone, same record")

def finish():
    server.shutdown()
    print()
    if failures:
        print(f"{len(failures)} PUSH CHECK(S) FAILED:")
        for f in failures:
            print("  -", f)
        sys.exit(1)
    print("ALL PUSH CHECKS PASSED")
    sys.exit(0)


if every <= 15:
    print(f"\n== The background check (every {every} s)")
    take()
    sell(oil["id"], 5)  # 10 -> 5, reorder at 6
    deadline = time.time() + every * 2 + 5
    got = []
    while time.time() < deadline and not got:
        time.sleep(0.5)
        got = take()
    check(len(got) == 1 and got[0]["title"] == f"{SHOP}: Low stock" and got[0]["body"] == "Cooking Oil, 5 left", f"sent by itself within {every * 2 + 5} s")
    time.sleep(every + 1)
    check(take() == [], "and only once")
    finish()

print("\n== A test notification")
s, rep = call("POST", "/notifications/test", token=T, expect=200, label="send a test")
got = take()
if not got:
    print("  !! nothing reached the stand-in push service: start the server with EXPO_PUSH_URL=http://127.0.0.1:18765/push")
check(rep["sent"] == 1 and len(got) == 1, "one message sent")
if got:
    m = got[0]
    check(m["to"] == tok("Phone") and m["title"] == f"{SHOP}: alerts are on", "to the phone, titled with the shop")
    check(m["data"] == {"kind": "test"} and m["channelId"] == "alerts" and m["sound"] == "default", "with data, the alerts channel and a sound")

print("\n== Only new alerts are sent")
r = check_now("check: bread was already low when alerts were turned on")
check(r["new_alerts"] == [] and r["notification"] is None and take() == [], "nothing sent for what was already showing")
sell(oil["id"], 5)  # 10 -> 5, reorder at 6
r = check_now("check after selling oil down to 5")
check([a["key"] for a in r["new_alerts"]] == [f"low_stock:{oil['id']}"], "one new alert: oil is low")
check(r["notification"] == {"title": f"{SHOP}: Low stock", "body": "Cooking Oil, 5 left"}, f"\"Low stock\" / \"Cooking Oil, 5 left\" ({r['notification']})")
got = take()
check(len(got) == 1 and got[0]["to"] == tok("Phone") and got[0]["body"] == "Cooking Oil, 5 left" and got[0]["data"] == {"kind": "alerts"}, "delivered to the phone")
check(r["delivery"]["sent"] == 1, "reported as sent")
r = check_now("check again")
check(r["new_alerts"] == [] and take() == [], "not sent twice")

print("\n== An alert that clears and comes back is sent again")
stock_in(oil["id"], 10)  # 15
r = check_now("check after a delivery of oil")
check(r["new_alerts"] == [] and take() == [], "nothing to say when it clears")
sell(oil["id"], 10)  # 5 again
r = check_now("check after selling it down again")
check([a["key"] for a in r["new_alerts"]] == [f"low_stock:{oil['id']}"] and len(take()) == 1, "low again: sent again")

print("\n== Several at once")
sell(salt["id"], 1)  # out of stock while selling
sale = sell(sugar["id"], 1)
call("POST", f"/sales/{sale['id']}/void", {"idempotency_key": key(), "reason": "Wrong item", "refunds": [{"payment_method": "card", "amount": sale["total_amount"]}]}, token=T, expect=[200, 201], label="void a sale")
r = check_now("check")
kinds = sorted(a["kind"] for a in r["new_alerts"])
check(kinds == ["out_of_stock", "void"], f"two new alerts: out of stock and a void ({kinds})")
n = r["notification"] or {}
check(n.get("title") == f"{SHOP}: 2 new alerts", "titled \"2 new alerts\"")
check("Sale #" in n.get("body", "") and "voided (USD 1.00) by Owner: Wrong item" in n.get("body", "") and "Out of stock: Salt" in n.get("body", ""), "the body lists both")
check(len(take()) == 1, "one message, not two")

print("\n== Phones that are gone are forgotten")
call("POST", "/notifications/devices", {"token": tok("Gone"), "platform": "android"}, token=T, expect=200, label="a second phone (app since removed)")
sell(sugar["id"], 2)  # 6-1+1-2 = 4 <= 4
r = check_now("check")
check(r["delivery"]["sent"] == 1 and r["delivery"]["removed"] == 1, "sent to one, the gone phone removed")
check(sorted(m["to"] for m in take()) == sorted([tok("Phone"), tok("Gone")]), "both were tried")
s, rep = call("POST", "/notifications/test", token=T, expect=200, label="test again")
check(rep["sent"] == 1 and [m["to"] for m in take()] == [tok("Phone")], "only the phone that is still there")

print("\n== Who gets alerts")
roles = call("GET", "/roles", token=T)[1]
role = lambda k: [r for r in roles if r["role_key"] == k][0]["id"]
call("POST", "/users", {"name": "Cash", "username": "cash", "initial_password": PW + "x", "role_ids": [role("cashier")]}, token=T, expect=201, quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW + "x"}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/auth/change-password", {"current_password": PW + "x", "new_password": PW}, token=C, expect=[200, 204], quiet=True)
C = call("POST", "/auth/login", {"company_id": cid, "username": "cash", "password": PW}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/notifications/devices", {"token": tok("Cash"), "platform": "android"}, token=C, expect=403, label="a cashier cannot ask for alerts")
call("POST", "/notifications/check", token=C, expect=403, label="nor check for them")

call("POST", "/users", {"name": "Manny", "username": "manny", "initial_password": PW + "x", "role_ids": [role("manager")]}, token=T, expect=201, quiet=True)
M = call("POST", "/auth/login", {"company_id": cid, "username": "manny", "password": PW + "x"}, expect=200, quiet=True)[1]["access_token"]
call("POST", "/auth/change-password", {"current_password": PW + "x", "new_password": PW}, token=M, expect=[200, 204], quiet=True)
M = call("POST", "/auth/login", {"company_id": cid, "username": "manny", "password": PW}, expect=200, quiet=True)[1]["access_token"]
s, js = call("POST", "/notifications/devices", {"token": tok("Phone"), "platform": "ios"}, token=M, expect=[200, 403], label="the manager signs in on the owner's phone")
if s == 200:
    s, rep = call("POST", "/notifications/test", token=T, expect=404, label="the owner's test now finds no phone of theirs")
    check(code(rep) == "NO_PUSH_DEVICE", "NO_PUSH_DEVICE")
    call("POST", "/notifications/devices/remove", {"token": tok("Phone")}, token=T, expect=204, label="the owner cannot remove the manager's phone (no error, nothing removed)")
    s, rep = call("POST", "/notifications/test", token=M, expect=200, label="the manager's test reaches the phone")
    check(rep["sent"] == 1 and len(take()) == 1, "sent")
    call("POST", "/notifications/devices/remove", {"token": tok("Phone")}, token=M, expect=204, label="the manager turns alerts off")
else:
    print("  (managers cannot see reports in this setup: skipped)")
    call("POST", "/notifications/devices/remove", {"token": tok("Phone")}, token=T, expect=204, label="the owner turns alerts off")
s, rep = call("POST", "/notifications/test", token=T, expect=404, label="no phone left to test")
sell(bread["id"], 1)  # bread 1, still low: nothing new; and there are no phones anyway
take()

print("\n== When the push service is down")
call("POST", "/notifications/devices", {"token": tok("Phone"), "platform": "ios"}, token=T, expect=200, label="alerts on again")
call("POST", "/notifications/devices", {"token": tok("Boom"), "platform": "android"}, token=T, expect=200, quiet=True)
s, rep = call("POST", "/notifications/test", token=T, expect=200, label="send while the service answers 500")
check(rep["sent"] == 0 and rep["failed"] == 2 and any("500" in e for e in rep["errors"]), "reported as failed, with the reason")
call("POST", "/notifications/devices/remove", {"token": tok("Boom")}, token=T, expect=204, quiet=True)
s, rep = call("POST", "/notifications/test", token=T, expect=200, label="works again without it")
check(rep["sent"] == 1, "sent")
take()

finish()
