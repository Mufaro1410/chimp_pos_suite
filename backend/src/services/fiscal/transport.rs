//! Talking to an FDMS: ChimpPOS's simulator (in process) or ZIMRA over HTTPS with the device's
//! certificate (mutual TLS). Both exchange the same JSON documents.
use serde_json::{Value, json};
use sqlx::PgPool;

use super::{Device, FiscalError, signing::DeviceKey};
use crate::services::fdms_sim;

pub const ZIMRA_TEST_API: &str = "https://fdmsapitest.zimra.co.zw";
pub const ZIMRA_PRODUCTION_API: &str = "https://fdmsapi.zimra.co.zw";

#[derive(Debug, Clone, Copy)]
pub enum Op {
    GetConfig,
    GetStatus,
    OpenDay,
    SubmitReceipt,
    CloseDay,
}

impl Op {
    fn name(self) -> &'static str {
        match self {
            Op::GetConfig => "GetConfig",
            Op::GetStatus => "GetStatus",
            Op::OpenDay => "OpenDay",
            Op::SubmitReceipt => "SubmitReceipt",
            Op::CloseDay => "CloseDay",
        }
    }
    fn is_get(self) -> bool {
        matches!(self, Op::GetConfig | Op::GetStatus)
    }
}

#[derive(Debug)]
pub enum FdmsError {
    /// Could not reach the FDMS or no usable answer: try again later.
    Unreachable(String),
    /// The FDMS answered and refused the request.
    Refused { code: String, message: String },
}

impl std::fmt::Display for FdmsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FdmsError::Unreachable(m) => write!(f, "FDMS unreachable: {m}"),
            FdmsError::Refused { code, message } => write!(f, "{code}: {message}"),
        }
    }
}

pub enum Transport {
    Simulator(PgPool),
    Http { client: reqwest::Client, base: String, model_name: String, model_version: String },
}

fn http_client(identity: Option<reqwest::Identity>) -> Result<reqwest::Client, FiscalError> {
    let mut b = reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).use_rustls_tls();
    if let Some(id) = identity {
        b = b.identity(id);
    }
    b.build().map_err(|e| FiscalError::Invalid(format!("HTTPS client: {e}")))
}

impl Transport {
    pub fn for_device(db: &PgPool, dev: &Device) -> Result<Self, FiscalError> {
        if dev.mode == "simulation" && dev.api_url == "simulator" {
            return Ok(Transport::Simulator(db.clone()));
        }
        let identity = match &dev.certificate_pem {
            Some(cert) => Some(
                reqwest::Identity::from_pem(format!("{cert}\n{}", dev.private_key_pem).as_bytes())
                    .map_err(|e| FiscalError::Invalid(format!("device certificate: {e}")))?,
            ),
            None => None,
        };
        Ok(Transport::Http {
            client: http_client(identity)?,
            base: dev.api_url.trim_end_matches('/').to_string(),
            model_name: dev.model_name.clone(),
            model_version: dev.model_version.clone(),
        })
    }

    pub async fn call(&self, device_id: i64, op: Op, body: Option<Value>) -> Result<Value, FdmsError> {
        match self {
            Transport::Simulator(db) => fdms_sim::dispatch(db, device_id, op.name(), body)
                .await
                .map_err(|e| if e.status >= 500 { FdmsError::Unreachable(e.message) } else { FdmsError::Refused { code: e.code, message: e.message } }),
            Transport::Http { client, base, model_name, model_version } => {
                let url = format!("{base}/Device/v1/{device_id}/{}", op.name());
                let req = if op.is_get() { client.get(&url) } else { client.post(&url).json(&body.unwrap_or_else(|| json!({}))) };
                send(req.header("DeviceModelName", model_name).header("DeviceModelVersion", model_version)).await
            }
        }
    }
}

async fn send(req: reqwest::RequestBuilder) -> Result<Value, FdmsError> {
    let resp = req.send().await.map_err(|e| FdmsError::Unreachable(e.to_string()))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| FdmsError::Unreachable(e.to_string()))?;
    let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "detail": text.chars().take(300).collect::<String>() }));
    if status.is_success() {
        return Ok(body);
    }
    if status.is_server_error() || status.as_u16() == 429 {
        return Err(FdmsError::Unreachable(format!("HTTP {status}")));
    }
    // FDMS errors are RFC 7807 problem details with an errorCode.
    Err(FdmsError::Refused {
        code: body["errorCode"].as_str().or(body["code"].as_str()).unwrap_or("FDMS_ERROR").to_string(),
        message: body["detail"].as_str().or(body["title"].as_str()).or(body["message"].as_str()).unwrap_or("Request refused").to_string(),
    })
}

/// Registers a ZIMRA virtual fiscal device: new P-256 key, certificate request with the common
/// name ZIMRA expects, activation key from the device registration. Returns (key PEM, certificate PEM).
pub async fn register_with_zimra(
    api: &str,
    device_id: i64,
    serial_no: &str,
    activation_key: &str,
    model_name: &str,
    model_version: &str,
) -> Result<(String, String), FiscalError> {
    let kp = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).map_err(|e| FiscalError::Invalid(e.to_string()))?;
    let mut params = rcgen::CertificateParams::new(Vec::<String>::new()).map_err(|e| FiscalError::Invalid(e.to_string()))?;
    let mut dn = rcgen::DistinguishedName::new();
    dn.push(rcgen::DnType::CommonName, format!("ZIMRA-{serial_no}-{device_id:010}"));
    params.distinguished_name = dn;
    let csr = params.serialize_request(&kp).and_then(|c| c.pem()).map_err(|e| FiscalError::Invalid(e.to_string()))?;
    let key_pem = kp.serialize_pem();
    DeviceKey::from_pem(&key_pem).map_err(FiscalError::Invalid)?;
    let url = format!("{}/Public/v1/{device_id}/RegisterDevice", api.trim_end_matches('/'));
    let resp = send(
        http_client(None)?
            .post(url)
            .header("DeviceModelName", model_name)
            .header("DeviceModelVersion", model_version)
            .json(&json!({ "certificateRequest": csr, "activationKey": activation_key })),
    )
    .await
    .map_err(|e| FiscalError::Invalid(format!("ZIMRA refused the device registration: {e}")))?;
    let cert = resp["certificate"].as_str().ok_or_else(|| FiscalError::Invalid("ZIMRA did not return a certificate".into()))?;
    Ok((key_pem, cert.to_string()))
}
