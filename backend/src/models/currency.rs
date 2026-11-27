/// Accept an already-normalized three-letter currency code.
pub fn is_valid_currency_code(value: &str) -> bool {
    value.len() == 3 && value.bytes().all(|byte| byte.is_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::is_valid_currency_code;

    #[test]
    fn accepts_uppercase_three_letter_codes() {
        assert!(is_valid_currency_code("USD"));
        assert!(is_valid_currency_code("ZWL"));
    }

    #[test]
    fn rejects_lowercase_wrong_length_and_non_ascii_codes() {
        assert!(!is_valid_currency_code("usd"));
        assert!(!is_valid_currency_code("US"));
        assert!(!is_valid_currency_code("USDD"));
        assert!(!is_valid_currency_code("UŞD"));
    }
}

use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

/// A currency the shop accepts, with its current exchange rate (units per 1 base unit).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AcceptedCurrency {
    pub currency_code: String,
    pub is_base: bool,
    pub is_active: bool,
    pub rate: Option<Decimal>,
    pub rate_effective_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct CurrencySettings {
    pub base_currency: String,
    pub currencies: Vec<AcceptedCurrency>,
}

#[derive(Debug, Deserialize)]
pub struct AddCurrency {
    pub currency_code: String,
    /// optional first rate
    pub rate: Option<Decimal>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCurrency {
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct NewExchangeRate {
    pub rate: Decimal,
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ExchangeRate {
    pub id: i64,
    pub currency_code: String,
    pub rate: Decimal,
    pub effective_at: DateTime<Utc>,
    pub notes: Option<String>,
    pub created_by_name: Option<String>,
}
