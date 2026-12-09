//! Checks `DATABASE_URL` before connecting, so a wrong hosted-database setting (for example a
//! Supabase connection string for the wrong pooler mode) fails at start-up with a clear message
//! instead of odd errors later.
//!
//! * A database on this computer (localhost, 127.0.0.1, ::1 or a socket) is used as given.
//! * Any other database must be reached over TLS: the default `sslmode=prefer` becomes `require`;
//!   `sslmode=disable` or `allow` is refused.
//! * Port 6543 is a transaction-mode pooler (Supabase's Supavisor, PgBouncer). ChimpPOS needs
//!   prepared statements and session locks (the fiscal worker), which transaction mode does not
//!   keep, so it is refused: use the direct connection or the session pooler on port 5432.

use std::str::FromStr;

use sqlx::postgres::{PgConnectOptions, PgSslMode};

/// What kind of database the URL points at; logged at start-up (never the password).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseTarget {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub local: bool,
}

impl DatabaseTarget {
    pub fn describe(&self) -> String {
        let place = if self.local { "on this computer" } else { "hosted, over TLS" };
        format!("{}:{}/{} ({place})", self.host, self.port, self.database)
    }
}

pub fn is_local_host(host: &str) -> bool {
    let h = host.trim_matches(|c| c == '[' || c == ']');
    h.is_empty() || h.starts_with('/') || h.eq_ignore_ascii_case("localhost") || h == "127.0.0.1" || h == "::1"
}

/// Parses and checks a `DATABASE_URL`, returning connect options ready to use.
pub fn connect_options(url: &str) -> Result<(PgConnectOptions, DatabaseTarget), String> {
    let options = PgConnectOptions::from_str(url)
        .map_err(|e| format!("DATABASE_URL is not a valid PostgreSQL URL: {e}"))?;
    let host = options.get_host().to_owned();
    let port = options.get_port();
    let local = options.get_socket().is_some() || is_local_host(&host);
    let target = DatabaseTarget {
        host: host.clone(),
        port,
        database: options.get_database().unwrap_or("postgres").to_owned(),
        local,
    };
    if local {
        return Ok((options, target));
    }
    if port == 6543 {
        return Err(format!(
            "DATABASE_URL points at {host}:6543, a transaction-mode connection pooler. ChimpPOS needs a \
             direct connection or the session pooler (port 5432): on Supabase, open Connect and copy \
             the \"Direct connection\" or \"Session pooler\" string."
        ));
    }
    let options = match options.get_ssl_mode() {
        PgSslMode::Disable | PgSslMode::Allow => {
            return Err(format!(
                "DATABASE_URL turns encryption off (sslmode=disable or allow) for {host}, which is not \
                 on this computer. Remove sslmode or use sslmode=require."
            ));
        }
        PgSslMode::Prefer => options.ssl_mode(PgSslMode::Require),
        _ => options,
    };
    Ok((options, target))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_databases_are_used_as_given() {
        for url in [
            "postgres://u:p@127.0.0.1/chimp_pos_dev",
            "postgres://u:p@localhost:5433/x?sslmode=disable",
            "postgres://u:p@[::1]/x",
        ] {
            let (o, t) = connect_options(url).unwrap();
            assert!(t.local, "{url}");
            assert!(!matches!(o.get_ssl_mode(), PgSslMode::Require), "{url}");
        }
    }

    #[test]
    fn hosted_databases_need_tls() {
        let (o, t) = connect_options("postgres://postgres.abc:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres").unwrap();
        assert!(!t.local);
        assert!(matches!(o.get_ssl_mode(), PgSslMode::Require));
        let (o, _) = connect_options("postgres://postgres:pw@db.abc.supabase.co:5432/postgres?sslmode=verify-full").unwrap();
        assert!(matches!(o.get_ssl_mode(), PgSslMode::VerifyFull));
        assert!(connect_options("postgres://postgres:pw@db.abc.supabase.co/postgres?sslmode=disable").is_err());
    }

    #[test]
    fn transaction_mode_poolers_are_refused() {
        let err = connect_options("postgres://postgres.abc:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres").unwrap_err();
        assert!(err.contains("Session pooler"), "{err}");
    }

    #[test]
    fn the_description_has_no_password() {
        let (_, t) = connect_options("postgres://postgres:secret-pw@db.abc.supabase.co:5432/postgres").unwrap();
        assert!(!t.describe().contains("secret-pw"));
        assert_eq!(t.describe(), "db.abc.supabase.co:5432/postgres (hosted, over TLS)");
    }
}
