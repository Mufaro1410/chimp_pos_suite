use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::{StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::auth::AuthUser,
    services::{
        fdms_sim,
        fiscal::{FiscalError, admin},
    },
    state::SharedState,
};

fn map(e: FiscalError) -> ApiError {
    match e {
        FiscalError::Database(e) => e.into(),
        FiscalError::Invalid(m) => ApiError::conflict("FISCALISATION", m),
    }
}

pub async fn status(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<Value>> {
    admin::status(&s.db, a.company_id).await.map(Json).map_err(map)
}

/// The optional `{ "location_id": … }` body of device and day actions (absent: see
/// admin::BranchRequest). An empty body is accepted, also with a JSON content type, as clients
/// written before devices were per branch send.
fn branch(body: &axum::body::Bytes) -> ApiResult<admin::BranchRequest> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(admin::BranchRequest::default());
    }
    serde_json::from_slice(body).map_err(|e| crate::errors::api_error::ApiError::bad_request("INVALID_BODY", format!("Invalid request body: {e}")))
}

pub async fn setup_simulation(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    body: axum::body::Bytes,
) -> ApiResult<(StatusCode, Json<Value>)> {
    admin::setup_simulation(&s.db, a.company_id, branch(&body)?).await.map(|v| (StatusCode::CREATED, Json(v))).map_err(map)
}

pub async fn register_zimra(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Json(q): Json<admin::ZimraRegistration>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    admin::register_zimra(&s.db, a.company_id, q).await.map(|v| (StatusCode::CREATED, Json(v))).map_err(map)
}

pub async fn retire(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, body: axum::body::Bytes) -> ApiResult<Json<Value>> {
    admin::retire(&s.db, a.company_id, branch(&body)?).await.map(Json).map_err(map)
}

pub async fn close_day(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, body: axum::body::Bytes) -> ApiResult<Json<Value>> {
    admin::close_day(&s.db, a.company_id, a.user_id, branch(&body)?).await.map(Json).map_err(map)
}

pub async fn auto_close(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(q): Json<admin::AutoCloseRequest>) -> ApiResult<Json<Value>> {
    admin::set_auto_close(&s.db, a.company_id, q).await.map(Json).map_err(map)
}

pub async fn sync_now(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<Value>> {
    admin::sync_now(&s.db, a.company_id).await.map(Json).map_err(map)
}

#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct ListQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub status: Option<String>,
    pub day_id: Option<i64>,
    pub location_id: Option<i64>,
}

fn paging(q: &ListQuery) -> ApiResult<(i64, i64)> {
    let limit = q.limit.unwrap_or(50);
    let offset = q.offset.unwrap_or(0);
    if !(1..=200).contains(&limit) || offset < 0 {
        return Err(ApiError::bad_request("INVALID_QUERY", "limit must be 1-200 and offset >= 0"));
    }
    Ok((limit, offset))
}

pub async fn days(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(q): Query<ListQuery>) -> ApiResult<Json<Vec<Value>>> {
    let (limit, offset) = paging(&q)?;
    admin::days(&s.db, a.company_id, q.location_id, limit, offset).await.map(Json).map_err(map)
}

pub async fn day_report(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    admin::day_report(&s.db, a.company_id, id).await.map(Json).map_err(map)
}

pub async fn receipts(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(q): Query<ListQuery>) -> ApiResult<Json<Vec<Value>>> {
    let (limit, offset) = paging(&q)?;
    if let Some(st) = &q.status {
        if !["pending", "submitted", "rejected"].contains(&st.as_str()) {
            return Err(ApiError::bad_request("INVALID_QUERY", "status must be pending, submitted or rejected"));
        }
    }
    admin::receipts(&s.db, a.company_id, q.status.clone(), q.day_id, q.location_id, limit, offset).await.map(Json).map_err(map)
}

pub async fn sale_fiscal(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>) -> ApiResult<Json<Vec<Value>>> {
    admin::for_sale(&s.db, a.company_id, id).await.map(Json).map_err(map)
}

// ------------------------------------------------------------------ simulator (public)

/// QR verification page for simulated receipts. Public, like FDMS's own verification portal.
pub async fn sim_verify(State(s): State<SharedState>, Path(code): Path<String>) -> Response {
    match fdms_sim::verify_page(&s.db, &code).await {
        Ok(html) => (
            [(header::CACHE_CONTROL, "no-store"), (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")],
            Html(html),
        )
            .into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Simulator error").into_response(),
    }
}

/// The simulator over HTTP, shaped like ZIMRA's Device API (only when FDMS_SIM_HTTP=true).
pub async fn sim_device(State(s): State<SharedState>, Path((device_id, op)): Path<(i64, String)>, body: Option<Json<Value>>) -> Response {
    match fdms_sim::dispatch(&s.db, device_id, &op, body.map(|b| b.0)).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (
            StatusCode::from_u16(e.status).unwrap_or(StatusCode::UNPROCESSABLE_ENTITY),
            Json(serde_json::json!({ "type": "about:blank", "title": e.message, "status": e.status, "errorCode": e.code, "detail": e.message })),
        )
            .into_response(),
    }
}
