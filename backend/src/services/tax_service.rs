//! VAT settings and tax categories.
use rust_decimal::Decimal;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::tax::*,
};

const RATE_COLUMNS: &str = "id, code, name, percent, is_default, is_active, version";

pub async fn settings(db: &PgPool, company: Uuid) -> ApiResult<TaxSettings> {
    Ok(sqlx::query_as::<_, TaxSettings>(
        "SELECT vat_registered, tin, vat_number, prices_include_tax, version FROM companies WHERE id=$1",
    )
    .bind(company)
    .fetch_one(db)
    .await?)
}

fn digits(v: &Option<String>) -> Option<String> {
    v.as_ref()
        .map(|s| s.chars().filter(|c| !c.is_whitespace() && *c != '-').collect::<String>())
        .filter(|s| !s.is_empty())
}

pub async fn update_settings(db: &PgPool, company: Uuid, q: TaxSettingsUpdate) -> ApiResult<TaxSettings> {
    let tin = digits(&q.tin);
    let vat = digits(&q.vat_number);
    if let Some(t) = &tin {
        if t.len() != 10 || !t.chars().all(|c| c.is_ascii_digit()) {
            return Err(ApiError::bad_request("INVALID_TIN", "The TIN must be 10 digits"));
        }
    }
    if let Some(v) = &vat {
        if v.len() != 9 || !v.chars().all(|c| c.is_ascii_digit()) {
            return Err(ApiError::bad_request("INVALID_VAT_NUMBER", "The VAT number must be 9 digits"));
        }
    }
    if q.vat_registered && (tin.is_none() || vat.is_none()) {
        return Err(ApiError::bad_request(
            "TAX_IDENTITY_REQUIRED",
            "A VAT-registered business needs its TIN and VAT number (they are printed on every tax invoice)",
        ));
    }
    let row = sqlx::query_as::<_, TaxSettings>(
        "UPDATE companies SET vat_registered=$1, tin=$2, vat_number=$3, prices_include_tax=$4, \
         version=version+1, updated_at=NOW() WHERE id=$5 AND version=$6 \
         RETURNING vat_registered, tin, vat_number, prices_include_tax, version",
    )
    .bind(q.vat_registered)
    .bind(&tin)
    .bind(&vat)
    .bind(q.prices_include_tax)
    .bind(company)
    .bind(q.expected_version)
    .fetch_optional(db)
    .await?;
    row.ok_or_else(|| {
        ApiError::conflict("VERSION_CONFLICT", "The shop settings were changed elsewhere. Refresh and try again")
    })
}

pub async fn list_rates(db: &PgPool, company: Uuid) -> ApiResult<Vec<TaxRate>> {
    let sql = format!("SELECT {RATE_COLUMNS} FROM tax_rates WHERE company_id=$1 ORDER BY code");
    Ok(sqlx::query_as::<_, TaxRate>(sqlx::AssertSqlSafe(sql))
        .bind(company)
        .fetch_all(db)
        .await?)
}

fn check_percent(p: Option<Decimal>) -> ApiResult<()> {
    if let Some(p) = p {
        if p < Decimal::ZERO || p > Decimal::from(100) || p.scale() > 2 {
            return Err(ApiError::bad_request("INVALID_TAX_PERCENT", "The rate must be 0-100 with at most 2 decimals"));
        }
    }
    Ok(())
}

fn check_name(n: &str) -> ApiResult<String> {
    let n = n.trim();
    if n.is_empty() || n.chars().count() > 50 {
        return Err(ApiError::bad_request("INVALID_NAME", "The name must be 1-50 characters"));
    }
    Ok(n.to_string())
}

async fn clear_default(tx: &mut Transaction<'_, Postgres>, company: Uuid) -> ApiResult<()> {
    sqlx::query("UPDATE tax_rates SET is_default=FALSE, version=version+1, updated_at=NOW() WHERE company_id=$1 AND is_default")
        .bind(company)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn create_rate(db: &PgPool, company: Uuid, q: TaxRateCreate) -> ApiResult<TaxRate> {
    let code = q.code.trim().to_uppercase();
    if code.is_empty() || code.len() > 3 || !code.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(ApiError::bad_request("INVALID_TAX_CODE", "The code must be 1-3 letters or digits, e.g. A"));
    }
    let name = check_name(&q.name)?;
    check_percent(q.percent)?;
    let mut tx = db.begin().await?;
    if q.is_default {
        clear_default(&mut tx, company).await?;
    }
    let sql = format!(
        "INSERT INTO tax_rates (company_id, code, name, percent, is_default) VALUES ($1,$2,$3,$4,$5) RETURNING {RATE_COLUMNS}"
    );
    let rate = sqlx::query_as::<_, TaxRate>(sqlx::AssertSqlSafe(sql))
        .bind(company)
        .bind(&code)
        .bind(&name)
        .bind(q.percent)
        .bind(q.is_default)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(rate)
}

pub async fn update_rate(db: &PgPool, company: Uuid, id: i64, q: TaxRateUpdate) -> ApiResult<TaxRate> {
    let name = check_name(&q.name)?;
    check_percent(q.percent)?;
    if q.is_default && !q.is_active {
        return Err(ApiError::bad_request("INVALID_TAX_RATE", "The default category must be active"));
    }
    let mut tx = db.begin().await?;
    let current: Option<(bool, i32)> =
        sqlx::query_as("SELECT is_default, version FROM tax_rates WHERE id=$1 AND company_id=$2 FOR UPDATE")
            .bind(id)
            .bind(company)
            .fetch_optional(&mut *tx)
            .await?;
    let (was_default, version) =
        current.ok_or_else(|| ApiError::not_found("TAX_RATE_NOT_FOUND", "Tax category not found"))?;
    if version != q.expected_version {
        return Err(ApiError::conflict("VERSION_CONFLICT", "This tax category was changed elsewhere. Refresh and try again"));
    }
    if was_default && !q.is_default {
        return Err(ApiError::bad_request(
            "DEFAULT_REQUIRED",
            "Choose another category as the default instead (there must always be one)",
        ));
    }
    if !q.is_active {
        let used: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM product_variants WHERE company_id=$1 AND tax_rate_id=$2 AND is_active)",
        )
        .bind(company)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if used {
            return Err(ApiError::conflict("TAX_RATE_IN_USE", "Products still use this category. Move them first"));
        }
    }
    if q.is_default && !was_default {
        clear_default(&mut tx, company).await?;
    }
    let sql = format!(
        "UPDATE tax_rates SET name=$1, percent=$2, is_default=$3, is_active=$4, version=version+1, updated_at=NOW() \
         WHERE id=$5 AND company_id=$6 RETURNING {RATE_COLUMNS}"
    );
    let rate = sqlx::query_as::<_, TaxRate>(sqlx::AssertSqlSafe(sql))
        .bind(&name)
        .bind(q.percent)
        .bind(q.is_default)
        .bind(q.is_active)
        .bind(id)
        .bind(company)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(rate)
}

/// Seeds Zimbabwe's three VAT categories for a newly registered company.
pub async fn seed_defaults(tx: &mut Transaction<'_, Postgres>, company: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO tax_rates (company_id, code, name, percent, is_default) VALUES \
         ($1,'A','Standard rated VAT',15.50,TRUE), ($1,'B','Zero rated',0.00,FALSE), ($1,'C','Exempt',NULL,FALSE)",
    )
    .bind(company)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The tax that applies to one product line, as decided by the server.
#[derive(Debug, Clone)]
pub struct LineTax {
    pub code: Option<String>,
    /// Percent (e.g. 15.5); zero for exempt.
    pub percent: Decimal,
    pub exempt: bool,
    pub inclusive: bool,
}

#[derive(Debug, Clone)]
pub struct CompanyTax {
    pub vat_registered: bool,
    pub inclusive: bool,
}

pub async fn company_tax(tx: &mut Transaction<'_, Postgres>, company: Uuid) -> Result<CompanyTax, sqlx::Error> {
    let (vat_registered, inclusive): (bool, bool) =
        sqlx::query_as("SELECT vat_registered, prices_include_tax FROM companies WHERE id=$1")
            .bind(company)
            .fetch_one(&mut **tx)
            .await?;
    Ok(CompanyTax { vat_registered, inclusive })
}

/// Tax for a variant: its own category, else the company default. Not VAT-registered = no tax.
pub async fn line_tax(
    tx: &mut Transaction<'_, Postgres>,
    company: Uuid,
    variant_id: i64,
    ct: &CompanyTax,
) -> Result<Option<LineTax>, sqlx::Error> {
    if !ct.vat_registered {
        return Ok(None);
    }
    let row: Option<(String, Option<Decimal>)> = sqlx::query_as(
        "SELECT t.code, t.percent FROM product_variants v \
         JOIN tax_rates t ON t.company_id=v.company_id \
          AND t.id = COALESCE(v.tax_rate_id, (SELECT d.id FROM tax_rates d WHERE d.company_id=v.company_id AND d.is_default)) \
         WHERE v.id=$1 AND v.company_id=$2",
    )
    .bind(variant_id)
    .bind(company)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(|(code, percent)| LineTax {
        code: Some(code),
        percent: percent.unwrap_or(Decimal::ZERO),
        exempt: percent.is_none(),
        inclusive: ct.inclusive,
    }))
}

/// (tax_amount, line_total) for a line worth `taxable` after discount.
/// Inclusive: VAT is extracted from the amount. Exclusive: VAT is added, rounded to cents.
pub fn apply(taxable: Decimal, t: &LineTax) -> (Decimal, Decimal) {
    let hundred = Decimal::from(100);
    if t.exempt || t.percent.is_zero() {
        return (Decimal::ZERO, taxable);
    }
    if t.inclusive {
        ((taxable * t.percent / (hundred + t.percent)).round_dp(4), taxable)
    } else {
        let tax = (taxable * t.percent / hundred).round_dp(2);
        (tax, taxable + tax)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    #[test]
    fn inclusive_extracts_vat() {
        let t = LineTax { code: Some("A".into()), percent: d("15.5"), exempt: false, inclusive: true };
        let (tax, total) = apply(d("11.55"), &t);
        assert_eq!(total, d("11.55"));
        assert_eq!(tax, d("1.55"));
    }

    #[test]
    fn exclusive_adds_vat_in_cents() {
        let t = LineTax { code: Some("A".into()), percent: d("15.5"), exempt: false, inclusive: false };
        let (tax, total) = apply(d("1.20"), &t);
        assert_eq!(tax, d("0.19")); // 0.186 -> 0.19
        assert_eq!(total, d("1.39"));
    }

    #[test]
    fn exempt_and_zero_rated_carry_no_vat() {
        for (p, ex) in [("0", false), ("0", true)] {
            let t = LineTax { code: None, percent: d(p), exempt: ex, inclusive: true };
            assert_eq!(apply(d("5"), &t), (Decimal::ZERO, d("5")));
        }
    }
}
