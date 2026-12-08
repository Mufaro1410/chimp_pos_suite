//! Fiscalisation with ZIMRA's Fiscalisation Data Management System (FDMS).
//!
//! Every completed sale becomes a signed FISCALINVOICE; returns and voids become CREDITNOTEs that
//! reference it. Receipts are numbered, hash-chained and signed inside the same database
//! transaction as the sale, then submitted by a background worker (so a slow or offline FDMS never
//! blocks the till). Fiscal days are opened automatically and closed by a manager (Z report).
//!
//! Each branch (inventory location) has its own device: a sale is signed by the active device of
//! its location, a return or void by the device of the original sale's location.
//!
//! The device talks to one of: ChimpPOS's built-in FDMS simulator (`simulation`, for training and
//! demonstrations; its receipts are NOT fiscal tax invoices), ZIMRA's test platform, or production.
pub mod admin;
pub mod issue;
pub mod signing;
pub mod transport;
pub mod worker;

use rust_decimal::{Decimal, prelude::FromPrimitive, prelude::ToPrimitive};
use serde_json::Value;
use uuid::Uuid;

pub use worker::wake;

#[derive(Debug, thiserror::Error)]
pub enum FiscalError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    /// Something the user must fix (shown as is).
    #[error("{0}")]
    Invalid(String),
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Device {
    pub id: i64,
    pub company_id: Uuid,
    /// The branch (inventory location) this device fiscalises.
    pub location_id: i64,
    pub mode: String,
    pub device_id: i32,
    pub serial_no: String,
    pub model_name: String,
    pub model_version: String,
    pub private_key_pem: String,
    pub certificate_pem: Option<String>,
    pub api_url: String,
    pub qr_url: String,
    pub taxpayer_name: Option<String>,
    pub taxpayer_tin: Option<String>,
    pub vat_number: Option<String>,
    pub branch_name: Option<String>,
    pub branch_address: Option<String>,
    pub applicable_taxes: Value,
    pub receipt_global_no: i64,
    pub last_fiscal_day_no: i32,
    pub status: String,
    pub last_error: Option<String>,
}

pub const DEVICE_COLUMNS: &str = "id, company_id, location_id, mode, device_id, serial_no, model_name, model_version, \
    private_key_pem, certificate_pem, api_url, qr_url, taxpayer_name, taxpayer_tin, vat_number, branch_name, \
    branch_address, applicable_taxes, receipt_global_no, last_fiscal_day_no, status, last_error";

/// One entry of FDMS getConfig `applicableTaxes`.
#[derive(Debug, Clone)]
pub struct ApplicableTax {
    pub tax_id: i64,
    pub percent: Option<Decimal>,
    pub name: String,
}

pub fn applicable_taxes(v: &Value) -> Vec<ApplicableTax> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|t| {
                    Some(ApplicableTax {
                        tax_id: t.get("taxID")?.as_i64()?,
                        percent: t.get("taxPercent").and_then(|p| p.as_f64()).and_then(Decimal::from_f64).map(|d| d.round_dp(2)),
                        name: t.get("taxName").and_then(|n| n.as_str()).unwrap_or("").to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// FDMS taxID for a ChimpPOS tax (exempt = the tax without a percent).
pub fn tax_id_for(taxes: &[ApplicableTax], percent: Decimal, exempt: bool) -> Option<i64> {
    taxes
        .iter()
        .find(|t| if exempt { t.percent.is_none() } else { t.percent == Some(percent.round_dp(2)) })
        .map(|t| t.tax_id)
}

/// JSON number with two decimals (FDMS amounts are numbers, not strings).
pub fn num(d: Decimal) -> Value {
    serde_json::Number::from_f64(d.round_dp(2).to_f64().unwrap_or(0.0)).map(Value::Number).unwrap_or(Value::Null)
}

pub fn dec(v: &Value) -> Decimal {
    v.as_f64().and_then(Decimal::from_f64).map(|d| d.round_dp(4)).unwrap_or_default()
}

pub const MONEY_TYPES: &[(&str, &str)] = &[
    ("cash", "Cash"), ("card", "Card"), ("mobile_money", "MobileWallet"), ("other", "Other"), ("bank_transfer", "BankTransfer"),
];

pub fn money_type(method: &str) -> &'static str {
    MONEY_TYPES.iter().find(|(m, _)| *m == method).map(|(_, t)| *t).unwrap_or("Other")
}

/// The public address of this server, used for the simulator's QR verification links.
pub fn public_base_url() -> String {
    std::env::var("PUBLIC_BASE_URL").ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| {
        let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into());
        let host = if host == "0.0.0.0" { "127.0.0.1".to_string() } else { host };
        let port = std::env::var("PORT").unwrap_or_else(|_| "3000".into());
        format!("http://{host}:{port}")
    })
}
