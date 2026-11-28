#!/usr/bin/env python3
"""
The web app's side of the server: browser sessions in an HttpOnly cookie, and the app's own pages.
Usage: python3 scripts/web_test.py [BASE_URL]   (the page checks run when the server has WEB_DIR set)
"""
import json, os, sys, time, uuid, http.client, urllib.parse

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000").rstrip("/")
U = urllib.parse.urlparse(BASE)
PW = "CorrectHorseBattery!42"
SUFFIX = uuid.uuid4().hex[:6]
failures = []


def req(method, path, body=None, headers=None):
    c = (http.client.HTTPSConnection if U.scheme == "https" else http.client.HTTPConnection)(U.hostname, U.port or (443 if U.scheme == "https" else 80), timeout=30)
    h = {"content-type": "application/json", **(headers or {})}
    c.request(method, path, body=json.dumps(body) if body is not None else None, headers=h)
    r = c.getresponse()
    data = r.read()
    cookies = r.headers.get_all("set-cookie") or []
    try:
        js = json.loads(data) if data else None
    except ValueError:
        js = data.decode(errors="replace")
    return r.status, js, cookies, r.headers


def check(cond, label):
    print(f"  [{'ok' if cond else 'FAIL'}] {label}")
    if not cond:
        failures.append(label)


def cookie_of(cookies):
    for c in cookies:
        if c.startswith("chimppos_session="):
            return c.split(";")[0].split("=", 1)[1], c
    return None, None


WEB = {"x-chimppos-client": "web"}

print("== Shop")
s, reg, _, _ = req("POST", "/api/v1/auth/register", {"company": {"name": f"Web {SUFFIX}", "default_currency": "USD"},
    "owner": {"name": "Owner", "username": "owner", "email": f"w{SUFFIX}@example.com", "password": PW}})
check(s == 201, "register a shop")
cid = reg["company_id"]
login = {"company_id": cid, "username": "owner", "password": PW, "device_label": "Chrome on Windows"}

print("\n== Desktop and phone clients are unchanged")
s, js, cookies, _ = req("POST", "/api/v1/auth/login", login)
check(s == 200 and len(js["refresh_token"]) > 20 and cookie_of(cookies)[0] is None, "login without the header: token in the body, no cookie")

print("\n== The web app's cookie")
s, js, cookies, _ = req("POST", "/api/v1/auth/login", login, WEB)
token, raw = cookie_of(cookies)
check(s == 200 and js["refresh_token"] == "" and js["access_token"], "login: the body has no refresh token")
check(token is not None and len(token) > 20, "the token is in the cookie")
check(raw and "HttpOnly" in raw and "SameSite=Strict" in raw and "Path=/api/v1/auth" in raw and f"Max-Age={js['refresh_expires_in']}" in raw, f"HttpOnly, SameSite=Strict, only for /api/v1/auth, same lifetime ({raw})")
check("Secure" not in raw, "not Secure over plain http (development)")
s, js2, cookies2, _ = req("POST", "/api/v1/auth/login", login, {**WEB, "x-forwarded-proto": "https"})
check("Secure" in (cookie_of(cookies2)[1] or ""), "Secure when the proxy says HTTPS")

s, js, cookies, _ = req("POST", "/api/v1/auth/refresh", {"refresh_token": "", "device_label": "Chrome on Windows"}, {**WEB, "cookie": f"chimppos_session={token}"})
new_token, _ = cookie_of(cookies)
check(s == 200 and js["refresh_token"] == "" and new_token and new_token != token, "refresh from the cookie: a new token, again only in the cookie")
access = js["access_token"]
s, me, _, _ = req("GET", "/api/v1/auth/me", headers={"authorization": f"Bearer {access}"})
check(s == 200 and me["username"] == "owner", "the new access token works")

# a just-rotated token is still accepted for a moment (REFRESH_ROTATION_GRACE_SECONDS) in case the
# answer was lost on a bad connection; after that a replay counts as theft
time.sleep(int(os.environ.get("REFRESH_ROTATION_GRACE_SECONDS", "2")) + 1)
s, js, cookies, _ = req("POST", "/api/v1/auth/refresh", {"refresh_token": ""}, {**WEB, "cookie": f"chimppos_session={token}"})
check(s == 401 and "chimppos_session=;" in (cookie_of(cookies)[1] or ""), "replaying the old cookie is refused and the cookie cleared")
s, js, _, _ = req("POST", "/api/v1/auth/refresh", {"refresh_token": ""}, {**WEB, "cookie": f"chimppos_session={new_token}"})
check(s == 401, "and, as with any reused token, the whole session is ended")

s, js, cookies, _ = req("POST", "/api/v1/auth/login", login, WEB)
token, _ = cookie_of(cookies)
s, js, cookies, _ = req("POST", "/api/v1/auth/refresh", {"refresh_token": ""}, {"cookie": f"chimppos_session={token}"})
check(s in (400, 401, 422), f"the cookie alone, without the web header, is not used ({s})")
s, js, cookies, _ = req("POST", "/api/v1/auth/refresh", {"refresh_token": ""}, WEB)
check(s in (400, 401, 422), f"the header without a cookie gets nothing ({s})")

s, js, cookies, _ = req("POST", "/api/v1/auth/change-password", {"current_password": PW, "new_password": PW + "x"}, {**WEB, "authorization": f"Bearer {req('POST', '/api/v1/auth/refresh', {'refresh_token': ''}, {**WEB, 'cookie': f'chimppos_session={token}'})[1]['access_token']}"})
check(s == 200 and js["refresh_token"] == "" and cookie_of(cookies)[0], "changing the password: the new session is in the cookie too")
token = cookie_of(cookies)[0]
s, _, cookies, _ = req("POST", "/api/v1/auth/logout", {"refresh_token": ""}, {**WEB, "cookie": f"chimppos_session={token}"})
check(s == 204 and "Max-Age=0" in (cookie_of(cookies)[1] or ""), "logout clears the cookie")
s, _, _, _ = req("POST", "/api/v1/auth/refresh", {"refresh_token": ""}, {**WEB, "cookie": f"chimppos_session={token}"})
check(s == 401, "and the session is over on the server")

print("\n== The app's pages")
s, body, _, h = req("GET", "/")
if s == 200 and isinstance(body, str) and '<div id="root">' in body:
    csp = h.get("content-security-policy", "")
    check("script-src 'self'" in csp and "frame-ancestors 'none'" in csp and "connect-src 'self'" in csp, "the page has its own security policy")
    check(h.get("x-frame-options") == "DENY" and h.get("cache-control") == "no-cache", "not framable, always revalidated")
    s, body, _, _ = req("GET", "/settings/whatever")
    check(s == 200 and '<div id="root">' in body, "other paths get the app")
    s, js, _, h = req("GET", "/api/v1/no-such-thing")
    check(s == 404 and isinstance(js, dict) and js["error"]["code"] == "NOT_FOUND" and h.get("content-security-policy") == "default-src 'none'; frame-ancestors 'none'", "unknown API paths still answer in JSON with the API's policy")
    s, js, _, h = req("GET", "/api/v1/auth/me")
    check(s == 401 and "default-src 'none'" in h.get("content-security-policy", ""), "the API keeps its own headers")
else:
    s, body, _, _ = req("GET", "/")
    check(s == 404 and "web app is not installed" in str(body), "without WEB_DIR the address explains itself")

print()
if failures:
    print(f"{len(failures)} WEB CHECK(S) FAILED:")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL WEB CHECKS PASSED")
