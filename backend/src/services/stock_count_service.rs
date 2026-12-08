//! Stock counts (stock takes): post what was counted, adjusting stock by counted − system quantity.
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::stock_count::*,
};

const MAX_LINES: usize = 2000;

fn clean(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn valid_qty(q: Decimal) -> bool {
    q >= Decimal::ZERO && q.scale() <= 4 && q < Decimal::from(1_000_000_000)
}

macro_rules! count_select {
    () => {
        r#"SELECT c.id, c.count_number, c.location_id, l.name location_name, c.notes, u.name counted_by_name, c.posted_at,
                  (SELECT COUNT(*) FROM stock_count_items i WHERE i.count_id = c.id) item_count,
                  (SELECT COUNT(*) FROM stock_count_items i WHERE i.count_id = c.id AND i.variance <> 0) items_with_variance,
                  (SELECT COALESCE(SUM(i.variance), 0) FROM stock_count_items i WHERE i.count_id = c.id) net_variance,
                  (SELECT COALESCE(SUM(ROUND(i.variance * COALESCE(i.unit_cost, 0), 2)), 0) FROM stock_count_items i WHERE i.count_id = c.id) variance_value
           FROM stock_counts c
           JOIN inventory_locations l ON l.id = c.location_id
           LEFT JOIN users u ON u.id = c.counted_by"#
    };
}

pub async fn get(db: &PgPool, company: Uuid, id: i64) -> ApiResult<StockCount> {
    let count = sqlx::query_as::<_, StockCountRow>(concat!(count_select!(), " WHERE c.company_id = $1 AND c.id = $2"))
        .bind(company).bind(id).fetch_optional(db).await?
        .ok_or_else(|| ApiError::not_found("COUNT_NOT_FOUND", "The stock count was not found"))?;
    let items = sqlx::query_as::<_, StockCountItem>(
        r#"SELECT i.id, i.variant_id, p.name product_name, v.name variant_name, v.sku, u.code unit_code,
                  i.counted_quantity, i.system_quantity, i.variance, i.quantity_after, i.unit_cost, i.counted_at
           FROM stock_count_items i
           JOIN product_variants v ON v.id = i.variant_id
           JOIN products p ON p.id = v.product_id
           JOIN units_of_measure u ON u.id = v.unit_id
           WHERE i.company_id = $1 AND i.count_id = $2
           ORDER BY (i.variance = 0), p.name, v.name, i.id"#,
    )
    .bind(company).bind(id).fetch_all(db).await?;
    Ok(StockCount { count, items })
}

pub async fn list(db: &PgPool, company: Uuid, q: CountQuery) -> ApiResult<Vec<StockCountRow>> {
    Ok(sqlx::query_as::<_, StockCountRow>(concat!(
        count_select!(),
        " WHERE c.company_id = $1 AND ($2::bigint IS NULL OR c.location_id = $2)
          AND ($5::bigint[] IS NULL OR c.location_id = ANY($5))
          ORDER BY c.posted_at DESC, c.id DESC LIMIT $3 OFFSET $4"
    ))
    .bind(company).bind(q.location_id)
    .bind(q.limit.unwrap_or(50).clamp(1, 200)).bind(q.offset.unwrap_or(0).max(0))
    .bind(q.branches)
    .fetch_all(db).await?)
}

fn fingerprint(r: &PostCountRequest) -> String {
    let mut lines: Vec<String> = r
        .items
        .iter()
        .map(|i| format!("{}:{}:{}", i.variant_id, i.counted_quantity.normalize(), i.system_quantity.map(|q| q.normalize().to_string()).unwrap_or_default()))
        .collect();
    lines.sort();
    format!("{}|{}|{}", r.location_id, r.notes.as_deref().unwrap_or("").trim(), lines.join(","))
}

/// Posts a count. Returns the count and whether this was a replay of an earlier request.
pub async fn post(db: &PgPool, company: Uuid, user: Uuid, r: PostCountRequest) -> ApiResult<(StockCount, bool)> {
    if r.items.is_empty() || r.items.len() > MAX_LINES {
        return Err(ApiError::bad_request("INVALID_ITEMS", "Count at least one product"));
    }
    let mut seen = std::collections::HashSet::new();
    for i in &r.items {
        if !valid_qty(i.counted_quantity) || i.system_quantity.is_some_and(|q| !valid_qty(q)) {
            return Err(ApiError::bad_request("INVALID_QUANTITY", "Counted quantities must be zero or more (at most 4 decimals)"));
        }
        if !seen.insert(i.variant_id) {
            return Err(ApiError::bad_request("DUPLICATE_ITEM", "A product appears twice in the count"));
        }
    }
    let fp = fingerprint(&r);
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))").bind(format!("count:{company}:{}", r.idempotency_key)).execute(&mut *tx).await?;
    if let Some(row) = sqlx::query("SELECT id, request_fingerprint FROM stock_counts WHERE company_id=$1 AND idempotency_key=$2")
        .bind(company).bind(r.idempotency_key).fetch_optional(&mut *tx).await?
    {
        let stored: String = row.try_get("request_fingerprint")?;
        if stored != fp {
            return Err(ApiError::conflict("IDEMPOTENCY_CONFLICT", "This idempotency key was already used with different details"));
        }
        let id: i64 = row.try_get("id")?;
        tx.commit().await?;
        return Ok((get(db, company, id).await?, true));
    }
    let location: String = sqlx::query_scalar("SELECT name FROM inventory_locations WHERE id=$1 AND company_id=$2 AND is_active")
        .bind(r.location_id).bind(company).fetch_optional(&mut *tx).await?
        .ok_or_else(|| ApiError::bad_request("INVALID_LOCATION", "The location must exist and be active"))?;
    let number: i64 = sqlx::query_scalar(
        "INSERT INTO stock_count_sequences (company_id, next_number) VALUES ($1, 2)
         ON CONFLICT (company_id) DO UPDATE SET next_number = stock_count_sequences.next_number + 1 RETURNING next_number - 1",
    )
    .bind(company).fetch_one(&mut *tx).await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO stock_counts (company_id, count_number, location_id, notes, idempotency_key, request_fingerprint, counted_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    )
    .bind(company).bind(number).bind(r.location_id).bind(clean(r.notes.clone())).bind(r.idempotency_key).bind(&fp).bind(user)
    .fetch_one(&mut *tx).await?;
    let note = format!("Stock count #{number} at {location}");

    // a fixed order (by product) so a count and a transfer can never lock balances in opposite orders
    let mut items: Vec<&CountItemRequest> = r.items.iter().collect();
    items.sort_by_key(|i| i.variant_id);
    for i in items {
        let v = sqlx::query(
            r#"SELECT u.allows_decimal, v.cost_price FROM product_variants v JOIN products p ON p.id = v.product_id JOIN units_of_measure u ON u.id = v.unit_id
               WHERE v.id=$1 AND v.company_id=$2 AND v.is_active AND p.is_active AND p.track_inventory"#,
        )
        .bind(i.variant_id).bind(company).fetch_optional(&mut *tx).await?
        .ok_or_else(|| ApiError::bad_request("INVALID_VARIANT", "Only active products whose stock is tracked can be counted"))?;
        let allows_decimal: bool = v.try_get("allows_decimal")?;
        let unit_cost: Option<Decimal> = v.try_get("cost_price")?;
        if !allows_decimal && (i.counted_quantity.fract() != Decimal::ZERO) {
            return Err(ApiError::bad_request("DECIMAL_QUANTITY_NOT_ALLOWED", "One of the products is counted in whole units only"));
        }
        sqlx::query("INSERT INTO stock_balances (company_id, location_id, variant_id) VALUES ($1,$2,$3) ON CONFLICT (location_id, variant_id) DO NOTHING")
            .bind(company).bind(r.location_id).bind(i.variant_id).execute(&mut *tx).await?;
        let b = sqlx::query("SELECT quantity_on_hand, reserved_quantity FROM stock_balances WHERE company_id=$1 AND location_id=$2 AND variant_id=$3 FOR UPDATE")
            .bind(company).bind(r.location_id).bind(i.variant_id).fetch_one(&mut *tx).await?;
        let on_hand: Decimal = b.try_get("quantity_on_hand")?;
        let reserved: Decimal = b.try_get("reserved_quantity")?;
        let system = i.system_quantity.unwrap_or(on_hand);
        // Apply the variance to today's stock. It can only go below what is reserved if more was sold
        // after counting than was on the shelf, which a recount should look at: stop at the reserved
        // quantity; `quantity_after` shows what was kept.
        let after = (on_hand + (i.counted_quantity - system)).max(reserved).max(Decimal::ZERO);
        let delta = after - on_hand;
        if delta != Decimal::ZERO {
            sqlx::query(
                "INSERT INTO stock_movements (company_id, location_id, variant_id, movement_type, quantity_delta, reference_type, reference_id, notes, created_by)
                 VALUES ($1,$2,$3,'count_adjustment',$4,'stock_count',$5,$6,$7)",
            )
            .bind(company).bind(r.location_id).bind(i.variant_id).bind(delta).bind(id.to_string()).bind(&note).bind(user)
            .execute(&mut *tx).await?;
            sqlx::query("UPDATE stock_balances SET quantity_on_hand = $4, updated_at = NOW(), version = version + 1 WHERE company_id=$1 AND location_id=$2 AND variant_id=$3")
                .bind(company).bind(r.location_id).bind(i.variant_id).bind(after).execute(&mut *tx).await?;
        }
        sqlx::query(
            "INSERT INTO stock_count_items (company_id, count_id, variant_id, counted_quantity, system_quantity, quantity_after, unit_cost, counted_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(company).bind(id).bind(i.variant_id).bind(i.counted_quantity).bind(system).bind(after).bind(unit_cost).bind(i.counted_at)
        .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok((get(db, company, id).await?, false))
}
