//! Background delivery to the FDMS: opens fiscal days, submits pending receipts in order, and
//! sends fiscal day closes (Z reports). Safe to run on several servers: one device at a time.
use std::{collections::BTreeMap, sync::OnceLock, time::Duration};

use rust_decimal::Decimal;
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use tokio::sync::Notify;

use super::{DEVICE_COLUMNS, Device, FiscalError, dec, signing, transport::{FdmsError, Op, Transport}};

fn notifier() -> &'static Notify {
    static N: OnceLock<Notify> = OnceLock::new();
    N.get_or_init(Notify::new)
}

/// Ask the worker to deliver now (after a sale, return, void or day close).
pub fn wake() {
    notifier().notify_one();
}

pub fn spawn(db: PgPool) {
    tokio::spawn(async move {
        loop {
            if let Err(e) = run_once(&db).await {
                tracing::warn!("fiscal delivery: {e}");
            }
            tokio::select! {
                _ = notifier().notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(15)) => {}
            }
        }
    });
}

pub async fn run_once(db: &PgPool) -> Result<(), FiscalError> {
    // Days due to close by themselves: open, at a branch with automatic closing on, and past that
    // branch's close time (shop time) on the day they opened, or the next day's if they opened after it.
    sqlx::query(
        "UPDATE fiscal_days d SET status='closing', closed_automatically=TRUE, close_error=NULL \
         FROM fiscal_devices dev, inventory_locations l, companies c \
         WHERE dev.id=d.device_pk AND dev.status='active' AND l.id=dev.location_id AND l.company_id=dev.company_id \
           AND c.id=d.company_id AND d.status='open' AND l.fiscal_auto_close \
           AND now() >= timezone(c.timezone, d.opened_local::date + l.fiscal_close_time \
                 + CASE WHEN d.opened_local::time >= l.fiscal_close_time THEN interval '1 day' ELSE interval '0' END)",
    )
    .execute(db)
    .await?;
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT d.id FROM fiscal_devices d WHERE d.status='active' OR EXISTS \
         (SELECT 1 FROM fiscal_receipts r WHERE r.device_pk=d.id AND r.status='pending')",
    )
    .fetch_all(db)
    .await?;
    for id in ids {
        process_device(db, id).await?;
    }
    Ok(())
}

/// Delivers everything outstanding for one device; returns once done or when the FDMS is unreachable.
pub async fn process_device(db: &PgPool, device_pk: i64) -> Result<(), FiscalError> {
    let mut conn = db.acquire().await?;
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended('fiscal-device:' || $1::text, 0))")
        .bind(device_pk)
        .fetch_one(&mut *conn)
        .await?;
    if !locked {
        return Ok(());
    }
    let result = deliver(db, device_pk).await;
    let _ = sqlx::query("SELECT pg_advisory_unlock(hashtextextended('fiscal-device:' || $1::text, 0))")
        .bind(device_pk)
        .execute(&mut *conn)
        .await;
    result
}

async fn note_error(db: &PgPool, device_pk: i64, e: Option<String>) -> Result<(), FiscalError> {
    sqlx::query("UPDATE fiscal_devices SET last_error=$1 WHERE id=$2").bind(e).bind(device_pk).execute(db).await?;
    Ok(())
}

async fn deliver(db: &PgPool, device_pk: i64) -> Result<(), FiscalError> {
    let sql = format!("SELECT {DEVICE_COLUMNS} FROM fiscal_devices WHERE id=$1");
    let dev = sqlx::query_as::<_, Device>(sqlx::AssertSqlSafe(sql)).bind(device_pk).fetch_one(db).await?;
    let transport = Transport::for_device(db, &dev)?;
    let device_id = i64::from(dev.device_id);

    // 1. Days opened locally that the FDMS has not heard about yet.
    let days = sqlx::query("SELECT id, fiscal_day_no, opened_local FROM fiscal_days WHERE device_pk=$1 AND NOT open_reported ORDER BY fiscal_day_no")
        .bind(device_pk)
        .fetch_all(db)
        .await?;
    for d in days {
        let body = json!({ "fiscalDayNo": d.get::<i32, _>("fiscal_day_no"), "fiscalDayOpened": signing::receipt_date(d.get("opened_local")) });
        match transport.call(device_id, Op::OpenDay, Some(body)).await {
            Ok(_) => {
                sqlx::query("UPDATE fiscal_days SET open_reported=TRUE WHERE id=$1").bind(d.get::<i64, _>("id")).execute(db).await?;
            }
            Err(e) => return note_error(db, device_pk, Some(format!("Opening fiscal day: {e}"))).await,
        }
    }

    // 2. Receipts, strictly in global-number order.
    let pending = sqlx::query("SELECT id, payload FROM fiscal_receipts WHERE device_pk=$1 AND status='pending' ORDER BY receipt_global_no")
        .bind(device_pk)
        .fetch_all(db)
        .await?;
    for r in pending {
        let id: i64 = r.get("id");
        let payload: Value = r.get("payload");
        match transport.call(device_id, Op::SubmitReceipt, Some(json!({ "receipt": payload }))).await {
            Ok(resp) => {
                sqlx::query(
                    "UPDATE fiscal_receipts SET status='submitted', fdms_receipt_id=$1, server_date=$2, server_signature=$3, \
                     validation_errors=$4, attempts=attempts+1, submitted_at=NOW(), error_message=NULL WHERE id=$5",
                )
                .bind(resp["receiptID"].as_i64())
                .bind(resp["serverDate"].as_str().and_then(|s| chrono::NaiveDateTime::parse_from_str(&s[..19.min(s.len())], "%Y-%m-%dT%H:%M:%S").ok()))
                .bind(resp.get("receiptServerSignature"))
                .bind(resp.get("validationErrors").filter(|v| v.as_array().is_some_and(|a| !a.is_empty())))
                .bind(id)
                .execute(db)
                .await?;
            }
            Err(FdmsError::Refused { code, message }) => {
                sqlx::query("UPDATE fiscal_receipts SET status='rejected', error_message=$1, attempts=attempts+1 WHERE id=$2")
                    .bind(format!("{code}: {message}"))
                    .bind(id)
                    .execute(db)
                    .await?;
            }
            Err(e) => {
                sqlx::query("UPDATE fiscal_receipts SET attempts=attempts+1, error_message=$1 WHERE id=$2").bind(e.to_string()).bind(id).execute(db).await?;
                return note_error(db, device_pk, Some(e.to_string())).await;
            }
        }
    }

    // 3. Day closes requested by a manager, once every receipt of the day has been delivered.
    let closing = sqlx::query(
        "SELECT d.id, d.fiscal_day_no, d.opened_local, d.receipt_counter FROM fiscal_days d WHERE d.device_pk=$1 AND d.status='closing' \
         AND d.open_reported AND NOT EXISTS (SELECT 1 FROM fiscal_receipts r WHERE r.fiscal_day_id=d.id AND r.status='pending')",
    )
    .bind(device_pk)
    .fetch_all(db)
    .await?;
    for d in closing {
        let day_id: i64 = d.get("id");
        let day_no: i32 = d.get("fiscal_day_no");
        let counters = day_counters(db, day_id).await?;
        let opened: chrono::NaiveDateTime = d.get("opened_local");
        let string = signing::day_string(device_id, i64::from(day_no), opened.date(), &counters);
        let hash = signing::sha256_b64(&string);
        let key = signing::DeviceKey::from_pem(&dev.private_key_pem).map_err(FiscalError::Invalid)?;
        let signature = key.sign(&string);
        let body = json!({
            "fiscalDayNo": day_no,
            "fiscalDayCounters": counters,
            "fiscalDayDeviceSignature": { "hash": hash, "signature": signature },
            "receiptCounter": d.get::<i32, _>("receipt_counter"),
        });
        let sent = transport.call(device_id, Op::CloseDay, Some(body)).await;
        let outcome = match sent {
            Ok(_) => match transport.call(device_id, Op::GetStatus, None).await {
                Ok(st) if st["fiscalDayStatus"] == "FiscalDayClosed" && st["lastFiscalDayNo"].as_i64() == Some(i64::from(day_no)) => Ok(()),
                Ok(st) if st["fiscalDayStatus"] == "FiscalDayCloseInitiated" => {
                    // ZIMRA closes asynchronously: check again on the next run.
                    sqlx::query("UPDATE fiscal_days SET counters=$1, close_hash=$2, close_signature=$3 WHERE id=$4")
                        .bind(serde_json::to_value(&counters).unwrap_or_default())
                        .bind(&hash)
                        .bind(&signature)
                        .bind(day_id)
                        .execute(db)
                        .await?;
                    continue;
                }
                Ok(st) => Err(format!(
                    "{}",
                    st["fiscalDayClosingErrorCode"].as_str().map(|c| format!("Close failed ({c})")).unwrap_or_else(|| format!("Close not confirmed: {st}"))
                )),
                Err(e) => Err(e.to_string()),
            },
            Err(FdmsError::Unreachable(m)) => return note_error(db, device_pk, Some(format!("Closing fiscal day: {m}"))).await,
            Err(e) => Err(e.to_string()),
        };
        match outcome {
            Ok(()) => {
                sqlx::query("UPDATE fiscal_days SET status='closed', closed_at=NOW(), counters=$1, close_hash=$2, close_signature=$3, close_error=NULL WHERE id=$4")
                    .bind(serde_json::to_value(&counters).unwrap_or_default())
                    .bind(&hash)
                    .bind(&signature)
                    .bind(day_id)
                    .execute(db)
                    .await?;
            }
            Err(msg) => {
                sqlx::query("UPDATE fiscal_days SET status='close_failed', close_error=$1, counters=$2 WHERE id=$3")
                    .bind(&msg)
                    .bind(serde_json::to_value(&counters).unwrap_or_default())
                    .bind(day_id)
                    .execute(db)
                    .await?;
            }
        }
    }
    note_error(db, device_pk, None).await
}

/// Fiscal day counters (spec 13.3) from the day's delivered receipts.
pub async fn day_counters(db: &PgPool, day_id: i64) -> Result<Vec<signing::Counter>, FiscalError> {
    let rows = sqlx::query("SELECT receipt_type, btrim(currency)::text AS currency, payload FROM fiscal_receipts WHERE fiscal_day_id=$1 AND status <> 'rejected' ORDER BY receipt_counter")
        .bind(day_id)
        .fetch_all(db)
        .await?;
    Ok(counters_from(rows.iter().map(|r| (r.get::<String, _>("receipt_type"), r.get::<String, _>("currency"), r.get::<Value, _>("payload")))))
}

pub fn counters_from(receipts: impl Iterator<Item = (String, String, Value)>) -> Vec<signing::Counter> {
    // key: (type, currency, taxID or money type) -> (percent, value)
    let mut by: BTreeMap<(String, String, Option<i64>, Option<String>), (Option<Decimal>, Decimal)> = BTreeMap::new();
    for (kind, currency, payload) in receipts {
        let (sale, tax) = match kind.as_str() {
            "CREDITNOTE" => ("CreditNoteByTax", "CreditNoteTaxByTax"),
            "DEBITNOTE" => ("DebitNoteByTax", "DebitNoteTaxByTax"),
            _ => ("SaleByTax", "SaleTaxByTax"),
        };
        for t in payload["receiptTaxes"].as_array().into_iter().flatten() {
            let id = t["taxID"].as_i64();
            let pct = t.get("taxPercent").map(dec).map(|p| p.round_dp(2));
            let e = by.entry((sale.into(), currency.clone(), id, None)).or_insert((pct, Decimal::ZERO));
            e.1 += dec(&t["salesAmountWithTax"]);
            if pct.is_some() {
                let e = by.entry((tax.into(), currency.clone(), id, None)).or_insert((pct, Decimal::ZERO));
                e.1 += dec(&t["taxAmount"]);
            }
        }
        for p in payload["receiptPayments"].as_array().into_iter().flatten() {
            let m = p["moneyTypeCode"].as_str().unwrap_or("Other").to_string();
            let e = by.entry(("BalanceByMoneyType".into(), currency.clone(), None, Some(m))).or_insert((None, Decimal::ZERO));
            e.1 += dec(&p["paymentAmount"]);
        }
    }
    by.into_iter()
        .filter(|(_, (_, v))| !v.is_zero())
        .map(|((kind, currency, tax_id, money), (pct, value))| signing::Counter {
            kind,
            currency,
            tax_id,
            tax_percent: pct,
            money_type: money,
            value: value.round_dp(2),
        })
        .collect()
}
