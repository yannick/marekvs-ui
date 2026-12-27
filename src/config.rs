//! Settings, all from the environment (a container's natural interface).

use std::net::SocketAddr;
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct Config {
    pub listen: SocketAddr,
    /// RESP addresses to discover the cluster from.
    pub seeds: Vec<String>,
    /// Port of each node's metrics endpoint, on its RESP host.
    pub metrics_port: u16,
    /// When set, a node's metrics port is its RESP port plus this (several
    /// nodes on one host).
    pub metrics_port_offset: Option<i32>,
    pub interval: Duration,
    pub history: Duration,
    pub password: Option<String>,
    pub username: Option<String>,
    /// Required on every Admin call; Admin is off without it.
    pub admin_token: Option<String>,
    /// Sent to marekvs's /drain and /undrain (its MAREKVS_ADMIN_TOKEN).
    pub node_admin_token: Option<String>,
    pub scan_max_keys: u64,
    pub command_timeout: Duration,
}

pub const HELP: &str = "\
marekvs-ui: live fleet status, metrics and a keyspace explorer for marekvs.

Environment:
  MAREKVS_UI_LISTEN             address to serve on (default 0.0.0.0:8080)
  MAREKVS_UI_SEEDS              comma-separated RESP addresses (default 127.0.0.1:6379)
  MAREKVS_UI_METRICS_PORT       each node's metrics port (default 9121)
  MAREKVS_UI_METRICS_PORT_OFFSET  instead: metrics port = RESP port + this,
                                for several nodes on one host
  MAREKVS_UI_INTERVAL_MS        poll interval (default 1000)
  MAREKVS_UI_HISTORY_SECONDS    history kept in memory (default 900)
  MAREKVS_UI_USERNAME           RESP username, if any
  MAREKVS_UI_PASSWORD           RESP password (marekvs requirepass)
  MAREKVS_UI_ADMIN_TOKEN        enables editing, the console and draining;
                                the browser must present it
  MAREKVS_UI_NODE_ADMIN_TOKEN   marekvs's MAREKVS_ADMIN_TOKEN, for draining
  MAREKVS_UI_SCAN_MAX_KEYS      default key limit of an explorer scan (default 1000000)
  MAREKVS_UI_COMMAND_TIMEOUT_MS timeout of one command (default 10000)
  RUST_LOG                      log filter (default info)
";

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn num<T: std::str::FromStr>(name: &str, default: T) -> Result<T, String> {
    match var(name) {
        None => Ok(default),
        Some(v) => v
            .trim()
            .parse()
            .map_err(|_| format!("{name}: not a number: {v:?}")),
    }
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let listen = var("MAREKVS_UI_LISTEN").unwrap_or_else(|| "0.0.0.0:8080".into());
        let listen = listen
            .parse()
            .map_err(|_| format!("MAREKVS_UI_LISTEN: not an address: {listen:?}"))?;
        let seeds: Vec<String> = var("MAREKVS_UI_SEEDS")
            .unwrap_or_else(|| "127.0.0.1:6379".into())
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if seeds.is_empty() {
            return Err("MAREKVS_UI_SEEDS: no address".into());
        }
        let interval = Duration::from_millis(num("MAREKVS_UI_INTERVAL_MS", 1000u64)?.max(100));
        let history = Duration::from_secs(num("MAREKVS_UI_HISTORY_SECONDS", 900u64)?.max(10));
        Ok(Config {
            listen,
            seeds,
            metrics_port: num("MAREKVS_UI_METRICS_PORT", 9121u16)?,
            metrics_port_offset: match var("MAREKVS_UI_METRICS_PORT_OFFSET") {
                None => None,
                Some(_) => Some(num("MAREKVS_UI_METRICS_PORT_OFFSET", 0i32)?),
            },
            interval,
            history,
            password: var("MAREKVS_UI_PASSWORD"),
            username: var("MAREKVS_UI_USERNAME"),
            admin_token: var("MAREKVS_UI_ADMIN_TOKEN"),
            node_admin_token: var("MAREKVS_UI_NODE_ADMIN_TOKEN"),
            scan_max_keys: num("MAREKVS_UI_SCAN_MAX_KEYS", 1_000_000u64)?.max(1),
            command_timeout: Duration::from_millis(
                num("MAREKVS_UI_COMMAND_TIMEOUT_MS", 10_000u64)?.max(100),
            ),
        })
    }

    /// Samples kept per series.
    pub fn history_len(&self) -> usize {
        (self.history.as_millis() / self.interval.as_millis()).max(1) as usize
    }
}
