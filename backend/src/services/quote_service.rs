//! Quotes: priced offers to a customer, valid until a date. Nothing is sold and no stock moves.
//! When the customer accepts, `convert` turns the quote into a draft sale (prices kept or changed),
//! which the till then finishes like any parked sale. VAT is worked out the same way as a sale's.
use std::collections::HashSet;

use rust_decimal::Decimal;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::{
        quotes::*,
        sales::{CreateSaleRequest, SaleItemRequest},
    },
    services::{sales_service, tax_service},
    utils::money::cents,
};

const MAX_LINES: usize = 500;

fn bad(code: &'static str, m: &str) -> ApiError {
    ApiError::bad_request(code, m)
}

fn ok_decimal(v: Decimal) -> bool {
    v.scale() <= 4 && v.abs() < Decimal::from(1_000_000_000_000_i64)
}

fn clean(s: Option<String>, max: usize) -> Option<String> {
    s.map(|v| v.trim().chars().take(max).collect::<String>()).filter(|v| !v.is_empty())
}

/// The list's columns (also used for one quote). `$1` = company.
const SUMMARY: &str = r#"
    SELECT q.id, q.quote_number, q.location_id, l.name AS location_name, q.customer_id,
           COALESCE(c.name, q.customer_name) AS customer_name, q.status,
           (q.status = 'open' AND q.valid_until < (NOW() AT TIME ZONE co.timezone)::date) AS expired,
           q.valid_until, q.currency_code::text AS currency_code, q.total_amount,
           q.sale_id, s.sale_number, s.status AS sale_status, q.created_at
      FROM quotes q
      JOIN companies co ON co.id = q.company_id
      JOIN inventory_locations l ON l.id = q.location_id AND l.company_id = q.company_id
      LEFT JOIN customers c ON c.id = q.customer_id AND c.company_id = q.company_id
      LEFT JOIN sales s ON s.id = q.sale_id AND s.company_id = q.company_id
     WHERE q.company_id = $1"#;

pub async fn list(db: &PgPool, company: Uuid, q: QuoteQuery) -> ApiResult<crate::models::administration::Page<QuoteSummary>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(s) = status {
        if !matches!(s, "open" | "accepted" | "cancelled" | "expired") {
            return Err(bad("INVALID_STATUS", "Status is open, accepted, cancelled or expired"));
        }
    }
    let search = clean(q.search, 100);
    let sql = format!(
        r#"{SUMMARY}
       AND ($2::text IS NULL OR ($2 = 'expired' AND q.status = 'open' AND q.valid_until < (NOW() AT TIME ZONE co.timezone)::date)
            OR ($2 = 'open' AND q.status = 'open' AND q.valid_until >= (NOW() AT TIME ZONE co.timezone)::date)
            OR ($2 IN ('accepted', 'cancelled') AND q.status = $2))
       AND ($3::bigint IS NULL OR q.customer_id = $3)
       AND ($4::text IS NULL OR q.quote_number::text = ltrim($4, '#Qq-') OR COALESCE(c.name, q.customer_name) ILIKE '%' || $4 || '%')
       AND ($5::bigint[] IS NULL OR q.location_id = ANY($5))
     ORDER BY q.created_at DESC, q.id DESC LIMIT $6 OFFSET $7"#
    );
    let items = sqlx::query_as::<_, QuoteSummary>(sqlx::AssertSqlSafe(sql))
        .bind(company)
        .bind(status)
        .bind(q.customer_id)
        .bind(search)
        .bind(q.branches)
        .bind(limit)
        .bind(offset)
        .fetch_all(db)
        .await?;
    Ok(crate::models::administration::Page { items, limit, offset })
}

async fn load<'e, E: sqlx::PgExecutor<'e> + Copy>(db: E, company: Uuid, id: i64) -> ApiResult<Quote> {
    let summary = sqlx::query_as::<_, QuoteSummary>(sqlx::AssertSqlSafe(format!("{SUMMARY} AND q.id = $2")))
        .bind(company)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("QUOTE_NOT_FOUND", "The quote was not found"))?;
    #[allow(clippy::type_complexity)]
    let (notes, subtotal, discount_total, tax_total, tax_inclusive, accepted_at, cancelled_at, created_by, created_by_name, updated_at, version): (
        Option<String>, Decimal, Decimal, Decimal, bool,
        Option<chrono::DateTime<chrono::Utc>>, Option<chrono::DateTime<chrono::Utc>>, Uuid, Option<String>,
        chrono::DateTime<chrono::Utc>, i32,
    ) = sqlx::query_as(
        "SELECT q.notes, q.subtotal, q.discount_total, q.tax_total, q.tax_inclusive, q.accepted_at, q.cancelled_at, \
         q.created_by, u.name, q.updated_at, q.version \
         FROM quotes q LEFT JOIN users u ON u.id = q.created_by AND u.company_id = q.company_id \
         WHERE q.company_id = $1 AND q.id = $2",
    )
    .bind(company)
    .bind(id)
    .fetch_one(db)
    .await?;
    let items = sqlx::query_as::<_, QuoteItem>(
        "SELECT i.id, i.line_no, i.variant_id, i.product_name, i.variant_name, i.sku, i.unit_code, i.quantity, \
         i.unit_price, i.discount_amount, i.tax_rate, i.tax_code, i.tax_exempt, i.tax_amount, i.line_subtotal, i.line_total, \
         (SELECT v.selling_price FROM product_variants v JOIN products p ON p.id = v.product_id AND p.company_id = v.company_id \
           WHERE v.id = i.variant_id AND v.company_id = i.company_id AND v.is_active AND p.is_active AND p.archived_at IS NULL) AS current_price \
         FROM quote_items i WHERE i.company_id = $1 AND i.quote_id = $2 ORDER BY i.line_no",
    )
    .bind(company)
    .bind(id)
    .fetch_all(db)
    .await?;
    Ok(Quote {
        summary, notes, subtotal, discount_total, tax_total, tax_inclusive, accepted_at, cancelled_at,
        created_by, created_by_name, updated_at, version, items,
    })
}

pub async fn get(db: &PgPool, company: Uuid, id: i64) -> ApiResult<Quote> {
    load(db, company, id).await
}

fn validate(r: &SaveQuoteRequest) -> ApiResult<()> {
    if r.items.is_empty() {
        return Err(bad("EMPTY_QUOTE", "Add at least one item to the quote"));
    }
    if r.items.len() > MAX_LINES {
        return Err(bad("TOO_MANY_LINES", "A quote can have at most 500 lines"));
    }
    let mut seen = HashSet::new();
    for i in &r.items {
        if !seen.insert(i.variant_id) {
            return Err(bad("DUPLICATE_ITEM", "Each item can be on the quote once: change its quantity instead"));
        }
        if i.quantity <= Decimal::ZERO || !ok_decimal(i.quantity) {
            return Err(bad("INVALID_QUANTITY", "Quantities must be more than zero"));
        }
        if i.unit_price < Decimal::ZERO || !ok_decimal(i.unit_price) {
            return Err(bad("INVALID_PRICE", "Prices cannot be negative"));
        }
        let disc = i.discount_amount.unwrap_or(Decimal::ZERO);
        if disc < Decimal::ZERO || !ok_decimal(disc) || cents(disc) > cents(i.quantity * i.unit_price) {
            return Err(bad("INVALID_DISCOUNT", "A discount cannot be more than the line amount"));
        }
    }
    Ok(())
}

async fn check_refs(tx: &mut Transaction<'_, Postgres>, company: Uuid, r: &SaveQuoteRequest) -> ApiResult<()> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM inventory_locations WHERE id = $1 AND company_id = $2 AND is_active)")
        .bind(r.location_id)
        .bind(company)
        .fetch_one(&mut **tx)
        .await?;
    if !ok {
        return Err(bad("INVALID_LOCATION", "Choose one of the shop's branches"));
    }
    if let Some(c) = r.customer_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM customers WHERE id = $1 AND company_id = $2)")
            .bind(c)
            .bind(company)
            .fetch_one(&mut **tx)
            .await?;
        if !ok {
            return Err(bad("INVALID_CUSTOMER", "The customer was not found"));
        }
    }
    Ok(())
}

/// Writes the lines (VAT as on a sale) and the totals.
async fn write_lines(tx: &mut Transaction<'_, Postgres>, company: Uuid, quote: i64, items: &[QuoteItemRequest]) -> ApiResult<()> {
    let ct = tax_service::company_tax(tx, company).await?;
    sqlx::query("DELETE FROM quote_items WHERE company_id = $1 AND quote_id = $2")
        .bind(company)
        .bind(quote)
        .execute(&mut **tx)
        .await?;
    let (mut subtotal, mut discounts, mut taxes, mut total) = (Decimal::ZERO, Decimal::ZERO, Decimal::ZERO, Decimal::ZERO);
    let mut inclusive = ct.inclusive && ct.vat_registered;
    for (n, i) in items.iter().enumerate() {
        let v: Option<(String, String, Option<String>, String)> = sqlx::query_as(
            "SELECT p.name, v.name, v.sku, u.code FROM product_variants v \
             JOIN products p ON p.id = v.product_id AND p.company_id = v.company_id \
             JOIN units_of_measure u ON u.id = v.unit_id \
             WHERE v.id = $1 AND v.company_id = $2 AND v.is_active AND p.is_active AND p.archived_at IS NULL",
        )
        .bind(i.variant_id)
        .bind(company)
        .fetch_optional(&mut **tx)
        .await?;
        let Some((product, variant, sku, unit)) = v else {
            return Err(bad("INVALID_ITEM", "An item on the quote is not sold any more"));
        };
        let line_subtotal = cents(i.quantity * i.unit_price);
        let discount = cents(i.discount_amount.unwrap_or(Decimal::ZERO));
        let taxable = line_subtotal - discount;
        let (rate, code, exempt, tax, line_total) = match tax_service::line_tax(tx, company, i.variant_id, &ct).await? {
            Some(t) => {
                let (tax, tot) = tax_service::apply(taxable, &t);
                inclusive = t.inclusive;
                (t.percent, t.code.clone(), t.exempt, tax, tot)
            }
            None => (Decimal::ZERO, None, false, Decimal::ZERO, taxable),
        };
        sqlx::query(
            "INSERT INTO quote_items (company_id, quote_id, line_no, variant_id, product_name, variant_name, sku, unit_code, \
             quantity, unit_price, discount_amount, tax_rate, tax_code, tax_exempt, tax_amount, line_subtotal, line_total) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)",
        )
        .bind(company)
        .bind(quote)
        .bind(n as i32 + 1)
        .bind(i.variant_id)
        .bind(product)
        .bind(variant)
        .bind(sku)
        .bind(unit)
        .bind(i.quantity)
        .bind(i.unit_price)
        .bind(discount)
        .bind(rate)
        .bind(code)
        .bind(exempt)
        .bind(tax)
        .bind(line_subtotal)
        .bind(line_total)
        .execute(&mut **tx)
        .await?;
        subtotal += line_subtotal;
        discounts += discount;
        taxes += tax;
        total += line_total;
    }
    sqlx::query(
        "UPDATE quotes SET subtotal = $3, discount_total = $4, tax_total = $5, total_amount = $6, tax_inclusive = $7, updated_at = NOW() \
         WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(quote)
    .bind(subtotal.round_dp(4))
    .bind(discounts.round_dp(4))
    .bind(taxes.round_dp(4))
    .bind(total.round_dp(4))
    .bind(inclusive)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn create(db: &PgPool, company: Uuid, user: Uuid, r: SaveQuoteRequest) -> ApiResult<Quote> {
    create_inner(db, company, user, r, None).await
}

/// A quote made offline (sync `quote.create`): the operation id is kept on the quote, so sending
/// it again returns the same quote instead of a second one.
pub async fn create_once(db: &PgPool, company: Uuid, user: Uuid, r: SaveQuoteRequest, key: Uuid) -> ApiResult<Quote> {
    let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM quotes WHERE company_id = $1 AND idempotency_key = $2")
        .bind(company)
        .bind(key)
        .fetch_optional(db)
        .await?;
    if let Some(id) = existing {
        return load(db, company, id).await;
    }
    create_inner(db, company, user, r, Some(key)).await
}

async fn create_inner(db: &PgPool, company: Uuid, user: Uuid, r: SaveQuoteRequest, key: Option<Uuid>) -> ApiResult<Quote> {
    validate(&r)?;
    let mut tx = db.begin().await?;
    check_refs(&mut tx, company, &r).await?;
    let number: i64 = sqlx::query_scalar(
        "INSERT INTO quote_sequences (company_id, next_number) VALUES ($1, 2) \
         ON CONFLICT (company_id) DO UPDATE SET next_number = quote_sequences.next_number + 1 RETURNING next_number - 1",
    )
    .bind(company)
    .fetch_one(&mut *tx)
    .await?;
    let name = if r.customer_id.is_some() { None } else { clean(r.customer_name.clone(), 200) };
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO quotes (company_id, quote_number, location_id, customer_id, customer_name, valid_until, notes, currency_code, created_by, idempotency_key) \
         SELECT $1, $2, $3, $4, $5, $6, $7, default_currency, $8, $9 FROM companies WHERE id = $1 RETURNING id",
    )
    .bind(company)
    .bind(number)
    .bind(r.location_id)
    .bind(r.customer_id)
    .bind(name)
    .bind(r.valid_until)
    .bind(clean(r.notes.clone(), 2000))
    .bind(user)
    .bind(key)
    .fetch_one(&mut *tx)
    .await?;
    write_lines(&mut tx, company, id, &r.items).await?;
    tx.commit().await?;
    load(db, company, id).await
}

/// Locks an open quote at the expected version.
async fn lock_open(tx: &mut Transaction<'_, Postgres>, company: Uuid, id: i64, version: i32) -> ApiResult<(i64, Option<i64>, String, Option<i64>)> {
    let row: Option<(i32, String, i64, Option<i64>, Option<i64>)> =
        sqlx::query_as("SELECT version, status, location_id, customer_id, sale_id FROM quotes WHERE company_id = $1 AND id = $2 FOR UPDATE")
            .bind(company)
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?;
    let Some((v, status, location, customer, sale)) = row else {
        return Err(ApiError::not_found("QUOTE_NOT_FOUND", "The quote was not found"));
    };
    if v != version {
        return Err(ApiError::conflict("VERSION_CONFLICT", "Someone else changed this quote: open it again"));
    }
    Ok((location, customer, status, sale))
}

pub async fn update(db: &PgPool, company: Uuid, id: i64, r: SaveQuoteRequest) -> ApiResult<Quote> {
    validate(&r)?;
    let version = r.expected_version.ok_or_else(|| bad("VERSION_REQUIRED", "expected_version is needed to change a quote"))?;
    let mut tx = db.begin().await?;
    let (_, _, status, _) = lock_open(&mut tx, company, id, version).await?;
    if status != "open" {
        return Err(ApiError::conflict("QUOTE_CLOSED", "Only an open quote can be changed"));
    }
    check_refs(&mut tx, company, &r).await?;
    let name = if r.customer_id.is_some() { None } else { clean(r.customer_name.clone(), 200) };
    sqlx::query(
        "UPDATE quotes SET location_id = $3, customer_id = $4, customer_name = $5, valid_until = $6, notes = $7, \
         version = version + 1, updated_at = NOW() WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .bind(r.location_id)
    .bind(r.customer_id)
    .bind(name)
    .bind(r.valid_until)
    .bind(clean(r.notes.clone(), 2000))
    .execute(&mut *tx)
    .await?;
    write_lines(&mut tx, company, id, &r.items).await?;
    tx.commit().await?;
    load(db, company, id).await
}

pub async fn cancel(db: &PgPool, company: Uuid, user: Uuid, id: i64, version: i32) -> ApiResult<Quote> {
    let mut tx = db.begin().await?;
    let (_, _, status, _) = lock_open(&mut tx, company, id, version).await?;
    if status != "open" {
        return Err(ApiError::conflict("QUOTE_CLOSED", "Only an open quote can be cancelled"));
    }
    sqlx::query(
        "UPDATE quotes SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3, version = version + 1, updated_at = NOW() \
         WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .bind(user)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    load(db, company, id).await
}

pub enum ConvertError {
    Api(ApiError),
    Sale(sales_service::SalesError),
}

impl From<ApiError> for ConvertError {
    fn from(e: ApiError) -> Self {
        ConvertError::Api(e)
    }
}
impl From<sqlx::Error> for ConvertError {
    fn from(e: sqlx::Error) -> Self {
        ConvertError::Api(e.into())
    }
}

/// The branch the sale will be made at (the till's, else the quote's).
pub async fn sale_location(db: &PgPool, company: Uuid, id: i64, asked: Option<i64>) -> ApiResult<i64> {
    if let Some(l) = asked {
        return Ok(l);
    }
    sqlx::query_scalar("SELECT location_id FROM quotes WHERE company_id = $1 AND id = $2")
        .bind(company)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::not_found("QUOTE_NOT_FOUND", "The quote was not found"))
}

/// Accepts the quote: makes a draft sale with its items at the prices given (the usual sale rules
/// apply: no price above today's, a lower price needs the discount permission). A quote whose sale
/// was later cancelled can be converted again.
pub async fn convert(db: &PgPool, company: Uuid, user: Uuid, id: i64, location: i64, r: ConvertQuoteRequest) -> Result<ConvertOutcome, ConvertError> {
    let mut tx = db.begin().await?;
    let (_, customer, status, sale) = lock_open(&mut tx, company, id, r.expected_version).await?;
    let reopened = if status == "accepted" {
        let sale_status: Option<String> = sqlx::query_scalar("SELECT status FROM sales WHERE company_id = $1 AND id = $2")
            .bind(company)
            .bind(sale)
            .fetch_optional(&mut *tx)
            .await?;
        sale_status.as_deref() == Some("cancelled")
    } else {
        false
    };
    if status != "open" && !reopened {
        return Err(ApiError::conflict("QUOTE_CLOSED", "This quote is already a sale or was cancelled").into());
    }
    let lines: Vec<(i32, i64, Decimal)> =
        sqlx::query_as("SELECT line_no, variant_id, quantity FROM quote_items WHERE company_id = $1 AND quote_id = $2 ORDER BY line_no")
            .bind(company)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    if r.lines.len() != lines.len() {
        return Err(ApiError::bad_request("LINES_MISMATCH", "Give a price for every line of the quote").into());
    }
    let mut items = Vec::with_capacity(lines.len());
    for (line_no, variant_id, quantity) in &lines {
        let Some(p) = r.lines.iter().find(|l| l.line_no == *line_no) else {
            return Err(ApiError::bad_request("LINES_MISMATCH", "Give a price for every line of the quote").into());
        };
        items.push(SaleItemRequest {
            variant_id: *variant_id,
            quantity: *quantity,
            unit_price: p.unit_price,
            discount_amount: p.discount_amount,
            tax_rate: None,
        });
    }
    let number: i64 = sqlx::query_scalar("SELECT quote_number FROM quotes WHERE company_id = $1 AND id = $2")
        .bind(company)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    // The sale is made on its own connection; this quote stays locked until it is linked.
    let sale = sales_service::create_sale(
        db,
        company,
        user,
        CreateSaleRequest {
            location_id: location,
            customer_id: customer,
            currency_code: None,
            exchange_rate: None,
            notes: Some(format!("From quote #{number}")),
            items,
            offline_rate_at: None,
        },
    )
    .await
    .map_err(ConvertError::Sale)?;
    sqlx::query(
        "UPDATE quotes SET status = 'accepted', sale_id = $3, accepted_at = NOW(), accepted_by = $4, version = version + 1, updated_at = NOW() \
         WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .bind(sale.id)
    .bind(user)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let quote = load(db, company, id).await?;
    Ok(ConvertOutcome { quote, sale })
}

/// Unpaid customer sales past their due date, oldest first. Due = sale date (shop time) + the
/// customer's payment terms (30 days when not set).
pub async fn overdue(db: &PgPool, company: Uuid, limit: i64) -> ApiResult<OverdueSummary> {
    let base = r#"
        FROM sales s
        JOIN customer_sale_balances b ON b.sale_id = s.id AND b.company_id = s.company_id
        JOIN customers c ON c.id = s.customer_id AND c.company_id = s.company_id
        JOIN companies co ON co.id = s.company_id
        WHERE s.company_id = $1 AND s.status = 'completed' AND b.outstanding_amount > 0
          AND (COALESCE(s.completed_at, s.created_at) AT TIME ZONE co.timezone)::date + COALESCE(c.payment_terms_days, 30)
              < (NOW() AT TIME ZONE co.timezone)::date"#;
    let (count, total): (i64, Option<Decimal>) = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT COUNT(*), SUM(b.outstanding_amount) {base}")))
        .bind(company)
        .fetch_one(db)
        .await?;
    let items = sqlx::query_as::<_, OverdueInvoice>(sqlx::AssertSqlSafe(format!(
        r#"SELECT s.id AS sale_id, s.sale_number, c.id AS customer_id, c.name AS customer_name,
                  (COALESCE(s.completed_at, s.created_at) AT TIME ZONE co.timezone)::date AS sale_date,
                  (COALESCE(s.completed_at, s.created_at) AT TIME ZONE co.timezone)::date + COALESCE(c.payment_terms_days, 30) AS due_date,
                  ((NOW() AT TIME ZONE co.timezone)::date
                    - ((COALESCE(s.completed_at, s.created_at) AT TIME ZONE co.timezone)::date + COALESCE(c.payment_terms_days, 30)))::int AS days_overdue,
                  s.total_amount, b.outstanding_amount
           {base} ORDER BY due_date, s.id LIMIT $2"#
    )))
    .bind(company)
    .bind(limit.clamp(1, 200))
    .fetch_all(db)
    .await?;
    Ok(OverdueSummary { count, total: total.unwrap_or(Decimal::ZERO), items })
}
