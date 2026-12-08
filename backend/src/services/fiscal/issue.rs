//! Building, numbering and signing fiscal receipts inside the business transaction.
use std::collections::BTreeMap;

use chrono::NaiveDateTime;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sqlx::{Postgres, Row, Transaction};
use uuid::Uuid;

use super::{ApplicableTax, DEVICE_COLUMNS, Device, FiscalError, applicable_taxes, money_type, num, signing, tax_id_for};

type Tx<'a> = Transaction<'a, Postgres>;

/// One receipt line before it is turned into FDMS JSON.
struct Line {
    kind: &'static str,
    name: String,
    price: Decimal,
    qty: Decimal,
    total: Decimal,
    code: String,
    percent: Decimal,
    exempt: bool,
    /// Exclusive pricing only: the VAT already computed for this line.
    tax: Decimal,
}

struct Draft {
    receipt_type: &'static str,
    source_type: &'static str,
    source_id: i64,
    sale_id: i64,
    currency: String,
    invoice_no: String,
    inclusive: bool,
    lines: Vec<Line>,
    payments: Vec<(String, Decimal)>,
    notes: Option<String>,
    buyer: Option<Value>,
    credit_note_of: Option<Value>,
    expected_total: Decimal,
}

/// The active device of the branch a sale belongs to (None: that branch does not fiscalise).
async fn active_device(tx: &mut Tx<'_>, company: Uuid, sale_id: i64) -> Result<Option<Device>, FiscalError> {
    let sql = format!(
        "SELECT {DEVICE_COLUMNS} FROM fiscal_devices WHERE company_id=$1 AND status='active' \
         AND location_id=(SELECT location_id FROM sales WHERE id=$2 AND company_id=$1) FOR UPDATE"
    );
    Ok(sqlx::query_as::<_, Device>(sqlx::AssertSqlSafe(sql)).bind(company).bind(sale_id).fetch_optional(&mut **tx).await?)
}

async fn now_local(tx: &mut Tx<'_>, company: Uuid) -> Result<NaiveDateTime, FiscalError> {
    let tz: String = sqlx::query_scalar("SELECT timezone FROM companies WHERE id=$1").bind(company).fetch_one(&mut **tx).await?;
    let tz: chrono_tz::Tz = tz.parse().unwrap_or(chrono_tz::Africa::Harare);
    Ok(chrono::Utc::now().with_timezone(&tz).naive_local().with_nanosecond_zero())
}

trait NoNanos {
    fn with_nanosecond_zero(self) -> Self;
}
impl NoNanos for NaiveDateTime {
    fn with_nanosecond_zero(self) -> Self {
        chrono::Timelike::with_nanosecond(&self, 0).unwrap_or(self)
    }
}

struct OpenDay {
    id: i64,
    #[allow(dead_code)]
    no: i32,
    counter: i32,
    last_hash: Option<String>,
    last_local: Option<NaiveDateTime>,
}

/// The device's open fiscal day, opening the next one when none is open.
async fn open_day(tx: &mut Tx<'_>, dev: &Device, now: NaiveDateTime) -> Result<OpenDay, FiscalError> {
    let row = sqlx::query(
        "SELECT id, fiscal_day_no, status, receipt_counter, last_receipt_hash, last_receipt_local \
         FROM fiscal_days WHERE device_pk=$1 AND status <> 'closed' FOR UPDATE",
    )
    .bind(dev.id)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(r) = row {
        let status: String = r.get("status");
        if status != "open" {
            return Err(FiscalError::Invalid(format!(
                "Fiscal day {} is being closed. Finish closing it on the Fiscalisation page before selling.",
                r.get::<i32, _>("fiscal_day_no")
            )));
        }
        return Ok(OpenDay {
            id: r.get("id"),
            no: r.get("fiscal_day_no"),
            counter: r.get("receipt_counter"),
            last_hash: r.get("last_receipt_hash"),
            last_local: r.get("last_receipt_local"),
        });
    }
    let no = dev.last_fiscal_day_no + 1;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO fiscal_days (company_id, device_pk, fiscal_day_no, opened_local) VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(dev.company_id)
    .bind(dev.id)
    .bind(no)
    .bind(now)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("UPDATE fiscal_devices SET last_fiscal_day_no=$1 WHERE id=$2").bind(no).bind(dev.id).execute(&mut **tx).await?;
    Ok(OpenDay { id, no, counter: 0, last_hash: None, last_local: None })
}

fn tax_lines(d: &Draft, taxes: &[ApplicableTax]) -> Result<(Vec<Value>, Vec<signing::TaxLine>, Decimal), FiscalError> {
    let mut groups: BTreeMap<(i64, String), (Option<Decimal>, Decimal, Decimal)> = BTreeMap::new();
    for l in &d.lines {
        let tax_id = tax_id_for(taxes, l.percent, l.exempt).ok_or_else(|| {
            FiscalError::Invalid(format!(
                "“{}” uses tax category {} ({}), which the fiscal device does not accept. Change the product’s tax category.",
                l.name,
                l.code,
                if l.exempt { "exempt".to_string() } else { format!("{}%", l.percent.normalize()) }
            ))
        })?;
        let g = groups.entry((tax_id, l.code.clone())).or_insert((if l.exempt { None } else { Some(l.percent) }, Decimal::ZERO, Decimal::ZERO));
        g.1 += l.total;
        g.2 += l.tax;
    }
    let hundred = Decimal::from(100);
    let mut json_taxes = Vec::new();
    let mut sign = Vec::new();
    let mut total = Decimal::ZERO;
    for ((tax_id, code), (percent, amount, line_tax)) in groups {
        let p = percent.unwrap_or_default();
        let (tax, gross) = if d.inclusive {
            ((amount * p / (hundred + p)).round_dp(2), amount.round_dp(2))
        } else {
            (line_tax.round_dp(2), (amount + line_tax).round_dp(2))
        };
        total += gross;
        let mut t = json!({ "taxCode": code, "taxID": tax_id, "taxAmount": num(tax), "salesAmountWithTax": num(gross) });
        if let Some(p) = percent {
            t["taxPercent"] = num(p);
        }
        json_taxes.push(t);
        sign.push(signing::TaxLine { tax_id, code, percent, tax_amount: tax, sales_with_tax: gross });
    }
    Ok((json_taxes, sign, total))
}

async fn store(tx: &mut Tx<'_>, dev: &Device, d: Draft) -> Result<i64, FiscalError> {
    let now = now_local(tx, dev.company_id).await?;
    let day = open_day(tx, dev, now).await?;
    // Receipt dates may never go backwards within a day.
    let date = match day.last_local {
        Some(prev) if prev > now => prev,
        _ => now,
    };
    let taxes = applicable_taxes(&dev.applicable_taxes);
    let (json_taxes, sign_taxes, total) = tax_lines(&d, &taxes)?;
    if (total - d.expected_total.round_dp(2)).abs() > Decimal::new(1, 2) {
        return Err(FiscalError::Invalid(format!(
            "The fiscal total {total} does not match the document total {}",
            d.expected_total.round_dp(2)
        )));
    }
    let paid: Decimal = d.payments.iter().map(|p| p.1).sum();
    let mut payments = d.payments;
    if paid != total {
        // Anything not paid now is on credit (or the rounding cent goes to the first payment).
        let gap = total - paid;
        match payments.first_mut() {
            Some(p) if gap.abs() <= Decimal::new(1, 2) => p.1 += gap,
            _ => payments.push(("Credit".into(), gap)),
        }
    }
    let counter = day.counter + 1;
    let global = dev.receipt_global_no + 1;
    let device_id = i64::from(dev.device_id);
    let string = signing::receipt_string(device_id, d.receipt_type, &d.currency, global, date, total, &sign_taxes, day.last_hash.as_deref());
    let hash = signing::sha256_b64(&string);
    let key = signing::DeviceKey::from_pem(&dev.private_key_pem).map_err(FiscalError::Invalid)?;
    let signature = key.sign(&string);
    let qr = signing::qr_data(&signature);
    let link = signing::qr_link(&dev.qr_url, device_id, date, global, &qr);

    let lines: Vec<Value> = d
        .lines
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let tax_id = tax_id_for(&taxes, l.percent, l.exempt).unwrap_or_default();
            let mut v = json!({
                "receiptLineType": l.kind, "receiptLineNo": i + 1, "receiptLineHSCode": Value::Null,
                "receiptLineName": l.name.chars().take(200).collect::<String>(),
                "receiptLinePrice": num(l.price), "receiptLineQuantity": num(l.qty), "receiptLineTotal": num(l.total),
                "taxCode": l.code, "taxID": tax_id,
            });
            if !l.exempt {
                v["taxPercent"] = num(l.percent);
            }
            v
        })
        .collect();
    let mut receipt = json!({
        "receiptType": d.receipt_type,
        "receiptCurrency": d.currency,
        "receiptCounter": counter,
        "receiptGlobalNo": global,
        "invoiceNo": d.invoice_no,
        "receiptDate": signing::receipt_date(date),
        "receiptLinesTaxInclusive": d.inclusive,
        "receiptLines": lines,
        "receiptTaxes": json_taxes,
        "receiptPayments": payments.iter().map(|(m, a)| json!({"moneyTypeCode": m, "paymentAmount": num(*a)})).collect::<Vec<_>>(),
        "receiptTotal": num(total),
        "receiptPrintForm": "Receipt48",
        "receiptDeviceSignature": { "hash": hash, "signature": signature },
    });
    if let Some(n) = &d.notes {
        receipt["receiptNotes"] = json!(n.chars().take(500).collect::<String>());
    }
    if let Some(b) = d.buyer {
        receipt["buyerData"] = b;
    }
    if let Some(c) = d.credit_note_of {
        receipt["creditDebitNote"] = c;
    }

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO fiscal_receipts (company_id, device_pk, fiscal_day_id, sale_id, source_type, source_id, receipt_type, \
           currency, receipt_counter, receipt_global_no, invoice_no, receipt_local, receipt_total, payload, hash, signature, \
           qr_data, qr_link) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id",
    )
    .bind(dev.company_id)
    .bind(dev.id)
    .bind(day.id)
    .bind(d.sale_id)
    .bind(d.source_type)
    .bind(d.source_id)
    .bind(d.receipt_type)
    .bind(&d.currency)
    .bind(counter)
    .bind(global)
    .bind(&d.invoice_no)
    .bind(date)
    .bind(total)
    .bind(&receipt)
    .bind(&hash)
    .bind(&signature)
    .bind(&qr)
    .bind(&link)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("UPDATE fiscal_days SET receipt_counter=$1, last_receipt_hash=$2, last_receipt_local=$3 WHERE id=$4")
        .bind(counter)
        .bind(&hash)
        .bind(date)
        .bind(day.id)
        .execute(&mut **tx)
        .await?;
    sqlx::query("UPDATE fiscal_devices SET receipt_global_no=$1 WHERE id=$2").bind(global).bind(dev.id).execute(&mut **tx).await?;
    Ok(id)
}

struct SaleLine {
    name: String,
    qty: Decimal,
    price: Decimal,
    discount: Decimal,
    subtotal: Decimal,
    total: Decimal,
    tax: Decimal,
    code: Option<String>,
    rate: Decimal,
    exempt: bool,
}

async fn sale_lines(tx: &mut Tx<'_>, company: Uuid, sale_id: i64) -> Result<Vec<SaleLine>, FiscalError> {
    let rows = sqlx::query(
        "SELECT product_name, variant_name, quantity, unit_price, discount_amount, line_subtotal, line_total, tax_amount, \
           tax_code, tax_rate, tax_exempt FROM sale_items WHERE sale_id=$1 AND company_id=$2 ORDER BY id",
    )
    .bind(sale_id)
    .bind(company)
    .fetch_all(&mut **tx)
    .await?;
    rows.iter()
        .map(|r| {
            let product: String = r.get("product_name");
            let variant: String = r.get("variant_name");
            let code: Option<String> = r.get("tax_code");
            if code.is_none() {
                return Err(FiscalError::Invalid(
                    "This sale has no VAT information (it was started before the shop was VAT-registered). Cancel it and ring it up again.".into(),
                ));
            }
            Ok(SaleLine {
                name: if variant.eq_ignore_ascii_case("default") { product } else { format!("{product} {variant}") },
                qty: r.get("quantity"),
                price: r.get("unit_price"),
                discount: r.get("discount_amount"),
                subtotal: r.get("line_subtotal"),
                total: r.get("line_total"),
                tax: r.get("tax_amount"),
                code,
                rate: r.get("tax_rate"),
                exempt: r.get("tax_exempt"),
            })
        })
        .collect()
}

async fn buyer(tx: &mut Tx<'_>, company: Uuid, customer: Option<i64>) -> Result<Option<Value>, FiscalError> {
    let Some(id) = customer else { return Ok(None) };
    let row = sqlx::query("SELECT name, phone, email, address, tax_number FROM customers WHERE id=$1 AND company_id=$2")
        .bind(id)
        .bind(company)
        .fetch_optional(&mut **tx)
        .await?;
    let Some(r) = row else { return Ok(None) };
    // Buyer details are only sent for business customers (with a TIN).
    let tin: Option<String> = r.get("tax_number");
    let Some(tin) = tin.map(|t| t.chars().filter(char::is_ascii_digit).collect::<String>()).filter(|t| t.len() == 10) else {
        return Ok(None);
    };
    let name: String = r.get("name");
    let mut b = json!({ "buyerRegisterName": name, "buyerTradeName": name, "buyerTIN": tin });
    let phone: Option<String> = r.get("phone");
    let email: Option<String> = r.get("email");
    if phone.is_some() || email.is_some() {
        b["buyerContacts"] = json!({ "phoneNo": phone, "email": email });
    }
    let address: Option<String> = r.get("address");
    if let Some(a) = address {
        b["buyerAddress"] = json!({ "street": a });
    }
    Ok(Some(b))
}

/// Fiscalises a just-completed sale. No-op when the sale's branch has no active fiscal device.
pub async fn for_sale(tx: &mut Tx<'_>, company: Uuid, sale_id: i64) -> Result<Option<i64>, FiscalError> {
    let Some(dev) = active_device(tx, company, sale_id).await? else { return Ok(None) };
    let s = sqlx::query("SELECT sale_number, btrim(currency_code)::text AS currency, total_amount, tax_inclusive, customer_id FROM sales WHERE id=$1 AND company_id=$2")
        .bind(sale_id)
        .bind(company)
        .fetch_one(&mut **tx)
        .await?;
    let items = sale_lines(tx, company, sale_id).await?;
    let mut lines = Vec::new();
    for i in items {
        let code = i.code.clone().unwrap_or_default();
        let net_tax = if s.get::<bool, _>("tax_inclusive") { Decimal::ZERO } else { i.tax };
        lines.push(Line { kind: "Sale", name: i.name.clone(), price: i.price, qty: i.qty, total: i.subtotal, code: code.clone(), percent: i.rate, exempt: i.exempt, tax: net_tax });
        if i.discount > Decimal::ZERO {
            lines.push(Line { kind: "Discount", name: format!("Discount: {}", i.name), price: -i.discount, qty: Decimal::ONE, total: -i.discount, code, percent: i.rate, exempt: i.exempt, tax: Decimal::ZERO });
        }
        let _ = i.total;
    }
    let pays = sqlx::query("SELECT payment_method, SUM(amount) AS amount FROM sale_payments WHERE sale_id=$1 AND company_id=$2 GROUP BY 1 ORDER BY 1")
        .bind(sale_id)
        .bind(company)
        .fetch_all(&mut **tx)
        .await?;
    let payments = pays.iter().map(|p| (money_type(p.get::<String, _>("payment_method").as_str()).to_string(), p.get::<Decimal, _>("amount").round_dp(2))).collect();
    let draft = Draft {
        receipt_type: "FISCALINVOICE",
        source_type: "sale",
        source_id: sale_id,
        sale_id,
        currency: s.get("currency"),
        invoice_no: format!("S-{}", s.get::<i64, _>("sale_number")),
        inclusive: s.get("tax_inclusive"),
        lines,
        payments,
        notes: None,
        buyer: buyer(tx, company, s.get("customer_id")).await?,
        credit_note_of: None,
        expected_total: s.get("total_amount"),
    };
    Ok(Some(store(tx, &dev, draft).await?))
}

/// Reference to the original receipt, or None when the sale was never fiscalised.
async fn original(tx: &mut Tx<'_>, company: Uuid, sale_id: i64) -> Result<Option<(Value, String, String)>, FiscalError> {
    let r = sqlx::query(
        "SELECT fr.receipt_global_no, d.fiscal_day_no, dev.device_id, btrim(fr.currency)::text AS currency, fr.payload \
         FROM fiscal_receipts fr JOIN fiscal_days d ON d.id=fr.fiscal_day_id JOIN fiscal_devices dev ON dev.id=fr.device_pk \
         WHERE fr.company_id=$1 AND fr.source_type='sale' AND fr.source_id=$2",
    )
    .bind(company)
    .bind(sale_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(r.map(|r| {
        let payload: Value = r.get("payload");
        let first_money = payload["receiptPayments"][0]["moneyTypeCode"].as_str().unwrap_or("Cash").to_string();
        (
            json!({ "deviceID": r.get::<i32, _>("device_id"), "receiptGlobalNo": r.get::<i64, _>("receipt_global_no"), "fiscalDayNo": r.get::<i32, _>("fiscal_day_no") }),
            r.get::<String, _>("currency"),
            first_money,
        )
    }))
}

fn credit_line(name: String, qty: Decimal, amount: Decimal, code: Option<String>, rate: Decimal, exempt: bool) -> Line {
    let total = -amount.round_dp(2);
    Line { kind: "Sale", name, price: (total / qty).round_dp(2), qty, total, code: code.unwrap_or_default(), percent: rate, exempt, tax: Decimal::ZERO }
}

/// Credit note for goods returned (amounts are negative; lines are tax-inclusive).
pub async fn for_return(tx: &mut Tx<'_>, company: Uuid, sale_id: i64, return_id: i64) -> Result<Option<i64>, FiscalError> {
    let Some(dev) = active_device(tx, company, sale_id).await? else { return Ok(None) };
    let Some((reference, currency, money)) = original(tx, company, sale_id).await? else { return Ok(None) };
    let rows = sqlx::query(
        "SELECT r.reason, ri.quantity, ri.refundable_amount, si.product_name, si.variant_name, si.tax_code, si.tax_rate, si.tax_exempt \
         FROM sale_returns r JOIN sale_return_items ri ON ri.return_id=r.id AND ri.company_id=r.company_id \
         JOIN sale_items si ON si.id=ri.sale_item_id AND si.company_id=ri.company_id \
         WHERE r.id=$1 AND r.company_id=$2 ORDER BY ri.id",
    )
    .bind(return_id)
    .bind(company)
    .fetch_all(&mut **tx)
    .await?;
    if rows.is_empty() {
        return Ok(None);
    }
    let reason: String = rows[0].get("reason");
    let lines: Vec<Line> = rows
        .iter()
        .map(|r| {
            let p: String = r.get("product_name");
            let v: String = r.get("variant_name");
            credit_line(if v.eq_ignore_ascii_case("default") { p } else { format!("{p} {v}") }, r.get("quantity"), r.get("refundable_amount"), r.get("tax_code"), r.get("tax_rate"), r.get("tax_exempt"))
        })
        .collect();
    let total: Decimal = lines.iter().map(|l| l.total).sum();
    let draft = Draft {
        receipt_type: "CREDITNOTE",
        source_type: "return",
        source_id: return_id,
        sale_id,
        currency,
        invoice_no: format!("R-{return_id}"),
        inclusive: true,
        lines,
        payments: vec![(money, total)],
        notes: Some(format!("Goods returned: {reason}")),
        buyer: None,
        credit_note_of: Some(reference),
        expected_total: total,
    };
    Ok(Some(store(tx, &dev, draft).await?))
}

/// Credit note cancelling a whole sale (void).
pub async fn for_void(tx: &mut Tx<'_>, company: Uuid, sale_id: i64, void_id: i64) -> Result<Option<i64>, FiscalError> {
    let Some(dev) = active_device(tx, company, sale_id).await? else { return Ok(None) };
    let Some((reference, currency, _)) = original(tx, company, sale_id).await? else { return Ok(None) };
    let reason: String = sqlx::query_scalar("SELECT reason FROM sale_voids WHERE id=$1 AND company_id=$2")
        .bind(void_id)
        .bind(company)
        .fetch_one(&mut **tx)
        .await?;
    let items = sale_lines(tx, company, sale_id).await?;
    let lines: Vec<Line> = items.into_iter().map(|i| credit_line(i.name, i.qty, i.total, i.code, i.rate, i.exempt)).collect();
    let total: Decimal = lines.iter().map(|l| l.total).sum();
    let refunds = sqlx::query("SELECT payment_method, SUM(amount) AS amount FROM sale_refunds WHERE void_id=$1 AND company_id=$2 GROUP BY 1 ORDER BY 1")
        .bind(void_id)
        .bind(company)
        .fetch_all(&mut **tx)
        .await?;
    let payments = refunds
        .iter()
        .map(|p| (money_type(p.get::<String, _>("payment_method").as_str()).to_string(), -p.get::<Decimal, _>("amount").round_dp(2)))
        .collect();
    let draft = Draft {
        receipt_type: "CREDITNOTE",
        source_type: "void",
        source_id: void_id,
        sale_id,
        currency,
        invoice_no: format!("V-{void_id}"),
        inclusive: true,
        lines,
        payments,
        notes: Some(format!("Sale cancelled: {reason}")),
        buyer: None,
        credit_note_of: Some(reference),
        expected_total: total,
    };
    Ok(Some(store(tx, &dev, draft).await?))
}
