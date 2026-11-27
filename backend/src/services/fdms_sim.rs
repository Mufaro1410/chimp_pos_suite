//! ChimpPOS FDMS simulator: plays ZIMRA's side of the Fiscal Device Gateway API so a shop can see
//! and practise fiscalisation before it has a ZIMRA device. It validates receipts the way FDMS does
//! (signature, hash chain, counters, totals, tax table) and serves a QR verification page.
//!
//! Nothing here is a ZIMRA service, and receipts it accepts are NOT fiscal tax invoices: the
//! verification page says so in large type, and simulated devices use IDs from 9000001 upwards.
use chrono::NaiveDateTime;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::services::fiscal::{dec, signing, worker::counters_from};

#[derive(Debug)]
pub struct SimError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

fn refuse(code: &str, message: impl Into<String>) -> SimError {
    SimError { status: 422, code: code.into(), message: message.into() }
}

impl From<sqlx::Error> for SimError {
    fn from(e: sqlx::Error) -> Self {
        tracing::error!("fdms simulator database error: {e}");
        SimError { status: 500, code: "SIMULATOR_ERROR".into(), message: "Simulator error".into() }
    }
}

/// The tax table every simulated device is configured with (Zimbabwe 2026).
pub fn applicable_taxes() -> Value {
    json!([
        { "taxID": 1, "taxName": "Exempt", "taxValidFrom": "2023-01-01" },
        { "taxID": 2, "taxPercent": 0.0, "taxName": "Zero rated 0%", "taxValidFrom": "2023-01-01" },
        { "taxID": 3, "taxPercent": 15.5, "taxName": "Standard rated 15.5%", "taxValidFrom": "2026-01-01" },
    ])
}

pub fn qr_url() -> String {
    format!("{}/fdms-sim/verify", crate::services::fiscal::public_base_url())
}

/// "Registers" a simulated device for a company and returns its device ID.
pub async fn register(db: &PgPool, company: Uuid, serial: &str, public_pem: &str, branch: &str, address: Option<&str>) -> Result<i64, SimError> {
    let c = sqlx::query("SELECT name, tin, vat_number FROM companies WHERE id=$1").bind(company).fetch_one(db).await?;
    let id: i64 = sqlx::query_scalar("SELECT nextval('sim_fdms_device_id')").fetch_one(db).await?;
    sqlx::query(
        "INSERT INTO sim_fdms_devices (device_id, company_id, serial_no, public_key_pem, taxpayer_name, taxpayer_tin, vat_number, branch_name, branch_address) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    )
    .bind(id as i32)
    .bind(company)
    .bind(serial)
    .bind(public_pem)
    .bind(c.get::<String, _>("name"))
    .bind(c.get::<Option<String>, _>("tin").unwrap_or_default())
    .bind(c.get::<Option<String>, _>("vat_number"))
    .bind(branch)
    .bind(address)
    .execute(db)
    .await?;
    Ok(id)
}

pub async fn dispatch(db: &PgPool, device_id: i64, op: &str, body: Option<Value>) -> Result<Value, SimError> {
    let dev = sqlx::query("SELECT * FROM sim_fdms_devices WHERE device_id=$1")
        .bind(device_id as i32)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| SimError { status: 404, code: "DEV01".into(), message: "Device not found".into() })?;
    let body = body.unwrap_or_else(|| json!({}));
    match op {
        "GetConfig" => Ok(json!({
            "taxPayerName": dev.get::<String, _>("taxpayer_name"),
            "taxPayerTIN": dev.get::<String, _>("taxpayer_tin"),
            "vatNumber": dev.get::<Option<String>, _>("vat_number"),
            "deviceSerialNo": dev.get::<String, _>("serial_no"),
            "deviceBranchName": dev.get::<String, _>("branch_name"),
            "deviceBranchAddress": { "street": dev.get::<Option<String>, _>("branch_address") },
            "deviceOperatingMode": "Online",
            "taxPayerDayMaxHrs": 24,
            "applicableTaxes": applicable_taxes(),
            "qrUrl": qr_url(),
            "operationID": Uuid::new_v4().to_string(),
        })),
        "GetStatus" => {
            let last_day: i32 = dev.get("last_day_no");
            let day = sqlx::query("SELECT status, close_errors FROM sim_fdms_days WHERE device_id=$1 AND fiscal_day_no=$2")
                .bind(device_id as i32)
                .bind(last_day)
                .fetch_optional(db)
                .await?;
            let mut v = json!({ "fiscalDayStatus": dev.get::<String, _>("day_status"), "lastFiscalDayNo": last_day, "lastReceiptGlobalNo": dev.get::<i64, _>("last_global_no"), "operationID": Uuid::new_v4().to_string() });
            if let Some(d) = day {
                if d.get::<String, _>("status") == "FiscalDayCloseFailed" {
                    v["fiscalDayClosingErrorCode"] = json!("CountersMismatch");
                }
            }
            Ok(v)
        }
        "OpenDay" => open_day(db, &dev, &body).await,
        "SubmitReceipt" => submit(db, &dev, &body["receipt"]).await,
        "CloseDay" => close_day(db, &dev, &body).await,
        _ => Err(SimError { status: 404, code: "NOT_FOUND".into(), message: format!("Unknown operation {op}") }),
    }
}

fn parse_date(v: &Value) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(v.as_str()?, "%Y-%m-%dT%H:%M:%S").ok()
}

async fn open_day(db: &PgPool, dev: &sqlx::postgres::PgRow, body: &Value) -> Result<Value, SimError> {
    if dev.get::<String, _>("day_status") != "FiscalDayClosed" {
        return Err(refuse("FISC01", "A fiscal day is already open: close it first"));
    }
    let next = dev.get::<i32, _>("last_day_no") + 1;
    let no = body["fiscalDayNo"].as_i64().map(|n| n as i32).unwrap_or(next);
    if no != next {
        return Err(refuse("FISC02", format!("fiscalDayNo must be {next}")));
    }
    let opened = parse_date(&body["fiscalDayOpened"]).ok_or_else(|| refuse("FISC03", "fiscalDayOpened is missing or invalid"))?;
    let id = dev.get::<i32, _>("device_id");
    sqlx::query("UPDATE sim_fdms_devices SET day_status='FiscalDayOpened', last_day_no=$1, day_opened=$2, day_receipt_counter=0, last_receipt_hash=NULL WHERE device_id=$3")
        .bind(no)
        .bind(opened)
        .bind(id)
        .execute(db)
        .await?;
    sqlx::query("INSERT INTO sim_fdms_days (device_id, fiscal_day_no, opened, status) VALUES ($1,$2,$3,'FiscalDayOpened')")
        .bind(id)
        .bind(no)
        .bind(opened)
        .execute(db)
        .await?;
    Ok(json!({ "fiscalDayNo": no, "operationID": Uuid::new_v4().to_string() }))
}

async fn server_key(db: &PgPool) -> Result<signing::DeviceKey, SimError> {
    if let Some(pem) = sqlx::query_scalar::<_, String>("SELECT private_key_pem FROM sim_fdms_server WHERE id=1").fetch_optional(db).await? {
        return signing::DeviceKey::from_pem(&pem).map_err(|m| SimError { status: 500, code: "SIMULATOR_ERROR".into(), message: m });
    }
    let key = signing::DeviceKey::generate();
    sqlx::query("INSERT INTO sim_fdms_server (id, private_key_pem) VALUES (1,$1) ON CONFLICT DO NOTHING").bind(key.to_pem()).execute(db).await?;
    Box::pin(server_key(db)).await
}

async fn submit(db: &PgPool, dev: &sqlx::postgres::PgRow, r: &Value) -> Result<Value, SimError> {
    let device_id = i64::from(dev.get::<i32, _>("device_id"));
    if dev.get::<String, _>("day_status") != "FiscalDayOpened" {
        return Err(refuse("RCPT010", "No fiscal day is open"));
    }
    let kind = r["receiptType"].as_str().unwrap_or("").to_uppercase();
    if !["FISCALINVOICE", "CREDITNOTE", "DEBITNOTE"].contains(&kind.as_str()) {
        return Err(refuse("RCPT001", "receiptType must be FiscalInvoice, CreditNote or DebitNote"));
    }
    let currency = r["receiptCurrency"].as_str().unwrap_or("").to_string();
    if currency.len() != 3 {
        return Err(refuse("RCPT002", "receiptCurrency must be an ISO 4217 code"));
    }
    let counter = r["receiptCounter"].as_i64().unwrap_or(0);
    let expected_counter = i64::from(dev.get::<i32, _>("day_receipt_counter")) + 1;
    if counter != expected_counter {
        return Err(refuse("RCPT011", format!("receiptCounter must be {expected_counter}")));
    }
    let global = r["receiptGlobalNo"].as_i64().unwrap_or(0);
    let expected_global = dev.get::<i64, _>("last_global_no") + 1;
    if global != expected_global && !(global == 1 && counter == 1) {
        return Err(refuse("RCPT012", format!("receiptGlobalNo must be {expected_global}")));
    }
    let date = parse_date(&r["receiptDate"]).ok_or_else(|| refuse("RCPT013", "receiptDate is invalid"))?;
    let opened: NaiveDateTime = dev.get("day_opened");
    let last: Option<NaiveDateTime> = dev.get("last_receipt_date");
    if date < opened || last.is_some_and(|l| counter > 1 && date < l) {
        return Err(refuse("RCPT014", "receiptDate is before the fiscal day opened or before the previous receipt"));
    }
    let credit = kind == "CREDITNOTE";
    let sign = if credit { -Decimal::ONE } else { Decimal::ONE };
    let total = dec(&r["receiptTotal"]).round_dp(2);
    if total * sign < Decimal::ZERO {
        return Err(refuse("RCPT015", if credit { "Credit note amounts must be negative" } else { "Invoice amounts must not be negative" }));
    }

    // Tax table and arithmetic.
    let taxes = crate::services::fiscal::applicable_taxes(&applicable_taxes());
    let inclusive = r["receiptLinesTaxInclusive"].as_bool().unwrap_or(true);
    let mut warnings: Vec<Value> = Vec::new();
    let mut sign_taxes = Vec::new();
    let mut tax_sum = Decimal::ZERO;
    let mut line_sums: std::collections::BTreeMap<(i64, String), Decimal> = Default::default();
    for l in r["receiptLines"].as_array().into_iter().flatten() {
        let t = dec(&l["receiptLineTotal"]);
        let p = dec(&l["receiptLinePrice"]);
        let q = dec(&l["receiptLineQuantity"]);
        if (p * q - t).abs() > Decimal::new(1, 2) {
            warnings.push(json!({ "errorCode": "RCPT021", "errorMessage": format!("Line {}: price × quantity differs from the line total", l["receiptLineNo"]) }));
        }
        *line_sums.entry((l["taxID"].as_i64().unwrap_or(0), l["taxCode"].as_str().unwrap_or("").to_string())).or_default() += t;
    }
    if line_sums.is_empty() {
        return Err(refuse("RCPT016", "A receipt needs at least one line"));
    }
    let hundred = Decimal::from(100);
    for t in r["receiptTaxes"].as_array().into_iter().flatten() {
        let id = t["taxID"].as_i64().unwrap_or(0);
        let pct = t.get("taxPercent").map(dec).map(|p| p.round_dp(2));
        let known = taxes.iter().find(|x| x.tax_id == id).ok_or_else(|| refuse("RCPT017", format!("taxID {id} is not valid for this device")))?;
        if known.percent != pct {
            return Err(refuse("RCPT017", format!("taxPercent for taxID {id} must be {}", known.percent.map(|p| p.to_string()).unwrap_or_else(|| "empty (exempt)".into()))));
        }
        let amount = dec(&t["taxAmount"]).round_dp(2);
        let gross = dec(&t["salesAmountWithTax"]).round_dp(2);
        let code = t["taxCode"].as_str().unwrap_or("").to_string();
        let lines = line_sums.get(&(id, code.clone())).copied().unwrap_or_default();
        let p = pct.unwrap_or_default();
        let expected_tax = if inclusive { (lines * p / (hundred + p)).round_dp(2) } else { amount };
        let expected_gross = if inclusive { lines.round_dp(2) } else { (lines + amount).round_dp(2) };
        if (gross - expected_gross).abs() > Decimal::new(1, 2) {
            return Err(refuse("RCPT018", format!("salesAmountWithTax for tax {code} does not match its lines")));
        }
        if (amount - expected_tax).abs() > Decimal::new(1, 2) || (!inclusive && pct.is_some() && (amount - (lines * p / hundred)).abs() > Decimal::new(1, 1)) {
            warnings.push(json!({ "errorCode": "RCPT019", "errorMessage": format!("taxAmount for tax {code} is off") }));
        }
        tax_sum += gross;
        sign_taxes.push(signing::TaxLine { tax_id: id, code, percent: pct, tax_amount: amount, sales_with_tax: gross });
    }
    if (tax_sum - total).abs() > Decimal::new(1, 2) {
        return Err(refuse("RCPT022", "receiptTotal must equal the sum of salesAmountWithTax"));
    }
    let paid: Decimal = r["receiptPayments"].as_array().into_iter().flatten().map(|p| dec(&p["paymentAmount"])).sum();
    if (paid.round_dp(2) - total).abs() > Decimal::new(1, 2) {
        return Err(refuse("RCPT023", "The payments must add up to receiptTotal"));
    }

    // Credit notes must point at a receipt this FDMS accepted, and not exceed it.
    if credit {
        let c = &r["creditDebitNote"];
        let orig = sqlx::query(
            "SELECT receipt_total, currency, (SELECT COALESCE(SUM(-x.receipt_total),0) FROM sim_fdms_receipts x WHERE x.payload->'creditDebitNote' = $3) AS credited \
             FROM sim_fdms_receipts WHERE device_id=$1 AND receipt_global_no=$2 AND receipt_type='FISCALINVOICE'",
        )
        .bind(c["deviceID"].as_i64().unwrap_or(0) as i32)
        .bind(c["receiptGlobalNo"].as_i64().unwrap_or(0))
        .bind(c)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| refuse("RCPT024", "creditDebitNote must reference a fiscal invoice known to FDMS"))?;
        let orig_total: Decimal = orig.get("receipt_total");
        let credited: Decimal = orig.get("credited");
        if credited + total.abs() > orig_total + Decimal::new(1, 2) {
            return Err(refuse("RCPT025", "Credit notes would exceed the original invoice"));
        }
        if orig.get::<String, _>("currency").trim() != currency {
            return Err(refuse("RCPT026", "A credit note must use the original invoice's currency"));
        }
        if r["receiptNotes"].as_str().is_none_or(|n| n.trim().is_empty()) {
            return Err(refuse("RCPT027", "receiptNotes (the reason) is required on a credit note"));
        }
    }

    // Hash chain and signature.
    let prev: Option<String> = if counter == 1 { None } else { dev.get("last_receipt_hash") };
    let string = signing::receipt_string(device_id, &kind, &currency, global, date, total, &sign_taxes, prev.as_deref());
    let hash = signing::sha256_b64(&string);
    let sig = &r["receiptDeviceSignature"];
    if sig["hash"].as_str() != Some(hash.as_str()) {
        return Err(refuse("RCPT020", "Invoice signature is not valid (hash does not match the receipt or the previous receipt)"));
    }
    let signature = sig["signature"].as_str().unwrap_or("");
    if !signing::verify(&dev.get::<String, _>("public_key_pem"), &string, signature) {
        return Err(refuse("RCPT020", "Invoice signature is not valid"));
    }

    let color = if warnings.is_empty() { "Green" } else { "Yellow" };
    let server_date = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S").to_string();
    let server = server_key(db).await?;
    let server_string = format!("{device_id}{global}{hash}{server_date}");
    let server_sig = server.sign(&server_string);
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO sim_fdms_receipts (device_id, fiscal_day_no, receipt_type, currency, receipt_counter, receipt_global_no, receipt_date, \
           receipt_total, qr_data, hash, payload, validation_color, validation_errors, server_signature) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id",
    )
    .bind(device_id as i32)
    .bind(dev.get::<i32, _>("last_day_no"))
    .bind(&kind)
    .bind(&currency)
    .bind(counter as i32)
    .bind(global)
    .bind(date)
    .bind(total)
    .bind(signing::qr_data(signature))
    .bind(&hash)
    .bind(r)
    .bind(color)
    .bind(json!(warnings))
    .bind(&server_sig)
    .fetch_one(db)
    .await?;
    sqlx::query("UPDATE sim_fdms_devices SET day_receipt_counter=$1, last_global_no=$2, last_receipt_hash=$3, last_receipt_date=$4 WHERE device_id=$5")
        .bind(counter as i32)
        .bind(global)
        .bind(&hash)
        .bind(date)
        .bind(device_id as i32)
        .execute(db)
        .await?;
    Ok(json!({
        "receiptID": id,
        "serverDate": server_date,
        "receiptServerSignature": { "certificateThumbprint": "SIMULATOR", "hash": signing::sha256_b64(&server_string), "signature": server_sig },
        "validationErrors": warnings,
        "operationID": Uuid::new_v4().to_string(),
    }))
}

async fn close_day(db: &PgPool, dev: &sqlx::postgres::PgRow, body: &Value) -> Result<Value, SimError> {
    let device_id = dev.get::<i32, _>("device_id");
    if dev.get::<String, _>("day_status") != "FiscalDayOpened" && dev.get::<String, _>("day_status") != "FiscalDayCloseFailed" {
        return Err(refuse("FISC04", "No fiscal day is open"));
    }
    let day_no = dev.get::<i32, _>("last_day_no");
    if body["fiscalDayNo"].as_i64() != Some(i64::from(day_no)) {
        return Err(refuse("FISC05", format!("fiscalDayNo must be {day_no}")));
    }
    let rows = sqlx::query("SELECT receipt_type, btrim(currency)::text AS currency, payload FROM sim_fdms_receipts WHERE device_id=$1 AND fiscal_day_no=$2 ORDER BY receipt_counter")
        .bind(device_id)
        .bind(day_no)
        .fetch_all(db)
        .await?;
    let expected = counters_from(rows.iter().map(|r| (r.get::<String, _>("receipt_type"), r.get::<String, _>("currency"), r.get::<Value, _>("payload"))));
    let sent: Vec<signing::Counter> = serde_json::from_value(body["fiscalDayCounters"].clone()).unwrap_or_default();
    let opened: NaiveDateTime = dev.get("day_opened");
    let string = signing::day_string(i64::from(device_id), i64::from(day_no), opened.date(), &sent);
    let sig = &body["fiscalDayDeviceSignature"];
    let mut errors = Vec::new();
    if sig["hash"].as_str() != Some(signing::sha256_b64(&string).as_str()) || !signing::verify(&dev.get::<String, _>("public_key_pem"), &string, sig["signature"].as_str().unwrap_or("")) {
        errors.push("Fiscal day signature is not valid");
    }
    let norm = |c: &[signing::Counter]| {
        let mut v: Vec<String> = c.iter().map(|x| format!("{}|{}|{:?}|{:?}|{}", x.kind.to_uppercase(), x.currency, x.tax_id, x.money_type, x.value.round_dp(2).normalize())).collect();
        v.sort();
        v
    };
    if norm(&sent) != norm(&expected) {
        errors.push("Fiscal day counters do not match the receipts FDMS received");
    }
    if body["receiptCounter"].as_i64() != Some(i64::from(dev.get::<i32, _>("day_receipt_counter"))) {
        errors.push("receiptCounter does not match the last receipt of the day");
    }
    let status = if errors.is_empty() { "FiscalDayClosed" } else { "FiscalDayCloseFailed" };
    sqlx::query("UPDATE sim_fdms_devices SET day_status=$1 WHERE device_id=$2").bind(status).bind(device_id).execute(db).await?;
    sqlx::query("UPDATE sim_fdms_days SET status=$1, closed_at=NOW(), reconciliation=$2, close_errors=$3 WHERE device_id=$4 AND fiscal_day_no=$5")
        .bind(status)
        .bind(if errors.is_empty() { "Green" } else { "Red" })
        .bind(json!(errors))
        .bind(device_id)
        .bind(day_no)
        .execute(db)
        .await?;
    Ok(json!({ "operationID": Uuid::new_v4().to_string() }))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The page a phone opens when it scans a simulated receipt's QR code.
pub async fn verify_page(db: &PgPool, code: &str) -> Result<String, SimError> {
    let ok = code.len() == 44 && code[..28].chars().all(|c| c.is_ascii_digit()) && code[28..].chars().all(|c| c.is_ascii_hexdigit());
    let found = if ok {
        let device: i32 = code[0..10].parse().unwrap_or(0);
        let date = &code[10..18];
        let global: i64 = code[18..28].parse().unwrap_or(0);
        let qr = &code[28..44];
        sqlx::query(
            "SELECT r.*, d.taxpayer_name, d.taxpayer_tin, d.vat_number, d.branch_name FROM sim_fdms_receipts r JOIN sim_fdms_devices d ON d.device_id=r.device_id \
             WHERE r.device_id=$1 AND r.receipt_global_no=$2 AND upper(r.qr_data)=upper($3) AND to_char(r.receipt_date,'DDMMYYYY')=$4",
        )
        .bind(device)
        .bind(global)
        .bind(qr)
        .bind(date)
        .fetch_optional(db)
        .await?
    } else {
        None
    };
    let banner = r#"<div class="sim"><strong>SIMULATION — NOT A ZIMRA FISCAL TAX INVOICE</strong><br>This page belongs to the ChimpPOS FDMS simulator, used for training and demonstrations. It is not ZIMRA and cannot be used to claim VAT. Real fiscal receipts are verified at <b>fdms.zimra.co.zw</b>.</div>"#;
    let body = match found {
        None => format!("{banner}<h1 class=\"bad\">Receipt not found</h1><p>The simulator has no receipt for this code.</p>"),
        Some(r) => {
            let payload: Value = r.get("payload");
            let color: String = r.get("validation_color");
            let mut lines = String::new();
            for l in payload["receiptLines"].as_array().into_iter().flatten() {
                lines.push_str(&format!(
                    "<tr><td>{}</td><td class=r>{}</td><td class=r>{:.2}</td><td>{}</td></tr>",
                    esc(l["receiptLineName"].as_str().unwrap_or("")),
                    dec(&l["receiptLineQuantity"]).normalize(),
                    dec(&l["receiptLineTotal"]),
                    esc(l["taxCode"].as_str().unwrap_or(""))
                ));
            }
            let mut taxes = String::new();
            for t in payload["receiptTaxes"].as_array().into_iter().flatten() {
                taxes.push_str(&format!(
                    "<tr><td>{} {}</td><td class=r>{:.2}</td><td class=r>{:.2}</td></tr>",
                    esc(t["taxCode"].as_str().unwrap_or("")),
                    t.get("taxPercent").map(|p| format!("{}%", dec(p).normalize())).unwrap_or_else(|| "exempt".into()),
                    dec(&t["taxAmount"]),
                    dec(&t["salesAmountWithTax"])
                ));
            }
            format!(
                "{banner}<h1 class=\"{cls}\">Simulated receipt found · validation {color}</h1>\
                 <p>The signature and hash chain were checked by the simulator. Because this is a simulation, the receipt is <b>not valid for VAT</b>.</p>\
                 <table class=kv><tr><td>Taxpayer</td><td>{name}</td></tr><tr><td>TIN / VAT no.</td><td>{tin} / {vat}</td></tr>\
                 <tr><td>Branch</td><td>{branch}</td></tr><tr><td>Document</td><td>{kind} {invoice}</td></tr>\
                 <tr><td>Device / day / receipt</td><td>{dev} / {day} / {counter} (global {global})</td></tr><tr><td>Date</td><td>{date}</td></tr>\
                 <tr><td>Total</td><td><b>{cur} {total:.2}</b></td></tr></table>\
                 <h2>Lines</h2><table><tr><th>Item</th><th>Qty</th><th>Amount</th><th>Tax</th></tr>{lines}</table>\
                 <h2>Tax</h2><table><tr><th>Category</th><th>VAT</th><th>Gross</th></tr>{taxes}</table>",
                cls = if color == "Red" { "bad" } else { "good" },
                name = esc(&r.get::<String, _>("taxpayer_name")),
                tin = esc(&r.get::<String, _>("taxpayer_tin")),
                vat = esc(&r.get::<Option<String>, _>("vat_number").unwrap_or_else(|| "—".into())),
                branch = esc(&r.get::<String, _>("branch_name")),
                kind = esc(&r.get::<String, _>("receipt_type")),
                invoice = esc(payload["invoiceNo"].as_str().unwrap_or("")),
                dev = r.get::<i32, _>("device_id"),
                day = r.get::<i32, _>("fiscal_day_no"),
                counter = r.get::<i32, _>("receipt_counter"),
                global = r.get::<i64, _>("receipt_global_no"),
                date = r.get::<NaiveDateTime, _>("receipt_date").format("%d/%m/%Y %H:%M"),
                cur = esc(r.get::<String, _>("currency").trim()),
                total = r.get::<Decimal, _>("receipt_total"),
            )
        }
    };
    Ok(format!(
        "<!DOCTYPE html><html><head><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Simulated receipt check</title>\
         <style>body{{font-family:system-ui,sans-serif;max-width:640px;margin:0 auto;padding:16px;color:#1d2433}}\
         .sim{{background:#fff4e5;border:3px solid #e8590c;color:#7a2e00;padding:14px;border-radius:10px;font-size:15px}}.sim strong{{font-size:20px}}\
         h1{{font-size:20px}}.good{{color:#2b8a3e}}.bad{{color:#c92a2a}}table{{width:100%;border-collapse:collapse;margin:8px 0}}td,th{{padding:6px;border-bottom:1px solid #e5e7eb;text-align:left}}\
         .r{{text-align:right}}.kv td:first-child{{color:#6b7280;width:40%}}</style></head><body>{body}</body></html>"
    ))
}
