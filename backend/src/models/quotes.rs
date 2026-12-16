use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct QuoteItemRequest {
    pub variant_id: i64,
    pub quantity: Decimal,
    pub unit_price: Decimal,
    #[serde(default)]
    pub discount_amount: Option<Decimal>,
}

/// Create (POST /quotes) or replace (PUT /quotes/{id}, with `expected_version`) a quote.
#[derive(Debug, Deserialize)]
pub struct SaveQuoteRequest {
    #[serde(default)]
    pub expected_version: Option<i32>,
    pub location_id: i64,
    #[serde(default)]
    pub customer_id: Option<i64>,
    /// Someone who is not in the shop's customer list (ignored when `customer_id` is given).
    #[serde(default)]
    pub customer_name: Option<String>,
    pub valid_until: NaiveDate,
    #[serde(default)]
    pub notes: Option<String>,
    pub items: Vec<QuoteItemRequest>,
}

#[derive(Debug, Deserialize)]
pub struct QuoteVersion {
    pub expected_version: i32,
}

/// The price of one quote line when it becomes a sale (quantities come from the quote).
#[derive(Debug, Deserialize)]
pub struct ConvertLine {
    pub line_no: i32,
    pub unit_price: Decimal,
    #[serde(default)]
    pub discount_amount: Option<Decimal>,
}

#[derive(Debug, Deserialize)]
pub struct ConvertQuoteRequest {
    pub expected_version: i32,
    /// The till's branch; the quote's branch when absent.
    #[serde(default)]
    pub location_id: Option<i64>,
    pub lines: Vec<ConvertLine>,
}

#[derive(Debug, Deserialize)]
pub struct QuoteQuery {
    /// open | accepted | cancelled | expired (open and past its date)
    pub status: Option<String>,
    pub customer_id: Option<i64>,
    /// quote number or customer name
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    #[serde(skip)]
    pub branches: Option<Vec<i64>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct QuoteItem {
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
    /// The product's selling price now (None: no longer sold), to compare with the quoted price.
    pub current_price: Option<Decimal>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct QuoteSummary {
    pub id: i64,
    pub quote_number: i64,
    pub location_id: i64,
    pub location_name: String,
    pub customer_id: Option<i64>,
    /// The customer's name from the list, else the name typed on the quote.
    pub customer_name: Option<String>,
    pub status: String,
    /// Open and past its "valid until" date (in the shop's time zone).
    pub expired: bool,
    pub valid_until: NaiveDate,
    pub currency_code: String,
    pub total_amount: Decimal,
    pub sale_id: Option<i64>,
    pub sale_number: Option<i64>,
    pub sale_status: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct Quote {
    #[serde(flatten)]
    pub summary: QuoteSummary,
    pub notes: Option<String>,
    pub subtotal: Decimal,
    pub discount_total: Decimal,
    pub tax_total: Decimal,
    pub tax_inclusive: bool,
    pub accepted_at: Option<DateTime<Utc>>,
    pub cancelled_at: Option<DateTime<Utc>>,
    pub created_by: Uuid,
    pub created_by_name: Option<String>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
    pub items: Vec<QuoteItem>,
}

#[derive(Debug, Serialize)]
pub struct ConvertOutcome {
    pub quote: Quote,
    pub sale: crate::models::sales::Sale,
}

/// An unpaid customer sale past its due date (sale date + the customer's payment terms).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct OverdueInvoice {
    pub sale_id: i64,
    pub sale_number: i64,
    pub customer_id: i64,
    pub customer_name: String,
    pub sale_date: NaiveDate,
    pub due_date: NaiveDate,
    pub days_overdue: i32,
    pub total_amount: Decimal,
    pub outstanding_amount: Decimal,
}

#[derive(Debug, Serialize)]
pub struct OverdueSummary {
    pub count: i64,
    pub total: Decimal,
    pub items: Vec<OverdueInvoice>,
}
