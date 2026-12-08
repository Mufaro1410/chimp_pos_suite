use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
};

use crate::{
    errors::api_error::ApiResult,
    models::{auth::AuthUser, stock_count::*},
    services::stock_count_service as svc,
    state::SharedState,
};

pub async fn list(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(mut q): Query<CountQuery>) -> ApiResult<Json<Vec<StockCountRow>>> {
    q.branches = a.branch_filter();
    Ok(Json(svc::list(&s.db, a.company_id, q).await?))
}

pub async fn get(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>) -> ApiResult<Json<StockCount>> {
    Ok(Json(svc::get(&s.db, a.company_id, id).await?))
}

pub async fn post(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<PostCountRequest>) -> ApiResult<(StatusCode, Json<StockCount>)> {
    crate::utils::branch::require(&a, r.location_id)?;
    let (c, replayed) = svc::post(&s.db, a.company_id, a.user_id, r).await?;
    Ok((if replayed { StatusCode::OK } else { StatusCode::CREATED }, Json(c)))
}
