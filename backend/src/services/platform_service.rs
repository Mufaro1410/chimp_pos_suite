//! Running one server for many shops: the operator's view of every shop, and suspending or restoring
//! one. Used by the `shops` command (chimpPOS_backend shops …), which needs access to the server
//! itself; there is deliberately no web endpoint for it.
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Debug, sqlx::FromRow)]
pub struct ShopRow {
    pub id: Uuid,
    pub name: String,
    pub status: String,
    pub status_reason: Option<String>,
    pub created_at: DateTime<Utc>,
    pub owner_email: Option<String>,
    pub users: i64,
    pub sales_30_days: i64,
    pub last_sale_at: Option<DateTime<Utc>>,
}

/// Every shop, newest first; `search` matches the name, the ID or the owner's email.
pub async fn list(db: &PgPool, search: Option<&str>) -> Result<Vec<ShopRow>, sqlx::Error> {
    sqlx::query_as(
        "SELECT c.id, c.name, c.status, c.status_reason, c.created_at, \
           (SELECT u.email FROM users u JOIN user_roles ur ON ur.user_id = u.id AND ur.company_id = u.company_id \
              JOIN roles r ON r.id = ur.role_id WHERE u.company_id = c.id AND r.role_key = 'owner' ORDER BY u.created_at LIMIT 1) AS owner_email, \
           (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.status = 'active') AS users, \
           (SELECT COUNT(*) FROM sales s WHERE s.company_id = c.id AND s.status = 'completed' AND s.completed_at > NOW() - INTERVAL '30 days') AS sales_30_days, \
           (SELECT MAX(s.completed_at) FROM sales s WHERE s.company_id = c.id AND s.status = 'completed') AS last_sale_at \
         FROM companies c \
         WHERE $1::text IS NULL OR c.name ILIKE '%' || $1 || '%' OR c.id::text = $1 \
            OR EXISTS (SELECT 1 FROM users u WHERE u.company_id = c.id AND u.email ILIKE '%' || $1 || '%') \
         ORDER BY c.created_at DESC",
    )
    .bind(search.map(str::trim).filter(|s| !s.is_empty()))
    .fetch_all(db)
    .await
}

/// Suspends a shop: nobody in it can sign in, every session ends at once (access tokens are refused
/// on their next request), and its phones and desktops stop syncing. Its data is kept.
pub async fn suspend(db: &PgPool, id: Uuid, reason: Option<&str>) -> Result<bool, sqlx::Error> {
    let mut tx = db.begin().await?;
    let n = sqlx::query(
        "UPDATE companies SET status = 'suspended', status_reason = $2, status_changed_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .bind(reason.map(str::trim).filter(|s| !s.is_empty()))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    sqlx::query(
        "UPDATE refresh_tokens SET revoked_at = NOW(), revoked_reason = 'shop_suspended' WHERE company_id = $1 AND revoked_at IS NULL",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(n > 0)
}

/// Restores a suspended shop; its people sign in again.
pub async fn resume(db: &PgPool, id: Uuid) -> Result<bool, sqlx::Error> {
    let n = sqlx::query(
        "UPDATE companies SET status = 'active', status_reason = NULL, status_changed_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .execute(db)
    .await?
    .rows_affected();
    Ok(n > 0)
}
