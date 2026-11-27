//! ZIMRA FDMS signing rules (Fiscal Device Gateway API spec v7.2, sections 11 and 13).
//!
//! * Receipt hash string: deviceID ‖ RECEIPTTYPE ‖ CURRENCY ‖ receiptGlobalNo ‖ receiptDate
//!   (YYYY-MM-DDTHH:mm:ss) ‖ receiptTotal in cents ‖ taxes ‖ previousReceiptHash (left out for the
//!   first receipt of a fiscal day). Each tax: taxCode ‖ taxPercent ("15.50"; empty when exempt)
//!   ‖ taxAmount in cents ‖ salesAmountWithTax in cents, ordered by taxID then taxCode.
//! * hash = base64(SHA-256(string)); signature = base64(DER ECDSA-P256-SHA256(string)).
//! * QR data = first 16 hex characters of MD5(signature bytes); printed as XXXX-XXXX-XXXX-XXXX.
//! * QR link = qrUrl/ ‖ deviceID (10 digits) ‖ ddMMyyyy ‖ receiptGlobalNo (10 digits) ‖ QR data.
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use chrono::NaiveDateTime;
use md5::{Digest as _, Md5};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey, signature::Signer, signature::Verifier};
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey, LineEnding};
use rust_decimal::Decimal;
use sha2::Sha256;

/// Amount in cents, as FDMS signs it ("-1550" for -15.50).
pub fn cents(v: Decimal) -> String {
    (v * Decimal::from(100)).round().normalize().to_string()
}

/// "15.50", "0.00"; empty for exempt.
pub fn percent(p: Option<Decimal>) -> String {
    p.map(|p| format!("{:.2}", p.round_dp(2))).unwrap_or_default()
}

pub fn receipt_date(dt: NaiveDateTime) -> String {
    dt.format("%Y-%m-%dT%H:%M:%S").to_string()
}

#[derive(Debug, Clone)]
pub struct TaxLine {
    pub tax_id: i64,
    pub code: String,
    pub percent: Option<Decimal>,
    pub tax_amount: Decimal,
    pub sales_with_tax: Decimal,
}

#[allow(clippy::too_many_arguments)]
pub fn receipt_string(
    device_id: i64,
    receipt_type: &str,
    currency: &str,
    global_no: i64,
    date: NaiveDateTime,
    total: Decimal,
    taxes: &[TaxLine],
    previous_hash: Option<&str>,
) -> String {
    let mut sorted: Vec<&TaxLine> = taxes.iter().collect();
    sorted.sort_by(|a, b| a.tax_id.cmp(&b.tax_id).then(a.code.cmp(&b.code)));
    let mut s = format!(
        "{device_id}{}{}{global_no}{}{}",
        receipt_type.to_uppercase(),
        currency.to_uppercase(),
        receipt_date(date),
        cents(total)
    );
    for t in sorted {
        s.push_str(&t.code);
        s.push_str(&percent(t.percent));
        s.push_str(&cents(t.tax_amount));
        s.push_str(&cents(t.sales_with_tax));
    }
    if let Some(p) = previous_hash {
        s.push_str(p);
    }
    s
}

pub fn sha256_b64(s: &str) -> String {
    B64.encode(Sha256::digest(s.as_bytes()))
}

pub struct DeviceKey(SigningKey);

impl DeviceKey {
    pub fn generate() -> Self {
        Self(SigningKey::random(&mut rand_core_compat()))
    }
    pub fn from_pem(pem: &str) -> Result<Self, String> {
        SigningKey::from_pkcs8_pem(pem).map(Self).map_err(|e| format!("invalid device key: {e}"))
    }
    pub fn to_pem(&self) -> String {
        self.0.to_pkcs8_pem(LineEnding::LF).map(|z| z.to_string()).unwrap_or_default()
    }
    pub fn public_pem(&self) -> String {
        VerifyingKey::from(&self.0).to_public_key_pem(LineEnding::LF).unwrap_or_default()
    }
    /// base64 DER ECDSA signature over the string (SHA-256).
    pub fn sign(&self, s: &str) -> String {
        let sig: Signature = self.0.sign(s.as_bytes());
        B64.encode(sig.to_der().as_bytes())
    }
}

/// p256 0.13 uses rand_core 0.6; the `rand` 0.8 OsRng implements it.
fn rand_core_compat() -> rand::rngs::OsRng {
    rand::rngs::OsRng
}

pub fn verify(public_pem: &str, s: &str, signature_b64: &str) -> bool {
    let Ok(key) = VerifyingKey::from_public_key_pem(public_pem) else { return false };
    let Ok(bytes) = B64.decode(signature_b64) else { return false };
    let Ok(sig) = Signature::from_der(&bytes) else { return false };
    key.verify(s.as_bytes(), &sig).is_ok()
}

/// First 16 upper-case hex characters of MD5 over the signature bytes.
pub fn qr_data(signature_b64: &str) -> String {
    let bytes = B64.decode(signature_b64).unwrap_or_default();
    let digest = Md5::digest(&bytes);
    digest.iter().map(|b| format!("{b:02X}")).collect::<String>()[..16].to_string()
}

/// "4C8B-E276-6333-0417"
pub fn verification_code(qr: &str) -> String {
    qr.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join("-")
}

pub fn qr_link(qr_url: &str, device_id: i64, date: NaiveDateTime, global_no: i64, qr: &str) -> String {
    format!(
        "{}/{:010}{}{:010}{}",
        qr_url.trim_end_matches('/'),
        device_id,
        date.format("%d%m%Y"),
        global_no,
        qr
    )
}

/// One fiscal day counter (spec 13.3).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct Counter {
    #[serde(rename = "fiscalCounterType")]
    pub kind: String,
    #[serde(rename = "fiscalCounterCurrency")]
    pub currency: String,
    #[serde(rename = "fiscalCounterTaxID", skip_serializing_if = "Option::is_none", default)]
    pub tax_id: Option<i64>,
    #[serde(rename = "fiscalCounterTaxPercent", skip_serializing_if = "Option::is_none", default)]
    pub tax_percent: Option<Decimal>,
    #[serde(rename = "fiscalCounterMoneyType", skip_serializing_if = "Option::is_none", default)]
    pub money_type: Option<String>,
    #[serde(rename = "fiscalCounterValue")]
    pub value: Decimal,
}

/// deviceID ‖ fiscalDayNo ‖ YYYY-MM-DD ‖ counters (non-zero only, upper case, amounts in cents),
/// ordered by counter type, then taxID or money type, then currency (as in the spec's example).
pub fn day_string(device_id: i64, day_no: i64, day_date: chrono::NaiveDate, counters: &[Counter]) -> String {
    let mut c: Vec<&Counter> = counters.iter().filter(|c| !c.value.is_zero()).collect();
    c.sort_by(|a, b| {
        a.kind.to_uppercase().cmp(&b.kind.to_uppercase())
            .then(a.tax_id.cmp(&b.tax_id))
            .then(a.money_type.cmp(&b.money_type))
            .then(a.currency.cmp(&b.currency))
    });
    let mut s = format!("{device_id}{day_no}{}", day_date.format("%Y-%m-%d"));
    for x in c {
        s.push_str(&x.kind.to_uppercase());
        s.push_str(&x.currency.to_uppercase());
        match &x.money_type {
            Some(m) => s.push_str(&m.to_uppercase()),
            None => s.push_str(&percent(x.tax_percent)),
        }
        s.push_str(&cents(x.value));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    /// The worked example from the ZIMRA FDMS API specification (FiscalInvoice example 1): our
    /// string is identical to the specification's. (The base64 hash printed in the specification
    /// does not reproduce from that string with SHA-256, so the hash function is checked against
    /// the standard SHA-256 test vector instead.)
    #[test]
    fn matches_zimra_specification_example() {
        let taxes = vec![
            TaxLine { tax_id: 1, code: "A".into(), percent: None, tax_amount: d("0"), sales_with_tax: d("2500") },
            TaxLine { tax_id: 2, code: "B".into(), percent: Some(d("0")), tax_amount: d("0"), sales_with_tax: d("3500") },
            TaxLine { tax_id: 3, code: "C".into(), percent: Some(d("15")), tax_amount: d("150"), sales_with_tax: d("1150") },
            TaxLine { tax_id: 3, code: "D".into(), percent: Some(d("15")), tax_amount: d("300"), sales_with_tax: d("2300") },
        ];
        let date = NaiveDateTime::parse_from_str("2019-09-19T15:43:12", "%Y-%m-%dT%H:%M:%S").unwrap();
        let prev = "hNVJXP/ACOiE8McD3pKsDlqBXpuaUqQOfPnMyfZWI9k=";
        let s = receipt_string(321, "FiscalInvoice", "zwl", 432, date, d("9450"), &taxes, Some(prev));
        assert_eq!(s, format!("321FISCALINVOICEZWL4322019-09-19T15:43:12945000A0250000B0.000350000C15.0015000115000D15.0030000230000{prev}"));
        // Credit notes carry negative amounts.
        let neg: Vec<TaxLine> = taxes.iter().map(|t| TaxLine { tax_amount: -t.tax_amount, sales_with_tax: -t.sales_with_tax, ..t.clone() }).collect();
        let s = receipt_string(321, "CreditNote", "ZWL", 433, date, d("-9450"), &neg, None);
        assert!(s.contains("-945000A0-250000B0.000-350000C15.00-15000-115000"));
        assert_eq!(sha256_b64("abc"), "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=");
    }

    #[test]
    fn sign_verify_and_qr() {
        let key = DeviceKey::generate();
        let sig = key.sign("hello");
        assert!(verify(&key.public_pem(), "hello", &sig));
        assert!(!verify(&key.public_pem(), "hellO", &sig));
        let restored = DeviceKey::from_pem(&key.to_pem()).unwrap();
        assert!(verify(&restored.public_pem(), "x", &restored.sign("x")));
        let qr = qr_data(&sig);
        assert_eq!(qr.len(), 16);
        assert!(qr.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
        assert_eq!(verification_code("4C8BE27663330417"), "4C8B-E276-6333-0417");
        let date = NaiveDateTime::parse_from_str("2026-11-26T10:00:00", "%Y-%m-%dT%H:%M:%S").unwrap();
        assert_eq!(qr_link("https://fdms.zimra.co.zw/", 321, date, 14, "067E79C20E8CEFCE"), "https://fdms.zimra.co.zw/0000000321261120260000000014067E79C20E8CEFCE");
    }

    #[test]
    fn amounts_and_percents() {
        assert_eq!(cents(d("15.5")), "1550");
        assert_eq!(cents(d("-0.10")), "-10");
        assert_eq!(cents(d("0")), "0");
        assert_eq!(percent(Some(d("15.5"))), "15.50");
        assert_eq!(percent(None), "");
    }

    #[test]
    fn day_string_skips_zero_counters_and_orders() {
        let c = |k: &str, p: Option<&str>, m: Option<&str>, v: &str| Counter {
            kind: k.into(), currency: "USD".into(), tax_id: None, tax_percent: p.map(d), money_type: m.map(Into::into), value: d(v),
        };
        let date = chrono::NaiveDate::from_ymd_opt(2026, 11, 26).unwrap();
        let s = day_string(9, 3, date, &[c("BalanceByMoneyType", None, Some("Cash"), "10"), c("SaleByTax", Some("15.5"), None, "11.55"), c("SaleTaxByTax", Some("15.5"), None, "0")]);
        assert_eq!(s, "932026-11-26BALANCEBYMONEYTYPEUSDCASH1000SALEBYTAXUSD15.501155");
    }
}
