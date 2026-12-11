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

/// The active device of one branch.
async fn active_at(db: &PgPool, company: Uuid, location: i64) -> Result<Option<Device>, FiscalError> {
    let sql = format!("SELECT {DEVICE_COLUMNS} FROM fiscal_devices WHERE company_id=$1 AND location_id=$2 AND status='active'");
    Ok(sqlx::query_as::<_, Device>(sqlx::AssertSqlSafe(sql)).bind(company).bind(location).fetch_optional(db).await?)
}

/// Every active device of the shop, default branch first.
async fn active_all(db: &PgPool, company: Uuid) -> Result<Vec<Device>, FiscalError> {
    let cols = DEVICE_COLUMNS.split(", ").map(|c| format!("d.{c}")).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "SELECT {cols} FROM fiscal_devices d JOIN inventory_locations l ON l.id=d.location_id AND l.company_id=d.company_id \
         WHERE d.company_id=$1 AND d.status='active' ORDER BY l.is_default DESC, l.name, l.id"
    );
    Ok(sqlx::query_as::<_, Device>(sqlx::AssertSqlSafe(sql)).bind(company).fetch_all(db).await?)
}

/// A branch of this shop: (id, name, address).
struct Branch {
    id: i64,
    name: String,
    address: Option<String>,
}

async fn branch(db: &PgPool, company: Uuid, id: i64) -> Result<Branch, FiscalError> {
    let r = sqlx::query("SELECT id, name, address, is_active FROM inventory_locations WHERE id=$1 AND company_id=$2")
        .bind(id)
        .bind(company)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| FiscalError::Invalid("That branch does not exist in this shop.".into()))?;
    if !r.get::<bool, _>("is_active") {
        return Err(FiscalError::Invalid("That branch is switched off. Switch it on first (Stock → Locations).".into()));
    }
    Ok(Branch { id: r.get("id"), name: r.get("name"), address: r.get("address") })
}

/// The branch a new device is for: the one asked for, else the shop's default location.
async fn branch_for_setup(db: &PgPool, company: Uuid, asked: Option<i64>) -> Result<Branch, FiscalError> {
    let id = match asked {
        Some(id) => id,
        None => sqlx::query_scalar(
            "SELECT id FROM inventory_locations WHERE company_id=$1 AND is_active ORDER BY is_default DESC, id LIMIT 1",
        )
        .bind(company)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| FiscalError::Invalid("Add a location first (Stock → Locations).".into()))?,
    };
    let b = branch(db, company, id).await?;
    if active_at(db, company, b.id).await?.is_some() {
        return Err(FiscalError::Invalid(format!("{} already has an active fiscal device. Retire it first.", b.name)));
    }
    Ok(b)
}

/// The device to act on: the asked branch's, else the only active one.
async fn device_for(db: &PgPool, company: Uuid, asked: Option<i64>) -> Result<Device, FiscalError> {
    match asked {
        Some(id) => {
            let b = branch_any(db, company, id).await?;
            active_at(db, company, id).await?.ok_or_else(|| FiscalError::Invalid(format!("{b} has no active fiscal device.")))
        }
        None => {
            let mut all = active_all(db, company).await?;
            match all.len() {
                0 => Err(FiscalError::Invalid("No active fiscal device".into())),
                1 => Ok(all.remove(0)),
                _ => Err(FiscalError::Invalid("This shop fiscalises at more than one branch: choose the branch (location_id).".into())),
            }
        }
    }
}

/// A branch's name, active or not (for messages about existing devices).
async fn branch_any(db: &PgPool, company: Uuid, id: i64) -> Result<String, FiscalError> {
    sqlx::query_scalar("SELECT name FROM inventory_locations WHERE id=$1 AND company_id=$2")
        .bind(id)
        .bind(company)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| FiscalError::Invalid("That branch does not exist in this shop.".into()))
}

async fn require_vat_identity(db: &PgPool, company: Uuid) -> Result<(), FiscalError> {
    let r = sqlx::query("SELECT vat_registered, tin FROM companies WHERE id=$1").bind(company).fetch_one(db).await?;
    if !r.get::<bool, _>("vat_registered") || r.get::<Option<String>, _>("tin").is_none() {
        return Err(FiscalError::Invalid(
            "Turn on VAT registration and enter the shop's TIN and VAT number (Settings → VAT) before setting up fiscalisation.".into(),
        ));
    }
    Ok(())
}

/// One device's state: its current day and how many receipts are pending, rejected and accepted.
async fn device_status(db: &PgPool, dev: &Device) -> Result<Value, FiscalError> {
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
        "location_id": dev.location_id,
        "simulation": dev.mode == "simulation",
        "mode": dev.mode,
        "device_id": dev.device_id,
        "serial_no": dev.serial_no,
        "taxpayer_name": dev.taxpayer_name,
        "taxpayer_tin": dev.taxpayer_tin,
        "vat_number": dev.vat_number,
        "branch_name": dev.branch_name,
        "branch_address": dev.branch_address,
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

/// Fiscalisation at every branch. `branches` lists each active location (and any location that
/// still has an active device) with its device or null. For clients written before devices were
/// per branch, the first device's fields are also repeated at the top level.
pub async fn status(db: &PgPool, company: Uuid) -> Result<Value, FiscalError> {
    let devices = active_all(db, company).await?;
    let locations = sqlx::query(
        "SELECT l.id, l.name, l.code, l.is_default, l.is_active, l.fiscal_auto_close, to_char(l.fiscal_close_time, 'HH24:MI') AS close_time \
           FROM inventory_locations l WHERE l.company_id=$1 \
           AND (l.is_active OR EXISTS (SELECT 1 FROM fiscal_devices d WHERE d.location_id=l.id AND d.company_id=l.company_id AND d.status='active')) \
         ORDER BY l.is_default DESC, l.name, l.id",
    )
    .bind(company)
    .fetch_all(db)
    .await?;
    let mut branches = Vec::new();
    let mut first: Option<Value> = None;
    for l in &locations {
        let id: i64 = l.get("id");
        let device = match devices.iter().find(|d| d.location_id == id) {
            Some(d) => Some(device_status(db, d).await?),
            None => None,
        };
        if first.is_none() {
            first = device.clone();
        }
        branches.push(json!({
            "location_id": id,
            "location_name": l.get::<String, _>("name"),
            "location_code": l.get::<String, _>("code"),
            "is_default": l.get::<bool, _>("is_default"),
            "location_active": l.get::<bool, _>("is_active"),
            "auto_close": { "enabled": l.get::<bool, _>("fiscal_auto_close"), "time": l.get::<String, _>("close_time") },
            "device": device,
        }));
    }
    let mut out = json!({ "enabled": !devices.is_empty(), "device_count": devices.len(), "branches": branches });
    if let (Some(Value::Object(f)), Value::Object(o)) = (first, &mut out) {
        for (k, v) in f {
            o.entry(k).or_insert(v);
        }
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
async fn insert_device(db: &PgPool, company: Uuid, location: &Branch, mode: &str, device_id: i64, serial: &str, model: (&str, &str), key_pem: &str, cert: Option<&str>, api: &str, cfg: &Value) -> Result<(), FiscalError> {
    let addr = &cfg["deviceBranchAddress"];
    let address = ["houseNo", "street", "city", "province"].iter().filter_map(|k| addr[*k].as_str()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
    sqlx::query(
        "INSERT INTO fiscal_devices (company_id, location_id, mode, device_id, serial_no, model_name, model_version, private_key_pem, certificate_pem, api_url, qr_url, \
           taxpayer_name, taxpayer_tin, vat_number, branch_name, branch_address, applicable_taxes) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)",
    )
    .bind(company)
    .bind(location.id)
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
        sqlx::Error::Database(d) if d.code().as_deref() == Some("23505") => {
            FiscalError::Invalid(format!("{} already has an active fiscal device. Retire it first.", location.name))
        }
        _ => FiscalError::Database(e),
    })?;
    Ok(())
}

/// Which branch a device request is for (absent: the default location, or the only device).
#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct BranchRequest {
    pub location_id: Option<i64>,
}

/// Starts fiscalising one branch with ChimpPOS's FDMS simulator (training/demonstration; not ZIMRA).
/// The simulated device carries the branch's name and address, as ZIMRA's would.
pub async fn setup_simulation(db: &PgPool, company: Uuid, q: BranchRequest) -> Result<Value, FiscalError> {
    require_vat_identity(db, company).await?;
    let b = branch_for_setup(db, company, q.location_id).await?;
    let key = signing::DeviceKey::generate();
    let serial = format!("SIM{}", &Uuid::new_v4().simple().to_string()[..9].to_uppercase());
    let device_id = fdms_sim::register(db, company, &serial, &key.public_pem(), &b.name, b.address.as_deref())
        .await
        .map_err(|e| FiscalError::Invalid(e.message))?;
    let cfg = fdms_sim::dispatch(db, device_id, "GetConfig", None).await.map_err(|e| FiscalError::Invalid(e.message))?;
    insert_device(db, company, &b, "simulation", device_id, &serial, ("ChimpPOS", env!("CARGO_PKG_VERSION")), &key.to_pem(), None, "simulator", &cfg).await?;
    status(db, company).await
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ZimraRegistration {
    /// The branch this device is for (absent: the shop's default location).
    pub location_id: Option<i64>,
    /// "test" (fdmsapitest.zimra.co.zw) or "production".
    pub environment: String,
    pub device_id: i64,
    pub serial_no: String,
    pub activation_key: String,
    pub model_name: Option<String>,
    pub model_version: Option<String>,
}

/// Registers a ZIMRA virtual fiscal device for one branch (needs the device ID, serial number and
/// activation key ZIMRA issued for that branch) and loads its configuration.
pub async fn register_zimra(db: &PgPool, company: Uuid, q: ZimraRegistration) -> Result<Value, FiscalError> {
    require_vat_identity(db, company).await?;
    let b = branch_for_setup(db, company, q.location_id).await?;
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
    let in_use: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM fiscal_devices WHERE company_id=$1 AND mode=$2 AND device_id=$3 AND status='active')")
        .bind(company)
        .bind(mode)
        .bind(q.device_id as i32)
        .fetch_one(db)
        .await?;
    if in_use {
        return Err(FiscalError::Invalid("Another branch already uses this ZIMRA device ID. Each branch needs its own device from ZIMRA.".into()));
    }
    let model_name = q.model_name.unwrap_or_else(|| "ChimpPOS".into());
    let model_version = q.model_version.unwrap_or_else(|| env!("CARGO_PKG_VERSION").into());
    let (key_pem, cert) = transport::register_with_zimra(api, q.device_id, serial, activation, &model_name, &model_version).await?;
    let probe = Device {
        id: 0, company_id: company, location_id: b.id, mode: mode.into(), device_id: q.device_id as i32, serial_no: serial.into(),
        model_name: model_name.clone(), model_version: model_version.clone(), private_key_pem: key_pem.clone(),
        certificate_pem: Some(cert.clone()), api_url: api.into(), qr_url: String::new(), taxpayer_name: None, taxpayer_tin: None,
        vat_number: None, branch_name: None, branch_address: None, applicable_taxes: json!([]), receipt_global_no: 0,
        last_fiscal_day_no: 0, status: "active".into(), last_error: None,
    };
    let t = Transport::for_device(db, &probe)?;
    let cfg = t.call(q.device_id, Op::GetConfig, None).await.map_err(|e| FiscalError::Invalid(format!("Reading the device configuration from ZIMRA: {e}")))?;
    let st = t.call(q.device_id, Op::GetStatus, None).await.map_err(|e| FiscalError::Invalid(format!("Reading the device status from ZIMRA: {e}")))?;
    insert_device(db, company, &b, mode, q.device_id, serial, (&model_name, &model_version), &key_pem, Some(&cert), api, &cfg).await?;
    // Continue ZIMRA's numbering for a device that has been used before.
    sqlx::query("UPDATE fiscal_devices SET receipt_global_no=$1, last_fiscal_day_no=$2 WHERE company_id=$3 AND location_id=$4 AND status='active'")
        .bind(st["lastReceiptGlobalNo"].as_i64().unwrap_or(0))
        .bind(st["lastFiscalDayNo"].as_i64().unwrap_or(0) as i32)
        .bind(company)
        .bind(b.id)
        .execute(db)
        .await?;
    status(db, company).await
}

pub async fn retire(db: &PgPool, company: Uuid, q: BranchRequest) -> Result<Value, FiscalError> {
    let dev = device_for(db, company, q.location_id).await?;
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

/// Requests the close of a branch's open fiscal day (Z report). Selling resumes on a new day afterwards.
pub async fn close_day(db: &PgPool, company: Uuid, actor: Uuid, q: BranchRequest) -> Result<Value, FiscalError> {
    let dev = device_for(db, company, q.location_id).await?;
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
    // If the background worker is busy with this device at that moment, wait for it briefly.
    for _ in 0..10 {
        worker::process_device(db, dev.id).await?;
        let closing: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM fiscal_days WHERE device_pk=$1 AND status='closing')")
            .bind(dev.id)
            .fetch_one(db)
            .await?;
        if !closing {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    status(db, company).await
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AutoCloseRequest {
    pub location_id: Option<i64>,
    pub enabled: bool,
    /// Shop time, "HH:MM" (or "HH:MM:SS").
    pub time: String,
}

/// Whether, and when, a branch's fiscal day closes by itself. The branch may be left out only while
/// the shop has one branch.
pub async fn set_auto_close(db: &PgPool, company: Uuid, q: AutoCloseRequest) -> Result<Value, FiscalError> {
    let time = chrono::NaiveTime::parse_from_str(q.time.trim(), "%H:%M")
        .or_else(|_| chrono::NaiveTime::parse_from_str(q.time.trim(), "%H:%M:%S"))
        .map_err(|_| FiscalError::Invalid("Give the time as HH:MM, for example 23:30.".into()))?;
    let location = match q.location_id {
        Some(id) => id,
        None => {
            let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM inventory_locations WHERE company_id=$1 AND is_active")
                .bind(company)
                .fetch_all(db)
                .await?;
            match ids.as_slice() {
                [only] => *only,
                _ => return Err(FiscalError::Invalid("Choose the branch.".into())),
            }
        }
    };
    let n = sqlx::query("UPDATE inventory_locations SET fiscal_auto_close=$1, fiscal_close_time=$2, updated_at=NOW() WHERE id=$3 AND company_id=$4")
        .bind(q.enabled)
        .bind(time)
        .bind(location)
        .bind(company)
        .execute(db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(FiscalError::Invalid("That branch was not found.".into()));
    }
    status(db, company).await
}

/// Retries delivery of anything outstanding now, at every branch.
pub async fn sync_now(db: &PgPool, company: Uuid) -> Result<Value, FiscalError> {
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT d.id FROM fiscal_devices d WHERE d.company_id=$1 AND (d.status='active' OR EXISTS \
         (SELECT 1 FROM fiscal_receipts r WHERE r.device_pk=d.id AND r.status='pending'))",
    )
    .bind(company)
    .fetch_all(db)
    .await?;
    for id in ids {
        worker::process_device(db, id).await?;
    }
    status(db, company).await
}

pub async fn days(db: &PgPool, company: Uuid, location: Option<i64>, limit: i64, offset: i64) -> Result<Vec<Value>, FiscalError> {
    let rows = sqlx::query(
        "SELECT d.id, d.fiscal_day_no, d.status, d.opened_at, d.closed_at, d.receipt_counter, d.close_error, d.closed_automatically, dev.device_id, dev.mode, dev.location_id, l.name AS location_name, \
           (SELECT COALESCE(SUM(receipt_total) FILTER (WHERE receipt_type='FISCALINVOICE'),0) FROM fiscal_receipts r WHERE r.fiscal_day_id=d.id AND r.status<>'rejected') AS sales, \
           (SELECT COALESCE(SUM(receipt_total) FILTER (WHERE receipt_type='CREDITNOTE'),0) FROM fiscal_receipts r WHERE r.fiscal_day_id=d.id AND r.status<>'rejected') AS credits \
         FROM fiscal_days d JOIN fiscal_devices dev ON dev.id=d.device_pk \
         JOIN inventory_locations l ON l.id=dev.location_id AND l.company_id=dev.company_id \
         WHERE d.company_id=$1 AND ($4::bigint IS NULL OR dev.location_id=$4) ORDER BY d.opened_at DESC, d.id DESC LIMIT $2 OFFSET $3",
    )
    .bind(company)
    .bind(limit)
    .bind(offset)
    .bind(location)
    .fetch_all(db)
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "location_id": r.get::<i64, _>("location_id"), "location_name": r.get::<String, _>("location_name"),
                "id": r.get::<i64, _>("id"), "fiscal_day_no": r.get::<i32, _>("fiscal_day_no"), "status": r.get::<String, _>("status"),
                "opened_at": r.get::<chrono::DateTime<chrono::Utc>, _>("opened_at"), "closed_at": r.get::<Option<chrono::DateTime<chrono::Utc>>, _>("closed_at"),
                "receipt_count": r.get::<i32, _>("receipt_counter"), "close_error": r.get::<Option<String>, _>("close_error"),
                "closed_automatically": r.get::<bool, _>("closed_automatically"),
                "device_id": r.get::<i32, _>("device_id"), "simulation": r.get::<String, _>("mode") == "simulation",
                "sales_total": r.get::<Decimal, _>("sales").to_string(), "credit_notes_total": r.get::<Decimal, _>("credits").to_string(),
            })
        })
        .collect())
}

/// Z report: the day's counters plus a per-currency tax table.
pub async fn day_report(db: &PgPool, company: Uuid, day_id: i64) -> Result<Value, FiscalError> {
    let d = sqlx::query(
        "SELECT d.*, dev.device_id, dev.serial_no, dev.mode, dev.taxpayer_name, dev.taxpayer_tin, dev.vat_number, dev.branch_name, dev.branch_address, \
           dev.location_id, l.name AS location_name \
         FROM fiscal_days d JOIN fiscal_devices dev ON dev.id=d.device_pk \
         JOIN inventory_locations l ON l.id=dev.location_id AND l.company_id=dev.company_id WHERE d.id=$1 AND d.company_id=$2",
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
        "location_id": d.get::<i64, _>("location_id"),
        "location_name": d.get::<String, _>("location_name"),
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

#[allow(clippy::too_many_arguments)]
pub async fn receipts(db: &PgPool, company: Uuid, status: Option<String>, day_id: Option<i64>, location: Option<i64>, limit: i64, offset: i64) -> Result<Vec<Value>, FiscalError> {
    let rows = sqlx::query(
        "SELECT r.id, r.sale_id, s.sale_number, r.source_type, r.receipt_type, btrim(r.currency)::text AS currency, r.receipt_counter, r.receipt_global_no, \
           r.invoice_no, r.receipt_local, r.receipt_total, r.status, r.error_message, r.validation_errors, r.attempts, r.qr_data, d.fiscal_day_no, \
           dev.location_id, l.name AS location_name \
         FROM fiscal_receipts r JOIN fiscal_days d ON d.id=r.fiscal_day_id JOIN sales s ON s.id=r.sale_id AND s.company_id=r.company_id \
         JOIN fiscal_devices dev ON dev.id=r.device_pk JOIN inventory_locations l ON l.id=dev.location_id AND l.company_id=dev.company_id \
         WHERE r.company_id=$1 AND ($2::text IS NULL OR r.status=$2) AND ($3::bigint IS NULL OR r.fiscal_day_id=$3) \
           AND ($6::bigint IS NULL OR dev.location_id=$6) \
         ORDER BY r.device_pk DESC, r.receipt_global_no DESC LIMIT $4 OFFSET $5",
    )
    .bind(company)
    .bind(status)
    .bind(day_id)
    .bind(limit)
    .bind(offset)
    .bind(location)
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
                "location_id": r.get::<i64, _>("location_id"), "location_name": r.get::<String, _>("location_name"),
            })
        })
        .collect())
}

/// Everything needed to print the fiscal part of a sale's receipt (invoice and any credit notes).
pub async fn for_sale(db: &PgPool, company: Uuid, sale_id: i64) -> Result<Vec<Value>, FiscalError> {
    let rows = sqlx::query(
        "SELECT r.*, d.fiscal_day_no, dev.device_id, dev.serial_no, dev.mode, dev.taxpayer_name, dev.taxpayer_tin, dev.vat_number, dev.branch_name, dev.branch_address, dev.location_id \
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
                "location_id": r.get::<i64, _>("location_id"),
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
