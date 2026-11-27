use axum::{
    Json,
    extract::{Extension, State},
    http::StatusCode,
};

use crate::{
    errors::api_error::ApiResult,
    models::auth::AuthUser,
    services::notification_service::{self as svc, CheckReport, DeviceResponse, RegisterDevice, SendReport, UnregisterDevice},
    state::SharedState,
};

/// POST /api/v1/notifications/devices: this phone wants alerts.
pub async fn register(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<RegisterDevice>) -> ApiResult<(StatusCode, Json<DeviceResponse>)> {
    Ok((StatusCode::OK, Json(svc::register(&s.db, a.company_id, a.user_id, r).await?)))
}

/// POST /api/v1/notifications/devices/remove: this phone no longer wants alerts (or is signing out).
pub async fn unregister(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<UnregisterDevice>) -> ApiResult<StatusCode> {
    svc::unregister(&s.db, a.company_id, a.user_id, &r.token).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/v1/notifications/test: a test notification to the caller's phones.
pub async fn test(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<SendReport>> {
    Ok(Json(svc::send_test(&s.db, a.company_id, a.user_id).await?))
}

/// POST /api/v1/notifications/check: look for new alerts now instead of waiting for the next check.
pub async fn check(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<CheckReport>> {
    Ok(Json(svc::check_company(&s.db, a.company_id, true).await?))
}
