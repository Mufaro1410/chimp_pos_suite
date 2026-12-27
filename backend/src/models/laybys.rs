use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::sales::Sale;

#[derive(Debug, Deserialize)]
pub struct LaybyItemRequest {
    pub variant_id: i64,
    pub quantity: Decimal,
    pub unit_price: Decimal,
    #[serde(default)]
    pub discount_amount: Option<Decimal>,
}

/// Money paid into a lay-by (the deposit, or a later payment).
#[derive(Debug, Deserialize)]
pub struct LaybyPaymentRequest {
    /// cash | card | mobile_money | bank_transfer | other
    pub payment_method: String,
    pub amount: Decimal,
    /// cash handed over (change = tendered − amount); the amount when absent
    #[serde(default)]
    pub tendered_amount: Option<Decimal>,
    #[serde(default)]
    pub reference: Option<String>,
    /// the till the cash goes into (needed for cash)
    #[serde(default)]
    pub register_id: Option<i64>,
    pub idempotency_key: Uuid,
}

/// POST /laybys: the goods, the customer and the deposit.
#[derive(Debug, Deserialize)]
pub struct CreateLaybyRequest {
    pub location_id: i64,
    pub customer_id: i64,
    /// the shop's term from today when absent; null with `no_due_date` for no time limit
    #[serde(default)]
    pub due_date: Option<NaiveDate>,
    #[serde(default)]
    pub no_due_date: bool,
    #[serde(default)]
    pub notes: Option<String>,
    pub items: Vec<LaybyItemRequest>,
    pub deposit: LaybyPaymentRequest,
}

#[derive(Debug, Deserialize)]
pub struct CollectLaybyRequest {
    pub expected_version: i32,
}

/// Cancelling refunds everything paid, by one method.
#[derive(Debug, Deserialize)]
pub struct CancelLaybyRequest {
    pub expected_version: i32,
    pub reason: String,
    /// how the money goes back: cash | card | mobile_money | bank_transfer | other
    pub refund_method: String,
    #[serde(default)]
    pub reference: Option<String>,
    #[serde(default)]
    pub register_id: Option<i64>,
    pub idempotency_key: Uuid,
}

#[derive(Debug, Deserialize)]
pub struct LaybyQuery {
    /// open | overdue | completed | cancelled
    pub status: Option<String>,
    pub customer_id: Option<i64>,
    /// lay-by number or customer name / phone
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    #[serde(skip)]
    pub branches: Option<Vec<i64>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LaybySummary {
    pub id: i64,
    pub layby_number: i64,
    pub location_id: i64,
    pub location_name: String,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub status: String,
    /// open and past its due date
    pub overdue: bool,
    pub due_date: Option<NaiveDate>,
    pub currency_code: String,
    pub total_amount: Decimal,
    pub paid_amount: Decimal,
    pub balance_due: Decimal,
    pub sale_id: Option<i64>,
    pub sale_number: Option<i64>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LaybyItem {
    pub id: i64,
    pub line_no: i32,
    pub variant_id: i64,
    pub product_name: String,
    pub variant_name: String,
    pub sku: Option<String>,
    pub unit_code: String,
    pub quantity: Decimal,
    pub unit_price: Decimal,
    pub discount_amount: Decimal,
    pub tax_rate: Decimal,
    pub tax_code: Option<String>,
    pub tax_exempt: bool,
    pub tax_amount: Decimal,
    pub line_subtotal: Decimal,
    pub line_total: Decimal,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LaybyPayment {
    pub id: i64,
    /// payment | refund
    pub kind: String,
    pub payment_method: String,
    pub amount: Decimal,
    pub tendered_amount: Decimal,
    pub change_given: Decimal,
    pub reference: Option<String>,
    pub received_by: Uuid,
    pub received_by_name: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct Layby {
    #[serde(flatten)]
    pub summary: LaybySummary,
    pub notes: Option<String>,
    pub subtotal: Decimal,
    pub discount_total: Decimal,
    pub tax_total: Decimal,
    pub tax_inclusive: bool,
    pub created_by: Uuid,
    pub created_by_name: Option<String>,
    pub completed_at: Option<DateTime<Utc>>,
    pub cancelled_at: Option<DateTime<Utc>>,
    pub cancel_reason: Option<String>,
    pub version: i32,
    pub items: Vec<LaybyItem>,
    pub payments: Vec<LaybyPayment>,
}

#[derive(Debug, Serialize)]
pub struct CollectOutcome {
    pub layby: Layby,
    pub sale: Sale,
}

/// The shop's rules for new lay-bys.
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LaybySettings {
    pub min_deposit_percent: Decimal,
    /// 0 = no time limit
    pub term_days: i32,
}

/// Lay-bys still open: how many, the money held and what is still to come.
#[derive(Debug, Serialize)]
pub struct LaybyTotals {
    pub open_count: i64,
    pub overdue_count: i64,
    pub held_amount: Decimal,
    pub balance_due: Decimal,
}
