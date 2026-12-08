use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct CountItemRequest {
    pub variant_id: i64,
    pub counted_quantity: Decimal,
    /// What the system held when the product was counted (the app shows it, or looks it up, at that
    /// moment). The stock is adjusted by `counted − system`, so sales made during the count are kept.
    /// Left out: the stock when the count is posted.
    pub system_quantity: Option<Decimal>,
    pub counted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct PostCountRequest {
    pub location_id: i64,
    pub notes: Option<String>,
    pub items: Vec<CountItemRequest>,
    pub idempotency_key: Uuid,
}

#[derive(Debug, Deserialize)]
pub struct CountQuery {
    pub location_id: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    /// Set by the server: the branches the signed-in user works at (None: every branch).
    #[serde(skip)]
    pub branches: Option<Vec<i64>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StockCountItem {
    pub id: i64,
    pub variant_id: i64,
    pub product_name: String,
    pub variant_name: String,
    pub sku: Option<String>,
    pub unit_code: String,
    pub counted_quantity: Decimal,
    pub system_quantity: Decimal,
    pub variance: Decimal,
    pub quantity_after: Decimal,
    pub unit_cost: Option<Decimal>,
    pub counted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StockCountRow {
    pub id: i64,
    pub count_number: i64,
    pub location_id: i64,
    pub location_name: String,
    pub notes: Option<String>,
    pub counted_by_name: Option<String>,
    pub posted_at: DateTime<Utc>,
    pub item_count: i64,
    /// products whose count differed from the system
    pub items_with_variance: i64,
    /// sum of variances (units can differ between products: a rough indicator only)
    pub net_variance: Decimal,
    /// counted − system, valued at each product's cost price when posted (base currency)
    pub variance_value: Decimal,
}

#[derive(Debug, Serialize)]
pub struct StockCount {
    #[serde(flatten)]
    pub count: StockCountRow,
    pub items: Vec<StockCountItem>,
}
