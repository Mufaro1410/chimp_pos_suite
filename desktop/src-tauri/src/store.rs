//! The desktop app's own storage: one SQLite file in the app's data folder, holding the offline
//! engine's copy of the shop (products, stock, customers…), its outbox of work not yet sent, and
//! sales parked on this computer.
//!
//! The UI sees a plain key–value store (`kv_get`, `kv_set`, `kv_delete`) — the same three calls the
//! offline engine uses everywhere — so nothing else had to change. SQLite gives what the webview's
//! localStorage did not: no 5–10 MB limit, every write committed to disk before the call returns
//! (an unsent sale survives a power cut), and one file that can be backed up or moved.
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, params};
use tauri::Manager;

pub struct Store {
    conn: Mutex<Connection>,
    path: PathBuf,
}

const FILE: &str = "chimppos.db";
/// Keys are short names like `chimppos.offline.<company>.outbox`; values are JSON text.
const MAX_KEY: usize = 200;
const MAX_VALUE: usize = 200 * 1024 * 1024;

impl Store {
    pub fn open(path: &Path) -> Result<Store, String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("could not open {}: {e}", path.display()))?;
        // WAL: readers never wait for the writer; synchronous=FULL: a committed write is on disk.
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS kv (
                 key        TEXT PRIMARY KEY,
                 value      TEXT NOT NULL,
                 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             );",
        )
        .map_err(|e| format!("could not prepare {}: {e}", path.display()))?;
        Ok(Store { conn: Mutex::new(conn), path: path.to_path_buf() })
    }

    fn conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn.lock().map_err(|_| "the local database is unavailable (an earlier call failed)".to_string())
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        self.conn()?
            .query_row("SELECT value FROM kv WHERE key = ?1", params![key], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        if key.is_empty() || key.len() > MAX_KEY {
            return Err("invalid key".into());
        }
        if value.len() > MAX_VALUE {
            return Err("the value is too large to keep".into());
        }
        self.conn()?
            .execute(
                "INSERT INTO kv (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
                params![key, value],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub fn delete(&self, key: &str) -> Result<(), String> {
        self.conn()?.execute("DELETE FROM kv WHERE key = ?1", params![key]).map(|_| ()).map_err(|e| e.to_string())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

/// Opens the store in the app's data folder (Windows: %APPDATA%\com.chimppos.desktop).
pub fn open_for(app: &tauri::AppHandle) -> Result<Store, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("no app data folder: {e}"))?;
    Store::open(&dir.join(FILE))
}

/// The store, or why it could not be opened (the UI then keeps using browser storage and says so).
pub type StoreState = Result<Store, String>;

fn with<T>(state: &StoreState, f: impl FnOnce(&Store) -> Result<T, String>) -> Result<T, String> {
    match state {
        Ok(s) => f(s),
        Err(e) => Err(e.clone()),
    }
}

#[tauri::command]
pub fn kv_get(state: tauri::State<'_, StoreState>, key: String) -> Result<Option<String>, String> {
    with(&state, |s| s.get(&key))
}

#[tauri::command]
pub fn kv_set(state: tauri::State<'_, StoreState>, key: String, value: String) -> Result<(), String> {
    with(&state, |s| s.set(&key, &value))
}

#[tauri::command]
pub fn kv_delete(state: tauri::State<'_, StoreState>, key: String) -> Result<(), String> {
    with(&state, |s| s.delete(&key))
}

/// Where the file is (shown in Settings → Working offline, for backups and support).
#[tauri::command]
pub fn kv_location(state: tauri::State<'_, StoreState>) -> Result<String, String> {
    with(&state, |s| Ok(s.path().display().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("chimppos-store-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join(FILE)
    }

    #[test]
    fn keeps_values_across_reopening() {
        let p = temp("reopen");
        {
            let s = Store::open(&p).unwrap();
            assert_eq!(s.get("chimppos.offline.c1.outbox").unwrap(), None);
            s.set("chimppos.offline.c1.outbox", "[{\"id\":1}]").unwrap();
            s.set("chimppos.offline.c1.outbox", "[{\"id\":1},{\"id\":2}]").unwrap();
            s.set("chimppos.offline.c1.meta", "{}").unwrap();
            s.delete("chimppos.offline.c1.meta").unwrap();
        }
        let s = Store::open(&p).unwrap();
        assert_eq!(s.get("chimppos.offline.c1.outbox").unwrap().as_deref(), Some("[{\"id\":1},{\"id\":2}]"));
        assert_eq!(s.get("chimppos.offline.c1.meta").unwrap(), None);
        std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn takes_large_values_and_refuses_bad_keys() {
        let p = temp("large");
        let s = Store::open(&p).unwrap();
        let big = "x".repeat(25 * 1024 * 1024); // far past localStorage's limit
        s.set("chimppos.offline.c1.catalog", &big).unwrap();
        assert_eq!(s.get("chimppos.offline.c1.catalog").unwrap().map(|v| v.len()), Some(big.len()));
        assert!(s.set("", "v").is_err());
        assert!(s.set(&"k".repeat(MAX_KEY + 1), "v").is_err());
        drop(s);
        std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }
}
