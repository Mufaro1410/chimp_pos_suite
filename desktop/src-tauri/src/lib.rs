//! ChimpPOS desktop shell.
//!
//! The UI is a React app (desktop/src). This shell adds what a browser cannot do well:
//!  * keeping the long-lived refresh token in the operating system's keychain, and
//!  * (via tauri-plugin-http) talking to the shop's server without CORS / mixed-content restrictions,
//!    which matters when the server is a plain-http address on the local network, and
//!  * printing straight to thermal receipt printers (see `printer`), and
//!  * saving files the app makes into Downloads (see `files`; the webview ignores download links), and
//!  * the app's own SQLite file for the offline copy and the work waiting to be sent (see `store`).
use keyring::Entry;

pub mod files;
pub mod store;

use tauri::Manager;
pub mod printer;

/// Namespace for our entries in the OS keychain.
const SERVICE: &str = "com.chimppos.desktop";

/// Only keys we generate ourselves are accepted (e.g. `refresh_token:<company-uuid>`), so the webview
/// can never use these commands to read or overwrite unrelated keychain entries.
fn valid_key(key: &str) -> bool {
    key.starts_with("refresh_token:")
        && key.len() <= 120
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'))
}

fn entry(key: &str) -> Result<Entry, String> {
    if !valid_key(key) {
        return Err("invalid secret key".into());
    }
    Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

#[tauri::command]
fn secret_get(key: String) -> Result<Option<String>, String> {
    match entry(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn secret_set(key: String, value: String) -> Result<(), String> {
    if value.is_empty() || value.len() > 4096 {
        return Err("invalid secret value".into());
    }
    entry(&key)?.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn secret_delete(key: String) -> Result<(), String> {
    match entry(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Sends a raw (ESC/POS) job to a receipt printer. Runs off the UI thread.
#[tauri::command]
async fn printer_send(target: printer::Target, data: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || printer::send(&target, &data))
        .await
        .map_err(|e| e.to_string())?
}

/// Printers installed in the operating system.
#[tauri::command]
async fn printer_list() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(printer::list).await.map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            // a failure to open is kept, not fatal: the UI falls back to browser storage and says why
            let opened = store::open_for(app.handle());
            if let Err(e) = &opened {
                eprintln!("ChimpPOS local database: {e}");
            }
            app.manage::<store::StoreState>(opened);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            secret_get,
            secret_set,
            secret_delete,
            printer_send,
            printer_list,
            files::save_download,
            store::kv_get,
            store::kv_set,
            store::kv_delete,
            store::kv_location
        ])
        .run(tauri::generate_context!())
        .expect("error while running ChimpPOS");
}

#[cfg(test)]
mod tests {
    use super::valid_key;

    #[test]
    fn accepts_our_own_keys() {
        assert!(valid_key("refresh_token:123e4567-e89b-12d3-a456-426614174000"));
    }

    #[test]
    fn rejects_everything_else() {
        assert!(!valid_key(""));
        assert!(!valid_key("some other app's entry"));
        assert!(!valid_key("refresh_token:../../etc"));
        assert!(!valid_key("refresh_token:with space"));
        assert!(!valid_key(&format!("refresh_token:{}", "a".repeat(200))));
    }
}
