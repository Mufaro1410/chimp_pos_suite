//! Lay-by: the customer chooses goods, pays a deposit (at least the shop's minimum) and pays the
//! rest over time. The goods are taken off stock when the lay-by opens. When everything is paid
//! the customer collects them: the lay-by becomes an ordinary completed sale, fiscalised then, paid
//! by the money the lay-by holds (sale payment method `layby`; the cash was counted in the tills
//! as it came in). Cancelling puts the goods back on stock and refunds everything paid.
//! Lay-bys are in the shop's own currency.
use std::collections::HashSet;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::{administration::Page, laybys::*},
    services::{sales_service, tax_service},
    utils::money::cents,
};

const MAX_LINES: usize = 200;
const METHODS: &[&str] = &["cash", "card", "mobile_money", "bank_transfer", "other"];

fn bad(code: &'static str, m: &str) -> ApiError {
    ApiError::bad_request(code, m)
}

fn ok_decimal(v: Decimal) -> bool {
    v.scale() <= 4 && v.abs() < Decimal::from(1_000_000_000_000_i64)
}

fn clean(s: Option<String>, max: usize) -> Option<String> {
    s.map(|v| v.trim().chars().take(max).collect::<String>()).filter(|v| !v.is_empty())
}

fn not_found() -> ApiError {
    ApiError::not_found("LAYBY_NOT_FOUND", "The lay-by was not found")
}

/// The list's columns (also used for one lay-by). `$1` = company.
const SUMMARY: &str = r#"
    SELECT l.id, l.layby_number, l.location_id, loc.name AS location_name, l.customer_id,
           c.name AS customer_name, c.phone AS customer_phone, l.status,
           (l.status = 'open' AND l.due_date IS NOT NULL AND l.due_date < (NOW() AT TIME ZONE co.timezone)::date) AS overdue,
           l.due_date, btrim(l.currency_code)::text AS currency_code, l.total_amount,
           b.paid_amount, b.balance_due, l.sale_id, s.sale_number, l.created_at
      FROM laybys l
      JOIN companies co ON co.id = l.company_id
      JOIN layby_balances b ON b.layby_id = l.id AND b.company_id = l.company_id
      JOIN inventory_locations loc ON loc.id = l.location_id AND loc.company_id = l.company_id
      JOIN customers c ON c.id = l.customer_id AND c.company_id = l.company_id
      LEFT JOIN sales s ON s.id = l.sale_id AND s.company_id = l.company_id
     WHERE l.company_id = $1"#;

pub async fn list(db: &PgPool, company: Uuid, q: LaybyQuery) -> ApiResult<Page<LaybySummary>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(s) = status {
        if !matches!(s, "open" | "overdue" | "completed" | "cancelled") {
            return Err(bad("INVALID_STATUS", "Status is open, overdue, completed or cancelled"));
        }
    }
    let search = clean(q.search, 100);
    let sql = format!(
        r#"{SUMMARY}
       AND ($2::text IS NULL OR l.status = $2
            OR ($2 = 'overdue' AND l.status = 'open' AND l.due_date IS NOT NULL AND l.due_date < (NOW() AT TIME ZONE co.timezone)::date))
       AND ($3::bigint IS NULL OR l.customer_id = $3)
       AND ($4::text IS NULL OR l.layby_number::text = ltrim($4, '#LBlb-') OR c.name ILIKE '%' || $4 || '%' OR c.phone ILIKE '%' || $4 || '%')
       AND ($5::bigint[] IS NULL OR l.location_id = ANY($5))
     ORDER BY CASE WHEN l.status = 'open' THEN 0 ELSE 1 END, l.due_date NULLS LAST, l.created_at DESC, l.id DESC
     LIMIT $6 OFFSET $7"#
    );
    let items = sqlx::query_as::<_, LaybySummary>(sqlx::AssertSqlSafe(sql))
        .bind(company)
        .bind(status)
        .bind(q.customer_id)
        .bind(search)
        .bind(q.branches)
        .bind(limit)
        .bind(offset)
        .fetch_all(db)
        .await?;
    Ok(Page { items, limit, offset })
}

pub async fn totals(db: &PgPool, company: Uuid, branches: Option<Vec<i64>>) -> ApiResult<LaybyTotals> {
    let (open_count, overdue_count, held, due): (i64, i64, Option<Decimal>, Option<Decimal>) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE l.due_date IS NOT NULL AND l.due_date < (NOW() AT TIME ZONE co.timezone)::date), \
         SUM(b.paid_amount), SUM(b.balance_due) \
         FROM laybys l JOIN companies co ON co.id = l.company_id \
         JOIN layby_balances b ON b.layby_id = l.id AND b.company_id = l.company_id \
         WHERE l.company_id = $1 AND l.status = 'open' AND ($2::bigint[] IS NULL OR l.location_id = ANY($2))",
    )
    .bind(company)
    .bind(branches)
    .fetch_one(db)
    .await?;
    Ok(LaybyTotals { open_count, overdue_count, held_amount: held.unwrap_or_default(), balance_due: due.unwrap_or_default() })
}

async fn load<'e, E: sqlx::PgExecutor<'e> + Copy>(db: E, company: Uuid, id: i64) -> ApiResult<Layby> {
    let summary = sqlx::query_as::<_, LaybySummary>(sqlx::AssertSqlSafe(format!("{SUMMARY} AND l.id = $2")))
        .bind(company)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(not_found)?;
    let r = sqlx::query(
        "SELECT l.notes, l.subtotal, l.discount_total, l.tax_total, l.tax_inclusive, l.created_by, u.name AS created_by_name, \
         l.completed_at, l.cancelled_at, l.cancel_reason, l.version \
         FROM laybys l LEFT JOIN users u ON u.id = l.created_by AND u.company_id = l.company_id \
         WHERE l.company_id = $1 AND l.id = $2",
    )
    .bind(company)
    .bind(id)
    .fetch_one(db)
    .await?;
    let items = sqlx::query_as::<_, LaybyItem>(
        "SELECT id, line_no, variant_id, product_name, variant_name, sku, unit_code, quantity, unit_price, discount_amount, \
         tax_rate, tax_code, tax_exempt, tax_amount, line_subtotal, line_total \
         FROM layby_items WHERE company_id = $1 AND layby_id = $2 ORDER BY line_no",
    )
    .bind(company)
    .bind(id)
    .fetch_all(db)
    .await?;
    let payments = sqlx::query_as::<_, LaybyPayment>(
        "SELECT p.id, p.kind, p.payment_method, p.amount, p.tendered_amount, p.change_given, p.reference, p.received_by, \
         u.name AS received_by_name, p.created_at \
         FROM layby_payments p LEFT JOIN users u ON u.id = p.received_by AND u.company_id = p.company_id \
         WHERE p.company_id = $1 AND p.layby_id = $2 ORDER BY p.created_at, p.id",
    )
    .bind(company)
    .bind(id)
    .fetch_all(db)
    .await?;
    Ok(Layby {
        summary,
        notes: r.try_get("notes")?,
        subtotal: r.try_get("subtotal")?,
        discount_total: r.try_get("discount_total")?,
        tax_total: r.try_get("tax_total")?,
        tax_inclusive: r.try_get("tax_inclusive")?,
        created_by: r.try_get("created_by")?,
        created_by_name: r.try_get("created_by_name")?,
        completed_at: r.try_get("completed_at")?,
        cancelled_at: r.try_get("cancelled_at")?,
        cancel_reason: r.try_get("cancel_reason")?,
        version: r.try_get("version")?,
        items,
        payments,
    })
}

pub async fn get(db: &PgPool, company: Uuid, id: i64) -> ApiResult<Layby> {
    load(db, company, id).await
}

/// The branch a lay-by belongs to (for the branch check before anything else).
pub async fn location_of(db: &PgPool, company: Uuid, id: i64) -> ApiResult<i64> {
    sqlx::query_scalar("SELECT location_id FROM laybys WHERE company_id = $1 AND id = $2")
        .bind(company)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(not_found)
}

async fn has_permission(tx: &mut Transaction<'_, Postgres>, company: Uuid, user: Uuid, key: &str) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id AND r.company_id = ur.company_id \
         JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id \
         WHERE ur.user_id = $1 AND ur.company_id = $2 AND r.is_active AND (ur.expires_at IS NULL OR ur.expires_at > NOW()) \
         AND p.permission_key = $3)",
    )
    .bind(user)
    .bind(company)
    .bind(key)
    .fetch_one(&mut **tx)
    .await?)
}

fn validate_items(items: &[LaybyItemRequest]) -> ApiResult<()> {
    if items.is_empty() {
        return Err(bad("EMPTY_LAYBY", "Add at least one item to the lay-by"));
    }
    if items.len() > MAX_LINES {
        return Err(bad("TOO_MANY_LINES", "A lay-by can have at most 200 lines"));
    }
    let mut seen = HashSet::new();
    for i in items {
        if !seen.insert(i.variant_id) {
            return Err(bad("DUPLICATE_ITEM", "Each item can be on the lay-by once: change its quantity instead"));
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

fn validate_payment(p: &LaybyPaymentRequest) -> ApiResult<Decimal> {
    if !METHODS.contains(&p.payment_method.as_str()) {
        return Err(bad("INVALID_PAYMENT_METHOD", "Pay by cash, card, mobile money, bank transfer or other"));
    }
    if p.amount <= Decimal::ZERO || !ok_decimal(p.amount) || p.amount.scale() > 2 && cents(p.amount) != p.amount {
        return Err(bad("INVALID_AMOUNT", "The amount must be more than zero"));
    }
    let tendered = p.tendered_amount.unwrap_or(p.amount);
    if tendered < p.amount || !ok_decimal(tendered) || (p.payment_method != "cash" && tendered != p.amount) {
        return Err(bad("INVALID_TENDERED", "Only cash can be more than the amount (the rest is change)"));
    }
    Ok(tendered)
}

/// The open shift of the till at the lay-by's branch (cash only).
async fn cash_session(tx: &mut Transaction<'_, Postgres>, company: Uuid, location: i64, method: &str, register: Option<i64>) -> ApiResult<Option<i64>> {
    if method != "cash" {
        return Ok(None);
    }
    let register = register.ok_or_else(|| bad("CASH_REGISTER_REQUIRED", "Choose the cash register the cash goes into"))?;
    let session: Option<i64> = sqlx::query_scalar(
        "SELECT s.id FROM cash_register_sessions s JOIN cash_registers r ON r.id = s.register_id AND r.company_id = s.company_id \
         WHERE s.company_id = $1 AND s.register_id = $2 AND s.location_id = $3 AND s.status = 'open' AND r.is_active \
         FOR UPDATE OF s",
    )
    .bind(company)
    .bind(register)
    .bind(location)
    .fetch_optional(&mut **tx)
    .await?;
    session
        .map(Some)
        .ok_or_else(|| ApiError::conflict("CASH_SESSION_NOT_OPEN", "Open the cash register's shift at the lay-by's branch first"))
}

#[allow(clippy::too_many_arguments)]
async fn insert_money(
    tx: &mut Transaction<'_, Postgres>,
    company: Uuid,
    user: Uuid,
    layby: i64,
    kind: &str,
    method: &str,
    amount: Decimal,
    tendered: Decimal,
    reference: Option<String>,
    currency: &str,
    session: Option<i64>,
    key: Uuid,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO layby_payments (company_id, layby_id, kind, payment_method, amount, tendered_amount, change_given, reference, \
         currency_code, cash_session_id, received_by, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    )
    .bind(company)
    .bind(layby)
    .bind(kind)
    .bind(method)
    .bind(amount)
    .bind(tendered)
    .bind(tendered - amount)
    .bind(clean(reference, 200))
    .bind(currency)
    .bind(session)
    .bind(user)
    .bind(key)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Moves tracked stock for one line: `delta` < 0 takes it off (refused when there is not enough).
async fn move_stock(
    tx: &mut Transaction<'_, Postgres>,
    company: Uuid,
    user: Uuid,
    location: i64,
    variant: i64,
    delta: Decimal,
    kind: &str,
    layby: i64,
    number: i64,
) -> ApiResult<()> {
    sqlx::query("INSERT INTO stock_balances (company_id, location_id, variant_id) VALUES ($1,$2,$3) ON CONFLICT (location_id, variant_id) DO NOTHING")
        .bind(company)
        .bind(location)
        .bind(variant)
        .execute(&mut **tx)
        .await?;
    let (on_hand, reserved): (Decimal, Decimal) = sqlx::query_as(
        "SELECT quantity_on_hand, reserved_quantity FROM stock_balances WHERE company_id = $1 AND location_id = $2 AND variant_id = $3 FOR UPDATE",
    )
    .bind(company)
    .bind(location)
    .bind(variant)
    .fetch_one(&mut **tx)
    .await?;
    if delta < Decimal::ZERO && on_hand - reserved < -delta {
        return Err(ApiError::conflict("INSUFFICIENT_STOCK", "There is not enough stock at this branch for an item on the lay-by"));
    }
    sqlx::query("UPDATE stock_balances SET quantity_on_hand = quantity_on_hand + $4, updated_at = NOW(), version = version + 1 WHERE company_id = $1 AND location_id = $2 AND variant_id = $3")
        .bind(company)
        .bind(location)
        .bind(variant)
        .bind(delta)
        .execute(&mut **tx)
        .await?;
    let note = if kind == "layby" { format!("Lay-by #{number}") } else { format!("Lay-by #{number} cancelled") };
    sqlx::query(
        "INSERT INTO stock_movements (company_id, location_id, variant_id, movement_type, quantity_delta, reference_type, reference_id, \
         idempotency_key, notes, created_by) VALUES ($1,$2,$3,$4,$5,'layby',$6,$7,$8,$9)",
    )
    .bind(company)
    .bind(location)
    .bind(variant)
    .bind(kind)
    .bind(delta)
    .bind(layby.to_string())
    .bind(Uuid::new_v4())
    .bind(note)
    .bind(user)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn create(db: &PgPool, company: Uuid, user: Uuid, r: CreateLaybyRequest) -> ApiResult<(Layby, bool)> {
    validate_items(&r.items)?;
    let tendered = validate_payment(&r.deposit)?;
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("layby:{company}:{}", r.deposit.idempotency_key))
        .execute(&mut *tx)
        .await?;
    // the same request sent again (lost answer): the lay-by it made
    let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM laybys WHERE company_id = $1 AND idempotency_key = $2")
        .bind(company)
        .bind(r.deposit.idempotency_key)
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(id) = existing {
        tx.commit().await?;
        return Ok((load(db, company, id).await?, true));
    }

    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM inventory_locations WHERE id = $1 AND company_id = $2 AND is_active)")
        .bind(r.location_id)
        .bind(company)
        .fetch_one(&mut *tx)
        .await?;
    if !ok {
        return Err(bad("INVALID_LOCATION", "Choose one of the shop's branches"));
    }
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM customers WHERE id = $1 AND company_id = $2 AND is_active)")
        .bind(r.customer_id)
        .bind(company)
        .fetch_one(&mut *tx)
        .await?;
    if !ok {
        return Err(bad("INVALID_CUSTOMER", "Choose the customer the lay-by is for"));
    }

    let (currency, min_pct, term, today): (String, Decimal, i32, NaiveDate) = sqlx::query_as(
        "SELECT btrim(default_currency)::text, layby_min_deposit_percent, layby_term_days, (NOW() AT TIME ZONE timezone)::date \
         FROM companies WHERE id = $1",
    )
    .bind(company)
    .fetch_one(&mut *tx)
    .await?;
    let due_date = if r.no_due_date {
        None
    } else if let Some(d) = r.due_date {
        if d < today {
            return Err(bad("INVALID_DUE_DATE", "The last day to pay cannot be in the past"));
        }
        Some(d)
    } else if term > 0 {
        Some(today + chrono::Duration::days(term as i64))
    } else {
        None
    };

    let number: i64 = sqlx::query_scalar(
        "INSERT INTO layby_sequences (company_id, next_number) VALUES ($1, 2) \
         ON CONFLICT (company_id) DO UPDATE SET next_number = layby_sequences.next_number + 1 RETURNING next_number - 1",
    )
    .bind(company)
    .fetch_one(&mut *tx)
    .await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO laybys (company_id, layby_number, location_id, customer_id, due_date, notes, currency_code, created_by, idempotency_key) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
    )
    .bind(company)
    .bind(number)
    .bind(r.location_id)
    .bind(r.customer_id)
    .bind(due_date)
    .bind(clean(r.notes.clone(), 2000))
    .bind(&currency)
    .bind(user)
    .bind(r.deposit.idempotency_key)
    .fetch_one(&mut *tx)
    .await?;

    // Lines priced as at the till (VAT the same way), goods taken off stock.
    let ct = tax_service::company_tax(&mut tx, company).await?;
    let (mut subtotal, mut discounts, mut taxes, mut total) = (Decimal::ZERO, Decimal::ZERO, Decimal::ZERO, Decimal::ZERO);
    let mut inclusive = false;
    let mut needs_discount = false;
    for (n, i) in r.items.iter().enumerate() {
        let row = sqlx::query(
            "SELECT p.name AS product_name, v.name AS variant_name, v.sku, v.barcode, v.selling_price, p.track_inventory, \
             u.code AS unit_code, u.name AS unit_name, u.allows_decimal \
             FROM product_variants v JOIN products p ON p.id = v.product_id AND p.company_id = v.company_id \
             JOIN units_of_measure u ON u.id = v.unit_id \
             WHERE v.id = $1 AND v.company_id = $2 AND v.is_active AND p.is_active AND p.archived_at IS NULL",
        )
        .bind(i.variant_id)
        .bind(company)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| bad("INVALID_ITEM", "An item on the lay-by is not sold any more"))?;
        let selling: Decimal = row.try_get("selling_price")?;
        let allows_decimal: bool = row.try_get("allows_decimal")?;
        let track: bool = row.try_get("track_inventory")?;
        if !allows_decimal && i.quantity.fract() != Decimal::ZERO {
            return Err(bad("DECIMAL_QUANTITY_NOT_ALLOWED", "This item is sold in whole numbers only"));
        }
        if i.unit_price > selling {
            return Err(bad("INVALID_PRICE", "A price cannot be more than the item's selling price"));
        }
        let discount = cents(i.discount_amount.unwrap_or(Decimal::ZERO));
        if i.unit_price < selling || discount > Decimal::ZERO {
            needs_discount = true;
        }
        let line_subtotal = cents(i.quantity * i.unit_price);
        let taxable = line_subtotal - discount;
        let (rate, code, exempt, line_inclusive, tax, line_total) = match tax_service::line_tax(&mut tx, company, i.variant_id, &ct).await? {
            Some(t) => {
                let (tax, tot) = tax_service::apply(taxable, &t);
                (t.percent, t.code.clone(), t.exempt, t.inclusive, tax, tot)
            }
            None => (Decimal::ZERO, None, false, false, Decimal::ZERO, taxable),
        };
        inclusive = line_inclusive;
        sqlx::query(
            "INSERT INTO layby_items (company_id, layby_id, line_no, variant_id, product_name, variant_name, sku, barcode, unit_code, unit_name, \
             stock_taken, quantity, unit_price, discount_amount, tax_rate, tax_code, tax_exempt, tax_inclusive, tax_amount, line_subtotal, line_total) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)",
        )
        .bind(company)
        .bind(id)
        .bind(n as i32 + 1)
        .bind(i.variant_id)
        .bind(row.try_get::<String, _>("product_name")?)
        .bind(row.try_get::<String, _>("variant_name")?)
        .bind(row.try_get::<Option<String>, _>("sku")?)
        .bind(row.try_get::<Option<String>, _>("barcode")?)
        .bind(row.try_get::<String, _>("unit_code")?)
        .bind(row.try_get::<String, _>("unit_name")?)
        .bind(track)
        .bind(i.quantity)
        .bind(i.unit_price)
        .bind(discount)
        .bind(rate)
        .bind(code)
        .bind(exempt)
        .bind(line_inclusive)
        .bind(tax)
        .bind(line_subtotal)
        .bind(line_total)
        .execute(&mut *tx)
        .await?;
        if track {
            move_stock(&mut tx, company, user, r.location_id, i.variant_id, -i.quantity, "layby", id, number).await?;
        }
        subtotal += line_subtotal;
        discounts += discount;
        taxes += tax;
        total += line_total;
    }
    if needs_discount && !has_permission(&mut tx, company, user, "sales.discount").await? {
        return Err(ApiError::new(axum::http::StatusCode::FORBIDDEN, "DISCOUNT_PERMISSION_REQUIRED", "A lower price or a discount needs a manager"));
    }
    if total <= Decimal::ZERO {
        return Err(bad("EMPTY_LAYBY", "A lay-by must be worth more than zero"));
    }
    sqlx::query(
        "UPDATE laybys SET subtotal = $3, discount_total = $4, tax_total = $5, total_amount = $6, tax_inclusive = $7 WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .bind(subtotal.round_dp(4))
    .bind(discounts.round_dp(4))
    .bind(taxes.round_dp(4))
    .bind(total.round_dp(4))
    .bind(inclusive)
    .execute(&mut *tx)
    .await?;

    let minimum = (total * min_pct / Decimal::from(100)).round_dp_with_strategy(2, rust_decimal::RoundingStrategy::AwayFromZero);
    if r.deposit.amount < minimum {
        return Err(ApiError::bad_request("DEPOSIT_TOO_SMALL", format!("The deposit must be at least {minimum} ({min_pct}% of {total})")));
    }
    if r.deposit.amount > total {
        return Err(bad("DEPOSIT_TOO_LARGE", "The deposit cannot be more than the lay-by: sell the goods instead"));
    }
    let session = cash_session(&mut tx, company, r.location_id, &r.deposit.payment_method, r.deposit.register_id).await?;
    insert_money(
        &mut tx, company, user, id, "payment", &r.deposit.payment_method, r.deposit.amount, tendered,
        r.deposit.reference.clone(), &currency, session, r.deposit.idempotency_key,
    )
    .await?;
    tx.commit().await?;
    Ok((load(db, company, id).await?, false))
}

/// Locks an open lay-by. Returns (status, location, number, currency, version).
async fn lock(tx: &mut Transaction<'_, Postgres>, company: Uuid, id: i64) -> ApiResult<(String, i64, i64, String, i32)> {
    sqlx::query_as("SELECT status, location_id, layby_number, btrim(currency_code)::text, version FROM laybys WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(company)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(not_found)
}

async fn balance_due(tx: &mut Transaction<'_, Postgres>, company: Uuid, id: i64) -> ApiResult<(Decimal, Decimal)> {
    Ok(sqlx::query_as("SELECT paid_amount, balance_due FROM layby_balances WHERE company_id = $1 AND layby_id = $2")
        .bind(company)
        .bind(id)
        .fetch_one(&mut **tx)
        .await?)
}

/// A payment towards the lay-by (at most what is still owed).
pub async fn pay(db: &PgPool, company: Uuid, user: Uuid, id: i64, r: LaybyPaymentRequest) -> ApiResult<(Layby, bool)> {
    let tendered = validate_payment(&r)?;
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("layby-pay:{company}:{}", r.idempotency_key))
        .execute(&mut *tx)
        .await?;
    let earlier: Option<i64> = sqlx::query_scalar("SELECT layby_id FROM layby_payments WHERE company_id = $1 AND idempotency_key = $2")
        .bind(company)
        .bind(r.idempotency_key)
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(l) = earlier {
        if l != id {
            return Err(ApiError::conflict("IDEMPOTENCY_CONFLICT", "This payment key was used for another lay-by"));
        }
        tx.commit().await?;
        return Ok((load(db, company, id).await?, true));
    }
    let (status, location, _, currency, _) = lock(&mut tx, company, id).await?;
    if status != "open" {
        return Err(ApiError::conflict("LAYBY_CLOSED", "This lay-by is already collected or cancelled"));
    }
    let (_, due) = balance_due(&mut tx, company, id).await?;
    if r.amount > due {
        return Err(ApiError::bad_request("PAYMENT_TOO_LARGE", format!("Only {due} is still owed on this lay-by")));
    }
    let session = cash_session(&mut tx, company, location, &r.payment_method, r.register_id).await?;
    insert_money(&mut tx, company, user, id, "payment", &r.payment_method, r.amount, tendered, r.reference, &currency, session, r.idempotency_key).await?;
    sqlx::query("UPDATE laybys SET version = version + 1, updated_at = NOW() WHERE company_id = $1 AND id = $2")
        .bind(company)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((load(db, company, id).await?, false))
}

/// Fully paid: the customer takes the goods. The lay-by becomes a completed sale (fiscal receipt
/// now), paid by the lay-by's money; no stock moves (it left when the lay-by opened).
pub async fn collect(db: &PgPool, company: Uuid, user: Uuid, id: i64, r: CollectLaybyRequest) -> ApiResult<CollectOutcome> {
    let mut tx = db.begin().await?;
    let (status, location, number, currency, version) = lock(&mut tx, company, id).await?;
    if version != r.expected_version {
        return Err(ApiError::conflict("VERSION_CONFLICT", "Someone else changed this lay-by: open it again"));
    }
    if status != "open" {
        return Err(ApiError::conflict("LAYBY_CLOSED", "This lay-by is already collected or cancelled"));
    }
    let (_, due) = balance_due(&mut tx, company, id).await?;
    if due > Decimal::ZERO {
        return Err(ApiError::conflict("LAYBY_NOT_PAID", format!("{due} is still owed: take the last payment first")));
    }
    let (customer, subtotal, discounts, taxes, total, inclusive): (i64, Decimal, Decimal, Decimal, Decimal, bool) = sqlx::query_as(
        "SELECT customer_id, subtotal, discount_total, tax_total, total_amount, tax_inclusive FROM laybys WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let sale_number: i64 = sqlx::query_scalar(
        "INSERT INTO sale_sequences (company_id, next_number) VALUES ($1, 2) \
         ON CONFLICT (company_id) DO UPDATE SET next_number = sale_sequences.next_number + 1 RETURNING next_number - 1",
    )
    .bind(company)
    .fetch_one(&mut *tx)
    .await?;
    let sale_id: i64 = sqlx::query_scalar(
        "INSERT INTO sales (company_id, location_id, sale_number, status, created_by, notes, customer_id, currency_code, exchange_rate, \
         subtotal, discount_total, tax_total, total_amount, tax_inclusive) \
         VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,1,$8,$9,$10,$11,$12) RETURNING id",
    )
    .bind(company)
    .bind(location)
    .bind(sale_number)
    .bind(user)
    .bind(format!("Lay-by #{number}"))
    .bind(customer)
    .bind(&currency)
    .bind(subtotal)
    .bind(discounts)
    .bind(taxes)
    .bind(total)
    .bind(inclusive)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO sale_items (company_id, sale_id, variant_id, product_name, variant_name, sku, barcode, unit_code, unit_name, quantity, \
         unit_price, discount_amount, tax_rate, tax_amount, line_subtotal, line_total, tax_code, tax_exempt, tax_inclusive) \
         SELECT company_id, $3, variant_id, product_name, variant_name, sku, barcode, unit_code, unit_name, quantity, \
         unit_price, discount_amount, tax_rate, tax_amount, line_subtotal, line_total, tax_code, tax_exempt, tax_inclusive \
         FROM layby_items WHERE company_id = $1 AND layby_id = $2 ORDER BY line_no",
    )
    .bind(company)
    .bind(id)
    .bind(sale_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO sale_payments (company_id, sale_id, payment_method, amount, tendered_amount, change_given, reference, received_by, currency_code) \
         VALUES ($1,$2,'layby',$3,$3,0,$4,$5,$6)",
    )
    .bind(company)
    .bind(sale_id)
    .bind(total)
    .bind(format!("Lay-by #{number}"))
    .bind(user)
    .bind(&currency)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE sales SET status = 'completed', completed_by = $3, completed_at = NOW(), checkout_idempotency_key = $4, \
         updated_at = NOW(), version = version + 1 WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(sale_id)
    .bind(user)
    .bind(Uuid::new_v4())
    .execute(&mut *tx)
    .await?;
    let fiscalised = crate::services::fiscal::issue::for_sale(&mut tx, company, sale_id).await.map_err(|e| match e {
        crate::services::fiscal::FiscalError::Database(e) => ApiError::from(e),
        crate::services::fiscal::FiscalError::Invalid(m) => ApiError::conflict("FISCAL_ERROR", m),
    })?;
    sqlx::query(
        "UPDATE laybys SET status = 'completed', sale_id = $3, completed_at = NOW(), completed_by = $4, version = version + 1, updated_at = NOW() \
         WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .bind(sale_id)
    .bind(user)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if fiscalised.is_some() {
        crate::services::fiscal::wake();
    }
    let layby = load(db, company, id).await?;
    let sale = sales_service::get_sale(db, company, sale_id).await.map_err(|_| ApiError::internal())?;
    Ok(CollectOutcome { layby, sale })
}

/// Cancels: everything paid goes back to the customer (one refund, by the method chosen) and the
/// goods go back on stock.
pub async fn cancel(db: &PgPool, company: Uuid, user: Uuid, id: i64, r: CancelLaybyRequest) -> ApiResult<(Layby, bool)> {
    let reason = r.reason.trim().to_string();
    if reason.is_empty() || reason.chars().count() > 1000 {
        return Err(bad("REASON_REQUIRED", "Say why the lay-by is cancelled"));
    }
    if !METHODS.contains(&r.refund_method.as_str()) {
        return Err(bad("INVALID_PAYMENT_METHOD", "Refund by cash, card, mobile money, bank transfer or other"));
    }
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("layby-cancel:{company}:{}", r.idempotency_key))
        .execute(&mut *tx)
        .await?;
    let (status, location, number, currency, version) = lock(&mut tx, company, id).await?;
    if status == "cancelled" {
        let same: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM layby_payments WHERE company_id = $1 AND layby_id = $2 AND idempotency_key = $3)")
            .bind(company)
            .bind(id)
            .bind(r.idempotency_key)
            .fetch_one(&mut *tx)
            .await?;
        let no_refund: bool = sqlx::query_scalar("SELECT NOT EXISTS (SELECT 1 FROM layby_payments WHERE company_id = $1 AND layby_id = $2 AND kind = 'refund')")
            .bind(company)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if same || no_refund {
            tx.commit().await?;
            return Ok((load(db, company, id).await?, true));
        }
    }
    if version != r.expected_version {
        return Err(ApiError::conflict("VERSION_CONFLICT", "Someone else changed this lay-by: open it again"));
    }
    if status != "open" {
        return Err(ApiError::conflict("LAYBY_CLOSED", "This lay-by is already collected or cancelled"));
    }
    let (paid, _) = balance_due(&mut tx, company, id).await?;
    if paid > Decimal::ZERO {
        let session = cash_session(&mut tx, company, location, &r.refund_method, r.register_id).await?;
        insert_money(&mut tx, company, user, id, "refund", &r.refund_method, paid, paid, r.reference, &currency, session, r.idempotency_key).await?;
    }
    let lines: Vec<(i64, Decimal)> =
        sqlx::query_as("SELECT variant_id, quantity FROM layby_items WHERE company_id = $1 AND layby_id = $2 AND stock_taken ORDER BY variant_id")
            .bind(company)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    for (variant, qty) in lines {
        move_stock(&mut tx, company, user, location, variant, qty, "layby_cancel", id, number).await?;
    }
    sqlx::query(
        "UPDATE laybys SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3, cancel_reason = $4, version = version + 1, updated_at = NOW() \
         WHERE company_id = $1 AND id = $2",
    )
    .bind(company)
    .bind(id)
    .bind(user)
    .bind(reason)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((load(db, company, id).await?, false))
}

pub async fn settings(db: &PgPool, company: Uuid) -> ApiResult<LaybySettings> {
    let (min_deposit_percent, term_days): (Decimal, i32) =
        sqlx::query_as("SELECT layby_min_deposit_percent, layby_term_days FROM companies WHERE id = $1")
            .bind(company)
            .fetch_one(db)
            .await?;
    Ok(LaybySettings { min_deposit_percent, term_days })
}

pub async fn save_settings(db: &PgPool, company: Uuid, s: LaybySettings) -> ApiResult<LaybySettings> {
    if s.min_deposit_percent < Decimal::ZERO || s.min_deposit_percent > Decimal::from(100) || s.min_deposit_percent.scale() > 2 {
        return Err(bad("INVALID_DEPOSIT", "The minimum deposit is a percentage from 0 to 100"));
    }
    if !(0..=3650).contains(&s.term_days) {
        return Err(bad("INVALID_TERM", "The time to pay is 0 (no limit) to 3650 days"));
    }
    sqlx::query("UPDATE companies SET layby_min_deposit_percent = $2, layby_term_days = $3 WHERE id = $1")
        .bind(company)
        .bind(s.min_deposit_percent)
        .bind(s.term_days)
        .execute(db)
        .await?;
    settings(db, company).await
}
