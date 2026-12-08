//! Staff per branch: keeps a user who works only at some branches (inventory locations) to those
//! branches' tills, stock, sales, transfers and counts.
//!
//! Three layers do it:
//! * `check_path` (called by the permission middleware) refuses requests about one record (a sale,
//!   a register, a shift, a transfer, a count) that belongs to another branch;
//! * `require` / `require_tuple` are called by handlers whose body names a branch (a new sale, a
//!   stock adjustment, a transfer, a count, a delivery);
//! * list queries take `AuthUser::branch_filter()` and leave other branches out.
//!
//! Users who work at every branch (`AuthUser::locations == None`) cost nothing: no extra queries.
use axum::{
    Json,
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
};
use sqlx::PgPool;

use crate::{errors::api_error::ApiError, models::auth::AuthUser, models::product::{ApiErrorDetail, ApiErrorResponse}};

pub const CODE: &str = "LOCATION_NOT_ALLOWED";
const MESSAGE: &str = "You don't work at this branch. Ask a manager to add it to your branches (Users & roles).";

pub fn denied() -> ApiError {
    ApiError::new(StatusCode::FORBIDDEN, CODE, MESSAGE)
}

/// Refuses a branch the user doesn't work at.
pub fn require(a: &AuthUser, location_id: i64) -> Result<(), ApiError> {
    if a.may_use(location_id) { Ok(()) } else { Err(denied()) }
}

/// `require` for handlers that return the older `(StatusCode, Json<ApiErrorResponse>)` error.
pub fn require_tuple(a: &AuthUser, location_id: i64) -> Result<(), (StatusCode, Json<ApiErrorResponse>)> {
    if a.may_use(location_id) {
        Ok(())
    } else {
        Err((StatusCode::FORBIDDEN, Json(ApiErrorResponse { error: ApiErrorDetail { code: CODE.into(), message: MESSAGE.into() } })))
    }
}

/// The branches a user works at (`None`: every branch). For code that has only the user's id.
pub async fn of_user(db: &PgPool, company: uuid::Uuid, user: uuid::Uuid) -> Result<Option<Vec<i64>>, sqlx::Error> {
    let row: Option<(bool, Vec<i64>)> = sqlx::query_as(
        "SELECT u.all_locations, ARRAY(SELECT ul.location_id FROM user_locations ul WHERE ul.user_id=u.id ORDER BY 1) \
         FROM users u WHERE u.id=$1 AND u.company_id=$2",
    )
    .bind(user)
    .bind(company)
    .fetch_optional(db)
    .await?;
    Ok(match row {
        Some((false, l)) => Some(l),
        _ => None,
    })
}

/// Which branch(es) a request about one record touches, from its path. `Any` = allowed if the user
/// works at either (viewing a transfer between two branches).
enum Touches {
    One(&'static str),
    Any(&'static str),
}

fn route(method: &Method, segs: &[&str]) -> Option<(Touches, i64)> {
    let id = |s: &str| s.parse::<i64>().ok();
    let get = method == Method::GET;
    Some(match segs {
        ["sales", "returns", rid, ..] => (
            Touches::One("SELECT s.location_id FROM sale_returns r JOIN sales s ON s.id=r.sale_id AND s.company_id=r.company_id WHERE r.id=$1 AND r.company_id=$2"),
            id(rid)?,
        ),
        ["sales", sid, ..] => (Touches::One("SELECT location_id FROM sales WHERE id=$1 AND company_id=$2"), id(sid)?),
        ["cash-registers", rid, ..] => (Touches::One("SELECT location_id FROM cash_registers WHERE id=$1 AND company_id=$2"), id(rid)?),
        ["cash-sessions", sid, ..] => (Touches::One("SELECT location_id FROM cash_register_sessions WHERE id=$1 AND company_id=$2"), id(sid)?),
        ["inventory", "transfers", tid] if get => (
            Touches::Any("SELECT from_location_id, to_location_id FROM stock_transfers WHERE id=$1 AND company_id=$2"),
            id(tid)?,
        ),
        ["inventory", "transfers", tid, "receive"] => (Touches::One("SELECT to_location_id FROM stock_transfers WHERE id=$1 AND company_id=$2"), id(tid)?),
        ["inventory", "transfers", tid, "cancel"] => (Touches::One("SELECT from_location_id FROM stock_transfers WHERE id=$1 AND company_id=$2"), id(tid)?),
        ["inventory", "counts", cid] => (Touches::One("SELECT location_id FROM stock_counts WHERE id=$1 AND company_id=$2"), id(cid)?),
        _ => return None,
    })
}

/// Refuses a request about a record at a branch the user doesn't work at. `None`: carry on (also
/// when the record doesn't exist: the handler answers 404 as usual).
pub async fn check_path(db: &PgPool, a: &AuthUser, method: &Method, path: &str) -> Option<Response> {
    a.locations.as_ref()?;
    let segs: Vec<&str> = path.strip_prefix("/api/v1/")?.trim_end_matches('/').split('/').collect();
    let (touches, id) = route(method, &segs)?;
    let allowed = match touches {
        Touches::One(sql) => match sqlx::query_scalar::<_, i64>(sql).bind(id).bind(a.company_id).fetch_optional(db).await {
            Ok(Some(loc)) => a.may_use(loc),
            Ok(None) => true,
            Err(_) => return Some(ApiError::internal().into_response()),
        },
        Touches::Any(sql) => match sqlx::query_as::<_, (i64, i64)>(sql).bind(id).bind(a.company_id).fetch_optional(db).await {
            Ok(Some((from, to))) => a.may_use(from) || a.may_use(to),
            Ok(None) => true,
            Err(_) => return Some(ApiError::internal().into_response()),
        },
    };
    if allowed { None } else { Some(denied().into_response()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(m: Method, p: &str) -> Option<i64> {
        let segs: Vec<&str> = p.split('/').collect();
        route(&m, &segs).map(|x| x.1)
    }

    #[test]
    fn routes_with_a_record_are_recognised() {
        assert_eq!(r(Method::GET, "sales/12"), Some(12));
        assert_eq!(r(Method::POST, "sales/12/checkout"), Some(12));
        assert_eq!(r(Method::POST, "sales/returns/7/refunds"), Some(7));
        assert_eq!(r(Method::POST, "cash-registers/3/sessions/open"), Some(3));
        assert_eq!(r(Method::POST, "cash-sessions/9/close"), Some(9));
        assert_eq!(r(Method::GET, "inventory/transfers/5"), Some(5));
        assert_eq!(r(Method::POST, "inventory/transfers/5/receive"), Some(5));
        assert_eq!(r(Method::GET, "inventory/counts/4"), Some(4));
        assert_eq!(r(Method::GET, "sales"), None);
        assert_eq!(r(Method::GET, "inventory/transfers"), None);
        assert_eq!(r(Method::GET, "sales/not-a-number"), None);
    }
}
