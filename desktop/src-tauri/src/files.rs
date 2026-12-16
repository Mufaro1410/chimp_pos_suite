//! Saving files the app makes (import templates, product exports, report CSVs).
//!
//! The webview ignores `<a download>` links, so the UI hands the bytes to `save_download`, which writes
//! them into the user's Downloads folder (never overwriting a file: "name (2).xlsx" instead) and then
//! shows the file in the file manager.
use std::path::{Path, PathBuf};
use tauri::Manager;

/// Keeps only a plain file name: no folders, no characters Windows refuses.
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() { "chimppos-file".into() } else { cleaned.chars().take(120).collect() }
}

/// `dir/name`, or `dir/stem (2).ext`, `(3)`… when that file already exists.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..1000)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap_or(first)
}

fn reveal(path: &Path) {
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).spawn();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(dir) = path.parent() {
        let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
    }
}

/// Writes the file to Downloads (or Documents / home when there is no Downloads folder), shows it in the
/// file manager, and returns where it went.
#[tauri::command]
pub fn save_download(app: tauri::AppHandle, name: String, data: Vec<u8>) -> Result<String, String> {
    if data.len() > 50 * 1024 * 1024 {
        return Err("The file is too large to save.".into());
    }
    let paths = app.path();
    let dir = paths
        .download_dir()
        .or_else(|_| paths.document_dir())
        .or_else(|_| paths.home_dir())
        .map_err(|e| format!("No folder to save into: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not open {}: {e}", dir.display()))?;
    let path = free_path(&dir, &clean_name(&name));
    std::fs::write(&path, &data).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    reveal(&path);
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_plain() {
        assert_eq!(clean_name("chimppos-products-template.xlsx"), "chimppos-products-template.xlsx");
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("C:\\Windows\\x.csv"), "x.csv");
        assert_eq!(clean_name("a:b?.csv"), "a_b_.csv");
        assert_eq!(clean_name(".."), "chimppos-file");
        assert_eq!(clean_name(""), "chimppos-file");
    }

    #[test]
    fn never_overwrites() {
        let dir = std::env::temp_dir().join(format!("chimppos-files-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = free_path(&dir, "t.csv");
        std::fs::write(&a, "1").unwrap();
        let b = free_path(&dir, "t.csv");
        assert_eq!(b.file_name().unwrap(), "t (2).csv");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
