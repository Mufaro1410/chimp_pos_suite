use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
};

use crate::{
    errors::api_error::ApiResult,
    models::{administration::Page, auth::AuthUser, laybys::*},
    services::layby_service as svc,
    state::SharedState,
    utils::branch,
};

fn created(replayed: bool) -> StatusCode {
    if replayed { StatusCode::OK } else { StatusCode::CREATED }
}

pub async fn list(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(mut q): Query<LaybyQuery>) -> ApiResult<Json<Page<LaybySummary>>> {
    q.branches = a.branch_filter();
    Ok(Json(svc::list(&s.db, a.company_id, q).await?))
}

pub async fn totals(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<LaybyTotals>> {
    Ok(Json(svc::totals(&s.db, a.company_id, a.branch_filter()).await?))
}

pub async fn get(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>) -> ApiResult<Json<Layby>> {
    branch::require(&a, svc::location_of(&s.db, a.company_id, id).await?)?;
    Ok(Json(svc::get(&s.db, a.company_id, id).await?))
}

pub async fn create(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<CreateLaybyRequest>) -> ApiResult<(StatusCode, Json<Layby>)> {
    branch::require(&a, r.location_id)?;
    let (l, replayed) = svc::create(&s.db, a.company_id, a.user_id, r).await?;
    Ok((created(replayed), Json(l)))
}

pub async fn pay(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<LaybyPaymentRequest>) -> ApiResult<(StatusCode, Json<Layby>)> {
    branch::require(&a, svc::location_of(&s.db, a.company_id, id).await?)?;
    let (l, replayed) = svc::pay(&s.db, a.company_id, a.user_id, id, r).await?;
    Ok((created(replayed), Json(l)))
}

pub async fn collect(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<CollectLaybyRequest>) -> ApiResult<Json<CollectOutcome>> {
    branch::require(&a, svc::location_of(&s.db, a.company_id, id).await?)?;
    Ok(Json(svc::collect(&s.db, a.company_id, a.user_id, id, r).await?))
}

pub async fn cancel(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<CancelLaybyRequest>) -> ApiResult<Json<Layby>> {
    branch::require(&a, svc::location_of(&s.db, a.company_id, id).await?)?;
    Ok(Json(svc::cancel(&s.db, a.company_id, a.user_id, id, r).await?.0))
}

pub async fn get_settings(State(s): State<SharedState>, Extension(a): Extension<AuthUser>) -> ApiResult<Json<LaybySettings>> {
    Ok(Json(svc::settings(&s.db, a.company_id).await?))
}

pub async fn put_settings(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<LaybySettings>) -> ApiResult<Json<LaybySettings>> {
    Ok(Json(svc::save_settings(&s.db, a.company_id, r).await?))
}
