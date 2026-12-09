//! Push notifications for the owner's alerts.
//!
//! Phones register an Expo push token. Every few minutes (PUSH_CHECK_SECONDS, default 300) the
//! server works out each shop's alerts (the same report as GET /reports/alerts), and sends the new
//! ones to the phones of active users who may see reports. Messages go through Expo's push service
//! (EXPO_PUSH_URL), which passes them to Apple and Google; the server needs internet access for it.
use crate::models::reporting::ReportQuery;
use std::{collections::HashSet, time::Duration};

use chrono::{DateTime, Utc};
use reqwest::StatusCode;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{errors::api_error::ApiError, services::reporting_service};

pub const DEFAULT_PUSH_URL: &str = "https://exp.host/--/api/v2/push/send";
/// Expo takes at most 100 messages per request.
const BATCH: usize = 100;

#[derive(Debug, Clone)]
pub struct PushSettings {
    pub enabled: bool,
    pub url: String,
    pub access_token: Option<String>,
    pub every: Duration,
}

pub fn settings() -> PushSettings {
    let off = matches!(std::env::var("PUSH_NOTIFICATIONS").unwrap_or_default().to_ascii_lowercase().as_str(), "off" | "false" | "0" | "no");
    let secs = std::env::var("PUSH_CHECK_SECONDS").ok().and_then(|v| v.parse::<u64>().ok()).filter(|v| *v >= 5).unwrap_or(300);
    PushSettings {
        enabled: !off,
        url: std::env::var("EXPO_PUSH_URL").ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| DEFAULT_PUSH_URL.into()),
        access_token: std::env::var("EXPO_ACCESS_TOKEN").ok().filter(|v| !v.trim().is_empty()),
        every: Duration::from_secs(secs),
    }
}

// ---------------------------------------------------------------------------------------------
// Requests and responses

#[derive(Debug, Deserialize)]
pub struct RegisterDevice {
    pub token: String,
    pub platform: String,
    pub device_name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UnregisterDevice {
    pub token: String,
}

#[derive(Debug, Serialize)]
pub struct DeviceResponse {
    pub id: i64,
    pub platform: String,
    pub device_name: Option<String>,
    pub created_at: DateTime<Utc>,
    /// false when the server is set not to send notifications (PUSH_NOTIFICATIONS=off)
    pub push_enabled: bool,
    pub check_every_seconds: u64,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct SendReport {
    pub sent: usize,
    pub failed: usize,
    /// tokens the phone no longer has (app removed, notifications turned off): removed
    pub removed: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct CheckReport {
    /// alerts not told about before
    pub new_alerts: Vec<AlertItem>,
    /// true on a shop's first check, which only records what is already showing
    pub first_check: bool,
    pub notification: Option<Notification>,
    pub delivery: SendReport,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Notification {
    pub title: String,
    pub body: String,
}

pub fn valid_token(t: &str) -> bool {
    let t = t.trim();
    (t.starts_with("ExponentPushToken[") || t.starts_with("ExpoPushToken[")) && t.ends_with(']') && t.len() <= 200 && t.len() > 16
}

// ---------------------------------------------------------------------------------------------
// From the alerts report to notifications (pure)

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AlertItem {
    pub key: String,
    pub kind: &'static str,
    pub text: String,
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn id(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(x)) => x.clone(),
        _ => String::new(),
    }
}
fn n(v: &Value, k: &str) -> i64 {
    v.get(k).and_then(Value::as_i64).unwrap_or(0)
}
fn items<'a>(v: &'a Value, k: &str) -> impl Iterator<Item = &'a Value> {
    let list = v.get(k).map(|x| x.get("items").unwrap_or(x));
    list.and_then(Value::as_array).into_iter().flatten()
}
/// "Sugar", or "Sugar (2 kg)" for a variant other than the default
fn product(v: &Value) -> String {
    let p = s(v, "product_name");
    let var = s(v, "variant_name");
    if var.is_empty() || var.eq_ignore_ascii_case("default") || var == p { p.to_string() } else { format!("{p} ({var})") }
}
/// "12" rather than "12.0000"
fn qty(x: &str) -> String {
    x.parse::<Decimal>().map(|d| d.normalize().to_string()).unwrap_or_else(|_| x.to_string())
}
fn money(x: &str) -> String {
    x.parse::<Decimal>().map(|d| format!("{:.2}", d.abs().round_dp(2))).unwrap_or_else(|_| x.to_string())
}

/// Every alert in the report as a key (stable while the alert stands) and a sentence.
pub fn alert_items(r: &Value) -> Vec<AlertItem> {
    let cur = s(r, "currency_code");
    let mut out = Vec::new();
    let mut add = |key: String, kind: &'static str, text: String| out.push(AlertItem { key, kind, text });

    for v in items(r, "till_variances") {
        let var = s(v, "variance").parse::<Decimal>().unwrap_or_default();
        let word = if var < Decimal::ZERO { "short" } else { "over" };
        add(
            format!("till_variance:{}:{}", id(v, "session_id"), s(v, "currency_code")),
            "till_variance",
            format!("{} closed {} {} {}", s(v, "register_name"), s(v, "currency_code"), money(s(v, "variance")), word),
        );
    }
    for v in items(r, "voids_today") {
        let reason = s(v, "reason");
        let by = s(v, "voided_by_name");
        let mut t = format!("Sale #{} voided ({} {})", id(v, "sale_number"), cur, money(s(v, "amount")));
        if !by.is_empty() { t.push_str(&format!(" by {by}")); }
        if !reason.is_empty() { t.push_str(&format!(": {reason}")); }
        add(format!("void:{}", id(v, "id")), "void", t);
    }
    for v in items(r, "out_of_stock") {
        add(format!("out_of_stock:{}", id(v, "variant_id")), "out_of_stock", format!("Out of stock: {}", product(v)));
    }
    for v in items(r, "low_stock") {
        let unit = s(v, "unit_code");
        let left = qty(s(v, "quantity_on_hand"));
        // "2.5 kg left", but "5 left" rather than "5 box left"
        let measure = matches!(unit.to_ascii_lowercase().as_str(), "kg" | "g" | "l" | "ml" | "m" | "cm" | "lb" | "oz");
        let left = if measure { format!("{left} {unit}") } else { left };
        add(format!("low_stock:{}", id(v, "variant_id")), "low_stock", format!("Low stock: {}, {} left", product(v), left));
    }
    for v in items(r, "count_losses") {
        add(
            format!("count_loss:{}", id(v, "id")),
            "count_loss",
            format!("Stock count {} at {}: {} {} missing", s(v, "count_number"), s(v, "location_name"), cur, money(s(v, "variance_value"))),
        );
    }
    for v in items(r, "tills_open_long") {
        add(format!("till_open_long:{}", id(v, "session_id")), "till_open_long", format!("{} has been open for over 18 hours", s(v, "register_name")));
    }
    for v in items(r, "overdue_orders") {
        add(format!("overdue_order:{}", id(v, "id")), "overdue_order", format!("Order {} from {} is overdue", s(v, "order_number"), s(v, "supplier_name")));
    }
    for v in items(r, "slow_transfers") {
        add(
            format!("slow_transfer:{}", id(v, "id")),
            "slow_transfer",
            format!("Transfer {} to {} not received after 2 days", s(v, "transfer_number"), s(v, "to_location_name")),
        );
    }
    let fiscal = r.get("fiscal").cloned().unwrap_or(Value::Null);
    if n(&fiscal, "rejected_last_30_days") > 0 {
        add(format!("fiscal_rejected:{}", n(&fiscal, "rejected_last_30_days")), "fiscal", "ZIMRA rejected a fiscal receipt".into());
    }
    if n(&fiscal, "days_close_failed") > 0 {
        add("fiscal_day_close_failed".into(), "fiscal", "A fiscal day could not be closed".into());
    }
    if n(&fiscal, "pending_over_an_hour") > 0 {
        add("fiscal_pending".into(), "fiscal", "Fiscal receipts have not reached ZIMRA for over an hour".into());
    }
    let sync = n(r, "sync_rejected");
    if sync > 0 {
        add(format!("sync_rejected:{sync}"), "sync", if sync == 1 { "1 phone sale could not be saved and needs a decision".to_string() } else { format!("{sync} phone sales could not be saved and need a decision") });
    }
    out
}

fn title_for(kind: &str) -> &'static str {
    match kind {
        "till_variance" => "Till count is off",
        "void" => "Sale voided",
        "out_of_stock" => "Out of stock",
        "low_stock" => "Low stock",
        "count_loss" => "Stock missing",
        "till_open_long" => "Till left open",
        "overdue_order" => "Order overdue",
        "slow_transfer" => "Transfer not received",
        "fiscal" => "Fiscal receipts",
        "sync" => "Phone sales need a decision",
        _ => "ChimpPOS",
    }
}

/// One notification for a check's new alerts, the most serious first.
pub fn compose(shop: &str, new: &[AlertItem]) -> Option<Notification> {
    let first = new.first()?;
    if new.len() == 1 {
        let t = first.text.strip_prefix("Low stock: ").or_else(|| first.text.strip_prefix("Out of stock: ")).unwrap_or(&first.text);
        return Some(Notification { title: format!("{shop}: {}", title_for(first.kind)), body: t.to_string() });
    }
    let shown: Vec<&str> = new.iter().take(3).map(|a| a.text.as_str()).collect();
    let mut body = shown.join("\n");
    if new.len() > 3 {
        body.push_str(&format!("\nand {} more", new.len() - 3));
    }
    Some(Notification { title: format!("{shop}: {} new alerts", new.len()), body })
}

// ---------------------------------------------------------------------------------------------
// Devices

pub async fn register(db: &PgPool, company: Uuid, user: Uuid, r: RegisterDevice) -> Result<DeviceResponse, ApiError> {
    let token = r.token.trim().to_string();
    if !valid_token(&token) {
        return Err(ApiError::bad_request("INVALID_PUSH_TOKEN", "That is not an Expo push token."));
    }
    let platform = r.platform.trim().to_ascii_lowercase();
    if platform != "ios" && platform != "android" {
        return Err(ApiError::bad_request("INVALID_PLATFORM", "Platform must be ios or android."));
    }
    let name = r.device_name.map(|n| n.trim().chars().take(100).collect::<String>()).filter(|n| !n.is_empty());
    let row = sqlx::query(
        "INSERT INTO push_devices (company_id, user_id, token, platform, device_name) VALUES ($1,$2,$3,$4,$5) \
         ON CONFLICT (token) DO UPDATE SET company_id=EXCLUDED.company_id, user_id=EXCLUDED.user_id, platform=EXCLUDED.platform, \
           device_name=EXCLUDED.device_name, last_seen_at=NOW(), last_error=NULL \
         RETURNING id, platform, device_name, created_at",
    )
    .bind(company)
    .bind(user)
    .bind(&token)
    .bind(&platform)
    .bind(&name)
    .fetch_one(db)
    .await?;
    // the shop's first phone: remember what is already showing, so only new alerts are sent
    let seen: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM push_company_state WHERE company_id=$1)").bind(company).fetch_one(db).await?;
    if !seen {
        check_company(db, company, false).await?;
    }
    let cfg = settings();
    Ok(DeviceResponse {
        id: row.get("id"),
        platform: row.get("platform"),
        device_name: row.get("device_name"),
        created_at: row.get("created_at"),
        push_enabled: cfg.enabled,
        check_every_seconds: cfg.every.as_secs(),
    })
}

pub async fn unregister(db: &PgPool, company: Uuid, user: Uuid, token: &str) -> Result<bool, ApiError> {
    let n = sqlx::query("DELETE FROM push_devices WHERE token=$1 AND company_id=$2 AND user_id=$3")
        .bind(token.trim())
        .bind(company)
        .bind(user)
        .execute(db)
        .await?
        .rows_affected();
    Ok(n > 0)
}

/// Phones that receive this shop's alerts: active users allowed to see reports.
async fn recipients(db: &PgPool, company: Uuid, only_user: Option<Uuid>) -> Result<Vec<(i64, String)>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT d.id, d.token FROM push_devices d JOIN users u ON u.id=d.user_id AND u.company_id=d.company_id \
         WHERE d.company_id=$1 AND u.status='active' AND ($2::uuid IS NULL OR d.user_id=$2) AND EXISTS ( \
           SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id \
           JOIN role_permissions rp ON rp.role_id=r.id JOIN permissions p ON p.id=rp.permission_id \
           WHERE ur.user_id=d.user_id AND ur.company_id=d.company_id AND r.is_active \
             AND (ur.expires_at IS NULL OR ur.expires_at > NOW()) AND p.permission_key='reports.view') \
         ORDER BY d.id",
    )
    .bind(company)
    .bind(only_user)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(|r| (r.get("id"), r.get("token"))).collect())
}

// ---------------------------------------------------------------------------------------------
// Sending

/// Sends one notification to each device through Expo's push service.
pub async fn deliver(db: &PgPool, devices: &[(i64, String)], note: &Notification, data: Value) -> SendReport {
    let cfg = settings();
    let mut report = SendReport::default();
    if !cfg.enabled || devices.is_empty() {
        return report;
    }
    let client = match reqwest::Client::builder().timeout(Duration::from_secs(20)).build() {
        Ok(c) => c,
        Err(e) => {
            report.failed = devices.len();
            report.errors.push(e.to_string());
            return report;
        }
    };
    for batch in devices.chunks(BATCH) {
        let messages: Vec<Value> = batch
            .iter()
            .map(|(_, token)| {
                json!({ "to": token, "title": note.title, "body": note.body, "data": data, "sound": "default",
                        "channelId": "alerts", "priority": "high" })
            })
            .collect();
        let mut req = client.post(&cfg.url).header("Accept", "application/json").json(&messages);
        if let Some(t) = &cfg.access_token {
            req = req.bearer_auth(t);
        }
        let result: Result<(StatusCode, Value), reqwest::Error> = async {
            let resp = req.send().await?;
            let status = resp.status();
            Ok((status, resp.json::<Value>().await.unwrap_or(Value::Null)))
        }
        .await;
        let (status, body) = match result {
            Ok(x) => x,
            Err(e) => {
                report.failed += batch.len();
                report.errors.push(format!("could not reach the push service: {e}"));
                note_error(db, batch, "could not reach the push service").await;
                continue;
            }
        };
        let tickets = body.get("data").and_then(Value::as_array);
        let Some(tickets) = tickets.filter(|_| status.is_success()) else {
            let why = body.get("errors").and_then(|e| e.get(0)).and_then(|e| e.get("message")).and_then(Value::as_str).unwrap_or("unexpected answer");
            report.failed += batch.len();
            report.errors.push(format!("push service answered {status}: {why}"));
            note_error(db, batch, why).await;
            continue;
        };
        for (i, (device, _)) in batch.iter().enumerate() {
            let t = tickets.get(i).cloned().unwrap_or(Value::Null);
            if s(&t, "status") == "ok" {
                report.sent += 1;
                let _ = sqlx::query("UPDATE push_devices SET last_sent_at=NOW(), last_error=NULL WHERE id=$1").bind(device).execute(db).await;
            } else if t.get("details").map(|d| s(d, "error")) == Some("DeviceNotRegistered") {
                report.removed += 1;
                let _ = sqlx::query("DELETE FROM push_devices WHERE id=$1").bind(device).execute(db).await;
            } else {
                report.failed += 1;
                let why = if s(&t, "message").is_empty() { "not delivered" } else { s(&t, "message") };
                report.errors.push(why.to_string());
                note_error(db, &[(*device, String::new())], why).await;
            }
        }
    }
    report
}

async fn note_error(db: &PgPool, devices: &[(i64, String)], why: &str) {
    let ids: Vec<i64> = devices.iter().map(|(id, _)| *id).collect();
    let _ = sqlx::query("UPDATE push_devices SET last_error=$2 WHERE id = ANY($1)").bind(&ids).bind(why).execute(db).await;
}

async fn shop_name(db: &PgPool, company: Uuid) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT name FROM companies WHERE id=$1").bind(company).fetch_one(db).await
}

/// A test notification to the signed-in person's own phones.
pub async fn send_test(db: &PgPool, company: Uuid, user: Uuid) -> Result<SendReport, ApiError> {
    if !settings().enabled {
        return Err(ApiError::conflict("PUSH_DISABLED", "This server is set not to send notifications (PUSH_NOTIFICATIONS=off)."));
    }
    let devices = recipients(db, company, Some(user)).await?;
    if devices.is_empty() {
        return Err(ApiError::not_found("NO_PUSH_DEVICE", "Turn on alerts on a phone first."));
    }
    let shop = shop_name(db, company).await?;
    let note = Notification { title: format!("{shop}: alerts are on"), body: "This phone will be told about new alerts.".into() };
    Ok(deliver(db, &devices, &note, json!({ "kind": "test" })).await)
}

// ---------------------------------------------------------------------------------------------
// Checking for new alerts

/// Works out the shop's new alerts, remembers them, and (when `send`) tells the phones.
pub async fn check_company(db: &PgPool, company: Uuid, send: bool) -> Result<CheckReport, ApiError> {
    let report = reporting_service::alerts(db, company, &ReportQuery { every_branch: true, ..Default::default() }).await.map_err(|e| {
        tracing::warn!("alerts for push: {e:?}");
        ApiError::internal()
    })?;
    let current = alert_items(&report);
    let keys: Vec<String> = current.iter().map(|a| a.key.clone()).collect();

    let mut tx = db.begin().await?;
    // one server at a time per shop
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(hashtextextended('push-alerts:' || $1::text, 0))")
        .bind(company)
        .fetch_one(&mut *tx)
        .await?;
    if !locked {
        return Ok(CheckReport { new_alerts: vec![], first_check: false, notification: None, delivery: SendReport::default() });
    }
    let first_check: bool = sqlx::query_scalar("SELECT NOT EXISTS (SELECT 1 FROM push_company_state WHERE company_id=$1)")
        .bind(company)
        .fetch_one(&mut *tx)
        .await?;
    let known: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT alert_key FROM push_alert_state WHERE company_id=$1")
        .bind(company)
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .collect();
    let new: Vec<AlertItem> = current.into_iter().filter(|a| !known.contains(&a.key)).collect();
    sqlx::query("DELETE FROM push_alert_state WHERE company_id=$1 AND NOT (alert_key = ANY($2))")
        .bind(company)
        .bind(&keys)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO push_alert_state (company_id, alert_key) SELECT $1, k FROM unnest($2::text[]) k ON CONFLICT DO NOTHING")
        .bind(company)
        .bind(&keys)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO push_company_state (company_id) VALUES ($1) ON CONFLICT (company_id) DO UPDATE SET checked_at=NOW()")
        .bind(company)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    if first_check || !send || new.is_empty() {
        return Ok(CheckReport { new_alerts: if first_check { vec![] } else { new }, first_check, notification: None, delivery: SendReport::default() });
    }
    let shop = shop_name(db, company).await?;
    let note = compose(&shop, &new);
    let mut delivery = SendReport::default();
    if let Some(note) = &note {
        let devices = recipients(db, company, None).await?;
        delivery = deliver(db, &devices, note, json!({ "kind": "alerts" })).await;
    }
    Ok(CheckReport { new_alerts: new, first_check, notification: note, delivery })
}

/// Checks every shop that has a phone registered.
pub async fn run_once(db: &PgPool) -> Result<(), ApiError> {
    let companies: Vec<Uuid> = sqlx::query_scalar("SELECT DISTINCT company_id FROM push_devices").fetch_all(db).await?;
    for c in companies {
        if let Err(e) = check_company(db, c, true).await {
            tracing::warn!("push alerts for {c}: {}", e.message);
        }
    }
    Ok(())
}

pub fn spawn(db: PgPool) {
    let cfg = settings();
    if !cfg.enabled {
        tracing::info!("push notifications are off (PUSH_NOTIFICATIONS=off)");
        return;
    }
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(cfg.every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if let Err(e) = run_once(&db).await {
                tracing::warn!("push alerts: {}", e.message);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> Value {
        json!({
            "currency_code": "USD",
            "low_stock": { "count": 1, "items": [{ "variant_id": 7, "product_name": "Sugar", "variant_name": "Default", "unit_code": "box", "quantity_on_hand": "3.0000", "reorder_level": "10" },
                                             { "variant_id": 10, "product_name": "Mealie meal", "variant_name": "Loose", "unit_code": "kg", "quantity_on_hand": "2.5000", "reorder_level": "20" }] },
            "out_of_stock": { "count": 1, "items": [{ "variant_id": 8, "product_name": "Rice", "variant_name": "2 kg", "unit_code": "ea", "quantity_on_hand": "0" }] },
            "till_variances": [{ "session_id": 5, "register_name": "Front till", "currency_code": "USD", "variance": "-2.0000" },
                               { "session_id": 5, "register_name": "Front till", "currency_code": "ZWG", "variance": "10.5" }],
            "tills_open_long": [{ "session_id": 9, "register_name": "Back till" }],
            "overdue_orders": [{ "id": 3, "order_number": "PO-0003", "supplier_name": "Delta" }],
            "slow_transfers": [],
            "count_losses": [{ "id": 4, "count_number": "SC-0004", "location_name": "Shop floor", "variance_value": "-12.5" }],
            "voids_today": { "count": 1, "amount": "4.4", "items": [{ "id": 11, "sale_number": 42, "amount": "4.4000", "reason": "Rung up twice", "voided_by_name": "Olivia" }] },
            "fiscal": { "pending_over_an_hour": 0, "rejected_last_30_days": 2, "days_close_failed": 0 },
            "sync_rejected": 1
        })
    }

    #[test]
    fn turns_the_report_into_alerts() {
        let a = alert_items(&report());
        let texts: Vec<&str> = a.iter().map(|x| x.text.as_str()).collect();
        assert_eq!(texts, vec![
            "Front till closed USD 2.00 short",
            "Front till closed ZWG 10.50 over",
            "Sale #42 voided (USD 4.40) by Olivia: Rung up twice",
            "Out of stock: Rice (2 kg)",
            "Low stock: Sugar, 3 left",
            "Low stock: Mealie meal (Loose), 2.5 kg left",
            "Stock count SC-0004 at Shop floor: USD 12.50 missing",
            "Back till has been open for over 18 hours",
            "Order PO-0003 from Delta is overdue",
            "ZIMRA rejected a fiscal receipt",
            "1 phone sale could not be saved and needs a decision",
        ]);
        let keys: HashSet<&str> = a.iter().map(|x| x.key.as_str()).collect();
        assert_eq!(keys.len(), a.len(), "keys are unique");
        assert!(keys.contains("till_variance:5:USD") && keys.contains("low_stock:7") && keys.contains("void:11"));
    }

    #[test]
    fn an_empty_report_has_no_alerts() {
        assert!(alert_items(&json!({ "currency_code": "USD", "low_stock": { "items": [] }, "fiscal": {}, "sync_rejected": 0 })).is_empty());
    }

    #[test]
    fn one_alert_reads_on_its_own_and_many_are_summed_up() {
        let a = alert_items(&report());
        let one = compose("Phone Shop", &a[4..5]).unwrap();
        assert_eq!(one, Notification { title: "Phone Shop: Low stock".into(), body: "Sugar, 3 left".into() });
        let many = compose("Phone Shop", &a).unwrap();
        assert_eq!(many.title, "Phone Shop: 11 new alerts");
        assert_eq!(many.body, "Front till closed USD 2.00 short\nFront till closed ZWG 10.50 over\nSale #42 voided (USD 4.40) by Olivia: Rung up twice\nand 8 more");
        assert!(compose("Phone Shop", &[]).is_none());
    }

    #[test]
    fn accepts_only_expo_push_tokens() {
        assert!(valid_token("ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]"));
        assert!(valid_token("ExpoPushToken[abcdefghijk]"));
        assert!(!valid_token("fcm:abc"));
        assert!(!valid_token("ExponentPushToken[abc"));
    }
}
