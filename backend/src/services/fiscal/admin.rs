//! Setup and day-to-day management of fiscalisation (Fiscalisation page in the apps).
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::{
    DEVICE_COLUMNS, Device, FiscalError, dec, signing,
    transport::{self, FdmsError, Op, Transport},
    worker,
};
use crate::services::fdms_sim;

async fn active(db: &PgPool, company: Uuid) -> Result<Option<Device>, FiscalError> {
    let sql = format!("SELECT {DEVICE_COLUMNS} FROM fiscal_devices WHERE company_id=$1 AND status='active'");
    Ok(sqlx::query_as::<_, Device>(sqlx::AssertSqlSafe(sql)).bind(company).fetch_optional(db).await?)
}

async fn require_vat_identity(db: &PgPool, company: Uuid) -> Result<(String, Option<String>), FiscalError> {
    let r = sqlx::query("SELECT vat_registered, tin, name, address FROM companies WHERE id=$1").bind(company).fetch_one(db).await?;
    if !r.get::<bool, _>("vat_registered") || r.get::<Option<String>, _>("tin").is_none() {
        return Err(FiscalError::Invalid(
            "Turn on VAT registration and enter the shop's TIN and VAT number (Settings → VAT) before setting up fiscalisation.".into(),
        ));
    }
    Ok((r.get("name"), r.get("address")))
}

pub async fn status(db: &PgPool, company: Uuid) -> Result<Value, FiscalError> {
    let Some(dev) = active(db, company).await? else {
        return Ok(json!({ "enabled": false }));
    };
    let day = sqlx::query(
        "SELECT id, fiscal_day_no, status, opened_at, opened_local, receipt_counter, close_error FROM fiscal_days \
         WHERE device_pk=$1 ORDER BY fiscal_day_no DESC LIMIT 1",
    )
    .bind(dev.id)
    .fetch_optional(db)
    .await?;
    let counts = sqlx::query("SELECT status, COUNT(*) AS n FROM fiscal_receipts WHERE device_pk=$1 GROUP BY status")
        .bind(dev.id)
        .fetch_all(db)
        .await?;
    let count = |s: &str| counts.iter().find(|r| r.get::<String, _>("status") == s).map(|r| r.get::<i64, _>("n")).unwrap_or(0);
    let day_json = day.map(|d| {
        let opened: chrono::DateTime<chrono::Utc> = d.get("opened_at");
        json!({
            "id": d.get::<i64, _>("id"),
            "fiscal_day_no": d.get::<i32, _>("fiscal_day_no"),
            "status": d.get::<String, _>("status"),
            "opened_at": opened,
            "receipt_count": d.get::<i32, _>("receipt_counter"),
            "hours_open": (chrono::Utc::now() - opened).num_minutes() as f64 / 60.0,
            "close_error": d.get::<Option<String>, _>("close_error"),
        })
    });
    Ok(json!({
        "enabled": true,
        "simulation": dev.mode == "simulation",
        "mode": dev.mode,
        "device_id": dev.device_id,
        "serial_no": dev.serial_no,
        "taxpayer_name": dev.taxpayer_name,
        "taxpayer_tin": dev.taxpayer_tin,
        "vat_number": dev.vat_number,
        "branch_name": dev.branch_name,
        "qr_url": dev.qr_url,
        "applicable_taxes": dev.applicable_taxes,
        "receipt_global_no": dev.receipt_global_no,
        "current_day": day_json,
        "pending_receipts": count("pending"),
        "rejected_receipts": count("rejected"),
        "submitted_receipts": count("submitted"),
        "last_error": dev.last_error,
    }))
}

async fn insert_device(db: &PgPool, company: Uuid, mode: &str, device_id: i64, serial: &str, model: (&str, &str), key_pem: &str, cert: Option<&str>, api: &str, cfg: &Value) -> Result<(), FiscalError> {
    let addr = &cfg["deviceBranchAddress"];
    let address = ["houseNo", "street", "city", "province"].iter().filter_map(|k| addr[*k].as_str()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    sqlx::query(
        "INSERT INTO fiscal_devices (company_id, mode, device_id, serial_no, model_name, model_version, private_key_pem, certificate_pem, api_url, qr_url, \
           taxpayer_name, taxpayer_tin, vat_number, branch_name, branch_address, applicable_taxes) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
    )
    .bind(company)
    .bind(mode)
    .bind(device_id as i32)
    .bind(serial)
    .bind(model.0)
    .bind(model.1)
    .bind(key_pem)
    .bind(cert)
    .bind(api)
    .bind(cfg["qrUrl"].as_str().unwrap_or_default())
    .bind(cfg["taxPayerName"].as_str())
    .bind(cfg["taxPayerTIN"].as_str())
    .bind(cfg["vatNumber"].as_str())
    .bind(cfg["deviceBranchName"].as_str())
    .bind(if address.is_empty() { None } else { Some(address) })
    .bind(&cfg["applicableTaxes"])
    .execute(db)
    .await
    .map_err(|e| match &e {
        sqlx::Error::Database(d) if d.code().as_deref() == Some("23505") => FiscalError::Invalid("This shop already has an active fiscal device. Retire it first.".into()),
        _ => FiscalError::Database(e),
    })?;
    Ok(())
}

/// Starts fiscalising with ChimpPOS's FDMS simulator (training/demonstration; not ZIMRA).
pub async fn setup_simulation(db: &PgPool, company: Uuid) -> Result<Value, FiscalError> {
    if active(db, company).await?.is_some() {
        return Err(FiscalError::Invalid("This shop already has an active fiscal device. Retire it first.".into()));
    }
    let (name, address) = require_vat_identity(db, company).await?;
    let key = signing::DeviceKey::generate();
    let serial = format!("SIM{}", &Uuid::new_v4().simple().to_string()[..9].to_uppercase());
    let device_id = fdms_sim::register(db, company, &serial, &key.public_pem(), &name, address.as_deref())
        .await
        .map_err(|e| FiscalError::Invalid(e.message))?;
    let cfg = fdms_sim::dispatch(db, device_id, "GetConfig", None).await.map_err(|e| FiscalError::Invalid(e.message))?;
    insert_device(db, company, "simulation", device_id, &serial, ("ChimpPOS", env!("CARGO_PKG_VERSION")), &key.to_pem(), None, "simulator", &cfg).await?;
    status(db, company).await
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ZimraRegistration {
    /// "test" (fdmsapitest.zimra.co.zw) or "production".
    pub environment: String,
    pub device_id: i64,
    pub serial_no: String,
    pub activation_key: String,
    pub model_name: Option<String>,
    pub model_version: Option<String>,
}

/// Registers a ZIMRA virtual fiscal device (needs the device ID, serial number and activation key
/// ZIMRA issued) and loads its configuration.
pub async fn register_zimra(db: &PgPool, company: Uuid, q: ZimraRegistration) -> Result<Value, FiscalError> {
    if active(db, company).await?.is_some() {
        return Err(FiscalError::Invalid("This shop already has an active fiscal device. Retire it first.".into()));
    }
    require_vat_identity(db, company).await?;
    let (mode, api) = match q.environment.as_str() {
        "test" => ("zimra_test", transport::ZIMRA_TEST_API),
        "production" => ("zimra_production", transport::ZIMRA_PRODUCTION_API),
        _ => return Err(FiscalError::Invalid("environment must be test or production".into())),
    };
    let serial = q.serial_no.trim();
    let activation = q.activation_key.trim();
    if q.device_id <= 0 || serial.is_empty() || serial.len() > 20 || activation.len() != 8 {
        return Err(FiscalError::Invalid("Enter the device ID, serial number and the 8-character activation key from ZIMRA.".into()));
    }
    let model_name = q.model_name.unwrap_or_else(|| "ChimpPOS".into());
    let model_version = q.model_version.unwrap_or_else(|| env!("CARGO_PKG_VERSION").into());
    let (key_pem, cert) = transport::register_with_zimra(api, q.device_id, serial, activation, &model_name, &model_version).await?;
    let probe = Device {
        id: 0, company_id: company, mode: mode.into(), device_id: q.device_id as i32, serial_no: serial.into(),
        model_name: model_name.clone(), model_version: model_version.clone(), private_key_pem: key_pem.clone(),
        certificate_pem: Some(cert.clone()), api_url: api.into(), qr_url: String::new(), taxpayer_name: None, taxpayer_tin: None,
        vat_number: None, branch_name: None, branch_address: None, applicable_taxes: json!([]), receipt_global_no: 0,
        last_fiscal_day_no: 0, status: "active".into(), last_error: None,
    };
    let t = Transport::for_device(db, &probe)?;
    let cfg = t.call(q.device_id, Op::GetConfig, None).await.map_err(|e| FiscalError::Invalid(format!("Reading the device configuration from ZIMRA: {e}")))?;
    let st = t.call(q.device_id, Op::GetStatus, None).await.map_err(|e| FiscalError::Invalid(format!("Reading the device status from ZIMRA: {e}")))?;
    insert_device(db, company, mode, q.device_id, serial, (&model_name, &model_version), &key_pem, Some(&cert), api, &cfg).await?;
    // Continue ZIMRA's numbering for a device that has been used before.
    sqlx::query("UPDATE fiscal_devices SET receipt_global_no=$1, last_fiscal_day_no=$2 WHERE company_id=$3 AND status='active'")
        .bind(st["lastReceiptGlobalNo"].as_i64().unwrap_or(0))
        .bind(st["lastFiscalDayNo"].as_i64().unwrap_or(0) as i32)
        .bind(company)
        .execute(db)
        .await?;
    status(db, company).await
}

pub async fn retire(db: &PgPool, company: Uuid) -> Result<Value, FiscalError> {
    let dev = active(db, company).await?.ok_or_else(|| FiscalError::Invalid("No active fiscal device".into()))?;
    let busy: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM fiscal_days WHERE device_pk=$1 AND status<>'closed') OR EXISTS(SELECT 1 FROM fiscal_receipts WHERE device_pk=$1 AND status='pending')",
    )
    .bind(dev.id)
    .fetch_one(db)
    .await?;
    if busy {
        return Err(FiscalError::Invalid("Close the fiscal day (and let every receipt be delivered) before retiring the device.".into()));
    }
    sqlx::query("UPDATE fiscal_devices SET status='retired', retired_at=NOW() WHERE id=$1").bind(dev.id).execute(db).await?;
    status(db, company).await
}

/// Requests the close of the open fiscal day (Z report). Selling resumes on a new day afterwards.
pub async fn close_day(db: &PgPool, company: Uuid, actor: Uuid) -> Result<Value, FiscalError> {
    let dev = active(db, company).await?.ok_or_else(|| FiscalError::Invalid("No active fiscal device".into()))?;
    let n = sqlx::query("UPDATE fiscal_days SET status='closing', close_requested_by=$1, close_error=NULL WHERE device_pk=$2 AND status IN ('open','close_failed')")
        .bind(actor)
        .bind(dev.id)
        .execute(db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(FiscalError::Invalid("There is no open fiscal day to close.".into()));
    }
    // Deliver now so the manager sees the result straight away (the worker retries if offline).
    worker::process_device(db, dev.id).await?;
    status(db, company).await
}

/// Retries delivery of anything outstanding now.
pub async fn sync_now(db: &PgPool, company: Uuid) -> Result<Value, FiscalError> {
    if let Some(dev) = active(db, company).await? {
        worker::process_device(db, dev.id).await?;
    }
    status(db, company).await
}

pub async fn days(db: &PgPool, company: Uuid, limit: i64, offset: i64) -> Result<Vec<Value>, FiscalError> {
    let rows = sqlx::query(
        "SELECT d.id, d.fiscal_day_no, d.status, d.opened_at, d.closed_at, d.receipt_counter, d.close_error, dev.device_id, dev.mode, \
           (SELECT COALESCE(SUM(receipt_total) FILTER (WHERE receipt_type='FISCALINVOICE'),0) FROM fiscal_receipts r WHERE r.fiscal_day_id=d.id AND r.status<>'rejected') AS sales, \
           (SELECT COALESCE(SUM(receipt_total) FILTER (WHERE receipt_type='CREDITNOTE'),0) FROM fiscal_receipts r WHERE r.fiscal_day_id=d.id AND r.status<>'rejected') AS credits \
         FROM fiscal_days d JOIN fiscal_devices dev ON dev.id=d.device_pk WHERE d.company_id=$1 ORDER BY d.opened_at DESC, d.id DESC LIMIT $2 OFFSET $3",
    )
    .bind(company)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<i64, _>("id"), "fiscal_day_no": r.get::<i32, _>("fiscal_day_no"), "status": r.get::<String, _>("status"),
                "opened_at": r.get::<chrono::DateTime<chrono::Utc>, _>("opened_at"), "closed_at": r.get::<Option<chrono::DateTime<chrono::Utc>>, _>("closed_at"),
                "receipt_count": r.get::<i32, _>("receipt_counter"), "close_error": r.get::<Option<String>, _>("close_error"),
                "device_id": r.get::<i32, _>("device_id"), "simulation": r.get::<String, _>("mode") == "simulation",
                "sales_total": r.get::<Decimal, _>("sales").to_string(), "credit_notes_total": r.get::<Decimal, _>("credits").to_string(),
            })
        })
        .collect())
}

/// Z report: the day's counters plus a per-currency tax table.
pub async fn day_report(db: &PgPool, company: Uuid, day_id: i64) -> Result<Value, FiscalError> {
    let d = sqlx::query(
        "SELECT d.*, dev.device_id, dev.serial_no, dev.mode, dev.taxpayer_name, dev.taxpayer_tin, dev.vat_number, dev.branch_name, dev.branch_address \
         FROM fiscal_days d JOIN fiscal_devices dev ON dev.id=d.device_pk WHERE d.id=$1 AND d.company_id=$2",
    )
    .bind(day_id)
    .bind(company)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| FiscalError::Invalid("Fiscal day not found".into()))?;
    let counters = match d.get::<Option<Value>, _>("counters") {
        Some(c) if d.get::<String, _>("status") == "closed" => c,
        _ => serde_json::to_value(worker::day_counters(db, day_id).await?).unwrap_or_default(),
    };
    let receipts = sqlx::query("SELECT receipt_type, status, COUNT(*) n, SUM(receipt_total) total FROM fiscal_receipts WHERE fiscal_day_id=$1 GROUP BY 1,2")
        .bind(day_id)
        .fetch_all(db)
        .await?;
    Ok(json!({
        "id": day_id,
        "fiscal_day_no": d.get::<i32, _>("fiscal_day_no"),
        "status": d.get::<String, _>("status"),
        "simulation": d.get::<String, _>("mode") == "simulation",
        "device_id": d.get::<i32, _>("device_id"),
        "serial_no": d.get::<String, _>("serial_no"),
        "taxpayer_name": d.get::<Option<String>, _>("taxpayer_name"),
        "taxpayer_tin": d.get::<Option<String>, _>("taxpayer_tin"),
        "vat_number": d.get::<Option<String>, _>("vat_number"),
        "branch_name": d.get::<Option<String>, _>("branch_name"),
        "branch_address": d.get::<Option<String>, _>("branch_address"),
        "opened_at": d.get::<chrono::DateTime<chrono::Utc>, _>("opened_at"),
        "closed_at": d.get::<Option<chrono::DateTime<chrono::Utc>>, _>("closed_at"),
        "receipt_count": d.get::<i32, _>("receipt_counter"),
        "close_error": d.get::<Option<String>, _>("close_error"),
        "close_hash": d.get::<Option<String>, _>("close_hash"),
        "counters": counters,
        "documents": receipts.iter().map(|r| json!({
            "receipt_type": r.get::<String, _>("receipt_type"), "status": r.get::<String, _>("status"),
            "count": r.get::<i64, _>("n"), "total": r.get::<Decimal, _>("total").to_string(),
        })).collect::<Vec<_>>(),
    }))
}

pub async fn receipts(db: &PgPool, company: Uuid, status: Option<String>, day_id: Option<i64>, limit: i64, offset: i64) -> Result<Vec<Value>, FiscalError> {
    let rows = sqlx::query(
        "SELECT r.id, r.sale_id, s.sale_number, r.source_type, r.receipt_type, btrim(r.currency)::text AS currency, r.receipt_counter, r.receipt_global_no, \
           r.invoice_no, r.receipt_local, r.receipt_total, r.status, r.error_message, r.validation_errors, r.attempts, r.qr_data, d.fiscal_day_no \
         FROM fiscal_receipts r JOIN fiscal_days d ON d.id=r.fiscal_day_id JOIN sales s ON s.id=r.sale_id AND s.company_id=r.company_id \
         WHERE r.company_id=$1 AND ($2::text IS NULL OR r.status=$2) AND ($3::bigint IS NULL OR r.fiscal_day_id=$3) \
         ORDER BY r.device_pk DESC, r.receipt_global_no DESC LIMIT $4 OFFSET $5",
    )
    .bind(company)
    .bind(status)
    .bind(day_id)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<i64, _>("id"), "sale_id": r.get::<i64, _>("sale_id"), "sale_number": r.get::<i64, _>("sale_number"),
                "source_type": r.get::<String, _>("source_type"), "receipt_type": r.get::<String, _>("receipt_type"),
                "currency": r.get::<String, _>("currency"), "receipt_counter": r.get::<i32, _>("receipt_counter"),
                "receipt_global_no": r.get::<i64, _>("receipt_global_no"), "invoice_no": r.get::<String, _>("invoice_no"),
                "receipt_date": r.get::<chrono::NaiveDateTime, _>("receipt_local"), "receipt_total": r.get::<Decimal, _>("receipt_total").to_string(),
                "status": r.get::<String, _>("status"), "error_message": r.get::<Option<String>, _>("error_message"),
                "validation_errors": r.get::<Option<Value>, _>("validation_errors"), "attempts": r.get::<i32, _>("attempts"),
                "verification_code": signing::verification_code(r.get::<String, _>("qr_data").as_str()), "fiscal_day_no": r.get::<i32, _>("fiscal_day_no"),
            })
        })
        .collect())
}

/// Everything needed to print the fiscal part of a sale's receipt (invoice and any credit notes).
pub async fn for_sale(db: &PgPool, company: Uuid, sale_id: i64) -> Result<Vec<Value>, FiscalError> {
    let rows = sqlx::query(
        "SELECT r.*, d.fiscal_day_no, dev.device_id, dev.serial_no, dev.mode, dev.taxpayer_name, dev.taxpayer_tin, dev.vat_number, dev.branch_name, dev.branch_address \
         FROM fiscal_receipts r JOIN fiscal_days d ON d.id=r.fiscal_day_id JOIN fiscal_devices dev ON dev.id=r.device_pk \
         WHERE r.company_id=$1 AND r.sale_id=$2 ORDER BY r.receipt_global_no",
    )
    .bind(company)
    .bind(sale_id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            let p: Value = r.get("payload");
            let kind: String = r.get("receipt_type");
            let taxes: Vec<Value> = p["receiptTaxes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|t| {
                    let tax = dec(&t["taxAmount"]);
                    let gross = dec(&t["salesAmountWithTax"]);
                    json!({ "code": t["taxCode"], "percent": t.get("taxPercent").map(|x| dec(x).normalize().to_string()), "net": (gross - tax).round_dp(2).to_string(), "tax": tax.round_dp(2).to_string(), "gross": gross.round_dp(2).to_string() })
                })
                .collect();
            json!({
                "id": r.get::<i64, _>("id"),
                "simulation": r.get::<String, _>("mode") == "simulation",
                "receipt_type": kind,
                "title": match kind.as_str() { "CREDITNOTE" => "FISCAL CREDIT NOTE", "DEBITNOTE" => "FISCAL DEBIT NOTE", _ => "FISCAL TAX INVOICE" },
                "source_type": r.get::<String, _>("source_type"),
                "taxpayer_name": r.get::<Option<String>, _>("taxpayer_name"),
                "taxpayer_tin": r.get::<Option<String>, _>("taxpayer_tin"),
                "vat_number": r.get::<Option<String>, _>("vat_number"),
                "branch_name": r.get::<Option<String>, _>("branch_name"),
                "branch_address": r.get::<Option<String>, _>("branch_address"),
                "device_id": r.get::<i32, _>("device_id"),
                "serial_no": r.get::<String, _>("serial_no"),
                "fiscal_day_no": r.get::<i32, _>("fiscal_day_no"),
                "receipt_counter": r.get::<i32, _>("receipt_counter"),
                "receipt_global_no": r.get::<i64, _>("receipt_global_no"),
                "invoice_no": r.get::<String, _>("invoice_no"),
                "receipt_date": r.get::<chrono::NaiveDateTime, _>("receipt_local"),
                "currency": r.get::<String, _>("currency").trim(),
                "total": r.get::<Decimal, _>("receipt_total").to_string(),
                "lines_tax_inclusive": p["receiptLinesTaxInclusive"],
                "taxes": taxes,
                "lines": p["receiptLines"].as_array().into_iter().flatten().map(|l| json!({
                    "type": l["receiptLineType"], "name": l["receiptLineName"], "quantity": dec(&l["receiptLineQuantity"]).normalize().to_string(),
                    "price": dec(&l["receiptLinePrice"]).round_dp(2).to_string(), "total": dec(&l["receiptLineTotal"]).round_dp(2).to_string(), "tax_code": l["taxCode"],
                })).collect::<Vec<_>>(),
                "payments": p["receiptPayments"].as_array().into_iter().flatten().map(|x| json!({
                    "money_type": x["moneyTypeCode"], "amount": dec(&x["paymentAmount"]).round_dp(2).to_string(),
                })).collect::<Vec<_>>(),
                "buyer": p.get("buyerData"),
                "credit_note_for": p.get("creditDebitNote"),
                "notes": p.get("receiptNotes"),
                "verification_code": signing::verification_code(r.get::<String, _>("qr_data").as_str()),
                "qr_link": r.get::<String, _>("qr_link"),
                "status": r.get::<String, _>("status"),
                "error_message": r.get::<Option<String>, _>("error_message"),
            })
        })
        .collect())
}

impl From<FdmsError> for FiscalError {
    fn from(e: FdmsError) -> Self {
        FiscalError::Invalid(e.to_string())
    }
}
