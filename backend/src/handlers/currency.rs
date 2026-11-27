use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
};
use serde::Deserialize;

use crate::{
    errors::api_error::ApiResult,
    models::{auth::AuthUser, currency::*},
    services::currency_service as svc,
    state::SharedState,
};

pub async fn get_settings(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<CurrencySettings>> {
    Ok(Json(svc::settings(&s.db, a.company_id).await?))
}

pub async fn add(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(q): Json<AddCurrency>) -> ApiResult<(StatusCode, Json<CurrencySettings>)> {
    Ok((StatusCode::CREATED, Json(svc::add(&s.db, a.company_id, a.user_id, q).await?)))
}

pub async fn update(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(code): Path<String>, Json(q): Json<UpdateCurrency>) -> ApiResult<Json<CurrencySettings>> {
    Ok(Json(svc::update(&s.db, a.company_id, &code, q).await?))
}

#[derive(Deserialize)]
pub struct Limit { pub limit: Option<i64> }

pub async fn rates(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(code): Path<String>, Query(q): Query<Limit>) -> ApiResult<Json<Vec<ExchangeRate>>> {
    Ok(Json(svc::rates(&s.db, a.company_id, &code, q.limit.unwrap_or(60)).await?))
}

pub async fn add_rate(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(code): Path<String>, Json(q): Json<NewExchangeRate>) -> ApiResult<(StatusCode, Json<ExchangeRate>)> {
    Ok((StatusCode::CREATED, Json(svc::add_rate(&s.db, a.company_id, a.user_id, &code, q).await?)))
}
