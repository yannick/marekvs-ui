//! The keyspace explorer: a cluster-wide sized scan into a prefix tree, and a
//! live view of one key.

use std::collections::{HashSet, VecDeque};
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use futures_util::Stream;
use parking_lot::Mutex;
use prost::Message;
use redis::Value;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tonic::{Request, Response, Status};

use crate::cluster::{Cluster, now_ms};
use crate::pb;
use crate::resp::{bytes, int, items, render, text};
use crate::slot::{PARTITIONS, partition};
use crate::trie::Trie;

const SCAN_COUNT: usize = 1000;
const KEPT_SCANS: usize = 8;

pub struct Explorer {
    cluster: Arc<Cluster>,
    scans: Mutex<VecDeque<(String, Arc<Mutex<Trie>>)>>,
    next_id: AtomicU64,
}

struct ScanState {
    trie: Arc<Mutex<Trie>>,
    keys: AtomicU64,
    max: u64,
    truncated: AtomicBool,
    sizes_exact: AtomicBool,
    nodes: Mutex<Vec<pb::NodeScan>>,
    stop: AtomicBool,
}

type Stream_<T> = Pin<Box<dyn Stream<Item = Result<T, Status>> + Send>>;

impl Explorer {
    pub fn new(cluster: Arc<Cluster>) -> Arc<Explorer> {
        Arc::new(Explorer {
            cluster,
            scans: Mutex::new(VecDeque::new()),
            next_id: AtomicU64::new(1),
        })
    }

    fn keep(&self, id: String, trie: Arc<Mutex<Trie>>) {
        let mut scans = self.scans.lock();
        scans.push_back((id, trie));
        while scans.len() > KEPT_SCANS {
            scans.pop_front();
        }
    }

    fn find(&self, id: &str) -> Option<Arc<Mutex<Trie>>> {
        self.scans
            .lock()
            .iter()
            .find(|(i, _)| i == id)
            .map(|(_, t)| t.clone())
    }

    /// One node's share of a scan: every key whose partition it answers for.
    /// SCAN runs on one connection while [`SIZERS`] others type and size the
    /// batches it finds, all of them apart from the shared connection.
    async fn scan_node(
        self: Arc<Self>,
        st: Arc<ScanState>,
        node: u32,
        addr: String,
        assignment: Option<Arc<Vec<Option<u32>>>>,
        pattern: String,
        slot: usize,
    ) {
        let result: Result<(), String> = async {
            let mut scan_conn = self
                .cluster
                .dedicated_conn(&addr)
                .await
                .map_err(|e| e.to_string())?;
            let (tx, rx) = mpsc::channel::<Vec<Vec<u8>>>(SIZERS * 2);
            let rx = Arc::new(tokio::sync::Mutex::new(rx));
            let mut sizers = Vec::new();
            for _ in 0..SIZERS {
                let conn = self
                    .cluster
                    .dedicated_conn(&addr)
                    .await
                    .map_err(|e| e.to_string())?;
                let (st, rx) = (st.clone(), rx.clone());
                sizers.push(tokio::spawn(size_batches(conn, st, rx, slot)));
            }
            let mut cursor = String::from("0");
            let walked: Result<(), String> = async {
                loop {
                    if st.stop.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    let mut cmd = redis::cmd("SCAN");
                    cmd.arg(&cursor);
                    if !pattern.is_empty() {
                        cmd.arg("MATCH").arg(&pattern);
                    }
                    cmd.arg("COUNT").arg(SCAN_COUNT);
                    let reply: Value = cmd
                        .query_async(&mut scan_conn)
                        .await
                        .map_err(|e| e.to_string())?;
                    let parts = items(&reply);
                    let next = parts.first().and_then(text).ok_or("odd SCAN reply")?;
                    let keys: Vec<Vec<u8>> = parts
                        .get(1)
                        .map(items)
                        .unwrap_or_default()
                        .iter()
                        .filter_map(bytes)
                        .filter(|k| match &assignment {
                            Some(a) => a[partition(k)] == Some(node),
                            None => true,
                        })
                        .collect();
                    if !keys.is_empty() && tx.send(keys).await.is_err() {
                        return Err("the sizing stopped".into());
                    }
                    if next == "0" {
                        return Ok(());
                    }
                    cursor = next;
                }
            }
            .await;
            drop(tx);
            let mut first_err = walked.err();
            for s in sizers {
                match s.await {
                    Ok(Err(e)) if first_err.is_none() => first_err = Some(e),
                    Err(e) if first_err.is_none() => first_err = Some(e.to_string()),
                    _ => {}
                }
            }
            first_err.map_or(Ok(()), Err)
        }
        .await;
        let mut nodes = st.nodes.lock();
        nodes[slot].done = true;
        if let Err(e) = result {
            nodes[slot].error = e;
        }
    }
}

/// Connections per node that type and size keys during a scan.
const SIZERS: usize = 3;

/// Takes key batches from a node's SCAN, types and sizes them in one
/// pipeline each, and adds what fits under max_keys to the tree.
async fn size_batches(
    mut conn: redis::aio::MultiplexedConnection,
    st: Arc<ScanState>,
    rx: Arc<tokio::sync::Mutex<mpsc::Receiver<Vec<Vec<u8>>>>>,
    slot: usize,
) -> Result<(), String> {
    loop {
        let Some(keys) = rx.lock().await.recv().await else {
            return Ok(());
        };
        if st.stop.load(Ordering::Relaxed) {
            continue; // drain, so the walker is not blocked
        }
        let sizes = st.sizes_exact.load(Ordering::Relaxed);
        let mut pipe = redis::pipe();
        pipe.ignore_errors();
        for k in &keys {
            pipe.cmd("TYPE").arg(k);
            if sizes {
                pipe.cmd("MEMORY").arg("USAGE").arg(k);
            }
        }
        let replies: Vec<redis::RedisResult<Value>> = pipe
            .query_async(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
        let per = if sizes { 2 } else { 1 };
        let unsupported = sizes
            && replies
                .get(1)
                .is_some_and(|r| r.as_ref().is_err_and(crate::cluster::is_unknown));
        if unsupported {
            st.sizes_exact.store(false, Ordering::Relaxed);
        }
        let mut found = Vec::with_capacity(keys.len());
        for (i, k) in keys.into_iter().enumerate() {
            let ty = replies
                .get(i * per)
                .and_then(|r| r.as_ref().ok())
                .and_then(text)
                .unwrap_or_default();
            if ty.is_empty() || ty == "none" {
                continue; // gone since SCAN saw it
            }
            let size = if per == 2 && !unsupported {
                replies
                    .get(i * per + 1)
                    .and_then(|r| r.as_ref().ok())
                    .and_then(int)
                    .unwrap_or(0)
                    .max(0) as u64
            } else {
                0
            };
            found.push((k, ty, size));
        }
        // Reserve room under max_keys, then insert what fits.
        let n = found.len() as u64;
        let before = st.keys.fetch_add(n, Ordering::Relaxed);
        let room = st.max.saturating_sub(before).min(n) as usize;
        if room < found.len() {
            st.truncated.store(true, Ordering::Relaxed);
            st.stop.store(true, Ordering::Relaxed);
            st.keys.fetch_sub(n - room as u64, Ordering::Relaxed);
        }
        {
            let mut trie = st.trie.lock();
            for (k, ty, size) in found.into_iter().take(room) {
                trie.insert(&k, &ty, size);
            }
        }
        st.nodes.lock()[slot].keys += room as u64;
    }
}

fn progress(id: &str, st: &ScanState, began: Instant, done: bool, depth: u32) -> pb::ScanProgress {
    let trie = st.trie.lock();
    pb::ScanProgress {
        scan_id: id.to_string(),
        keys: trie.keys(),
        bytes: trie.bytes(),
        done,
        truncated: st.truncated.load(Ordering::Relaxed),
        sizes_exact: st.sizes_exact.load(Ordering::Relaxed),
        elapsed_seconds: began.elapsed().as_secs_f64(),
        root: trie.view(&[], depth, 60),
        nodes: st.nodes.lock().clone(),
        error: String::new(),
    }
}

pub struct ExplorerSvc(pub Arc<Explorer>);

#[tonic::async_trait]
impl pb::explorer_server::Explorer for ExplorerSvc {
    type ScanStream = Stream_<pb::ScanProgress>;
    type InspectStream = Stream_<pb::KeyDetail>;

    async fn scan(
        &self,
        req: Request<pb::ScanRequest>,
    ) -> Result<Response<Self::ScanStream>, Status> {
        let req = req.into_inner();
        let ex = self.0.clone();
        let cluster = ex.cluster.clone();
        let id = format!(
            "s{}-{}",
            now_ms(),
            ex.next_id.fetch_add(1, Ordering::Relaxed)
        );
        let max = match req.max_keys {
            0 => cluster.cfg.scan_max_keys,
            n => n,
        };
        let depth = if req.depth == 0 { 2 } else { req.depth.min(6) };
        let st = Arc::new(ScanState {
            trie: Arc::new(Mutex::new(Trie::new(&req.delimiter))),
            keys: AtomicU64::new(0),
            max,
            truncated: AtomicBool::new(false),
            sizes_exact: AtomicBool::new(true),
            nodes: Mutex::new(Vec::new()),
            stop: AtomicBool::new(false),
        });

        // Which nodes answer: those we can reach, each for the partitions it
        // is the first reachable owner of.
        let topo = cluster.topology();
        let mut targets = Vec::new();
        for n in &topo.nodes {
            if let Some(addr) = &n.resp_addr
                && cluster.conn(addr).await.is_ok()
            {
                targets.push((n.id, addr.clone()));
            }
        }
        if targets.is_empty()
            && let Some(seed) = cluster.cfg.seeds.first()
            && cluster.conn(seed).await.is_ok()
        {
            targets.push((0, seed.clone()));
        }
        if targets.is_empty() {
            return Err(Status::unavailable("no marekvs node is reachable"));
        }
        let reachable: HashSet<u32> = targets.iter().map(|t| t.0).collect();
        let assignment = (topo.owners.len() == PARTITIONS)
            .then(|| Arc::new(topo.assignment(|n| reachable.contains(&n))));
        if assignment.is_none() {
            targets.truncate(1); // no map: one node's view, without duplicates
        }
        *st.nodes.lock() = targets
            .iter()
            .map(|(n, _)| pb::NodeScan {
                node: *n,
                ..Default::default()
            })
            .collect();
        // Tree calls see the tree while it grows.
        ex.keep(id.clone(), st.trie.clone());

        let began = Instant::now();
        let mut tasks = Vec::new();
        for (slot, (node, addr)) in targets.into_iter().enumerate() {
            tasks.push(tokio::spawn(ex.clone().scan_node(
                st.clone(),
                node,
                addr,
                assignment.clone(),
                req.r#match.clone(),
                slot,
            )));
        }

        let (out, rx) = mpsc::channel(8);
        let st2 = st.clone();
        let id2 = id.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_millis(250));
            loop {
                tick.tick().await;
                let finished = tasks.iter().all(|t| t.is_finished());
                if out.is_closed() {
                    st2.stop.store(true, Ordering::Relaxed);
                }
                if finished || out.is_closed() {
                    break;
                }
                let _ = out.try_send(Ok(progress(&id2, &st2, began, false, depth)));
            }
            for t in tasks {
                let _ = t.await;
            }
            let mut last = progress(&id2, &st2, began, true, depth);
            let errors: Vec<String> = last
                .nodes
                .iter()
                .filter(|n| !n.error.is_empty())
                .map(|n| format!("node {}: {}", n.node, n.error))
                .collect();
            last.error = errors.join("; ");
            let _ = out.send(Ok(last)).await;
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn tree(&self, req: Request<pb::TreeRequest>) -> Result<Response<pb::TreeNode>, Status> {
        let req = req.into_inner();
        let trie = self
            .0
            .find(&req.scan_id)
            .ok_or_else(|| Status::not_found("that scan is gone; scan again"))?;
        let limit = if req.limit == 0 {
            200
        } else {
            req.limit.min(5_000)
        } as usize;
        let depth = if req.depth == 0 { 1 } else { req.depth.min(6) };
        let view = trie.lock().view(&req.path, depth, limit);
        view.map(Response::new)
            .ok_or_else(|| Status::not_found("no such prefix in this scan"))
    }

    async fn inspect(
        &self,
        req: Request<pb::InspectRequest>,
    ) -> Result<Response<Self::InspectStream>, Status> {
        let req = req.into_inner();
        if req.key.is_empty() {
            return Err(Status::invalid_argument("no key"));
        }
        let cluster = self.0.cluster.clone();
        let (out, rx) = mpsc::channel(4);
        tokio::spawn(async move {
            let mut last: Option<Vec<u8>> = None;
            loop {
                let r = read_key(&cluster, &req).await;
                let msg = match r {
                    Ok(d) => {
                        let mut cmp = d.clone();
                        cmp.read_at_ms = 0;
                        let enc = cmp.encode_to_vec();
                        if last.as_ref() == Some(&enc) {
                            None
                        } else {
                            last = Some(enc);
                            Some(Ok(d))
                        }
                    }
                    Err(e) => {
                        last = None;
                        Some(Err(Status::unavailable(e)))
                    }
                };
                let failed = matches!(msg, Some(Err(_)));
                if let Some(m) = msg
                    && out.send(m).await.is_err()
                {
                    return;
                }
                if failed {
                    return;
                }
                tokio::select! {
                    _ = out.closed() => return,
                    _ = tokio::time::sleep(Duration::from_millis(1000)) => {}
                }
            }
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }
}

/// The node to read `key` from: its first owner that is up, else any node.
pub async fn node_for(cluster: &Cluster, key: Option<&[u8]>) -> Result<(u32, String), String> {
    let topo = cluster.topology();
    let mut candidates: Vec<u32> = Vec::new();
    if let Some(k) = key
        && let Some(o) = topo.owners.get(partition(k))
    {
        candidates.extend(o);
    }
    candidates.extend(topo.nodes.iter().map(|n| n.id));
    let mut last = String::from("no node known");
    for id in candidates {
        let Some(addr) = topo.node(id).and_then(|n| n.resp_addr.clone()) else {
            continue;
        };
        match cluster.conn(&addr).await {
            Ok(_) => return Ok((id, addr)),
            Err(e) => last = format!("{addr}: {e}"),
        }
    }
    for seed in &cluster.cfg.seeds {
        if cluster.conn(seed).await.is_ok() {
            return Ok((0, seed.clone()));
        }
    }
    Err(last)
}

const TEXT_LIMIT: i64 = 256 * 1024;

async fn read_key(cluster: &Cluster, req: &pb::InspectRequest) -> Result<pb::KeyDetail, String> {
    let key = req.key.as_slice();
    let count = if req.count == 0 {
        100
    } else {
        req.count.min(10_000)
    } as i64;
    let (node, addr) = node_for(cluster, Some(key)).await?;
    let q = |cmd: redis::Cmd| {
        let addr = addr.clone();
        async move { cluster.query(&addr, &cmd).await }
    };
    let cmd = |name: &str| {
        let mut c = redis::cmd(name);
        c.arg(key);
        c
    };
    let ty = q(cmd("TYPE")).await.map_err(|e| e.to_string())?;
    let ty = text(&ty).unwrap_or_default();
    let mut d = pb::KeyDetail {
        key: key.to_vec(),
        node,
        read_at_ms: now_ms(),
        ttl_ms: -1,
        ..Default::default()
    };
    if ty == "none" {
        return Ok(d);
    }
    d.exists = true;
    d.r#type = ty.clone();
    d.ttl_ms = q(cmd("PTTL"))
        .await
        .ok()
        .as_ref()
        .and_then(int)
        .unwrap_or(-1);
    let mut usage = redis::cmd("MEMORY");
    usage.arg("USAGE").arg(key);
    d.bytes = q(usage).await.ok().as_ref().and_then(int).unwrap_or(-1);
    let mut enc = redis::cmd("OBJECT");
    enc.arg("ENCODING").arg(key);
    d.encoding = q(enc)
        .await
        .ok()
        .as_ref()
        .and_then(text)
        .unwrap_or_default();
    let offset: i64 = req.cursor.parse().unwrap_or(0).max(0);
    let scan_cursor = if req.cursor.is_empty() {
        "0".to_string()
    } else {
        req.cursor.clone()
    };
    let len_of = |name: &str| {
        let c = cmd(name);
        async move { q(c).await.ok().as_ref().and_then(int).unwrap_or(0).max(0) as u64 }
    };
    match ty.as_str() {
        "string" => {
            d.length = len_of("STRLEN").await;
            let mut c = cmd("GETRANGE");
            c.arg(0).arg(TEXT_LIMIT - 1);
            match q(c).await {
                Ok(v) => {
                    d.text = bytes(&v).unwrap_or_default();
                    d.text_truncated = d.length as i64 > TEXT_LIMIT;
                }
                // HyperLogLogs report as strings but are not readable as one.
                Err(_) => {
                    let n = q(cmd("PFCOUNT")).await.ok().as_ref().and_then(int);
                    if let Some(n) = n {
                        d.encoding = "hyperloglog".into();
                        d.length = n as u64;
                        d.text = format!("≈ {n} distinct elements").into_bytes();
                    }
                }
            }
        }
        "hash" | "set" => {
            let hash = ty == "hash";
            d.length = len_of(if hash { "HLEN" } else { "SCARD" }).await;
            let mut c = cmd(if hash { "HSCAN" } else { "SSCAN" });
            c.arg(&scan_cursor).arg("COUNT").arg(count);
            let v = q(c).await.map_err(|e| e.to_string())?;
            let parts = items(&v);
            let next = parts.first().and_then(text).unwrap_or_else(|| "0".into());
            d.next_cursor = if next == "0" { String::new() } else { next };
            let elems: Vec<Vec<u8>> = parts
                .get(1)
                .map(items)
                .unwrap_or_default()
                .iter()
                .filter_map(bytes)
                .collect();
            d.entries = if hash {
                elems
                    .chunks(2)
                    .map(|c| pb::Entry {
                        key: c[0].clone(),
                        value: c.get(1).cloned().unwrap_or_default(),
                        ..Default::default()
                    })
                    .collect()
            } else {
                elems
                    .into_iter()
                    .map(|m| pb::Entry {
                        key: m,
                        ..Default::default()
                    })
                    .collect()
            };
        }
        "zset" => {
            d.length = len_of("ZCARD").await;
            let mut c = cmd("ZRANGE");
            c.arg(offset).arg(offset + count - 1).arg("WITHSCORES");
            let v = q(c).await.map_err(|e| e.to_string())?;
            let elems = items(&v);
            d.entries = elems
                .chunks(2)
                .map(|c| pb::Entry {
                    key: bytes(&c[0]).unwrap_or_default(),
                    score: c
                        .get(1)
                        .and_then(text)
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0.0),
                    ..Default::default()
                })
                .collect();
            if ((offset + count) as u64) < d.length {
                d.next_cursor = (offset + count).to_string();
            }
        }
        "list" => {
            d.length = len_of("LLEN").await;
            let mut c = cmd("LRANGE");
            c.arg(offset).arg(offset + count - 1);
            let v = q(c).await.map_err(|e| e.to_string())?;
            d.entries = items(&v)
                .iter()
                .enumerate()
                .map(|(i, e)| pb::Entry {
                    key: (offset + i as i64).to_string().into_bytes(),
                    value: bytes(e).unwrap_or_default(),
                    ..Default::default()
                })
                .collect();
            if ((offset + count) as u64) < d.length {
                d.next_cursor = (offset + count).to_string();
            }
        }
        "stream" => {
            d.length = len_of("XLEN").await;
            let mut c = cmd("XREVRANGE");
            c.arg("+").arg("-").arg("COUNT").arg(count);
            let v = q(c).await.map_err(|e| e.to_string())?;
            d.entries = items(&v)
                .iter()
                .map(|e| {
                    let e = items(e);
                    pb::Entry {
                        key: e.first().and_then(bytes).unwrap_or_default(),
                        fields: e
                            .get(1)
                            .map(items)
                            .unwrap_or_default()
                            .iter()
                            .filter_map(bytes)
                            .collect(),
                        ..Default::default()
                    }
                })
                .collect();
        }
        "ReJSON-RL" => {
            let v = q(cmd("JSON.GET")).await.map_err(|e| e.to_string())?;
            d.text = bytes(&v).unwrap_or_default();
            d.length = d.text.len() as u64;
        }
        "proto" => {
            if let Ok(v) = q(cmd("PROTO.GETJSON")).await {
                d.text = bytes(&v).unwrap_or_default();
                d.length = d.text.len() as u64;
            }
        }
        "budget" => {
            if let Ok(v) = q(cmd("BG.INFO")).await {
                d.text = render(&v).into_bytes();
            }
        }
        _ => {}
    }
    Ok(d)
}
