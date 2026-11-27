//! Sends a file of raw printer bytes (ESC/POS) to a receipt printer, using the same code as the app.
//! Handy for checking a printer before setting it up in ChimpPOS:
//!
//!   cargo run --example print_raw -- network 192.168.1.50 9100 receipt.bin
//!   cargo run --example print_raw -- system "EPSON TM-T20II" receipt.bin
//!   cargo run --example print_raw -- device /dev/usb/lp0 receipt.bin
use chimppos_desktop_lib::printer::{send, Target};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (target, file) = match a.first().map(String::as_str) {
        Some("network") if a.len() == 4 => (Target::Network { host: a[1].clone(), port: a[2].parse().expect("port") }, &a[3]),
        Some("system") if a.len() == 3 => (Target::System { name: a[1].clone() }, &a[2]),
        Some("device") if a.len() == 3 => (Target::Device { path: a[1].clone() }, &a[2]),
        _ => {
            eprintln!("usage: print_raw network HOST PORT FILE | system NAME FILE | device PATH FILE");
            std::process::exit(2);
        }
    };
    let data = std::fs::read(file).expect("read file");
    match send(&target, &data) {
        Ok(()) => println!("sent {} bytes", data.len()),
        Err(e) => {
            eprintln!("failed: {e}");
            std::process::exit(1);
        }
    }
}
