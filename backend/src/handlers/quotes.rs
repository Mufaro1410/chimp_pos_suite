use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;

use crate::{
    errors::api_error::ApiResult,
    models::{administration::Page, auth::AuthUser, quotes::*},
    services::quote_service as svc,
    state::SharedState,
};

pub async fn list(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(mut q): Query<QuoteQuery>) -> ApiResult<Json<Page<QuoteSummary>>> {
    q.branches = a.branch_filter();
    Ok(Json(svc::list(&s.db, a.company_id, q).await?))
}

pub async fn get(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>) -> ApiResult<Json<Quote>> {
    let q = svc::get(&s.db, a.company_id, id).await?;
    crate::utils::branch::require(&a, q.summary.location_id)?;
    Ok(Json(q))
}

pub async fn create(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<SaveQuoteRequest>) -> ApiResult<(StatusCode, Json<Quote>)> {
    crate::utils::branch::require(&a, r.location_id)?;
    Ok((StatusCode::CREATED, Json(svc::create(&s.db, a.company_id, a.user_id, r).await?)))
}

pub async fn update(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<SaveQuoteRequest>) -> ApiResult<Json<Quote>> {
    crate::utils::branch::require(&a, r.location_id)?;
    let current = svc::get(&s.db, a.company_id, id).await?;
    crate::utils::branch::require(&a, current.summary.location_id)?;
    Ok(Json(svc::update(&s.db, a.company_id, id, r).await?))
}

pub async fn cancel(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<QuoteVersion>) -> ApiResult<Json<Quote>> {
    let current = svc::get(&s.db, a.company_id, id).await?;
    crate::utils::branch::require(&a, current.summary.location_id)?;
    Ok(Json(svc::cancel(&s.db, a.company_id, a.user_id, id, r.expected_version).await?))
}

pub async fn convert(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<ConvertQuoteRequest>) -> Result<Json<ConvertOutcome>, Response> {
    let location = svc::sale_location(&s.db, a.company_id, id, r.location_id).await.map_err(IntoResponse::into_response)?;
    crate::utils::branch::require(&a, location).map_err(IntoResponse::into_response)?;
    match svc::convert(&s.db, a.company_id, a.user_id, id, location, r).await {
        Ok(out) => Ok(Json(out)),
        Err(svc::ConvertError::Api(e)) => Err(e.into_response()),
        Err(svc::ConvertError::Sale(e)) => Err(crate::handlers::sales::map_error(e).into_response()),
    }
}

#[derive(Debug, Deserialize)]
pub struct OverdueQuery {
    pub limit: Option<i64>,
}

pub async fn overdue(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(q): Query<OverdueQuery>) -> ApiResult<Json<OverdueSummary>> {
    Ok(Json(svc::overdue(&s.db, a.company_id, q.limit.unwrap_or(50)).await?))
}
