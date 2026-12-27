//! Connections to the nodes, and the cluster's membership and partition map.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::{Mutex, RwLock};
use redis::aio::MultiplexedConnection;
use redis::{AsyncConnectionConfig, Value};

use crate::config::Config;
use crate::slot::PARTITIONS;

#[derive(Clone, Debug, PartialEq)]
pub struct NodeInfo {
    pub id: u32,
    pub resp_addr: Option<String>,
    pub phase: String,
    pub generation: u64,
}

impl NodeInfo {
    /// Where the node serves /metrics: its RESP host, on `cfg`'s port.
    pub fn metrics_addr(&self, cfg: &Config) -> Option<String> {
        let addr = self.resp_addr.as_deref()?;
        let (host, resp_port) = addr.rsplit_once(':')?;
        let port = match cfg.metrics_port_offset {
            Some(off) => (resp_port.parse::<i32>().ok()? + off).clamp(1, 65535) as u16,
            None => cfg.metrics_port,
        };
        Some(format!("{host}:{port}"))
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Topology {
    pub epoch: u64,
    pub nodes: Vec<NodeInfo>,
    /// Owners of each partition, primary first; empty when unknown.
    pub owners: Vec<Vec<u32>>,
    pub error: Option<String>,
}

impl Topology {
    /// The node that should answer for each partition: its first owner that
    /// `usable` accepts. None where no owner is usable.
    pub fn assignment(&self, usable: impl Fn(u32) -> bool) -> Vec<Option<u32>> {
        self.owners
            .iter()
            .map(|o| o.iter().copied().find(|&n| usable(n)))
            .collect()
    }

    pub fn node(&self, id: u32) -> Option<&NodeInfo> {
        self.nodes.iter().find(|n| n.id == id)
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub struct Cluster {
    pub cfg: Config,
    conns: Mutex<HashMap<String, MultiplexedConnection>>,
    topo: RwLock<Arc<Topology>>,
    pub http: reqwest::Client,
}

fn bulk_str(v: &Value) -> Option<String> {
    match v {
        Value::BulkString(b) => Some(String::from_utf8_lossy(b).into_owned()),
        Value::SimpleString(s) => Some(s.clone()),
        Value::VerbatimString { text, .. } => Some(text.clone()),
        Value::Okay => Some("OK".into()),
        _ => None,
    }
}

fn int(v: &Value) -> Option<i64> {
    match v {
        Value::Int(n) => Some(*n),
        other => bulk_str(other)?.parse().ok(),
    }
}

/// A RESP3 map or a RESP2 flat [k, v, k, v] array, as pairs.
fn pairs(v: &Value) -> Vec<(String, &Value)> {
    match v {
        Value::Map(m) => m
            .iter()
            .filter_map(|(k, v)| Some((bulk_str(k)?, v)))
            .collect(),
        Value::Array(a) => a
            .chunks(2)
            .filter_map(|c| match c {
                [k, v] => Some((bulk_str(k)?, v)),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Array(a) | Value::Set(a) => a,
        _ => &[],
    }
}

impl Cluster {
    pub fn new(cfg: Config) -> Arc<Cluster> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .connect_timeout(Duration::from_secs(2))
            .build()
            .expect("http client");
        Arc::new(Cluster {
            cfg,
            conns: Mutex::new(HashMap::new()),
            topo: RwLock::new(Arc::new(Topology::default())),
            http,
        })
    }

    pub fn topology(&self) -> Arc<Topology> {
        self.topo.read().clone()
    }

    fn url(&self, addr: &str) -> String {
        fn enc(s: &str) -> String {
            s.bytes()
                .map(|b| match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                        (b as char).to_string()
                    }
                    _ => format!("%{b:02X}"),
                })
                .collect()
        }
        match (&self.cfg.username, &self.cfg.password) {
            (Some(u), Some(p)) => format!("redis://{}:{}@{addr}/", enc(u), enc(p)),
            (None, Some(p)) => format!("redis://:{}@{addr}/", enc(p)),
            _ => format!("redis://{addr}/"),
        }
    }

    /// A shared connection to `addr`, opened on first use.
    pub async fn conn(&self, addr: &str) -> redis::RedisResult<MultiplexedConnection> {
        if let Some(c) = self.conns.lock().get(addr) {
            return Ok(c.clone());
        }
        let client = redis::Client::open(self.url(addr))?;
        let config = AsyncConnectionConfig::new()
            .set_connection_timeout(Some(Duration::from_secs(2)))
            .set_response_timeout(Some(self.cfg.command_timeout));
        let c = client
            .get_multiplexed_async_connection_with_config(&config)
            .await?;
        self.conns.lock().insert(addr.to_string(), c.clone());
        Ok(c)
    }

    /// A connection of its own, not shared: for long work (a scan) that
    /// must not hold up the interactive commands on the shared one.
    pub async fn dedicated_conn(&self, addr: &str) -> redis::RedisResult<MultiplexedConnection> {
        let client = redis::Client::open(self.url(addr))?;
        let config = AsyncConnectionConfig::new()
            .set_connection_timeout(Some(Duration::from_secs(2)))
            .set_response_timeout(Some(self.cfg.command_timeout));
        client
            .get_multiplexed_async_connection_with_config(&config)
            .await
    }

    /// Forget a connection that failed, so the next use reconnects.
    pub fn drop_conn(&self, addr: &str) {
        self.conns.lock().remove(addr);
    }

    pub async fn node_conn(&self, id: u32) -> Result<(String, MultiplexedConnection), String> {
        let addr = self
            .topology()
            .node(id)
            .and_then(|n| n.resp_addr.clone())
            .ok_or_else(|| format!("node {id} has no client address"))?;
        let c = self.conn(&addr).await.map_err(|e| e.to_string())?;
        Ok((addr, c))
    }

    /// Run a command on `addr`, dropping the connection if it broke.
    pub async fn query(&self, addr: &str, cmd: &redis::Cmd) -> redis::RedisResult<Value> {
        let mut c = self.conn(addr).await?;
        let r = cmd.query_async::<Value>(&mut c).await;
        if let Err(e) = &r
            && (e.is_io_error() || e.is_connection_dropped() || e.is_timeout())
        {
            self.drop_conn(addr);
        }
        r
    }

    /// Addresses to ask for the topology: known nodes first, then seeds.
    fn discovery_addrs(&self) -> Vec<String> {
        let topo = self.topology();
        let mut addrs: Vec<String> = topo
            .nodes
            .iter()
            .filter_map(|n| n.resp_addr.clone())
            .collect();
        for s in &self.cfg.seeds {
            if !addrs.contains(s) {
                addrs.push(s.clone());
            }
        }
        addrs
    }

    /// Ask the cluster for its membership and partition map, trying each
    /// known address in turn. Returns the new topology and whether it changed.
    pub async fn refresh(&self) -> (Arc<Topology>, bool) {
        let mut last_err = String::from("no address to ask");
        for addr in self.discovery_addrs() {
            match self.read_topology(&addr).await {
                Ok(t) => {
                    let t = Arc::new(t);
                    let changed = **self.topo.read() != *t;
                    *self.topo.write() = t.clone();
                    return (t, changed);
                }
                Err(e) => last_err = format!("{addr}: {e}"),
            }
        }
        let mut t = (*self.topology()).clone();
        let changed = t.error.as_deref() != Some(last_err.as_str());
        t.error = Some(last_err);
        let t = Arc::new(t);
        *self.topo.write() = t.clone();
        (t, changed)
    }

    async fn read_topology(&self, addr: &str) -> Result<Topology, String> {
        let members = self.query(addr, redis::cmd("CLUSTER").arg("MEMBERS")).await;
        match members {
            Ok(m) => {
                let parts = self
                    .query(addr, redis::cmd("CLUSTER").arg("PARTITIONS"))
                    .await
                    .map_err(|e| e.to_string())?;
                let info = self
                    .query(addr, redis::cmd("CLUSTER").arg("INFO"))
                    .await
                    .ok()
                    .and_then(|v| bulk_str(&v));
                Ok(Topology {
                    epoch: epoch_of(info.as_deref()),
                    nodes: parse_members(&m),
                    owners: items(&parts)
                        .iter()
                        .map(|o| items(o).iter().filter_map(int).map(|n| n as u32).collect())
                        .collect(),
                    error: None,
                })
            }
            Err(e) if is_unknown(&e) => self.read_topology_compat(addr).await,
            Err(e) if e.to_string().contains("cluster support disabled") => Ok(Topology {
                nodes: vec![NodeInfo {
                    id: 0,
                    resp_addr: Some(addr.to_string()),
                    phase: "active".into(),
                    generation: 0,
                }],
                ..Topology::default()
            }),
            Err(e) => Err(e.to_string()),
        }
    }

    /// marekvs before 0.7.1: CLUSTER NODES and CLUSTER SLOTS. Phases and
    /// members without a client address are not visible there.
    async fn read_topology_compat(&self, addr: &str) -> Result<Topology, String> {
        let nodes = self
            .query(addr, redis::cmd("CLUSTER").arg("NODES"))
            .await
            .map_err(|e| e.to_string())?;
        let slots = self
            .query(addr, redis::cmd("CLUSTER").arg("SLOTS"))
            .await
            .map_err(|e| e.to_string())?;
        let mut out = Topology::default();
        for line in bulk_str(&nodes).unwrap_or_default().lines() {
            let f: Vec<&str> = line.split_whitespace().collect();
            let (Some(id), Some(ep)) = (f.first(), f.get(1)) else {
                continue;
            };
            let Ok(id) = u32::from_str_radix(id, 16) else {
                continue;
            };
            out.nodes.push(NodeInfo {
                id,
                resp_addr: Some(ep.split('@').next().unwrap_or(ep).to_string()),
                phase: "active".into(),
                generation: f.get(6).and_then(|g| g.parse().ok()).unwrap_or(0),
            });
        }
        out.owners = vec![Vec::new(); PARTITIONS];
        for range in items(&slots) {
            let r = items(range);
            let (Some(start), Some(end)) = (r.first().and_then(int), r.get(1).and_then(int)) else {
                continue;
            };
            let owners: Vec<u32> = r[2..]
                .iter()
                .filter_map(|n| items(n).get(2).and_then(bulk_str))
                .filter_map(|h| u32::from_str_radix(&h, 16).ok())
                .collect();
            let (first, last) = (
                (start as usize) >> 2,
                ((end as usize) >> 2).min(PARTITIONS - 1),
            );
            if first <= last {
                out.owners[first..=last].fill(owners);
            }
        }
        Ok(out)
    }
}

pub fn is_unknown(e: &redis::RedisError) -> bool {
    let s = e.to_string().to_ascii_lowercase();
    s.contains("unknown") && (s.contains("command") || s.contains("subcommand"))
}

fn epoch_of(info: Option<&str>) -> u64 {
    info.and_then(|s| {
        s.lines()
            .find_map(|l| l.strip_prefix("cluster_current_epoch:"))
            .and_then(|v| v.trim().parse().ok())
    })
    .unwrap_or(0)
}

fn parse_members(v: &Value) -> Vec<NodeInfo> {
    let mut nodes: Vec<NodeInfo> = items(v)
        .iter()
        .filter_map(|m| {
            let p = pairs(m);
            let get = |k: &str| p.iter().find(|(n, _)| n == k).map(|(_, v)| *v);
            Some(NodeInfo {
                id: get("node").and_then(int)? as u32,
                resp_addr: get("resp-addr").and_then(bulk_str),
                phase: get("phase").and_then(bulk_str).unwrap_or_default(),
                generation: get("generation").and_then(int).unwrap_or(0) as u64,
            })
        })
        .collect();
    nodes.sort_by_key(|n| n.id);
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn members_parse_from_resp2_and_resp3() {
        let entry = |id: i64, phase: &str| {
            vec![
                (Value::BulkString(b"node".to_vec()), Value::Int(id)),
                (
                    Value::BulkString(b"resp-addr".to_vec()),
                    Value::BulkString(b"10.0.0.1:6379".to_vec()),
                ),
                (
                    Value::BulkString(b"phase".to_vec()),
                    Value::BulkString(phase.as_bytes().to_vec()),
                ),
                (Value::BulkString(b"generation".to_vec()), Value::Int(7)),
            ]
        };
        let resp3 = Value::Array(vec![
            Value::Map(entry(2, "joining")),
            Value::Map(entry(1, "active")),
        ]);
        let flat = |e: Vec<(Value, Value)>| {
            Value::Array(e.into_iter().flat_map(|(k, v)| [k, v]).collect())
        };
        let resp2 = Value::Array(vec![flat(entry(2, "joining")), flat(entry(1, "active"))]);
        for v in [resp3, resp2] {
            let n = parse_members(&v);
            assert_eq!(n.len(), 2);
            assert_eq!((n[0].id, n[0].phase.as_str()), (1, "active"));
            let mut cfg = Config::from_env().unwrap();
            cfg.metrics_port = 9121;
            cfg.metrics_port_offset = None;
            assert_eq!(n[1].metrics_addr(&cfg).as_deref(), Some("10.0.0.1:9121"));
            cfg.metrics_port_offset = Some(30);
            assert_eq!(n[1].metrics_addr(&cfg).as_deref(), Some("10.0.0.1:6409"));
        }
    }

    #[test]
    fn assignment_skips_unusable_owners() {
        let t = Topology {
            owners: vec![vec![1, 2], vec![2, 1], vec![]],
            ..Topology::default()
        };
        assert_eq!(t.assignment(|n| n != 1), vec![Some(2), Some(2), None]);
    }
}
