use rust_decimal::Decimal;
use sqlx::{Error, PgPool, Row};
use uuid::Uuid;

use crate::models::cash_register::*;

#[derive(Debug)]
pub enum CashRegisterError {
    Database(Error),
    NotFound,
    InvalidRequest,
    InvalidAmount,
    InsufficientCash,
    RegisterInactive,
    /// a register cannot be switched off while its shift is open
    RegisterShiftOpen,
    RegisterAlreadyExists,
    SessionAlreadyOpen,
    SessionNotOpen,
    SessionNotClosed,
    IdempotencyConflict,
    /// a count is needed for this currency before the till can be closed
    CurrencyCountRequired(String),
    CurrencyNotAccepted(String),
}

use crate::models::cash_register::{CurrencyCash, SessionCurrency};

/// All cash that went through a session in one currency.
pub(crate) async fn cash_in_currency(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    session_id: i64,
    currency: &str,
) -> Result<CurrencyCash, CashRegisterError> {
    let r = sqlx::query(
        r#"
        SELECT
            CASE WHEN $3::char(3) = c.default_currency THEN s.opening_float
                 ELSE COALESCE((SELECT x.opening_float FROM cash_session_currencies x
                                WHERE x.session_id = s.id AND x.currency_code = $3::char(3)), 0) END AS opening,
            COALESCE((SELECT SUM(p.amount) FROM sale_payments p WHERE p.company_id=s.company_id AND p.cash_session_id=s.id
                AND p.payment_method='cash' AND p.currency_code=$3::char(3)),0) AS sales,
            COALESCE((SELECT SUM(r.amount) FROM sale_refunds r WHERE r.company_id=s.company_id AND r.cash_session_id=s.id
                AND r.payment_method='cash' AND r.currency_code=$3::char(3)),0) AS refunds,
            COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.company_id=s.company_id AND cp.cash_session_id=s.id
                AND cp.payment_method='cash' AND cp.currency_code=$3::char(3)),0) AS customer_receipts,
            COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.company_id=s.company_id AND sp.cash_session_id=s.id
                AND sp.payment_method='cash' AND sp.currency_code=$3::char(3)),0) AS supplier_payments,
            COALESCE((SELECT SUM(r.amount) FROM customer_payment_reversals r WHERE r.company_id=s.company_id AND r.cash_session_id=s.id
                AND r.payment_method='cash' AND r.currency_code=$3::char(3)),0) AS customer_payment_reversals,
            COALESCE((SELECT SUM(r.amount) FROM supplier_payment_reversals r WHERE r.company_id=s.company_id AND r.cash_session_id=s.id
                AND r.payment_method='cash' AND r.currency_code=$3::char(3)),0) AS supplier_payment_reversals,
            COALESCE((SELECT SUM(lp.amount) FROM layby_payments lp WHERE lp.company_id=s.company_id AND lp.cash_session_id=s.id
                AND lp.kind='payment' AND lp.payment_method='cash' AND lp.currency_code=$3::char(3)),0) AS layby_payments,
            COALESCE((SELECT SUM(lp.amount) FROM layby_payments lp WHERE lp.company_id=s.company_id AND lp.cash_session_id=s.id
                AND lp.kind='refund' AND lp.payment_method='cash' AND lp.currency_code=$3::char(3)),0) AS layby_refunds,
            COALESCE((SELECT SUM(m.amount) FILTER (WHERE m.movement_type='cash_in') FROM cash_movements m
                WHERE m.company_id=s.company_id AND m.register_session_id=s.id AND m.currency_code=$3::char(3)),0) AS cash_in,
            COALESCE((SELECT SUM(m.amount) FILTER (WHERE m.movement_type='cash_out') FROM cash_movements m
                WHERE m.company_id=s.company_id AND m.register_session_id=s.id AND m.currency_code=$3::char(3)),0) AS cash_out,
            COALESCE((SELECT SUM(m.amount) FILTER (WHERE m.movement_type='paid_out') FROM cash_movements m
                WHERE m.company_id=s.company_id AND m.register_session_id=s.id AND m.currency_code=$3::char(3)),0) AS paid_out,
            COALESCE((SELECT SUM(m.amount) FILTER (WHERE m.movement_type='cash_drop') FROM cash_movements m
                WHERE m.company_id=s.company_id AND m.register_session_id=s.id AND m.currency_code=$3::char(3)),0) AS drops
        FROM cash_register_sessions s JOIN companies c ON c.id = s.company_id
        WHERE s.id = $1 AND s.company_id = $2
        "#,
    )
    .bind(session_id)
    .bind(company_id)
    .bind(currency)
    .fetch_optional(&mut *conn)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::NotFound)?;
    let g = |k: &str| r.try_get::<Decimal, _>(k).map_err(CashRegisterError::Database);
    let mut c = CurrencyCash {
        currency_code: currency.to_string(),
        opening_float: g("opening")?,
        total_cash_sales: g("sales")?,
        total_cash_refunds: g("refunds")?,
        total_customer_receipts: g("customer_receipts")?,
        total_supplier_payments: g("supplier_payments")?,
        total_customer_payment_reversals: g("customer_payment_reversals")?,
        total_supplier_payment_reversals: g("supplier_payment_reversals")?,
        total_cash_in: g("cash_in")?,
        total_cash_out: g("cash_out")?,
        total_paid_out: g("paid_out")?,
        total_cash_drops: g("drops")?,
        total_layby_payments: g("layby_payments")?,
        total_layby_refunds: g("layby_refunds")?,
        calculated_expected_cash: Decimal::ZERO,
    };
    c.calculated_expected_cash = c.opening_float + c.total_cash_sales + c.total_customer_receipts
        - c.total_cash_refunds - c.total_supplier_payments - c.total_customer_payment_reversals
        + c.total_supplier_payment_reversals + c.total_cash_in - c.total_cash_out - c.total_paid_out - c.total_cash_drops
        + c.total_layby_payments - c.total_layby_refunds;
    Ok(c)
}

async fn base_currency(conn: &mut sqlx::PgConnection, company_id: Uuid) -> Result<String, CashRegisterError> {
    sqlx::query_scalar("SELECT btrim(default_currency)::text FROM companies WHERE id=$1")
        .bind(company_id).fetch_one(&mut *conn).await.map_err(CashRegisterError::Database)
}

/// Currencies other than the shop's own that a session holds: a float, or any cash moved in them.
async fn other_currencies(conn: &mut sqlx::PgConnection, company_id: Uuid, session_id: i64) -> Result<Vec<String>, CashRegisterError> {
    sqlx::query_scalar(
        r#"SELECT DISTINCT btrim(cur)::text FROM (
            SELECT currency_code cur FROM cash_session_currencies WHERE company_id=$1 AND session_id=$2
            UNION SELECT currency_code FROM sale_payments WHERE company_id=$1 AND cash_session_id=$2 AND payment_method='cash'
            UNION SELECT currency_code FROM sale_refunds WHERE company_id=$1 AND cash_session_id=$2 AND payment_method='cash'
            UNION SELECT currency_code FROM cash_movements WHERE company_id=$1 AND register_session_id=$2
        ) x WHERE cur <> (SELECT default_currency FROM companies WHERE id=$1) ORDER BY 1"#,
    )
    .bind(company_id).bind(session_id).fetch_all(&mut *conn).await.map_err(CashRegisterError::Database)
}

/// A currency the shop accepts (normalised), or the shop's own when absent.
async fn accepted_currency(conn: &mut sqlx::PgConnection, company_id: Uuid, code: Option<&str>) -> Result<String, CashRegisterError> {
    let base = base_currency(conn, company_id).await?;
    let code = match code.map(|c| c.trim().to_uppercase()).filter(|c| !c.is_empty()) { None => return Ok(base), Some(c) => c };
    if code == base { return Ok(base); }
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM company_currencies WHERE company_id=$1 AND currency_code=$2 AND is_active)")
        .bind(company_id).bind(&code).fetch_one(&mut *conn).await.map_err(CashRegisterError::Database)?;
    if ok { Ok(code) } else { Err(CashRegisterError::CurrencyNotAccepted(code)) }
}

fn valid_amount(value: Decimal) -> bool {
    value >= Decimal::ZERO
        && value.scale() <= 4
        && value.abs() < Decimal::from(1_000_000_000_000_000_i64)
}

fn normalize(value: Option<String>) -> Option<String> {
    value.and_then(|v| {
        let v = v.trim().to_string();
        if v.is_empty() { None } else { Some(v) }
    })
}

async fn load_register(
    db: &PgPool,
    company_id: Uuid,
    register_id: i64,
) -> Result<CashRegister, CashRegisterError> {
    let row = sqlx::query(
        r#"
        SELECT id, location_id, code, name, is_active,
               created_at, updated_at
        FROM cash_registers
        WHERE id = $1 AND company_id = $2
        "#,
    )
    .bind(register_id)
    .bind(company_id)
    .fetch_optional(db)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::NotFound)?;

    Ok(CashRegister {
        id: row.try_get("id").map_err(CashRegisterError::Database)?,
        location_id: row
            .try_get("location_id")
            .map_err(CashRegisterError::Database)?,
        code: row.try_get("code").map_err(CashRegisterError::Database)?,
        name: row.try_get("name").map_err(CashRegisterError::Database)?,
        is_active: row
            .try_get("is_active")
            .map_err(CashRegisterError::Database)?,
        created_at: row
            .try_get("created_at")
            .map_err(CashRegisterError::Database)?,
        updated_at: row
            .try_get("updated_at")
            .map_err(CashRegisterError::Database)?,
    })
}

async fn load_session(
    db: &PgPool,
    company_id: Uuid,
    session_id: i64,
) -> Result<CashRegisterSession, CashRegisterError> {
    let row = sqlx::query(
        r#"
        SELECT
            id, register_id, location_id, status,
            opening_float, opening_notes,
            opened_by, opened_at,
            closed_by, closed_at,
            expected_cash, closing_cash_count, cash_variance,
            closing_notes, version
        FROM cash_register_sessions
        WHERE id = $1 AND company_id = $2
        "#,
    )
    .bind(session_id)
    .bind(company_id)
    .fetch_optional(db)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::NotFound)?;

    Ok(CashRegisterSession {
        id: row.try_get("id").map_err(CashRegisterError::Database)?,
        register_id: row
            .try_get("register_id")
            .map_err(CashRegisterError::Database)?,
        location_id: row
            .try_get("location_id")
            .map_err(CashRegisterError::Database)?,
        status: row.try_get("status").map_err(CashRegisterError::Database)?,
        opening_float: row
            .try_get("opening_float")
            .map_err(CashRegisterError::Database)?,
        opening_notes: row
            .try_get("opening_notes")
            .map_err(CashRegisterError::Database)?,
        opened_by: row
            .try_get("opened_by")
            .map_err(CashRegisterError::Database)?,
        opened_at: row
            .try_get("opened_at")
            .map_err(CashRegisterError::Database)?,
        closed_by: row
            .try_get("closed_by")
            .map_err(CashRegisterError::Database)?,
        closed_at: row
            .try_get("closed_at")
            .map_err(CashRegisterError::Database)?,
        expected_cash: row
            .try_get("expected_cash")
            .map_err(CashRegisterError::Database)?,
        closing_cash_count: row
            .try_get("closing_cash_count")
            .map_err(CashRegisterError::Database)?,
        cash_variance: row
            .try_get("cash_variance")
            .map_err(CashRegisterError::Database)?,
        closing_notes: row
            .try_get("closing_notes")
            .map_err(CashRegisterError::Database)?,
        version: row
            .try_get("version")
            .map_err(CashRegisterError::Database)?,
        currencies: sqlx::query(
            "SELECT btrim(currency_code)::text currency_code, opening_float, expected_cash, closing_cash_count, cash_variance
             FROM cash_session_currencies WHERE company_id=$1 AND session_id=$2 ORDER BY currency_code",
        )
        .bind(company_id)
        .bind(session_id)
        .fetch_all(db)
        .await
        .map_err(CashRegisterError::Database)?
        .into_iter()
        .map(|r| -> Result<SessionCurrency, CashRegisterError> {
            Ok(SessionCurrency {
                currency_code: r.try_get("currency_code").map_err(CashRegisterError::Database)?,
                opening_float: r.try_get("opening_float").map_err(CashRegisterError::Database)?,
                expected_cash: r.try_get("expected_cash").map_err(CashRegisterError::Database)?,
                closing_cash_count: r.try_get("closing_cash_count").map_err(CashRegisterError::Database)?,
                cash_variance: r.try_get("cash_variance").map_err(CashRegisterError::Database)?,
            })
        })
        .collect::<Result<Vec<_>, _>>()?,
    })
}

pub async fn create_register(
    db: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    request: CreateCashRegisterRequest,
) -> Result<CashRegister, CashRegisterError> {
    let code = request.code.trim().to_uppercase();
    let name = request.name.trim().to_string();

    if code.is_empty() || name.is_empty() || code.len() > 30 || name.len() > 100 {
        return Err(CashRegisterError::InvalidRequest);
    }

    let register_id = sqlx::query_scalar::<_, i64>(
        r#"
        INSERT INTO cash_registers (
            company_id, location_id, code, name, created_by
        )
        SELECT $1, id, $3, $4, $5
        FROM inventory_locations
        WHERE id = $2
          AND company_id = $1
          AND is_active = TRUE
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(request.location_id)
    .bind(&code)
    .bind(&name)
    .bind(user_id)
    .fetch_optional(db)
    .await
    .map_err(|error| {
        if let Error::Database(db_error) = &error {
            if db_error.code().as_deref() == Some("23505") {
                return CashRegisterError::RegisterAlreadyExists;
            }
        }
        CashRegisterError::Database(error)
    })?
    .ok_or(CashRegisterError::NotFound)?;

    load_register(db, company_id, register_id).await
}

/// Switches a cash register off (no new shifts; it stays in reports and history) or back on.
/// Not while its shift is open: close the shift first.
pub async fn set_register_active(
    db: &PgPool,
    company_id: Uuid,
    register_id: i64,
    active: bool,
) -> Result<CashRegister, CashRegisterError> {
    let mut tx = db.begin().await.map_err(CashRegisterError::Database)?;
    let found: Option<bool> = sqlx::query_scalar("SELECT is_active FROM cash_registers WHERE id = $1 AND company_id = $2 FOR UPDATE")
        .bind(register_id)
        .bind(company_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(CashRegisterError::Database)?;
    if found.is_none() {
        return Err(CashRegisterError::NotFound);
    }
    if !active {
        let open: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM cash_register_sessions WHERE company_id = $1 AND register_id = $2 AND status = 'open')",
        )
        .bind(company_id)
        .bind(register_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(CashRegisterError::Database)?;
        if open {
            return Err(CashRegisterError::RegisterShiftOpen);
        }
    }
    sqlx::query("UPDATE cash_registers SET is_active = $3, updated_at = NOW() WHERE id = $1 AND company_id = $2")
        .bind(register_id)
        .bind(company_id)
        .bind(active)
        .execute(&mut *tx)
        .await
        .map_err(CashRegisterError::Database)?;
    tx.commit().await.map_err(CashRegisterError::Database)?;
    load_register(db, company_id, register_id).await
}

pub async fn list_registers(
    db: &PgPool,
    company_id: Uuid,
    location_id: Option<i64>,
    branches: Option<Vec<i64>>,
) -> Result<Vec<CashRegister>, CashRegisterError> {
    let rows = sqlx::query(
        r#"
        SELECT id, location_id, code, name, is_active,
               created_at, updated_at
        FROM cash_registers
        WHERE company_id = $1
          AND ($2::BIGINT IS NULL OR location_id = $2)
          AND ($3::BIGINT[] IS NULL OR location_id = ANY($3))
        ORDER BY location_id, name
        "#,
    )
    .bind(company_id)
    .bind(location_id)
    .bind(branches)
    .fetch_all(db)
    .await
    .map_err(CashRegisterError::Database)?;

    rows.into_iter()
        .map(|row| {
            Ok(CashRegister {
                id: row.try_get("id").map_err(CashRegisterError::Database)?,
                location_id: row
                    .try_get("location_id")
                    .map_err(CashRegisterError::Database)?,
                code: row.try_get("code").map_err(CashRegisterError::Database)?,
                name: row.try_get("name").map_err(CashRegisterError::Database)?,
                is_active: row
                    .try_get("is_active")
                    .map_err(CashRegisterError::Database)?,
                created_at: row
                    .try_get("created_at")
                    .map_err(CashRegisterError::Database)?,
                updated_at: row
                    .try_get("updated_at")
                    .map_err(CashRegisterError::Database)?,
            })
        })
        .collect()
}

pub async fn open_session(
    db: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    register_id: i64,
    request: OpenCashSessionRequest,
) -> Result<CashRegisterSession, CashRegisterError> {
    if !valid_amount(request.opening_float) || request.currency_floats.iter().any(|f| !valid_amount(f.amount)) {
        return Err(CashRegisterError::InvalidAmount);
    }

    let mut tx = db.begin().await.map_err(CashRegisterError::Database)?;

    let register = sqlx::query(
        r#"
        SELECT id, is_active
        FROM cash_registers
        WHERE id = $1 AND company_id = $2
        FOR UPDATE
        "#,
    )
    .bind(register_id)
    .bind(company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::NotFound)?;

    let active: bool = register
        .try_get("is_active")
        .map_err(CashRegisterError::Database)?;

    if !active {
        return Err(CashRegisterError::RegisterInactive);
    }

    let location_id: i64 = sqlx::query_scalar(
        "SELECT location_id FROM cash_registers WHERE id = $1 AND company_id = $2",
    )
    .bind(register_id)
    .bind(company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?;

    let session_id = sqlx::query_scalar::<_, i64>(
        r#"
        INSERT INTO cash_register_sessions (
            company_id, register_id, location_id,
            opening_float, opening_notes, opened_by
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(register_id)
    .bind(location_id)
    .bind(request.opening_float)
    .bind(normalize(request.opening_notes))
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        if let Error::Database(db_error) = &error {
            if db_error.code().as_deref() == Some("23505") {
                return CashRegisterError::SessionAlreadyOpen;
            }
        }
        CashRegisterError::Database(error)
    })?;

    let base = base_currency(&mut tx, company_id).await?;
    for f in &request.currency_floats {
        let code = accepted_currency(&mut tx, company_id, Some(&f.currency_code)).await?;
        if code == base {
            return Err(CashRegisterError::InvalidRequest);
        }
        sqlx::query("INSERT INTO cash_session_currencies (company_id, session_id, currency_code, opening_float) VALUES ($1,$2,$3,$4)")
            .bind(company_id).bind(session_id).bind(&code).bind(f.amount)
            .execute(&mut *tx).await.map_err(CashRegisterError::Database)?;
    }

    tx.commit().await.map_err(CashRegisterError::Database)?;

    load_session(db, company_id, session_id).await
}

pub async fn get_session(
    db: &PgPool,
    company_id: Uuid,
    session_id: i64,
) -> Result<CashRegisterSession, CashRegisterError> {
    load_session(db, company_id, session_id).await
}

pub async fn get_open_session(
    db: &PgPool,
    company_id: Uuid,
    register_id: i64,
) -> Result<CashRegisterSession, CashRegisterError> {
    let id = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT id
        FROM cash_register_sessions
        WHERE company_id = $1
          AND register_id = $2
          AND status = 'open'
        "#,
    )
    .bind(company_id)
    .bind(register_id)
    .fetch_optional(db)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::SessionNotOpen)?;

    load_session(db, company_id, id).await
}

pub(crate) async fn current_cash_balance(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    session_id: i64,
) -> Result<Decimal, CashRegisterError> {
    let base = base_currency(tx, company_id).await?;
    current_cash_balance_in(tx, company_id, session_id, &base).await
}

/// Cash available in an open session, in one currency.
pub(crate) async fn current_cash_balance_in(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    session_id: i64,
    currency: &str,
) -> Result<Decimal, CashRegisterError> {
    let open: Option<String> = sqlx::query_scalar("SELECT status FROM cash_register_sessions WHERE id=$1 AND company_id=$2")
        .bind(session_id).bind(company_id).fetch_optional(&mut **tx).await.map_err(CashRegisterError::Database)?;
    if open.as_deref() != Some("open") {
        return Err(CashRegisterError::SessionNotOpen);
    }
    Ok(cash_in_currency(tx, company_id, session_id, currency).await?.calculated_expected_cash)
}

pub async fn create_movement(
    db: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    session_id: i64,
    request: CashMovementRequest,
) -> Result<CashMovement, CashRegisterError> {
    if !["cash_in", "cash_out", "paid_out", "cash_drop"].contains(&request.movement_type.as_str()) {
        return Err(CashRegisterError::InvalidRequest);
    }

    if request.amount <= Decimal::ZERO || !valid_amount(request.amount) {
        return Err(CashRegisterError::InvalidAmount);
    }

    let legacy_fingerprint = format!(
        "{}|{}|{}|{}",
        request.movement_type,
        request.amount,
        request.reference.as_deref().unwrap_or(""),
        request.notes.as_deref().unwrap_or("")
    );
    let fingerprint = format!("session:{}|{}", session_id, legacy_fingerprint);

    let mut tx = db.begin().await.map_err(CashRegisterError::Database)?;

    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("{}:{}", company_id, request.idempotency_key))
        .execute(&mut *tx)
        .await
        .map_err(CashRegisterError::Database)?;

    if let Some(row) = sqlx::query(
        r#"
        SELECT id, register_session_id, movement_type, amount,
               reference, notes, created_by, created_at,
               request_fingerprint, btrim(currency_code)::text currency_code
        FROM cash_movements
        WHERE company_id = $1 AND idempotency_key = $2
        "#,
    )
    .bind(company_id)
    .bind(request.idempotency_key)
    .fetch_optional(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?
    {
        let stored: String = row
            .try_get("request_fingerprint")
            .map_err(CashRegisterError::Database)?;
        let stored_session_id: i64 = row
            .try_get("register_session_id")
            .map_err(CashRegisterError::Database)?;

        if stored_session_id != session_id
            || (stored != fingerprint && stored != legacy_fingerprint)
        {
            return Err(CashRegisterError::IdempotencyConflict);
        }

        let movement = CashMovement {
            id: row.try_get("id").map_err(CashRegisterError::Database)?,
            register_session_id: row
                .try_get("register_session_id")
                .map_err(CashRegisterError::Database)?,
            movement_type: row
                .try_get("movement_type")
                .map_err(CashRegisterError::Database)?,
            currency_code: row.try_get("currency_code").map_err(CashRegisterError::Database)?,
            amount: row.try_get("amount").map_err(CashRegisterError::Database)?,
            reference: row
                .try_get("reference")
                .map_err(CashRegisterError::Database)?,
            notes: row.try_get("notes").map_err(CashRegisterError::Database)?,
            created_by: row
                .try_get("created_by")
                .map_err(CashRegisterError::Database)?,
            created_at: row
                .try_get("created_at")
                .map_err(CashRegisterError::Database)?,
        };

        tx.commit().await.map_err(CashRegisterError::Database)?;
        return Ok(movement);
    }

    let status = sqlx::query_scalar::<_, String>(
        r#"
        SELECT status
        FROM cash_register_sessions
        WHERE id = $1 AND company_id = $2
        FOR UPDATE
        "#,
    )
    .bind(session_id)
    .bind(company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::NotFound)?;

    if status != "open" {
        return Err(CashRegisterError::SessionNotOpen);
    }

    let currency = accepted_currency(&mut tx, company_id, request.currency_code.as_deref()).await?;

    if ["cash_out", "paid_out", "cash_drop"].contains(&request.movement_type.as_str()) {
        let available = current_cash_balance_in(&mut tx, company_id, session_id, &currency).await?;
        if available < request.amount {
            return Err(CashRegisterError::InsufficientCash);
        }
    }

    let row = sqlx::query(
        r#"
        INSERT INTO cash_movements (
            company_id, register_session_id, movement_type,
            amount, reference, notes, idempotency_key,
            request_fingerprint, created_by, currency_code
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING id, register_session_id, movement_type, amount,
                  reference, notes, created_by, created_at, btrim(currency_code)::text currency_code
        "#,
    )
    .bind(company_id)
    .bind(session_id)
    .bind(&request.movement_type)
    .bind(request.amount)
    .bind(normalize(request.reference))
    .bind(normalize(request.notes))
    .bind(request.idempotency_key)
    .bind(fingerprint)
    .bind(user_id)
    .bind(&currency)
    .fetch_one(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?;

    let movement = CashMovement {
        id: row.try_get("id").map_err(CashRegisterError::Database)?,
        register_session_id: row
            .try_get("register_session_id")
            .map_err(CashRegisterError::Database)?,
        movement_type: row
            .try_get("movement_type")
            .map_err(CashRegisterError::Database)?,
        currency_code: row.try_get("currency_code").map_err(CashRegisterError::Database)?,
        amount: row.try_get("amount").map_err(CashRegisterError::Database)?,
        reference: row
            .try_get("reference")
            .map_err(CashRegisterError::Database)?,
        notes: row.try_get("notes").map_err(CashRegisterError::Database)?,
        created_by: row
            .try_get("created_by")
            .map_err(CashRegisterError::Database)?,
        created_at: row
            .try_get("created_at")
            .map_err(CashRegisterError::Database)?,
    };

    tx.commit().await.map_err(CashRegisterError::Database)?;

    Ok(movement)
}

pub async fn close_session(
    db: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    session_id: i64,
    request: CloseCashSessionRequest,
) -> Result<CashRegisterSession, CashRegisterError> {
    if !valid_amount(request.closing_cash_count) {
        return Err(CashRegisterError::InvalidAmount);
    }

    let mut tx = db.begin().await.map_err(CashRegisterError::Database)?;

    let status = sqlx::query_scalar::<_, String>(
        r#"
        SELECT status
        FROM cash_register_sessions
        WHERE id = $1 AND company_id = $2
        FOR UPDATE
        "#,
    )
    .bind(session_id)
    .bind(company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?
    .ok_or(CashRegisterError::NotFound)?;

    if status != "open" {
        return Err(CashRegisterError::SessionNotOpen);
    }

    let base = base_currency(&mut tx, company_id).await?;
    let own = cash_in_currency(&mut tx, company_id, session_id, &base).await?;
    let expected = own.calculated_expected_cash;
    let variance = request.closing_cash_count - expected;

    if expected < Decimal::ZERO {
        return Err(CashRegisterError::InvalidRequest);
    }

    // every other currency the till held must be counted too
    for code in other_currencies(&mut tx, company_id, session_id).await? {
        let counted = request
            .currency_counts
            .iter()
            .find(|c| c.currency_code.trim().eq_ignore_ascii_case(&code))
            .ok_or_else(|| CashRegisterError::CurrencyCountRequired(code.clone()))?;
        if !valid_amount(counted.amount) {
            return Err(CashRegisterError::InvalidAmount);
        }
        let cash = cash_in_currency(&mut tx, company_id, session_id, &code).await?;
        sqlx::query(
            "INSERT INTO cash_session_currencies (company_id, session_id, currency_code, opening_float, expected_cash, closing_cash_count, cash_variance)
             VALUES ($1,$2,$3,0,$4,$5,$6)
             ON CONFLICT (session_id, currency_code) DO UPDATE SET expected_cash=$4, closing_cash_count=$5, cash_variance=$6",
        )
        .bind(company_id).bind(session_id).bind(&code)
        .bind(cash.calculated_expected_cash).bind(counted.amount).bind(counted.amount - cash.calculated_expected_cash)
        .execute(&mut *tx).await.map_err(CashRegisterError::Database)?;
    }

    sqlx::query(
        r#"
        UPDATE cash_register_sessions
        SET status = 'closed',
            closed_by = $1,
            closed_at = NOW(),
            expected_cash = $2,
            closing_cash_count = $3,
            cash_variance = $4,
            closing_notes = $5,
            version = version + 1
        WHERE id = $6 AND company_id = $7
        "#,
    )
    .bind(user_id)
    .bind(expected)
    .bind(request.closing_cash_count)
    .bind(variance)
    .bind(normalize(request.closing_notes))
    .bind(session_id)
    .bind(company_id)
    .execute(&mut *tx)
    .await
    .map_err(CashRegisterError::Database)?;

    tx.commit().await.map_err(CashRegisterError::Database)?;

    load_session(db, company_id, session_id).await
}

pub async fn get_session_summary(
    db: &PgPool,
    company_id: Uuid,
    session_id: i64,
) -> Result<CashSessionSummary, CashRegisterError> {
    let session = load_session(db, company_id, session_id).await?;
    let mut conn = db.acquire().await.map_err(CashRegisterError::Database)?;
    let base = base_currency(&mut conn, company_id).await?;
    let own = cash_in_currency(&mut conn, company_id, session_id, &base).await?;
    let mut currencies = Vec::new();
    for code in other_currencies(&mut conn, company_id, session_id).await? {
        currencies.push(cash_in_currency(&mut conn, company_id, session_id, &code).await?);
    }

    Ok(CashSessionSummary {
        session,
        total_cash_sales: own.total_cash_sales,
        total_cash_refunds: own.total_cash_refunds,
        total_customer_receipts: own.total_customer_receipts,
        total_supplier_payments: own.total_supplier_payments,
        total_customer_payment_reversals: own.total_customer_payment_reversals,
        total_supplier_payment_reversals: own.total_supplier_payment_reversals,
        total_cash_in: own.total_cash_in,
        total_cash_out: own.total_cash_out,
        total_paid_out: own.total_paid_out,
        total_cash_drops: own.total_cash_drops,
        total_layby_payments: own.total_layby_payments,
        total_layby_refunds: own.total_layby_refunds,
        calculated_expected_cash: own.calculated_expected_cash,
        currencies,
    })
}

pub async fn list_movements(
    db: &PgPool,
    company_id: Uuid,
    session_id: i64,
) -> Result<Vec<CashMovement>, CashRegisterError> {
    load_session(db, company_id, session_id).await?;

    let rows = sqlx::query(
        r#"
        SELECT id, register_session_id, movement_type, amount,
               reference, notes, created_by, created_at, btrim(currency_code)::text currency_code
        FROM cash_movements
        WHERE company_id = $1 AND register_session_id = $2
        ORDER BY created_at DESC, id DESC
        "#,
    )
    .bind(company_id)
    .bind(session_id)
    .fetch_all(db)
    .await
    .map_err(CashRegisterError::Database)?;

    rows.into_iter()
        .map(|row| {
            Ok(CashMovement {
                id: row.try_get("id").map_err(CashRegisterError::Database)?,
                register_session_id: row
                    .try_get("register_session_id")
                    .map_err(CashRegisterError::Database)?,
                movement_type: row
                    .try_get("movement_type")
                    .map_err(CashRegisterError::Database)?,
                currency_code: row.try_get("currency_code").map_err(CashRegisterError::Database)?,
                amount: row.try_get("amount").map_err(CashRegisterError::Database)?,
                reference: row
                    .try_get("reference")
                    .map_err(CashRegisterError::Database)?,
                notes: row.try_get("notes").map_err(CashRegisterError::Database)?,
                created_by: row
                    .try_get("created_by")
                    .map_err(CashRegisterError::Database)?,
                created_at: row
                    .try_get("created_at")
                    .map_err(CashRegisterError::Database)?,
            })
        })
        .collect()
}
