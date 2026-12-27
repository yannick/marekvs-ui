//! Prometheus text parsing and the series the UI charts.

use std::collections::HashMap;

type Labels = Vec<(String, String)>;
type Samples = std::collections::HashMap<String, Vec<(Labels, f64)>>;

/// One scrape: metric name -> (labels, value) samples.
#[derive(Default, Debug, Clone)]
pub struct Scrape {
    pub at_ms: i64,
    samples: Samples,
}

fn parse_labels(s: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        while i < b.len() && (b[i] == b',' || b[i] == b' ') {
            i += 1;
        }
        let k0 = i;
        while i < b.len() && b[i] != b'=' {
            i += 1;
        }
        let key = s[k0..i].trim().to_string();
        i += 1; // '='
        if i >= b.len() || b[i] != b'"' {
            break;
        }
        i += 1;
        let mut val = String::new();
        while i < b.len() && b[i] != b'"' {
            if b[i] == b'\\' && i + 1 < b.len() {
                i += 1;
                val.push(match b[i] {
                    b'n' => '\n',
                    c => c as char,
                });
            } else {
                let ch = s[i..].chars().next().unwrap_or('?');
                val.push(ch);
                i += ch.len_utf8() - 1;
            }
            i += 1;
        }
        i += 1; // closing quote
        if !key.is_empty() {
            out.push((key, val));
        }
    }
    out
}

impl Scrape {
    pub fn parse(text: &str, at_ms: i64) -> Scrape {
        let mut samples = Samples::new();
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let (name, labels, rest) = match line.find('{') {
                Some(open) => {
                    let Some(close) = line.rfind('}') else {
                        continue;
                    };
                    (
                        &line[..open],
                        parse_labels(&line[open + 1..close]),
                        &line[close + 1..],
                    )
                }
                None => match line.split_once(' ') {
                    Some((n, r)) => (n, Vec::new(), r),
                    None => continue,
                },
            };
            let Some(v) = rest.split_whitespace().next() else {
                continue;
            };
            let v = match v {
                "+Inf" => f64::INFINITY,
                "-Inf" => f64::NEG_INFINITY,
                "NaN" => f64::NAN,
                v => match v.parse() {
                    Ok(v) => v,
                    Err(_) => continue,
                },
            };
            samples
                .entry(name.to_string())
                .or_default()
                .push((labels, v));
        }
        Scrape { at_ms, samples }
    }

    pub fn has(&self, name: &str) -> bool {
        self.samples.contains_key(name)
    }

    /// Sum of every sample of `name`.
    pub fn sum(&self, name: &str) -> Option<f64> {
        self.samples
            .get(name)
            .map(|s| s.iter().map(|(_, v)| v).sum())
    }

    /// Sum per value of `label`.
    pub fn by(&self, name: &str, label: &str) -> HashMap<String, f64> {
        let mut out = HashMap::new();
        for (labels, v) in self.samples.get(name).into_iter().flatten() {
            if let Some((_, l)) = labels.iter().find(|(k, _)| k == label) {
                *out.entry(l.clone()).or_insert(0.0) += v;
            }
        }
        out
    }

    pub fn label(&self, name: &str, label: &str) -> Option<String> {
        self.samples
            .get(name)?
            .iter()
            .find_map(|(l, _)| l.iter().find(|(k, _)| k == label).map(|(_, v)| v.clone()))
    }

    /// Cumulative histogram buckets of `name` (le -> count), summed over
    /// every other label, optionally only where `label` = `value`.
    pub fn buckets(&self, name: &str, filter: Option<(&str, &str)>) -> Vec<(f64, f64)> {
        let mut by_le: HashMap<u64, (f64, f64)> = HashMap::new();
        for (labels, v) in self
            .samples
            .get(&format!("{name}_bucket"))
            .into_iter()
            .flatten()
        {
            if let Some((k, want)) = filter
                && !labels.iter().any(|(lk, lv)| lk == k && lv == want)
            {
                continue;
            }
            let Some(le) = labels.iter().find(|(k, _)| k == "le") else {
                continue;
            };
            let le: f64 = match le.1.as_str() {
                "+Inf" => f64::INFINITY,
                s => match s.parse() {
                    Ok(x) => x,
                    Err(_) => continue,
                },
            };
            let e = by_le.entry(le.to_bits()).or_insert((le, 0.0));
            e.1 += v;
        }
        let mut out: Vec<(f64, f64)> = by_le.into_values().collect();
        out.sort_by(|a, b| a.0.total_cmp(&b.0));
        out
    }
}

/// Bucket counts gained between two scrapes.
fn bucket_delta(prev: &[(f64, f64)], cur: &[(f64, f64)]) -> Vec<(f64, f64)> {
    cur.iter()
        .map(|&(le, c)| {
            let p = prev
                .iter()
                .find(|(l, _)| l.to_bits() == le.to_bits())
                .map_or(0.0, |x| x.1);
            (le, (c - p).max(0.0))
        })
        .collect()
}

/// `histogram_quantile` over cumulative buckets, as Prometheus computes it.
pub fn quantile(q: f64, buckets: &[(f64, f64)]) -> f64 {
    let Some(&(_, total)) = buckets.last() else {
        return f64::NAN;
    };
    if total <= 0.0 {
        return f64::NAN;
    }
    let rank = q * total;
    let mut prev_le = 0.0;
    let mut prev_count = 0.0;
    for &(le, count) in buckets {
        if count >= rank {
            if le.is_infinite() {
                return prev_le;
            }
            let span = count - prev_count;
            if span <= 0.0 {
                return le;
            }
            return prev_le + (le - prev_le) * (rank - prev_count) / span;
        }
        prev_le = le;
        prev_count = count;
    }
    prev_le
}

pub struct SeriesDef {
    pub id: &'static str,
    pub label: &'static str,
    pub unit: &'static str,
    pub combine: &'static str,
}

const fn s(
    id: &'static str,
    label: &'static str,
    unit: &'static str,
    combine: &'static str,
) -> SeriesDef {
    SeriesDef {
        id,
        label,
        unit,
        combine,
    }
}

/// Everything the UI charts, in NodeSample.values order.
pub const SERIES: &[SeriesDef] = &[
    s("ops", "Commands", "ops", "sum"),
    s("errors", "Errors", "per_s", "sum"),
    s("p50", "Latency p50", "seconds", "max"),
    s("p99", "Latency p99", "seconds", "max"),
    s("clients", "Clients", "count", "sum"),
    s("net_in", "Client traffic in", "bytes_per_s", "sum"),
    s("net_out", "Client traffic out", "bytes_per_s", "sum"),
    s("mesh_in", "Mesh traffic in", "bytes_per_s", "sum"),
    s("mesh_out", "Mesh traffic out", "bytes_per_s", "sum"),
    s("repl_sent", "Replicated out", "ops", "sum"),
    s("repl_applied", "Replicated in", "ops", "sum"),
    s("repl_backlog", "Replication backlog", "bytes", "sum"),
    s("disk_used", "Disk used", "bytes", "sum"),
    s("disk_total", "Disk size", "bytes", "sum"),
    s("db_bytes", "Data in tables", "bytes", "sum"),
    s("entries", "Records in tables", "count", "sum"),
    s("compaction_debt", "Compaction debt", "bytes", "sum"),
    s("cache_hit", "Block cache hits", "ratio", "avg"),
    s("owned", "Owned partitions", "count", "sum"),
    s(
        "underreplicated",
        "Under-replicated partitions",
        "count",
        "max",
    ),
    s("ae_repairs", "Anti-entropy repairs", "per_s", "sum"),
    s("fetches", "Read-through fetches", "per_s", "sum"),
    s("expired", "Expired records", "per_s", "sum"),
    s("storage_errors", "Storage errors", "per_s", "sum"),
    s("pg_lag", "PostgreSQL lag", "bytes", "max"),
    s("uptime", "Uptime", "seconds", "max"),
];

pub struct Derived {
    pub values: Vec<f64>,
    pub commands: Vec<(String, f64, f64, f64)>,
    pub version: Option<String>,
}

const DURATION: &str = "marekvs_command_duration_seconds";

/// The series of one node, from its last two scrapes (rates need both).
pub fn derive(prev: Option<&Scrape>, cur: &Scrape) -> Derived {
    let dt = prev
        .map(|p| (cur.at_ms - p.at_ms) as f64 / 1000.0)
        .filter(|d| *d > 0.0);
    let rate = |name: &str| -> f64 {
        match (prev, dt, cur.sum(name)) {
            // A counter with no samples yet has not been exported (an empty
            // counter vec): it is zero, not unknown.
            (Some(p), Some(dt), c) => {
                let (c, pv) = (c.unwrap_or(0.0), p.sum(name).unwrap_or(0.0));
                if c >= pv { (c - pv) / dt } else { f64::NAN } // restarted
            }
            _ => f64::NAN,
        }
    };
    let gauge = |name: &str| cur.sum(name).unwrap_or(f64::NAN);
    let lat = |q: f64| match prev {
        Some(p) => quantile(
            q,
            &bucket_delta(&p.buckets(DURATION, None), &cur.buckets(DURATION, None)),
        ),
        None => f64::NAN,
    };
    let cache_hit = match prev {
        Some(p) => {
            let d = |n: &str| cur.sum(n).unwrap_or(0.0) - p.sum(n).unwrap_or(0.0);
            let (h, m) = (
                d("marekvs_db_block_cache_hits_total"),
                d("marekvs_db_block_cache_misses_total"),
            );
            if h + m > 0.0 && h >= 0.0 && m >= 0.0 {
                h / (h + m)
            } else {
                f64::NAN
            }
        }
        None => f64::NAN,
    };
    let storage_errors = {
        let (a, b) = (
            rate("marekvs_storage_read_errors_total"),
            rate("marekvs_storage_write_errors_total"),
        );
        if a.is_nan() && b.is_nan() {
            f64::NAN
        } else {
            a.max(0.0) + b.max(0.0)
        }
    };
    let disk_used = gauge("marekvs_disk_total_bytes") - gauge("marekvs_disk_avail_bytes");
    let values = SERIES
        .iter()
        .map(|d| match d.id {
            "ops" => rate("marekvs_commands_total"),
            "errors" => rate("marekvs_command_errors_total"),
            "p50" => lat(0.5),
            "p99" => lat(0.99),
            "clients" => gauge("marekvs_connected_clients"),
            "net_in" => rate("marekvs_net_input_bytes_total"),
            "net_out" => rate("marekvs_net_output_bytes_total"),
            "mesh_in" => rate("marekvs_mesh_input_bytes_total"),
            "mesh_out" => rate("marekvs_mesh_output_bytes_total"),
            "repl_sent" => rate("marekvs_repl_ops_sent_total"),
            "repl_applied" => rate("marekvs_repl_ops_applied_total"),
            "repl_backlog" => gauge("marekvs_ring_bytes"),
            "disk_used" => disk_used,
            "disk_total" => gauge("marekvs_disk_total_bytes"),
            "db_bytes" => gauge("marekvs_db_total_bytes"),
            "entries" => gauge("marekvs_db_entries"),
            "compaction_debt" => gauge("marekvs_db_compaction_debt_bytes"),
            "cache_hit" => cache_hit,
            "owned" => gauge("marekvs_cluster_owned_partitions"),
            "underreplicated" => gauge("marekvs_cluster_underreplicated_partitions"),
            "ae_repairs" => rate("marekvs_ae_repair_ops_total"),
            "fetches" => rate("marekvs_fetches_issued_total"),
            "expired" => rate("marekvs_expiry_records_total"),
            "storage_errors" => storage_errors,
            "pg_lag" => {
                if cur.has("marekvs_pg_lag_bytes") {
                    cur.by("marekvs_pg_lag_bytes", "source")
                        .values()
                        .copied()
                        .fold(0.0, f64::max)
                } else {
                    f64::NAN
                }
            }
            "uptime" => gauge("marekvs_uptime_seconds"),
            _ => f64::NAN,
        })
        .collect();

    let mut commands = Vec::new();
    if let (Some(p), Some(dt)) = (prev, dt) {
        let (pc, cc) = (
            p.by("marekvs_commands_total", "cmd"),
            cur.by("marekvs_commands_total", "cmd"),
        );
        let (pe, ce) = (
            p.by("marekvs_command_errors_total", "cmd"),
            cur.by("marekvs_command_errors_total", "cmd"),
        );
        for (cmd, c) in &cc {
            let ops = (c - pc.get(cmd).copied().unwrap_or(0.0)) / dt;
            if ops <= 0.0 {
                continue;
            }
            let errors =
                ((ce.get(cmd).copied().unwrap_or(0.0) - pe.get(cmd).copied().unwrap_or(0.0)) / dt)
                    .max(0.0);
            let p99 = quantile(
                0.99,
                &bucket_delta(
                    &p.buckets(DURATION, Some(("cmd", cmd))),
                    &cur.buckets(DURATION, Some(("cmd", cmd))),
                ),
            );
            commands.push((cmd.clone(), ops, p99, errors));
        }
        commands.sort_by(|a, b| b.1.total_cmp(&a.1));
        commands.truncate(12);
    }
    Derived {
        values,
        commands,
        version: cur.label("marekvs_info", "version"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = r#"
# HELP marekvs_commands_total Commands processed, by command
# TYPE marekvs_commands_total counter
marekvs_commands_total{cmd="GET"} 100
marekvs_commands_total{cmd="SET"} 50
marekvs_connected_clients 3
marekvs_info{version="0.7.1",node_id="2"} 1
marekvs_command_duration_seconds_bucket{cmd="GET",le="0.001"} 90
marekvs_command_duration_seconds_bucket{cmd="GET",le="0.01"} 100
marekvs_command_duration_seconds_bucket{cmd="GET",le="+Inf"} 100
"#;
    const B: &str = r#"
marekvs_commands_total{cmd="GET"} 1100
marekvs_commands_total{cmd="SET"} 50
marekvs_connected_clients 4
marekvs_command_duration_seconds_bucket{cmd="GET",le="0.001"} 590
marekvs_command_duration_seconds_bucket{cmd="GET",le="0.01"} 1100
marekvs_command_duration_seconds_bucket{cmd="GET",le="+Inf"} 1100
"#;

    fn val(d: &Derived, id: &str) -> f64 {
        d.values[SERIES.iter().position(|s| s.id == id).unwrap()]
    }

    #[test]
    fn rates_gauges_quantiles_and_commands() {
        let a = Scrape::parse(A, 0);
        let b = Scrape::parse(B, 2000);
        let d = derive(Some(&a), &b);
        assert_eq!(val(&d, "ops"), 500.0);
        assert_eq!(val(&d, "clients"), 4.0);
        // 1000 new: 500 under 1 ms, 500 between 1 and 10 ms.
        assert!((val(&d, "p50") - 0.001).abs() < 1e-9);
        assert!(val(&d, "p99") > 0.009 && val(&d, "p99") <= 0.01);
        assert_eq!(d.commands.len(), 1, "SET did not run");
        assert_eq!(d.commands[0].0, "GET");
        assert_eq!(a.label("marekvs_info", "version").as_deref(), Some("0.7.1"));
        assert!(val(&derive(None, &a), "ops").is_nan());
        assert_eq!(val(&d, "errors"), 0.0, "an unexported counter is zero");
    }

    #[test]
    fn a_restart_is_not_a_negative_rate() {
        let d = derive(Some(&Scrape::parse(B, 0)), &Scrape::parse(A, 1000));
        assert!(val(&d, "ops").is_nan());
    }

    #[test]
    fn labels_with_escapes() {
        let s = Scrape::parse("m{a=\"x\\\"y\",b=\"z\"} 2\n", 0);
        assert_eq!(s.label("m", "a").as_deref(), Some("x\"y"));
        assert_eq!(s.label("m", "b").as_deref(), Some("z"));
    }
}
