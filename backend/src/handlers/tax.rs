use axum::{
    Json,
    extract::{Extension, Path, State},
    http::StatusCode,
};

use crate::{
    errors::api_error::ApiResult,
    models::{auth::AuthUser, tax::*},
    services::tax_service as svc,
    state::SharedState,
};

pub async fn get_settings(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<TaxSettings>> {
    Ok(Json(svc::settings(&s.db, a.company_id).await?))
}

pub async fn update_settings(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Json(q): Json<TaxSettingsUpdate>,
) -> ApiResult<Json<TaxSettings>> {
    Ok(Json(svc::update_settings(&s.db, a.company_id, q).await?))
}

pub async fn list_rates(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<Vec<TaxRate>>> {
    Ok(Json(svc::list_rates(&s.db, a.company_id).await?))
}

pub async fn create_rate(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Json(q): Json<TaxRateCreate>,
) -> ApiResult<(StatusCode, Json<TaxRate>)> {
    Ok((StatusCode::CREATED, Json(svc::create_rate(&s.db, a.company_id, q).await?)))
}

pub async fn update_rate(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Path(id): Path<i64>,
    Json(q): Json<TaxRateUpdate>,
) -> ApiResult<Json<TaxRate>> {
    Ok(Json(svc::update_rate(&s.db, a.company_id, id, q).await?))
}
