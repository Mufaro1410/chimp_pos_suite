use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct TransferItemRequest {
    pub variant_id: i64,
    pub quantity: Decimal,
}

#[derive(Debug, Deserialize)]
pub struct CreateTransferRequest {
    pub from_location_id: i64,
    pub to_location_id: i64,
    pub notes: Option<String>,
    pub items: Vec<TransferItemRequest>,
    pub idempotency_key: Uuid,
    /// Send and receive in one step (a move within one building).
    #[serde(default)]
    pub receive_now: bool,
}

#[derive(Debug, Deserialize)]
pub struct ReceivedItem {
    pub item_id: i64,
    pub quantity_received: Decimal,
}

#[derive(Debug, Deserialize)]
pub struct ReceiveTransferRequest {
    pub expected_version: i32,
    /// What arrived per line; lines left out arrived in full.
    #[serde(default)]
    pub items: Vec<ReceivedItem>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CancelTransferRequest {
    pub expected_version: i32,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct TransferQuery {
    pub status: Option<String>,
    pub location_id: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    /// Set by the server: the branches the signed-in user works at (None: every branch).
    #[serde(skip)]
    pub branches: Option<Vec<i64>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StockTransferItem {
    pub id: i64,
    pub variant_id: i64,
    pub product_name: String,
    pub variant_name: String,
    pub sku: Option<String>,
    pub unit_code: String,
    pub quantity_sent: Decimal,
    pub quantity_received: Option<Decimal>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StockTransferRow {
    pub id: i64,
    pub transfer_number: i64,
    pub from_location_id: i64,
    pub from_location_name: String,
    pub to_location_id: i64,
    pub to_location_name: String,
    pub status: String,
    pub notes: Option<String>,
    pub sent_by_name: Option<String>,
    pub sent_at: DateTime<Utc>,
    pub received_by_name: Option<String>,
    pub received_at: Option<DateTime<Utc>>,
    pub receive_notes: Option<String>,
    pub cancelled_by_name: Option<String>,
    pub cancelled_at: Option<DateTime<Utc>>,
    pub cancel_reason: Option<String>,
    pub version: i32,
    pub item_count: i64,
    pub quantity_sent: Decimal,
    pub quantity_short: Decimal,
}

#[derive(Debug, Serialize)]
pub struct StockTransfer {
    #[serde(flatten)]
    pub transfer: StockTransferRow,
    pub items: Vec<StockTransferItem>,
}
