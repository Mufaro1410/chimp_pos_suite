//! Browser sign-in: the refresh token lives in an HttpOnly cookie instead of the page's storage.
//!
//! The web app sends `X-ChimpPOS-Client: web` on every request. For those requests only:
//! * a response that hands out a refresh token (login, refresh, change-password) moves it into the
//!   `chimppos_session` cookie and blanks it in the JSON, so page scripts never see it;
//! * refresh and logout take the token from the cookie when the body leaves it empty;
//! * logout (and a refused refresh) clears the cookie.
//!
//! The cookie is HttpOnly, SameSite=Strict, limited to /api/v1/auth, and Secure over HTTPS. A request
//! from another site cannot carry the custom header without a CORS preflight, which fails for origins
//! that are not allowed, so the cookie cannot be used from another site. Desktop and phone apps do not
//! send the header and keep receiving the token in the body.
use axum::{
    body::{Body, to_bytes},
    extract::Request,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::Next,
    response::Response,
};
use serde_json::Value;

pub const CLIENT_HEADER: &str = "x-chimppos-client";
pub const COOKIE: &str = "chimppos_session";
const PATH: &str = "/api/v1/auth";
const BODY_LIMIT: usize = 64 * 1024;

fn is_web(h: &HeaderMap) -> bool {
    h.get(CLIENT_HEADER).and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("web"))
}

/// The refresh token from the request's cookies.
pub fn cookie_token(h: &HeaderMap) -> Option<String> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE)
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Secure when the server is in production or the proxy says the request came over HTTPS.
fn secure(h: &HeaderMap) -> bool {
    crate::config::is_production()
        || h.get("x-forwarded-proto").and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("https"))
}

pub fn set_cookie(token: &str, max_age: u64, secure: bool) -> String {
    format!("{COOKIE}={token}; Path={PATH}; Max-Age={max_age}; HttpOnly; SameSite=Strict{}", if secure { "; Secure" } else { "" })
}

pub fn clear_cookie(secure: bool) -> String {
    format!("{COOKIE}=; Path={PATH}; Max-Age=0; HttpOnly; SameSite=Strict{}", if secure { "; Secure" } else { "" })
}

/// Fills an empty `refresh_token` in the JSON body from the cookie.
fn fill_token(body: &[u8], token: Option<&str>) -> Option<Vec<u8>> {
    let mut v: Value = serde_json::from_slice(body).ok()?;
    let obj = v.as_object_mut()?;
    let empty = obj.get("refresh_token").and_then(Value::as_str).is_none_or(str::is_empty);
    if !empty {
        return None;
    }
    obj.insert("refresh_token".into(), Value::String(token.unwrap_or_default().to_string()));
    serde_json::to_vec(&v).ok()
}

pub async fn web_session(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let handled = matches!(path, "/api/v1/auth/login" | "/api/v1/auth/refresh" | "/api/v1/auth/logout" | "/api/v1/auth/change-password");
    if !handled || !is_web(req.headers()) {
        return next.run(req).await;
    }
    let path = path.to_string();
    let secure = secure(req.headers());
    let cookie = cookie_token(req.headers());

    // request: take the token from the cookie
    let req = if path == "/api/v1/auth/refresh" || path == "/api/v1/auth/logout" {
        let (mut parts, body) = req.into_parts();
        let Ok(bytes) = to_bytes(body, BODY_LIMIT).await else {
            return Response::builder().status(StatusCode::PAYLOAD_TOO_LARGE).body(Body::empty()).unwrap_or_default();
        };
        let bytes = match fill_token(&bytes, cookie.as_deref()) {
            Some(filled) => {
                parts.headers.remove(header::CONTENT_LENGTH);
                filled.into()
            }
            None => bytes,
        };
        Request::from_parts(parts, Body::from(bytes))
    } else {
        req
    };

    let res = next.run(req).await;

    // response: move the token into the cookie
    if path == "/api/v1/auth/logout" {
        let mut res = res;
        if let Ok(v) = HeaderValue::from_str(&clear_cookie(secure)) {
            res.headers_mut().append(header::SET_COOKIE, v);
        }
        return res;
    }
    let status = res.status();
    if !status.is_success() {
        let mut res = res;
        // a refused refresh means the session is over: forget the cookie
        if path == "/api/v1/auth/refresh"
            && status == StatusCode::UNAUTHORIZED
            && let Ok(v) = HeaderValue::from_str(&clear_cookie(secure))
        {
            res.headers_mut().append(header::SET_COOKIE, v);
        }
        return res;
    }
    let (mut parts, body) = res.into_parts();
    let Ok(bytes) = to_bytes(body, 1024 * 1024).await else {
        return Response::builder().status(StatusCode::INTERNAL_SERVER_ERROR).body(Body::empty()).unwrap_or_default();
    };
    let mut v: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => return Response::from_parts(parts, Body::from(bytes)),
    };
    let token = v.get("refresh_token").and_then(Value::as_str).map(str::to_string);
    let Some(token) = token.filter(|t| !t.is_empty()) else {
        return Response::from_parts(parts, Body::from(bytes));
    };
    let max_age = v.get("refresh_expires_in").and_then(Value::as_u64).unwrap_or(30 * 86_400);
    if let Some(o) = v.as_object_mut() {
        o.insert("refresh_token".into(), Value::String(String::new()));
    }
    let body = serde_json::to_vec(&v).unwrap_or_default();
    parts.headers.remove(header::CONTENT_LENGTH);
    if let Ok(c) = HeaderValue::from_str(&set_cookie(&token, max_age, secure)) {
        parts.headers.append(header::SET_COOKIE, c);
    }
    Response::from_parts(parts, Body::from(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_cookie_among_others() {
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, HeaderValue::from_static("a=1; chimppos_session=abc.def ; b=2"));
        assert_eq!(cookie_token(&h).as_deref(), Some("abc.def"));
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, HeaderValue::from_static("chimppos_session="));
        assert_eq!(cookie_token(&h), None);
    }

    #[test]
    fn fills_only_an_empty_token() {
        let out = fill_token(br#"{"refresh_token":"","device_label":"Chrome"}"#, Some("tok")).unwrap();
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["refresh_token"], "tok");
        assert_eq!(v["device_label"], "Chrome");
        assert!(fill_token(br#"{"refresh_token":"given"}"#, Some("tok")).is_none());
        let v: Value = serde_json::from_slice(&fill_token(br#"{}"#, None).unwrap()).unwrap();
        assert_eq!(v["refresh_token"], "");
    }

    #[test]
    fn cookie_attributes() {
        assert_eq!(set_cookie("t", 60, true), "chimppos_session=t; Path=/api/v1/auth; Max-Age=60; HttpOnly; SameSite=Strict; Secure");
        assert_eq!(clear_cookie(false), "chimppos_session=; Path=/api/v1/auth; Max-Age=0; HttpOnly; SameSite=Strict");
    }
}
