use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
};

use crate::{
    errors::api_error::ApiResult,
    models::{auth::AuthUser, stock_transfer::*},
    services::stock_transfer_service as svc,
    state::SharedState,
};

pub async fn list(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Query(mut q): Query<TransferQuery>) -> ApiResult<Json<Vec<StockTransferRow>>> {
    q.branches = a.branch_filter();
    Ok(Json(svc::list(&s.db, a.company_id, q).await?))
}

pub async fn get(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>) -> ApiResult<Json<StockTransfer>> {
    Ok(Json(svc::get(&s.db, a.company_id, id).await?))
}

pub async fn create(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Json(r): Json<CreateTransferRequest>) -> ApiResult<(StatusCode, Json<StockTransfer>)> {
    // Sending is done at the branch the stock leaves; receiving at the branch it arrives at.
    crate::utils::branch::require(&a, r.from_location_id)?;
    if r.receive_now {
        // marking it received straight away is receiving at the destination
        crate::utils::branch::require(&a, r.to_location_id)?;
    }
    let (t, replayed) = svc::create(&s.db, a.company_id, a.user_id, r).await?;
    Ok((if replayed { StatusCode::OK } else { StatusCode::CREATED }, Json(t)))
}

pub async fn receive(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<ReceiveTransferRequest>) -> ApiResult<Json<StockTransfer>> {
    Ok(Json(svc::receive(&s.db, a.company_id, a.user_id, id, r).await?))
}

pub async fn cancel(State(s): State<SharedState>, Extension(a): Extension<AuthUser>, Path(id): Path<i64>, Json(r): Json<CancelTransferRequest>) -> ApiResult<Json<StockTransfer>> {
    Ok(Json(svc::cancel(&s.db, a.company_id, a.user_id, id, r).await?))
}
