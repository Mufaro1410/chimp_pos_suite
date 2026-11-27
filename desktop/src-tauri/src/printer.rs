//! Raw printing to thermal receipt printers (ESC/POS bytes are built by the web app).
//!
//! Three ways to reach a printer:
//!  * `network`: TCP to the printer's raw port (usually 9100), the common setup for LAN printers;
//!  * `system`:  a printer installed in the operating system, sent as a raw job
//!               (Windows spooler with the RAW datatype; CUPS `lp -o raw` on Linux and macOS);
//!  * `device`:  a USB-printer or serial device file (e.g. /dev/usb/lp0, /dev/ttyUSB0, COM3).
//!
//! The webview chooses the target, so every input is checked: device paths must be printer or
//! serial ports (never an ordinary file), printer names cannot be command-line options, and jobs
//! are size-limited.
use serde::Deserialize;
use std::io::Write;
use std::time::Duration;

const MAX_JOB: usize = 2 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    Network { host: String, port: u16 },
    System { name: String },
    Device { path: String },
}

pub fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'))
}

/// A printer name as the OS lists it; it may contain spaces, but it can never look like an option.
pub fn valid_printer_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('-')
        && !name.chars().any(|c| c.is_control())
}

/// Only printer and serial ports: never an ordinary file the webview could overwrite.
pub fn valid_device(path: &str) -> bool {
    if path.contains("..") {
        return false;
    }
    if cfg!(windows) {
        let p = path.trim_start_matches(r"\\.\").to_ascii_uppercase();
        let (prefix, digits) = p.split_at(p.find(|c: char| c.is_ascii_digit()).unwrap_or(p.len()));
        (prefix == "COM" || prefix == "LPT") && !digits.is_empty() && digits.len() <= 3 && digits.chars().all(|c| c.is_ascii_digit())
    } else {
        const PORTS: &[&str] = &["/dev/usb/lp", "/dev/lp", "/dev/ttyUSB", "/dev/ttyACM", "/dev/ttyS", "/dev/rfcomm", "/dev/cu.", "/dev/tty."];
        PORTS.iter().any(|p| path.starts_with(p))
            && path.len() <= 64
            && path.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '-' | '_'))
    }
}

fn send_network(host: &str, port: u16, data: &[u8]) -> Result<(), String> {
    use std::net::{TcpStream, ToSocketAddrs};
    if !valid_host(host) || port == 0 {
        return Err("invalid printer address".into());
    }
    let addrs: Vec<_> = (host, port).to_socket_addrs().map_err(|e| format!("cannot find {host}: {e}"))?.collect();
    let mut last = String::from("no address");
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, Duration::from_secs(4)) {
            Ok(mut s) => {
                s.set_write_timeout(Some(Duration::from_secs(10))).ok();
                s.write_all(data).map_err(|e| format!("sending to {addr}: {e}"))?;
                s.flush().ok();
                // let the printer take the whole job before the connection closes
                s.shutdown(std::net::Shutdown::Write).ok();
                return Ok(());
            }
            Err(e) => last = format!("{addr}: {e}"),
        }
    }
    Err(format!("cannot connect to the printer ({last})"))
}

fn send_device(path: &str, data: &[u8]) -> Result<(), String> {
    if !valid_device(path) {
        return Err("not a printer or serial port".into());
    }
    let path = if cfg!(windows) && !path.starts_with(r"\\.\") { format!(r"\\.\{path}") } else { path.to_string() };
    let mut f = std::fs::OpenOptions::new().write(true).open(&path).map_err(|e| format!("opening {path}: {e}"))?;
    f.write_all(data).map_err(|e| format!("writing to {path}: {e}"))?;
    f.flush().ok();
    Ok(())
}

#[cfg(not(windows))]
fn send_system(name: &str, data: &[u8]) -> Result<(), String> {
    use std::process::{Command, Stdio};
    if !valid_printer_name(name) {
        return Err("invalid printer name".into());
    }
    let mut child = Command::new("lp")
        .args(["-d", name, "-o", "raw", "-t", "ChimpPOS receipt"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run lp (is CUPS installed?): {e}"))?;
    child.stdin.take().ok_or("no stdin")?.write_all(data).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(windows)]
fn send_system(name: &str, data: &[u8]) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, OpenPrinterW, StartDocPrinterW, StartPagePrinter, WritePrinter, DOC_INFO_1W,
    };
    if !valid_printer_name(name) {
        return Err("invalid printer name".into());
    }
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let printer = wide(name);
    let doc_name = wide("ChimpPOS receipt");
    let raw = wide("RAW");
    unsafe {
        let mut handle = std::mem::zeroed();
        if OpenPrinterW(printer.as_ptr(), &mut handle, std::ptr::null()) == 0 {
            return Err(format!("cannot open printer \"{name}\" ({})", std::io::Error::last_os_error()));
        }
        let info = DOC_INFO_1W { pDocName: doc_name.as_ptr() as _, pOutputFile: std::ptr::null_mut(), pDatatype: raw.as_ptr() as _ };
        let result = (|| {
            if StartDocPrinterW(handle, 1, &info as *const DOC_INFO_1W as _) == 0 {
                return Err(format!("cannot start the print job ({})", std::io::Error::last_os_error()));
            }
            StartPagePrinter(handle);
            let mut written = 0u32;
            let ok = WritePrinter(handle, data.as_ptr() as _, data.len() as u32, &mut written);
            EndPagePrinter(handle);
            EndDocPrinter(handle);
            if ok == 0 || written as usize != data.len() {
                return Err(format!("the printer took {written} of {} bytes ({})", data.len(), std::io::Error::last_os_error()));
            }
            Ok(())
        })();
        ClosePrinter(handle);
        result
    }
}

pub fn send(target: &Target, data: &[u8]) -> Result<(), String> {
    if data.is_empty() || data.len() > MAX_JOB {
        return Err("invalid print job".into());
    }
    match target {
        Target::Network { host, port } => send_network(host, *port, data),
        Target::System { name } => send_system(name, data),
        Target::Device { path } => send_device(path, data),
    }
}

#[cfg(not(windows))]
pub fn list() -> Result<Vec<String>, String> {
    let out = std::process::Command::new("lpstat").arg("-e").output().map_err(|e| format!("cannot run lpstat (is CUPS installed?): {e}"))?;
    Ok(String::from_utf8_lossy(&out.stdout).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
}

#[cfg(windows)]
pub fn list() -> Result<Vec<String>, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", "Get-Printer | Select-Object -ExpandProperty Name"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn device_paths_are_ports_only() {
        if cfg!(windows) {
            assert!(valid_device("COM3") && valid_device(r"\\.\COM12") && valid_device("LPT1"));
            assert!(!valid_device(r"C:\Windows\win.ini") && !valid_device("COM") && !valid_device("CON"));
        } else {
            assert!(valid_device("/dev/usb/lp0") && valid_device("/dev/ttyUSB0") && valid_device("/dev/rfcomm0"));
            assert!(!valid_device("/etc/passwd") && !valid_device("/dev/usb/lp0/../../etc/passwd") && !valid_device("/home/x/receipt.bin"));
            assert!(!valid_device("/dev/sda"));
        }
    }

    #[test]
    fn printer_names_cannot_be_options() {
        assert!(valid_printer_name("EPSON TM-T20II") && valid_printer_name("POS-80"));
        assert!(!valid_printer_name("-o something") && !valid_printer_name("") && !valid_printer_name("a\nb"));
        assert!(valid_host("192.168.1.50") && valid_host("printer.local") && !valid_host("a b") && !valid_host(""));
    }

    #[test]
    fn sends_the_job_over_tcp() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            s.read_to_end(&mut got).unwrap();
            got
        });
        let job = b"\x1b@hello\n\x1dVB\x00".to_vec();
        send(&Target::Network { host: "127.0.0.1".into(), port }, &job).unwrap();
        assert_eq!(server.join().unwrap(), job);
    }

    #[test]
    fn unreachable_printer_is_an_error() {
        // nothing listens on port 1 of localhost
        let e = send(&Target::Network { host: "127.0.0.1".into(), port: 1 }, b"x").unwrap_err();
        assert!(e.contains("cannot connect"), "{e}");
    }

    #[test]
    fn rejects_empty_and_huge_jobs() {
        let t = Target::Network { host: "127.0.0.1".into(), port: 9 };
        assert!(send(&t, b"").is_err());
        assert!(send(&t, &vec![0u8; MAX_JOB + 1]).is_err());
    }

    #[test]
    fn target_json_shape() {
        let t: Target = serde_json::from_str(r#"{"kind":"network","host":"10.0.0.9","port":9100}"#).unwrap();
        assert!(matches!(t, Target::Network { port: 9100, .. }));
        let t: Target = serde_json::from_str(r#"{"kind":"device","path":"/dev/usb/lp0"}"#).unwrap();
        assert!(matches!(t, Target::Device { .. }));
    }
}
