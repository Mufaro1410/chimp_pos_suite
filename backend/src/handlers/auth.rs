use axum::{Json, extract::State, http::StatusCode};

use crate::{
    errors::api_error::ApiResult,
    models::auth::{LoginRequest, LoginResponse, RegisterRequest, RegisterResponse},
    services::auth_service::{login, register_company},
    state::SharedState,
};

pub async fn register(
    State(state): State<SharedState>,
    Json(request): Json<RegisterRequest>,
) -> ApiResult<(StatusCode, Json<RegisterResponse>)> {
    // On a server open to the internet, anyone could create a shop here. In production only the first
    // shop can register itself, unless ALLOW_REGISTRATION=true.
    if crate::config::is_production() && !crate::config::env_true("ALLOW_REGISTRATION") {
        let any: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM companies)").fetch_one(&state.db).await?;
        if any {
            return Err(crate::errors::api_error::ApiError::new(
                StatusCode::FORBIDDEN,
                "REGISTRATION_CLOSED",
                "New shops cannot be registered on this server. Ask the server's administrator (ALLOW_REGISTRATION=true opens it).",
            ));
        }
    }
    let response = register_company(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(response)))
}

pub async fn login_handler(
    State(state): State<SharedState>,
    Json(request): Json<LoginRequest>,
) -> ApiResult<Json<LoginResponse>> {
    Ok(Json(login(&state, request).await?))
}
