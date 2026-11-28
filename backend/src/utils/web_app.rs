//! Serves the web app (the built `web/` front end) from WEB_DIR, so a browser opening the server's
//! address gets the full back office and till. Paths that are not files get index.html (the app routes
//! itself); unknown /api paths still answer with a JSON 404.
use std::path::{Path, PathBuf};

use axum::{
    Router,
    body::Body,
    extract::Request,
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use tower_http::services::{ServeDir, ServeFile};

use crate::errors::api_error::ApiError;

/// What the web app may load: only its own files and its own server (no other sites at all).
/// Inline styles are allowed because the React app sets style attributes.
pub const APP_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
font-src 'self' data:; connect-src 'self'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'; \
frame-ancestors 'none'";

/// The folder holding index.html, from WEB_DIR. None when unset or when it has no index.html.
pub fn web_dir() -> Option<PathBuf> {
    let dir = std::env::var("WEB_DIR").ok().filter(|v| !v.trim().is_empty())?;
    let dir = PathBuf::from(dir);
    if dir.join("index.html").is_file() {
        Some(dir)
    } else {
        tracing::warn!("WEB_DIR={} has no index.html: the web app is not served", dir.display());
        None
    }
}

fn is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/") || path.starts_with("/fdms-sim/")
}

/// An unknown API path: the API's JSON 404, with the API's headers.
fn api_not_found() -> Response {
    let mut res = ApiError::not_found("NOT_FOUND", "No such endpoint.").into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    res
}

async fn headers(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    if is_api(&path) {
        return api_not_found();
    }
    let mut res = next.run(req).await;
    // file names under /assets carry a content hash: they never change
    let cache = if path.starts_with("/assets/") && res.status().is_success() { "public, max-age=31536000, immutable" } else { "no-cache" };
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(APP_CSP));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    h.insert("permissions-policy", HeaderValue::from_static("camera=(self), usb=(self), serial=(self), geolocation=(), microphone=()"));
    if crate::config::is_production() {
        h.insert(header::STRICT_TRANSPORT_SECURITY, HeaderValue::from_static("max-age=31536000; includeSubDomains"));
    }
    res
}

/// The router to fall back to for every path the API does not have.
pub fn router(dir: &Path) -> Router {
    let index = ServeFile::new(dir.join("index.html"));
    let files = ServeDir::new(dir).append_index_html_on_directories(true).fallback(index);
    Router::new().fallback_service(files).layer(middleware::from_fn(headers))
}

/// Without a web app: a short note instead of a bare 404 at the server's address.
pub fn none() -> Router {
    Router::new().fallback(|req: Request| async move {
        if is_api(req.uri().path()) {
            return api_not_found();
        }
        (
            StatusCode::NOT_FOUND,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            Body::from("This is a ChimpPOS server. The web app is not installed here (set WEB_DIR to the built web/dist folder).\n"),
        )
            .into_response()
    })
}
