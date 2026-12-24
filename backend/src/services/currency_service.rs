//! Currencies the shop accepts besides its base currency, and their exchange rates.
use rust_decimal::Decimal;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::currency::*,
};

macro_rules! current_sql { () => { r#"
    SELECT btrim(cc.currency_code)::text currency_code, cc.currency_code = c.default_currency is_base, cc.is_active,
           CASE WHEN cc.currency_code = c.default_currency THEN 1::numeric ELSE r.rate END rate, r.effective_at rate_effective_at
    FROM company_currencies cc JOIN companies c ON c.id = cc.company_id
    LEFT JOIN LATERAL (SELECT rate, effective_at FROM exchange_rates x
        WHERE x.company_id = cc.company_id AND x.currency_code = cc.currency_code AND x.effective_at <= NOW()
        ORDER BY effective_at DESC, id DESC LIMIT 1) r ON TRUE
    WHERE cc.company_id = $1"# }; }

pub async fn settings(db: &PgPool, company: Uuid) -> ApiResult<CurrencySettings> {
    let base: String = sqlx::query_scalar("SELECT btrim(default_currency)::text FROM companies WHERE id=$1").bind(company).fetch_one(db).await?;
    let currencies = sqlx::query_as::<_, AcceptedCurrency>(concat!(current_sql!(), " ORDER BY is_base DESC, cc.currency_code"))
        .bind(company).fetch_all(db).await?;
    Ok(CurrencySettings { base_currency: base, currencies })
}

fn check_rate(rate: Decimal) -> ApiResult<()> {
    if rate <= Decimal::ZERO || rate >= Decimal::from(1_000_000) || rate.scale() > 6 {
        return Err(ApiError::bad_request("INVALID_EXCHANGE_RATE", "Enter the rate as a positive number with at most 6 decimals"));
    }
    Ok(())
}

pub async fn add(db: &PgPool, company: Uuid, user: Uuid, q: AddCurrency) -> ApiResult<CurrencySettings> {
    let code = q.currency_code.trim().to_uppercase();
    if !is_valid_currency_code(&code) {
        return Err(ApiError::bad_request("INVALID_CURRENCY", "Use a three-letter currency code, e.g. ZWG"));
    }
    if let Some(r) = q.rate { check_rate(r)?; }
    let mut tx = db.begin().await?;
    sqlx::query("INSERT INTO company_currencies (company_id, currency_code) VALUES ($1,$2) ON CONFLICT (company_id, currency_code) DO UPDATE SET is_active = TRUE, updated_at = NOW()")
        .bind(company).bind(&code).execute(&mut *tx).await?;
    if let Some(rate) = q.rate {
        sqlx::query("INSERT INTO exchange_rates (company_id, currency_code, rate, created_by) VALUES ($1,$2,$3,$4)")
            .bind(company).bind(&code).bind(rate).bind(user).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    settings(db, company).await
}

pub async fn update(db: &PgPool, company: Uuid, code: &str, q: UpdateCurrency) -> ApiResult<CurrencySettings> {
    let code = code.trim().to_uppercase();
    let base: String = sqlx::query_scalar("SELECT btrim(default_currency)::text FROM companies WHERE id=$1").bind(company).fetch_one(db).await?;
    if code == base {
        return Err(ApiError::bad_request("BASE_CURRENCY", "The shop's own currency is always accepted"));
    }
    let n = sqlx::query("UPDATE company_currencies SET is_active=$3, updated_at=NOW() WHERE company_id=$1 AND currency_code=$2")
        .bind(company).bind(&code).bind(q.is_active).execute(db).await?.rows_affected();
    if n == 0 { return Err(ApiError::not_found("CURRENCY_NOT_FOUND", "That currency is not set up")); }
    settings(db, company).await
}

pub async fn add_rate(db: &PgPool, company: Uuid, user: Uuid, code: &str, q: NewExchangeRate) -> ApiResult<ExchangeRate> {
    let code = code.trim().to_uppercase();
    check_rate(q.rate)?;
    let base: String = sqlx::query_scalar("SELECT btrim(default_currency)::text FROM companies WHERE id=$1").bind(company).fetch_one(db).await?;
    if code == base {
        return Err(ApiError::bad_request("BASE_CURRENCY", "The shop's own currency has no exchange rate"));
    }
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM company_currencies WHERE company_id=$1 AND currency_code=$2)")
        .bind(company).bind(&code).fetch_one(db).await?;
    if !exists { return Err(ApiError::not_found("CURRENCY_NOT_FOUND", "That currency is not set up")); }
    let notes = q.notes.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let id: i64 = sqlx::query_scalar("INSERT INTO exchange_rates (company_id, currency_code, rate, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id")
        .bind(company).bind(&code).bind(q.rate).bind(notes).bind(user).fetch_one(db).await?;
    Ok(rates(db, company, &code, 1).await?.into_iter().find(|r| r.id == id).ok_or_else(ApiError::internal)?)
}

pub async fn rates(db: &PgPool, company: Uuid, code: &str, limit: i64) -> ApiResult<Vec<ExchangeRate>> {
    Ok(sqlx::query_as::<_, ExchangeRate>(
        "SELECT x.id, btrim(x.currency_code)::text currency_code, x.rate, x.effective_at, x.notes, u.name created_by_name
         FROM exchange_rates x LEFT JOIN users u ON u.id = x.created_by
         WHERE x.company_id=$1 AND x.currency_code=$2 ORDER BY x.effective_at DESC, x.id DESC LIMIT $3",
    )
    .bind(company).bind(code.trim().to_uppercase()).bind(limit.clamp(1, 500)).fetch_all(db).await?)
}

/// For a sale: the currency to sell in and the rate to use now. `None` means the base currency
/// (rate 1). Fails when the currency is not accepted or has no rate yet.
pub async fn sale_currency(
    tx: &mut Transaction<'_, Postgres>,
    company: Uuid,
    requested: Option<&str>,
) -> Result<(String, Decimal), CurrencyError> {
    let base: String = sqlx::query_scalar("SELECT btrim(default_currency)::text FROM companies WHERE id=$1")
        .bind(company).fetch_one(&mut **tx).await.map_err(CurrencyError::Database)?;
    let code = match requested.map(|c| c.trim().to_uppercase()).filter(|c| !c.is_empty()) {
        None => return Ok((base, Decimal::ONE)),
        Some(c) if c == base => return Ok((base, Decimal::ONE)),
        Some(c) => c,
    };
    let row: Option<(bool, Option<Decimal>)> = sqlx::query_as(concat!("SELECT is_active, rate FROM (", current_sql!(), ") cur WHERE currency_code = $2"))
        .bind(company).bind(&code).fetch_optional(&mut **tx).await.map_err(CurrencyError::Database)?;
    match row {
        Some((true, Some(rate))) => Ok((code, rate)),
        Some((true, None)) => Err(CurrencyError::NoRate(code)),
        _ => Err(CurrencyError::NotAccepted(code)),
    }
}

/// For a sale recorded offline: whether `rate` was a rate the shop had set for `code` at or before
/// `at` (and the currency is still accepted), so a till that priced a sale from its last known rate
/// is not refused because the rate moved since.
pub async fn known_rate(
    tx: &mut Transaction<'_, Postgres>,
    company: Uuid,
    code: &str,
    rate: Decimal,
    at: chrono::DateTime<chrono::Utc>,
) -> Result<bool, CurrencyError> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM exchange_rates x JOIN company_currencies cc ON cc.company_id = x.company_id AND cc.currency_code = x.currency_code \
         WHERE x.company_id=$1 AND x.currency_code=$2 AND x.rate=$3 AND x.effective_at <= $4 AND cc.is_active)",
    )
    .bind(company)
    .bind(code.trim().to_uppercase())
    .bind(rate)
    .bind(at + chrono::Duration::minutes(5))
    .fetch_one(&mut **tx)
    .await
    .map_err(CurrencyError::Database)
}

#[derive(Debug)]
pub enum CurrencyError {
    Database(sqlx::Error),
    NotAccepted(String),
    NoRate(String),
}

impl CurrencyError {
    pub fn into_api(self) -> ApiError {
        match self {
            CurrencyError::Database(e) => e.into(),
            CurrencyError::NotAccepted(c) => ApiError::bad_request("CURRENCY_NOT_ACCEPTED", format!("The shop does not accept {c}")),
            CurrencyError::NoRate(c) => ApiError::conflict("NO_EXCHANGE_RATE", format!("Set today's {c} exchange rate first (Settings → Currencies)")),
        }
    }
}

/// A base-currency price in a sale's currency, to the cent.
pub fn convert(price: Decimal, rate: Decimal) -> Decimal {
    if rate == Decimal::ONE { price } else { crate::utils::money::cents(price * rate) }
}
