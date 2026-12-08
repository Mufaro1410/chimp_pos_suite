use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct RegisterRequest {
    pub company: RegisterCompanyRequest,
    pub owner: RegisterOwnerRequest,
}

#[derive(Debug, Deserialize)]
pub struct RegisterCompanyRequest {
    pub name: String,
    pub business_type: Option<String>,
    pub country_code: Option<String>,
    pub timezone: Option<String>,
    pub locale: Option<String>,
    pub default_currency: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RegisterOwnerRequest {
    pub name: String,
    pub username: String,
    pub email: Option<String>,
    pub password: String,
}

#[derive(Debug, Serialize)]
pub struct RegisterResponse {
    pub company_id: uuid::Uuid,
    pub company_name: String,
    pub user_id: uuid::Uuid,
    pub owner_name: String,
    pub username: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub company_id: Uuid,
    pub username: String,
    pub password: String,
    /// Optional label shown in session lists, e.g. "Front till tablet".
    #[serde(default)]
    pub device_label: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct LoginResponse {
    pub access_token: String,
    pub token_type: String,
    pub expires_in: u64,
    pub refresh_token: String,
    pub refresh_expires_in: u64,
    pub must_change_password: bool,
    pub user: LoginUserResponse,
}

#[derive(Debug, Serialize)]
pub struct LoginUserResponse {
    pub id: Uuid,
    pub company_id: Uuid,
    pub name: String,
    pub username: String,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    pub company_id: Uuid,
    pub token_id: Uuid,
    /// The branches (inventory locations) this user works at. `None`: every branch.
    pub locations: Option<Vec<i64>>,
}

impl AuthUser {
    /// Whether this user may work with the given branch.
    pub fn may_use(&self, location_id: i64) -> bool {
        self.locations.as_ref().is_none_or(|l| l.contains(&location_id))
    }

    /// The branch filter for lists: `None` = every branch.
    pub fn branch_filter(&self) -> Option<Vec<i64>> {
        self.locations.clone()
    }
}

#[derive(Debug, serde::Serialize)]
pub struct AuthMeResponse {
    pub user_id: Uuid,
    pub company_id: Uuid,
}
