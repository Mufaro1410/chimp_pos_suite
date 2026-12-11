// src/handlers/trading_parties.rs
use crate::{
    models::trading_parties::*,
    models::{
        auth::AuthUser,
        product::{ApiErrorDetail, ApiErrorResponse},
    },
    services::trading_parties_service::{self, TradingPartyError},
    state::SharedState,
};
use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
};
fn err(e: TradingPartyError) -> (StatusCode, Json<ApiErrorResponse>) {
    let (s, c, m) = match e {
        TradingPartyError::NotFound => (
            StatusCode::NOT_FOUND,
            "RECORD_NOT_FOUND",
            "The requested record was not found",
        ),
        TradingPartyError::Invalid => (
            StatusCode::BAD_REQUEST,
            "INVALID_TRADING_PARTY",
            "Check the name, credit limit and payment terms",
        ),
        TradingPartyError::InvalidQuery => (
            StatusCode::BAD_REQUEST,
            "INVALID_QUERY",
            "Invalid pagination or filter parameters (limit must be 1-100, offset >= 0)",
        ),
        TradingPartyError::VersionConflict => (
            StatusCode::CONFLICT,
            "VERSION_CONFLICT",
            "The record changed; refresh before updating",
        ),
        TradingPartyError::Forbidden => (
            StatusCode::FORBIDDEN,
            "PERMISSION_DENIED",
            "The customer credit permission is required",
        ),
        TradingPartyError::Database(e) => {
            eprintln!("Trading party database error: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "DATABASE_ERROR",
                "An internal database error occurred",
            )
        }
    };
    (
        s,
        Json(ApiErrorResponse {
            error: ApiErrorDetail {
                code: c.into(),
                message: m.into(),
            },
        }),
    )
}

pub async fn list_customers(
    State(state): State<SharedState>,
    Extension(auth): Extension<AuthUser>,
    Query(query): Query<TradingPartyListQuery>,
) -> Result<Json<Vec<Customer>>, (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::customers(&state.db, auth.company_id, query)
        .await
        .map(Json)
        .map_err(err)
}

pub async fn create_customer(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Json(q): Json<CustomerCreate>,
) -> Result<(StatusCode, Json<Customer>), (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::create_customer(&s.db, a.company_id, q)
        .await
        .map(|v| (StatusCode::CREATED, Json(v)))
        .map_err(err)
}
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TillCustomer {
    pub name: String,
    pub phone: Option<String>,
    /// TIN, for a VAT-registered buyer (it goes on their fiscal tax invoice).
    pub tax_number: Option<String>,
}

/// A cashier adds a customer at the till (only in shops that allow it): just a name, phone and
/// tax number, nothing about credit.
pub async fn create_till_customer(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Json(q): Json<TillCustomer>,
) -> Result<(StatusCode, Json<Customer>), (StatusCode, Json<ApiErrorResponse>)> {
    let allowed: bool = sqlx::query_scalar("SELECT till_can_add_customers FROM companies WHERE id=$1")
        .bind(a.company_id)
        .fetch_one(&s.db)
        .await
        .map_err(|e| err(TradingPartyError::Database(e)))?;
    if !allowed {
        return Err((
            StatusCode::FORBIDDEN,
            Json(ApiErrorResponse {
                error: crate::models::product::ApiErrorDetail {
                    code: "TILL_CUSTOMERS_OFF".into(),
                    message: "This shop does not let cashiers add customers at the till. Ask a manager to add the customer.".into(),
                },
            }),
        ));
    }
    let clean = |v: Option<String>| v.map(|x| x.trim().to_owned()).filter(|x| !x.is_empty());
    let phone = clean(q.phone);
    let tax_number = clean(q.tax_number);
    if phone.as_ref().is_some_and(|p| p.chars().count() > 30) || tax_number.as_ref().is_some_and(|t| t.chars().count() > 30) || q.name.trim().chars().count() > 200 {
        return Err(err(TradingPartyError::Invalid));
    }
    let create = CustomerCreate { name: q.name.trim().to_owned(), email: None, phone, address: None, tax_number, notes: Some("Added at the till".into()) };
    trading_parties_service::create_customer(&s.db, a.company_id, create)
        .await
        .map(|v| (StatusCode::CREATED, Json(v)))
        .map_err(err)
}
pub async fn update_customer(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Path(id): Path<i64>,
    Json(q): Json<CustomerUpdate>,
) -> Result<Json<Customer>, (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::update_customer(&s.db, a.company_id, id, q)
        .await
        .map(Json)
        .map_err(err)
}
pub async fn update_customer_credit_policy(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Path(id): Path<i64>,
    Json(q): Json<CustomerCreditPolicyUpdate>,
) -> Result<Json<Customer>, (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::update_customer_credit_policy(&s.db, a.company_id, a.user_id, id, q)
        .await
        .map(Json)
        .map_err(err)
}
pub async fn list_suppliers(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Query(query): Query<TradingPartyListQuery>,
) -> Result<Json<Vec<Supplier>>, (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::suppliers(&s.db, a.company_id, query)
        .await
        .map(Json)
        .map_err(err)
}

pub async fn create_supplier(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Json(q): Json<SupplierCreate>,
) -> Result<(StatusCode, Json<Supplier>), (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::create_supplier(&s.db, a.company_id, q)
        .await
        .map(|v| (StatusCode::CREATED, Json(v)))
        .map_err(err)
}
pub async fn update_supplier(
    State(s): State<SharedState>,
    Extension(a): Extension<AuthUser>,
    Path(id): Path<i64>,
    Json(q): Json<SupplierUpdate>,
) -> Result<Json<Supplier>, (StatusCode, Json<ApiErrorResponse>)> {
    trading_parties_service::update_supplier(&s.db, a.company_id, id, q)
        .await
        .map(Json)
        .map_err(err)
}
