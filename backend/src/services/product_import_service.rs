//! Bulk import of products from a spreadsheet (desktop/web: Products → Import).
//!
//! The client reads the CSV/Excel file and sends its rows as text; every rule lives here.
//! A row is matched to an existing item by SKU, then barcode, then product + variant name;
//! a match is updated (blank cells keep what is there), anything else is added. `validate`
//! runs the whole import inside a transaction and rolls it back, so the preview is exactly
//! what `apply` will do. `apply` changes nothing if any row has an error.

use std::collections::{HashMap, HashSet};
use std::str::FromStr;

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

pub const MAX_ROWS: usize = 5000;

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(deny_unknown_fields)]
pub struct ImportRow {
    /// The line in the file (for messages). Defaults to the position + 2 (after the header).
    pub line: Option<i64>,
    pub product: Option<String>,
    pub variant: Option<String>,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub category: Option<String>,
    pub unit: Option<String>,
    pub price: Option<String>,
    pub cost: Option<String>,
    pub vat: Option<String>,
    pub reorder_level: Option<String>,
    pub opening_stock: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportRequest {
    /// "validate" (preview, nothing saved) or "apply".
    pub mode: String,
    /// The branch the opening stock goes into (needed only when a row has opening stock).
    pub location_id: Option<i64>,
    pub rows: Vec<ImportRow>,
}

#[derive(Debug, Serialize, Default)]
pub struct ImportSummary {
    pub new_products: usize,
    pub new_variants: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub errors: usize,
    pub warnings: usize,
    pub categories_created: Vec<String>,
    pub stock_rows: usize,
}

#[derive(Debug, Serialize)]
pub struct RowResult {
    pub line: i64,
    /// new_product | new_variant | update | unchanged | error
    pub action: &'static str,
    pub product: String,
    pub variant: String,
    pub changes: Vec<String>,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ImportReport {
    pub applied: bool,
    pub summary: ImportSummary,
    pub rows: Vec<RowResult>,
}

#[derive(Debug)]
pub enum ImportError {
    BadRequest(String),
    Database(sqlx::Error),
}
impl From<sqlx::Error> for ImportError {
    fn from(e: sqlx::Error) -> Self {
        ImportError::Database(e)
    }
}

pub struct Rights {
    pub update: bool,
    pub adjust_stock: bool,
}

#[derive(Clone)]
struct Existing {
    id: i64,
    product_id: i64,
    product_name: String,
    variant_name: String,
    sku: Option<String>,
    barcode: Option<String>,
    unit_id: i64,
    price: Decimal,
    cost: Option<Decimal>,
    tax_rate_id: Option<i64>,
    reorder: Option<Decimal>,
    is_default: bool,
    category_id: Option<i64>,
}

struct Unit {
    id: i64,
    code: String,
    allows_decimal: bool,
}

struct Catalog {
    variants: Vec<Existing>,
    by_sku: HashMap<String, usize>,
    by_barcode: HashMap<String, usize>,
    by_name: HashMap<(String, String), usize>,
    default_of: HashMap<i64, usize>,
    products: HashMap<String, (i64, String)>,
    categories: HashMap<String, (i64, String)>,
    category_names: HashMap<i64, String>,
    units: Vec<Unit>,
    taxes: Vec<(i64, String, String)>,
}

impl Catalog {
    fn add(&mut self, v: Existing) -> usize {
        let i = self.variants.len();
        if let Some(s) = &v.sku {
            self.by_sku.insert(s.to_lowercase(), i);
        }
        if let Some(b) = &v.barcode {
            self.by_barcode.insert(b.clone(), i);
        }
        self.by_name.insert((v.product_name.to_lowercase(), v.variant_name.to_lowercase()), i);
        if v.is_default {
            self.default_of.insert(v.product_id, i);
        }
        self.products
            .entry(v.product_name.to_lowercase())
            .or_insert((v.product_id, v.product_name.clone()));
        self.variants.push(v);
        i
    }
    /// A unit by its code, name, symbol or a common spelling (aliases are loaded as extra entries).
    fn unit(&self, text: &str) -> Option<&Unit> {
        let t = text.trim().to_lowercase();
        self.units.iter().find(|u| u.code.to_lowercase() == t)
    }
    fn unit_name(&self, id: i64) -> String {
        self.units.iter().find(|u| u.id == id).map(|u| u.code.clone()).unwrap_or_default()
    }
    fn tax(&self, text: &str) -> Option<i64> {
        let t = text.trim().to_lowercase();
        self.taxes
            .iter()
            .find(|(_, code, name)| code.to_lowercase() == t || name.to_lowercase() == t)
            .map(|(id, _, _)| *id)
    }
    fn tax_code(&self, id: Option<i64>) -> String {
        id.and_then(|id| self.taxes.iter().find(|t| t.0 == id)).map(|t| t.1.clone()).unwrap_or_else(|| "default".into())
    }
}

async fn load(conn: &mut PgConnection, company: Uuid) -> Result<Catalog, sqlx::Error> {
    let mut c = Catalog {
        variants: vec![],
        by_sku: HashMap::new(),
        by_barcode: HashMap::new(),
        by_name: HashMap::new(),
        default_of: HashMap::new(),
        products: HashMap::new(),
        categories: HashMap::new(),
        category_names: HashMap::new(),
        units: vec![],
        taxes: vec![],
    };
    let rows = sqlx::query(
        r#"SELECT v.id, v.product_id, p.name AS product_name, v.name AS variant_name, v.sku, v.barcode,
                  v.unit_id, v.selling_price, v.cost_price, v.tax_rate_id, v.reorder_level, v.is_default,
                  p.category_id
           FROM product_variants v JOIN products p ON p.id = v.product_id AND p.company_id = v.company_id
           WHERE v.company_id = $1 AND p.archived_at IS NULL
           ORDER BY v.is_default DESC, v.id"#,
    )
    .bind(company)
    .fetch_all(&mut *conn)
    .await?;
    for r in rows {
        c.add(Existing {
            id: r.get("id"),
            product_id: r.get("product_id"),
            product_name: r.get("product_name"),
            variant_name: r.get("variant_name"),
            sku: r.get("sku"),
            barcode: r.get("barcode"),
            unit_id: r.get("unit_id"),
            price: r.get("selling_price"),
            cost: r.get("cost_price"),
            tax_rate_id: r.get("tax_rate_id"),
            reorder: r.get("reorder_level"),
            is_default: r.get("is_default"),
            category_id: r.get("category_id"),
        });
    }
    for r in sqlx::query("SELECT id, name FROM categories WHERE company_id=$1 AND is_active")
        .bind(company)
        .fetch_all(&mut *conn)
        .await?
    {
        let (id, name): (i64, String) = (r.get("id"), r.get("name"));
        c.categories.insert(name.to_lowercase(), (id, name.clone()));
        c.category_names.insert(id, name);
    }
    for r in sqlx::query("SELECT id, code, name, symbol, allows_decimal FROM units_of_measure WHERE is_active ORDER BY id")
        .fetch_all(&mut *conn)
        .await?
    {
        let code: String = r.get("code");
        let name: String = r.get("name");
        let symbol: String = r.get("symbol");
        let u = Unit { id: r.get("id"), code: code.clone(), allows_decimal: r.get("allows_decimal") };
        c.units.push(u);
        // the other spellings people use map onto the same unit
        let id = c.units.last().unwrap().id;
        let allows = c.units.last().unwrap().allows_decimal;
        for alias in unit_aliases(&code, &name, &symbol) {
            if !c.units.iter().any(|x| x.code.to_lowercase() == alias) {
                c.units.push(Unit { id, code: alias, allows_decimal: allows });
            }
        }
    }
    for r in sqlx::query("SELECT id, code, name FROM tax_rates WHERE company_id=$1 AND is_active ORDER BY id")
        .bind(company)
        .fetch_all(&mut *conn)
        .await?
    {
        c.taxes.push((r.get("id"), r.get("code"), r.get("name")));
    }
    Ok(c)
}

fn unit_aliases(code: &str, name: &str, symbol: &str) -> Vec<String> {
    let mut a = vec![name.to_lowercase(), symbol.to_lowercase(), format!("{}s", name.to_lowercase())];
    match code {
        "each" => a.extend(["ea", "pc", "pcs", "piece", "pieces", "unit", "units", "item", "items"].map(String::from)),
        "kg" => a.extend(["kgs", "kilo", "kilos", "kilogram", "kilograms"].map(String::from)),
        "l" => a.extend(["litre", "litres", "liter", "liters", "ltr", "lt"].map(String::from)),
        "ml" => a.extend(["millilitre", "millilitres", "milliliter", "milliliters"].map(String::from)),
        "m" => a.extend(["metre", "metres", "meter", "meters", "mtr"].map(String::from)),
        "box" => a.push("boxes".into()),
        "dozen" => a.extend(["dz", "doz", "dozens"].map(String::from)),
        "pack" => a.extend(["pk", "pkt", "packet", "packets", "packs"].map(String::from)),
        _ => {}
    }
    a
}

fn clean(s: &Option<String>) -> Option<String> {
    s.as_ref()
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|t| !t.is_empty())
}

/// "1,234.50", "$12", " 3 " → a number. Errors say which column.
fn number(s: &Option<String>, what: &str, max_scale: u32, errors: &mut Vec<String>) -> Option<Decimal> {
    let t = clean(s)?;
    let t: String = t.chars().filter(|c| !matches!(c, ',' | ' ' | '$')).collect();
    let t = t.strip_prefix("USD").or_else(|| t.strip_prefix("ZWG")).unwrap_or(&t).to_string();
    match Decimal::from_str(&t) {
        Ok(d) if d < Decimal::ZERO => {
            errors.push(format!("{what} cannot be negative."));
            None
        }
        Ok(d) if d.normalize().scale() > max_scale => {
            errors.push(format!("{what} has more than {max_scale} decimal places."));
            None
        }
        Ok(d) if d > Decimal::from(1_000_000_000) => {
            errors.push(format!("{what} is too large."));
            None
        }
        Ok(d) => Some(d.normalize()),
        Err(_) => {
            errors.push(format!("{what} “{}” is not a number.", s.as_deref().unwrap_or("").trim()));
            None
        }
    }
}

fn too_long(v: &Option<String>, what: &str, max: usize, errors: &mut Vec<String>) {
    if let Some(v) = v {
        if v.chars().count() > max {
            errors.push(format!("{what} is longer than {max} characters."));
        }
    }
}

fn money(d: Decimal) -> String {
    format!("{:.2}", d)
}

pub async fn import(
    db: &PgPool,
    company: Uuid,
    actor: Uuid,
    may_use_location: impl Fn(i64) -> bool,
    rights: Rights,
    req: ImportRequest,
) -> Result<ImportReport, ImportError> {
    let apply = match req.mode.as_str() {
        "validate" => false,
        "apply" => true,
        _ => return Err(ImportError::BadRequest("mode must be validate or apply.".into())),
    };
    if req.rows.is_empty() {
        return Err(ImportError::BadRequest("The file has no rows.".into()));
    }
    if req.rows.len() > MAX_ROWS {
        return Err(ImportError::BadRequest(format!(
            "The file has {} rows; import at most {MAX_ROWS} at a time.",
            req.rows.len()
        )));
    }

    let mut tx = db.begin().await?;
    sqlx::query("SELECT set_config('chimppos.actor', $1, true), set_config('chimppos.cost_reason', 'import', true)")
        .bind(actor.to_string())
        .execute(&mut *tx)
        .await?;
    // one import at a time per shop
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('product-import:' || $1::text, 0))")
        .bind(company)
        .execute(&mut *tx)
        .await?;

    let location: Option<(i64, String)> = match req.location_id {
        Some(id) => {
            let row = sqlx::query("SELECT id, name FROM inventory_locations WHERE id=$1 AND company_id=$2 AND is_active")
                .bind(id)
                .bind(company)
                .fetch_optional(&mut *tx)
                .await?;
            match row {
                Some(r) if may_use_location(id) => Some((r.get("id"), r.get("name"))),
                Some(_) => return Err(ImportError::BadRequest("You do not work at that branch.".into())),
                None => return Err(ImportError::BadRequest("That branch was not found.".into())),
            }
        }
        None => None,
    };

    let mut cat = load(&mut tx, company).await?;
    let mut summary = ImportSummary::default();
    let mut results = Vec::with_capacity(req.rows.len());
    let mut seen_sku: HashMap<String, i64> = HashMap::new();
    let mut seen_barcode: HashMap<String, i64> = HashMap::new();
    let mut seen_name: HashMap<(String, String), i64> = HashMap::new();
    let mut created_categories: HashSet<String> = HashSet::new();

    for (i, row) in req.rows.iter().enumerate() {
        let line = row.line.unwrap_or(i as i64 + 2);
        let mut errors = vec![];
        let mut warnings = vec![];
        let mut changes = vec![];

        let product = clean(&row.product);
        let variant = clean(&row.variant);
        let sku = clean(&row.sku);
        let barcode = clean(&row.barcode).map(|b| b.replace(' ', ""));
        let category = clean(&row.category);
        too_long(&product, "Product", 150, &mut errors);
        too_long(&variant, "Variant", 100, &mut errors);
        too_long(&sku, "SKU", 80, &mut errors);
        too_long(&barcode, "Barcode", 100, &mut errors);
        too_long(&category, "Category", 100, &mut errors);
        let price = number(&row.price, "Price", 2, &mut errors);
        let cost = number(&row.cost, "Cost", 4, &mut errors);
        let reorder = number(&row.reorder_level, "Reorder level", 4, &mut errors);
        let stock = number(&row.opening_stock, "Opening stock", 4, &mut errors);

        let unit = match clean(&row.unit) {
            Some(u) => match cat.unit(&u) {
                Some(x) => Some((x.id, x.allows_decimal)),
                None => {
                    errors.push(format!("Unit “{u}” is not one we know (use each, kg, g, l, ml, m, pack, box or dozen)."));
                    None
                }
            },
            None => None,
        };
        let tax = match clean(&row.vat) {
            Some(t) => match cat.tax(&t) {
                Some(id) => Some(id),
                None => {
                    let codes: Vec<String> = cat.taxes.iter().map(|t| t.1.clone()).collect();
                    errors.push(format!("VAT “{t}” is not one of the shop’s tax rates ({}).", codes.join(", ")));
                    None
                }
            },
            None => None,
        };

        // the same item twice in one file
        if let Some(s) = &sku {
            if let Some(first) = seen_sku.insert(s.to_lowercase(), line) {
                errors.push(format!("SKU {s} is also on line {first}."));
            }
        }
        if let Some(b) = &barcode {
            if let Some(first) = seen_barcode.insert(b.clone(), line) {
                errors.push(format!("Barcode {b} is also on line {first}."));
            }
        }

        // find what this row is about
        let mut matched: Option<usize> = None;
        if let Some(s) = &sku {
            matched = cat.by_sku.get(&s.to_lowercase()).copied();
        }
        if matched.is_none() {
            if let Some(b) = &barcode {
                matched = cat.by_barcode.get(b).copied();
            }
        }
        if matched.is_none() {
            if let Some(p) = &product {
                let pl = p.to_lowercase();
                matched = match &variant {
                    Some(v) => cat.by_name.get(&(pl, v.to_lowercase())).copied(),
                    None => cat.products.get(&pl).and_then(|(pid, _)| cat.default_of.get(pid).copied()),
                };
            }
        }
        if product.is_none() && matched.is_none() {
            errors.push("Enter the product name (or the SKU or barcode of an existing item).".into());
        }

        let pname = matched.map(|m| cat.variants[m].product_name.clone()).or(product.clone()).unwrap_or_default();
        let vname = matched
            .map(|m| cat.variants[m].variant_name.clone())
            .or(variant.clone())
            .unwrap_or_else(|| "Default".into());
        if !pname.is_empty() && !errors.iter().any(|e| e.contains(" is also on line ")) {
            let key = (pname.to_lowercase(), vname.to_lowercase());
            if let Some(first) = seen_name.insert(key, line) {
                errors.push(format!("{pname} {vname} is also on line {first}.").replace(" Default ", " "));
            }
        }

        // a SKU or barcode that belongs to a different item
        if let Some(s) = &sku {
            if let Some(&o) = cat.by_sku.get(&s.to_lowercase()) {
                if Some(o) != matched {
                    errors.push(format!("SKU {s} already belongs to {}.", label(&cat.variants[o])));
                }
            }
        }
        if let Some(b) = &barcode {
            if let Some(&o) = cat.by_barcode.get(b) {
                if Some(o) != matched {
                    errors.push(format!("Barcode {b} already belongs to {}.", label(&cat.variants[o])));
                }
            }
        }

        let action: &'static str;
        if let Some(m) = matched {
            let ex = cat.variants[m].clone();
            if let Some(p) = &product {
                if p.to_lowercase() != ex.product_name.to_lowercase() {
                    // a mistyped code would otherwise change the wrong item; renaming is done on the product
                    errors.push(format!("{} {} belongs to {}, not {p}.",
                        if sku.as_ref().is_some_and(|s| ex.sku.as_ref().is_some_and(|e| e.eq_ignore_ascii_case(s))) { "SKU" } else { "Barcode" },
                        if sku.as_ref().is_some_and(|s| ex.sku.as_ref().is_some_and(|e| e.eq_ignore_ascii_case(s))) { sku.clone().unwrap_or_default() } else { barcode.clone().unwrap_or_default() },
                        label(&ex)));
                }
            }
            if !rights.update {
                errors.push("You may add products but not change existing ones.".into());
            }
            if let Some((uid, _)) = unit {
                if uid != ex.unit_id {
                    warnings.push(format!("The unit stays {}: change it on the product itself.", cat.unit_name(ex.unit_id)));
                }
            }
            if stock.is_some() {
                warnings.push("Opening stock is only for new items; count existing stock on the Stock counts page.".into());
            }
            let new_price = price.filter(|p| *p != ex.price);
            if price == Some(Decimal::ZERO) {
                errors.push("Price must be more than 0.".into());
            }
            let new_cost = cost.filter(|c| Some(*c) != ex.cost);
            let new_tax = tax.filter(|t| Some(*t) != ex.tax_rate_id);
            let new_reorder = reorder.filter(|r| Some(*r) != ex.reorder);
            let new_sku = sku.clone().filter(|s| Some(s) != ex.sku.as_ref());
            let new_barcode = barcode.clone().filter(|b| Some(b) != ex.barcode.as_ref());
            let new_category = category
                .as_ref()
                .filter(|c| ex.category_id.and_then(|id| cat.category_names.get(&id)).map(|n| n.to_lowercase()) != Some(c.to_lowercase()));
            if let Some(p) = new_price {
                changes.push(format!("price {} → {}", money(ex.price), money(p)));
            }
            if let Some(c) = new_cost {
                changes.push(format!("cost {} → {}", ex.cost.map(money).unwrap_or_else(|| "none".into()), money(c)));
            }
            if let Some(t) = new_tax {
                changes.push(format!("VAT {} → {}", cat.tax_code(ex.tax_rate_id), cat.tax_code(Some(t))));
            }
            if let Some(r) = new_reorder {
                changes.push(format!("reorder level {} → {r}", ex.reorder.map(|d| d.normalize().to_string()).unwrap_or_else(|| "none".into())));
            }
            if let Some(s) = &new_sku {
                changes.push(format!("SKU {} → {s}", ex.sku.clone().unwrap_or_else(|| "none".into())));
            }
            if let Some(b) = &new_barcode {
                changes.push(format!("barcode {} → {b}", ex.barcode.clone().unwrap_or_else(|| "none".into())));
            }
            if let Some(c) = new_category {
                changes.push(format!("category → {c}"));
            }
            action = if !errors.is_empty() {
                "error"
            } else if changes.is_empty() {
                "unchanged"
            } else {
                "update"
            };
            if action == "update" {
                let category_id = match new_category {
                    Some(c) => Some(category_id(&mut tx, &mut cat, company, c, &mut created_categories).await?),
                    None => None,
                };
                sqlx::query(
                    r#"UPDATE product_variants SET
                         selling_price = COALESCE($3, selling_price), cost_price = COALESCE($4, cost_price),
                         tax_rate_id = COALESCE($5, tax_rate_id), reorder_level = COALESCE($6, reorder_level),
                         sku = COALESCE($7, sku), barcode = COALESCE($8, barcode),
                         version = version + 1, updated_at = now()
                       WHERE id = $1 AND company_id = $2"#,
                )
                .bind(ex.id)
                .bind(company)
                .bind(new_price)
                .bind(new_cost)
                .bind(new_tax)
                .bind(new_reorder)
                .bind(&new_sku)
                .bind(&new_barcode)
                .execute(&mut *tx)
                .await?;
                if category_id.is_some() || (ex.is_default && new_price.is_some()) {
                    sqlx::query(
                        r#"UPDATE products SET category_id = COALESCE($3, category_id),
                             price = CASE WHEN $4::numeric IS NULL THEN price ELSE $4 END,
                             version = version + 1, updated_at = now()
                           WHERE id = $1 AND company_id = $2"#,
                    )
                    .bind(ex.product_id)
                    .bind(company)
                    .bind(category_id)
                    .bind(if ex.is_default { new_price } else { None })
                    .execute(&mut *tx)
                    .await?;
                }
                let v = &mut cat.variants[m];
                if let Some(p) = new_price {
                    v.price = p;
                }
                if let Some(c) = new_cost {
                    v.cost = Some(c);
                }
                if let Some(s) = new_sku {
                    cat.by_sku.insert(s.to_lowercase(), m);
                }
                if let Some(b) = new_barcode {
                    cat.by_barcode.insert(b, m);
                }
            }
        } else {
            // a new item: a new product, or a new variant of a product already in the shop
            let existing_product = product.as_ref().and_then(|p| cat.products.get(&p.to_lowercase()).cloned());
            if price.is_none() && errors.iter().all(|e| !e.starts_with("Price")) {
                errors.push("Enter the selling price.".into());
            } else if price == Some(Decimal::ZERO) {
                errors.push("Price must be more than 0.".into());
            }
            let (unit_id, allows_decimal) = unit.unwrap_or_else(|| {
                cat.unit("each").map(|u| (u.id, u.allows_decimal)).unwrap_or((1, false))
            });
            if let Some(s) = stock {
                if !allows_decimal && s.fract() != Decimal::ZERO {
                    errors.push(format!("Opening stock {s} is not a whole number, and this item is sold in whole units."));
                }
                if s > Decimal::ZERO {
                    if location.is_none() {
                        errors.push("Choose the branch the opening stock goes into.".into());
                    }
                    if !rights.adjust_stock {
                        errors.push("You may not add stock (stock adjustments).".into());
                    }
                }
            }
            if existing_product.is_some() && variant.is_none() {
                // cannot happen: the default variant would have matched
                errors.push("Enter the variant name (size, colour…) for this product.".into());
            }
            action = if !errors.is_empty() {
                "error"
            } else if existing_product.is_some() {
                "new_variant"
            } else {
                "new_product"
            };
            if action != "error" {
                let price = price.unwrap_or_default();
                let category_id = match &category {
                    Some(c) => Some(category_id(&mut tx, &mut cat, company, c, &mut created_categories).await?),
                    None => None,
                };
                let (product_id, product_name, is_default) = match existing_product {
                    Some((pid, pname)) => (pid, pname, false),
                    None => {
                        let pid: i64 = sqlx::query_scalar(
                            "INSERT INTO products (company_id, name, price, category_id, track_inventory) VALUES ($1,$2,$3,$4,TRUE) RETURNING id",
                        )
                        .bind(company)
                        .bind(product.as_deref().unwrap_or_default())
                        .bind(price)
                        .bind(category_id)
                        .fetch_one(&mut *tx)
                        .await?;
                        (pid, product.clone().unwrap_or_default(), true)
                    }
                };
                let vid: i64 = sqlx::query_scalar(
                    r#"INSERT INTO product_variants (company_id, product_id, name, sku, barcode, unit_id,
                         selling_price, cost_price, is_default, tax_rate_id, reorder_level)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id"#,
                )
                .bind(company)
                .bind(product_id)
                .bind(&vname)
                .bind(&sku)
                .bind(&barcode)
                .bind(unit_id)
                .bind(price)
                .bind(cost)
                .bind(is_default)
                .bind(tax)
                .bind(reorder)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(
                    r#"INSERT INTO stock_balances (company_id, location_id, variant_id)
                       SELECT $1, id, $2 FROM inventory_locations WHERE company_id = $1 AND is_default = TRUE
                       ON CONFLICT DO NOTHING"#,
                )
                .bind(company)
                .bind(vid)
                .execute(&mut *tx)
                .await?;
                if let (Some(s), Some((loc, _))) = (stock.filter(|s| *s > Decimal::ZERO), &location) {
                    sqlx::query(
                        r#"INSERT INTO stock_balances (company_id, location_id, variant_id, quantity_on_hand)
                           VALUES ($1,$2,$3,$4)
                           ON CONFLICT (location_id, variant_id) DO UPDATE
                             SET quantity_on_hand = stock_balances.quantity_on_hand + EXCLUDED.quantity_on_hand,
                                 version = stock_balances.version + 1, updated_at = now()"#,
                    )
                    .bind(company)
                    .bind(loc)
                    .bind(vid)
                    .bind(s)
                    .execute(&mut *tx)
                    .await?;
                    sqlx::query(
                        r#"INSERT INTO stock_movements (company_id, location_id, variant_id, movement_type, quantity_delta,
                             reference_type, notes, created_by)
                           VALUES ($1,$2,$3,'opening_balance',$4,'product_import','Opening stock from a product import',$5)"#,
                    )
                    .bind(company)
                    .bind(loc)
                    .bind(vid)
                    .bind(s)
                    .bind(actor)
                    .execute(&mut *tx)
                    .await?;
                    summary.stock_rows += 1;
                    changes.push(format!("{s} in stock at {}", location.as_ref().map(|l| l.1.as_str()).unwrap_or("")));
                }
                cat.add(Existing {
                    id: vid,
                    product_id,
                    product_name,
                    variant_name: vname.clone(),
                    sku: sku.clone(),
                    barcode: barcode.clone(),
                    unit_id,
                    price,
                    cost,
                    tax_rate_id: tax,
                    reorder,
                    is_default,
                    category_id,
                });
            }
        }

        match action {
            "new_product" => summary.new_products += 1,
            "new_variant" => summary.new_variants += 1,
            "update" => summary.updated += 1,
            "unchanged" => summary.unchanged += 1,
            _ => summary.errors += 1,
        }
        if !warnings.is_empty() {
            summary.warnings += 1;
        }
        results.push(RowResult {
            line,
            action,
            product: pname,
            variant: if vname == "Default" { String::new() } else { vname },
            changes,
            errors,
            warnings,
        });
    }
    let mut created: Vec<String> = created_categories.into_iter().collect();
    created.sort();
    summary.categories_created = created;

    let applied = apply && summary.errors == 0;
    if applied {
        tx.commit().await?;
    } else {
        tx.rollback().await?;
    }
    Ok(ImportReport { applied, summary, rows: results })
}

fn label(v: &Existing) -> String {
    if v.variant_name == "Default" || v.is_default && v.variant_name.eq_ignore_ascii_case("default") {
        v.product_name.clone()
    } else {
        format!("{} {}", v.product_name, v.variant_name)
    }
}

async fn category_id(
    tx: &mut PgConnection,
    cat: &mut Catalog,
    company: Uuid,
    name: &str,
    created: &mut HashSet<String>,
) -> Result<i64, sqlx::Error> {
    if let Some((id, _)) = cat.categories.get(&name.to_lowercase()) {
        return Ok(*id);
    }
    // an inactive category of the same name comes back rather than clashing with the unique name
    let id: i64 = sqlx::query_scalar(
        r#"INSERT INTO categories (company_id, name) VALUES ($1, $2)
           ON CONFLICT (company_id, lower((name)::text)) DO UPDATE SET is_active = TRUE, updated_at = now()
           RETURNING id"#,
    )
    .bind(company)
    .bind(name)
    .fetch_one(&mut *tx)
    .await?;
    cat.categories.insert(name.to_lowercase(), (id, name.to_string()));
    cat.category_names.insert(id, name.to_string());
    created.insert(name.to_string());
    Ok(id)
}

/// Every product in the import layout (for the Export button and for editing prices in bulk).
pub async fn export(db: &PgPool, company: Uuid) -> Result<Vec<serde_json::Value>, sqlx::Error> {
    let rows = sqlx::query(
        r#"SELECT p.name AS product, CASE WHEN v.is_default AND lower(v.name) = 'default' THEN '' ELSE v.name END AS variant,
                  v.sku, v.barcode, c.name AS category, u.code AS unit, v.selling_price, v.cost_price,
                  t.code AS vat, v.reorder_level,
                  (SELECT COALESCE(SUM(b.quantity_on_hand), 0) FROM stock_balances b WHERE b.variant_id = v.id) AS on_hand
           FROM product_variants v
           JOIN products p ON p.id = v.product_id AND p.company_id = v.company_id
           LEFT JOIN categories c ON c.id = p.category_id
           LEFT JOIN units_of_measure u ON u.id = v.unit_id
           LEFT JOIN tax_rates t ON t.id = v.tax_rate_id
           WHERE v.company_id = $1 AND p.archived_at IS NULL AND p.is_active AND v.is_active
           ORDER BY lower(p.name), v.is_default DESC, lower(v.name)"#,
    )
    .bind(company)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let d = |k: &str| r.get::<Option<Decimal>, _>(k).map(|x| x.normalize().to_string());
            serde_json::json!({
                "product": r.get::<String, _>("product"),
                "variant": r.get::<String, _>("variant"),
                "sku": r.get::<Option<String>, _>("sku"),
                "barcode": r.get::<Option<String>, _>("barcode"),
                "category": r.get::<Option<String>, _>("category"),
                "unit": r.get::<Option<String>, _>("unit"),
                "price": r.get::<Decimal, _>("selling_price").round_dp(2).to_string(),
                "cost": d("cost_price"),
                "vat": r.get::<Option<String>, _>("vat"),
                "reorder_level": d("reorder_level"),
                "on_hand": r.get::<Decimal, _>("on_hand").normalize().to_string(),
            })
        })
        .collect())
}
