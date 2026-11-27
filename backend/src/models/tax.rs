use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

#[derive(Debug, Serialize, FromRow)]
pub struct TaxSettings {
    pub vat_registered: bool,
    pub tin: Option<String>,
    pub vat_number: Option<String>,
    pub prices_include_tax: bool,
    /// The company row version (shared with PUT /shop).
    pub version: i32,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxSettingsUpdate {
    pub expected_version: i32,
    pub vat_registered: bool,
    pub tin: Option<String>,
    pub vat_number: Option<String>,
    pub prices_include_tax: bool,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct TaxRate {
    pub id: i64,
    pub code: String,
    pub name: String,
    /// `null` = exempt.
    pub percent: Option<Decimal>,
    pub is_default: bool,
    pub is_active: bool,
    pub version: i32,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxRateCreate {
    pub code: String,
    pub name: String,
    pub percent: Option<Decimal>,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaxRateUpdate {
    pub expected_version: i32,
    pub name: String,
    pub percent: Option<Decimal>,
    pub is_default: bool,
    pub is_active: bool,
}
