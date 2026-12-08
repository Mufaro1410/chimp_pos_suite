//! Stock transfers between locations: send (stock leaves the source), receive (stock arrives at the
//! destination, shortfalls recorded), or cancel while in transit (stock goes back to the source).
use rust_decimal::Decimal;
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

use crate::{
    errors::api_error::{ApiError, ApiResult},
    models::stock_transfer::*,
};

const MAX_LINES: usize = 500;

fn clean(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn valid_qty(q: Decimal) -> bool {
    q > Decimal::ZERO && q.scale() <= 4 && q < Decimal::from(1_000_000_000)
}

macro_rules! transfer_select {
    () => {
        r#"SELECT t.id, t.transfer_number, t.from_location_id, fl.name from_location_name, t.to_location_id, tl.name to_location_name,
                  t.status, t.notes, su.name sent_by_name, t.sent_at, ru.name received_by_name, t.received_at, t.receive_notes,
                  cu.name cancelled_by_name, t.cancelled_at, t.cancel_reason, t.version,
                  (SELECT COUNT(*) FROM stock_transfer_items i WHERE i.transfer_id = t.id) item_count,
                  (SELECT COALESCE(SUM(i.quantity_sent), 0) FROM stock_transfer_items i WHERE i.transfer_id = t.id) quantity_sent,
                  (SELECT COALESCE(SUM(i.quantity_sent - i.quantity_received), 0) FROM stock_transfer_items i
                    WHERE i.transfer_id = t.id AND i.quantity_received IS NOT NULL) quantity_short
           FROM stock_transfers t
           JOIN inventory_locations fl ON fl.id = t.from_location_id
           JOIN inventory_locations tl ON tl.id = t.to_location_id
           LEFT JOIN users su ON su.id = t.sent_by
           LEFT JOIN users ru ON ru.id = t.received_by
           LEFT JOIN users cu ON cu.id = t.cancelled_by"#
    };
}

pub async fn get(db: &PgPool, company: Uuid, id: i64) -> ApiResult<StockTransfer> {
    let transfer = sqlx::query_as::<_, StockTransferRow>(concat!(transfer_select!(), " WHERE t.company_id = $1 AND t.id = $2"))
        .bind(company).bind(id).fetch_optional(db).await?
        .ok_or_else(|| ApiError::not_found("TRANSFER_NOT_FOUND", "The stock transfer was not found"))?;
    let items = sqlx::query_as::<_, StockTransferItem>(
        r#"SELECT i.id, i.variant_id, p.name product_name, v.name variant_name, v.sku, u.code unit_code, i.quantity_sent, i.quantity_received
           FROM stock_transfer_items i
           JOIN product_variants v ON v.id = i.variant_id
           JOIN products p ON p.id = v.product_id
           JOIN units_of_measure u ON u.id = v.unit_id
           WHERE i.company_id = $1 AND i.transfer_id = $2 ORDER BY p.name, v.name, i.id"#,
    )
    .bind(company).bind(id).fetch_all(db).await?;
    Ok(StockTransfer { transfer, items })
}

pub async fn list(db: &PgPool, company: Uuid, q: TransferQuery) -> ApiResult<Vec<StockTransferRow>> {
    if let Some(s) = q.status.as_deref() {
        if !["in_transit", "received", "cancelled"].contains(&s) {
            return Err(ApiError::bad_request("INVALID_STATUS", "status must be in_transit, received or cancelled"));
        }
    }
    Ok(sqlx::query_as::<_, StockTransferRow>(concat!(
        transfer_select!(),
        " WHERE t.company_id = $1 AND ($2::text IS NULL OR t.status = $2)
          AND ($3::bigint IS NULL OR t.from_location_id = $3 OR t.to_location_id = $3)
          AND ($6::bigint[] IS NULL OR t.from_location_id = ANY($6) OR t.to_location_id = ANY($6))
          ORDER BY t.sent_at DESC, t.id DESC LIMIT $4 OFFSET $5"
    ))
    .bind(company).bind(q.status).bind(q.location_id)
    .bind(q.limit.unwrap_or(50).clamp(1, 200)).bind(q.offset.unwrap_or(0).max(0))
    .bind(q.branches)
    .fetch_all(db).await?)
}

/// Moves stock in or out of one location (locking its balance), with an audit movement.
async fn move_stock(
    tx: &mut Transaction<'_, Postgres>,
    company: Uuid,
    user: Uuid,
    location: i64,
    variant: i64,
    delta: Decimal,
    movement_type: &str,
    transfer_id: i64,
    notes: &str,
) -> ApiResult<()> {
    sqlx::query("INSERT INTO stock_balances (company_id, location_id, variant_id) VALUES ($1,$2,$3) ON CONFLICT (location_id, variant_id) DO NOTHING")
        .bind(company).bind(location).bind(variant).execute(&mut **tx).await?;
    let row = sqlx::query("SELECT quantity_on_hand, reserved_quantity FROM stock_balances WHERE company_id=$1 AND location_id=$2 AND variant_id=$3 FOR UPDATE")
        .bind(company).bind(location).bind(variant).fetch_one(&mut **tx).await?;
    let on_hand: Decimal = row.try_get("quantity_on_hand")?;
    let reserved: Decimal = row.try_get("reserved_quantity")?;
    if on_hand + delta < reserved {
        let name: String = sqlx::query_scalar("SELECT p.name || ' ' || v.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1")
            .bind(variant).fetch_one(&mut **tx).await?;
        return Err(ApiError::conflict(
            "INSUFFICIENT_STOCK",
            format!("Not enough {name} at the source location: {} available, {} to send", (on_hand - reserved).normalize(), (-delta).normalize()),
        ));
    }
    sqlx::query(
        "INSERT INTO stock_movements (company_id, location_id, variant_id, movement_type, quantity_delta, reference_type, reference_id, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,'stock_transfer',$6,$7,$8)",
    )
    .bind(company).bind(location).bind(variant).bind(movement_type).bind(delta).bind(transfer_id.to_string()).bind(notes).bind(user)
    .execute(&mut **tx).await?;
    sqlx::query("UPDATE stock_balances SET quantity_on_hand = quantity_on_hand + $4, updated_at = NOW(), version = version + 1 WHERE company_id=$1 AND location_id=$2 AND variant_id=$3")
        .bind(company).bind(location).bind(variant).bind(delta).execute(&mut **tx).await?;
    Ok(())
}

async fn location_name(tx: &mut Transaction<'_, Postgres>, company: Uuid, id: i64) -> ApiResult<String> {
    sqlx::query_scalar("SELECT name FROM inventory_locations WHERE id=$1 AND company_id=$2 AND is_active")
        .bind(id).bind(company).fetch_optional(&mut **tx).await?
        .ok_or_else(|| ApiError::bad_request("INVALID_LOCATION", "Both locations must exist and be active"))
}

fn fingerprint(r: &CreateTransferRequest) -> String {
    let mut lines: Vec<String> = r.items.iter().map(|i| format!("{}:{}", i.variant_id, i.quantity.normalize())).collect();
    lines.sort();
    format!("{}>{}|{}|{}|{}", r.from_location_id, r.to_location_id, r.receive_now, r.notes.as_deref().unwrap_or("").trim(), lines.join(","))
}

pub async fn create(db: &PgPool, company: Uuid, user: Uuid, r: CreateTransferRequest) -> ApiResult<(StockTransfer, bool)> {
    if r.items.is_empty() || r.items.len() > MAX_LINES {
        return Err(ApiError::bad_request("INVALID_ITEMS", "Add at least one product to transfer"));
    }
    if r.from_location_id == r.to_location_id {
        return Err(ApiError::bad_request("SAME_LOCATION", "Choose two different locations"));
    }
    let mut seen = std::collections::HashSet::new();
    for i in &r.items {
        if !valid_qty(i.quantity) {
            return Err(ApiError::bad_request("INVALID_QUANTITY", "Every quantity must be above zero (at most 4 decimals)"));
        }
        if !seen.insert(i.variant_id) {
            return Err(ApiError::bad_request("DUPLICATE_ITEM", "A product appears twice in the transfer"));
        }
    }
    let fp = fingerprint(&r);
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))").bind(format!("transfer:{company}:{}", r.idempotency_key)).execute(&mut *tx).await?;
    if let Some(row) = sqlx::query("SELECT id, request_fingerprint FROM stock_transfers WHERE company_id=$1 AND idempotency_key=$2")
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
    let from = location_name(&mut tx, company, r.from_location_id).await?;
    let to = location_name(&mut tx, company, r.to_location_id).await?;
    for i in &r.items {
        let row = sqlx::query(
            r#"SELECT u.allows_decimal FROM product_variants v JOIN products p ON p.id = v.product_id JOIN units_of_measure u ON u.id = v.unit_id
               WHERE v.id=$1 AND v.company_id=$2 AND v.is_active AND p.is_active AND p.track_inventory"#,
        )
        .bind(i.variant_id).bind(company).fetch_optional(&mut *tx).await?
        .ok_or_else(|| ApiError::bad_request("INVALID_VARIANT", "Only active products whose stock is tracked can be transferred"))?;
        let allows_decimal: bool = row.try_get("allows_decimal")?;
        if !allows_decimal && i.quantity.fract() != Decimal::ZERO {
            return Err(ApiError::bad_request("DECIMAL_QUANTITY_NOT_ALLOWED", "One of the products is moved in whole units only"));
        }
    }
    let number: i64 = sqlx::query_scalar(
        "INSERT INTO stock_transfer_sequences (company_id, next_number) VALUES ($1, 2)
         ON CONFLICT (company_id) DO UPDATE SET next_number = stock_transfer_sequences.next_number + 1 RETURNING next_number - 1",
    )
    .bind(company).fetch_one(&mut *tx).await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO stock_transfers (company_id, transfer_number, from_location_id, to_location_id, notes, idempotency_key, request_fingerprint, sent_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    )
    .bind(company).bind(number).bind(r.from_location_id).bind(r.to_location_id).bind(clean(r.notes.clone()))
    .bind(r.idempotency_key).bind(&fp).bind(user)
    .fetch_one(&mut *tx).await?;
    // a fixed order (by product) so two transfers can never lock balances in opposite orders
    let mut items: Vec<&TransferItemRequest> = r.items.iter().collect();
    items.sort_by_key(|i| i.variant_id);
    let out_note = format!("Transfer #{number} to {to}");
    for i in &items {
        sqlx::query("INSERT INTO stock_transfer_items (company_id, transfer_id, variant_id, quantity_sent) VALUES ($1,$2,$3,$4)")
            .bind(company).bind(id).bind(i.variant_id).bind(i.quantity).execute(&mut *tx).await?;
        move_stock(&mut tx, company, user, r.from_location_id, i.variant_id, -i.quantity, "transfer_out", id, &out_note).await?;
    }
    if r.receive_now {
        let in_note = format!("Transfer #{number} from {from}");
        for i in &items {
            move_stock(&mut tx, company, user, r.to_location_id, i.variant_id, i.quantity, "transfer_in", id, &in_note).await?;
        }
        sqlx::query("UPDATE stock_transfer_items SET quantity_received = quantity_sent WHERE transfer_id=$1 AND company_id=$2")
            .bind(id).bind(company).execute(&mut *tx).await?;
        sqlx::query("UPDATE stock_transfers SET status='received', received_by=$3, received_at=NOW(), updated_at=NOW(), version=version+1 WHERE id=$1 AND company_id=$2")
            .bind(id).bind(company).bind(user).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok((get(db, company, id).await?, false))
}

/// Locks an in-transit transfer at the expected version.
async fn lock_in_transit(tx: &mut Transaction<'_, Postgres>, company: Uuid, id: i64, expected_version: i32) -> ApiResult<(i64, i64, i64)> {
    let row = sqlx::query("SELECT status, version, transfer_number, from_location_id, to_location_id FROM stock_transfers WHERE id=$1 AND company_id=$2 FOR UPDATE")
        .bind(id).bind(company).fetch_optional(&mut **tx).await?
        .ok_or_else(|| ApiError::not_found("TRANSFER_NOT_FOUND", "The stock transfer was not found"))?;
    let status: String = row.try_get("status")?;
    if status != "in_transit" {
        return Err(ApiError::conflict("TRANSFER_NOT_IN_TRANSIT", format!("This transfer has already been {status}")));
    }
    if row.try_get::<i32, _>("version")? != expected_version {
        return Err(ApiError::conflict("VERSION_CONFLICT", "The transfer was changed by someone else; reload it"));
    }
    Ok((row.try_get("transfer_number")?, row.try_get("from_location_id")?, row.try_get("to_location_id")?))
}

pub async fn receive(db: &PgPool, company: Uuid, user: Uuid, id: i64, r: ReceiveTransferRequest) -> ApiResult<StockTransfer> {
    let mut tx = db.begin().await?;
    let (number, from, to) = lock_in_transit(&mut tx, company, id, r.expected_version).await?;
    let lines = sqlx::query("SELECT id, variant_id, quantity_sent FROM stock_transfer_items WHERE transfer_id=$1 AND company_id=$2 ORDER BY variant_id")
        .bind(id).bind(company).fetch_all(&mut *tx).await?;
    for g in &r.items {
        if !lines.iter().any(|l| l.get::<i64, _>("id") == g.item_id) {
            return Err(ApiError::bad_request("INVALID_ITEMS", "A received line is not part of this transfer"));
        }
    }
    let from_name = location_name(&mut tx, company, from).await.unwrap_or_default();
    location_name(&mut tx, company, to).await?;
    let note = format!("Transfer #{number} from {from_name}");
    for l in &lines {
        let item_id: i64 = l.try_get("id")?;
        let variant: i64 = l.try_get("variant_id")?;
        let sent: Decimal = l.try_get("quantity_sent")?;
        let got = r.items.iter().find(|g| g.item_id == item_id).map(|g| g.quantity_received).unwrap_or(sent);
        if got < Decimal::ZERO || got > sent || got.scale() > 4 {
            return Err(ApiError::bad_request("INVALID_QUANTITY", "A received quantity must be between zero and what was sent"));
        }
        if got > Decimal::ZERO {
            move_stock(&mut tx, company, user, to, variant, got, "transfer_in", id, &note).await?;
        }
        sqlx::query("UPDATE stock_transfer_items SET quantity_received=$3 WHERE id=$1 AND company_id=$2")
            .bind(item_id).bind(company).bind(got).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE stock_transfers SET status='received', received_by=$3, received_at=NOW(), receive_notes=$4, updated_at=NOW(), version=version+1 WHERE id=$1 AND company_id=$2")
        .bind(id).bind(company).bind(user).bind(clean(r.notes)).execute(&mut *tx).await?;
    tx.commit().await?;
    get(db, company, id).await
}

pub async fn cancel(db: &PgPool, company: Uuid, user: Uuid, id: i64, r: CancelTransferRequest) -> ApiResult<StockTransfer> {
    let reason = clean(Some(r.reason)).ok_or_else(|| ApiError::bad_request("REASON_REQUIRED", "Give a reason for cancelling"))?;
    let mut tx = db.begin().await?;
    let (number, from, _) = lock_in_transit(&mut tx, company, id, r.expected_version).await?;
    let lines = sqlx::query("SELECT variant_id, quantity_sent FROM stock_transfer_items WHERE transfer_id=$1 AND company_id=$2 ORDER BY variant_id")
        .bind(id).bind(company).fetch_all(&mut *tx).await?;
    let note = format!("Transfer #{number} cancelled: stock back");
    for l in &lines {
        move_stock(&mut tx, company, user, from, l.try_get("variant_id")?, l.try_get("quantity_sent")?, "transfer_in", id, &note).await?;
    }
    sqlx::query("UPDATE stock_transfers SET status='cancelled', cancelled_by=$3, cancelled_at=NOW(), cancel_reason=$4, updated_at=NOW(), version=version+1 WHERE id=$1 AND company_id=$2")
        .bind(id).bind(company).bind(user).bind(reason).execute(&mut *tx).await?;
    tx.commit().await?;
    get(db, company, id).await
}
