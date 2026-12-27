//! Polls every node's metrics and the topology, keeps a ring of history, and
//! streams it: a snapshot to each new watcher, then every tick to everyone.

use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use futures_util::Stream;
use parking_lot::Mutex;
use tokio::sync::{broadcast, mpsc};
use tokio_stream::wrappers::ReceiverStream;
use tonic::{Request, Response, Status};

use crate::cluster::{Cluster, Topology, now_ms};
use crate::metrics::{SERIES, Scrape, derive};
use crate::pb;

#[derive(Default)]
struct NodeState {
    last: Option<Scrape>,
    up: bool,
    version: Option<String>,
    error: Option<String>,
}

pub struct Fleet {
    cluster: Arc<Cluster>,
    history: Mutex<VecDeque<pb::Tick>>,
    nodes: Mutex<HashMap<u32, NodeState>>,
    topology: Mutex<pb::Topology>,
    tx: broadcast::Sender<pb::FleetEvent>,
}

fn event(e: pb::fleet_event::Event) -> pb::FleetEvent {
    pb::FleetEvent { event: Some(e) }
}

impl Fleet {
    pub fn new(cluster: Arc<Cluster>) -> Arc<Fleet> {
        let (tx, _) = broadcast::channel(256);
        Arc::new(Fleet {
            cluster,
            history: Mutex::new(VecDeque::new()),
            nodes: Mutex::new(HashMap::new()),
            topology: Mutex::new(pb::Topology::default()),
            tx,
        })
    }

    pub fn server_info(&self) -> pb::ServerInfo {
        let cfg = &self.cluster.cfg;
        pb::ServerInfo {
            version: env!("CARGO_PKG_VERSION").into(),
            interval_ms: cfg.interval.as_millis() as u32,
            history_seconds: cfg.history.as_secs() as u32,
            admin_enabled: cfg.admin_token.is_some(),
            drain_enabled: cfg.admin_token.is_some(),
            seeds: cfg.seeds.clone(),
        }
    }

    /// Poll forever. Topology every other second at most, metrics each tick.
    pub async fn run(self: Arc<Self>) {
        let interval = self.cluster.cfg.interval;
        let topo_every = (Duration::from_secs(2).as_millis() / interval.as_millis()).max(1) as u64;
        let mut ticker = tokio::time::interval(interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut n: u64 = 0;
        loop {
            ticker.tick().await;
            if n.is_multiple_of(topo_every) {
                let (topo, changed) = self.cluster.refresh().await;
                if changed || n == 0 {
                    self.publish_topology(&topo);
                }
            }
            n += 1;
            self.poll().await;
        }
    }

    fn topology_pb(&self, t: &Topology) -> pb::Topology {
        let nodes = self.nodes.lock();
        let rf = {
            let mut counts: HashMap<usize, usize> = HashMap::new();
            for o in &t.owners {
                *counts.entry(o.len()).or_default() += 1;
            }
            counts
                .into_iter()
                .max_by_key(|(_, c)| *c)
                .map_or(0, |(rf, _)| rf)
        };
        let mut owners = Vec::new();
        let mut owner_offsets = Vec::with_capacity(t.owners.len() + 1);
        let mut primary: HashMap<u32, u32> = HashMap::new();
        let mut owned: HashMap<u32, u32> = HashMap::new();
        for o in &t.owners {
            owner_offsets.push(owners.len() as u32);
            owners.extend_from_slice(o);
            if let Some(p) = o.first() {
                *primary.entry(*p).or_default() += 1;
            }
            for n in o {
                *owned.entry(*n).or_default() += 1;
            }
        }
        owner_offsets.push(owners.len() as u32);
        pb::Topology {
            ts_ms: now_ms(),
            epoch: t.epoch,
            nodes: t
                .nodes
                .iter()
                .map(|n| {
                    let st = nodes.get(&n.id);
                    pb::Node {
                        id: n.id,
                        resp_addr: n.resp_addr.clone().unwrap_or_default(),
                        metrics_addr: n.metrics_addr(&self.cluster.cfg).unwrap_or_default(),
                        phase: n.phase.clone(),
                        generation: n.generation,
                        version: st.and_then(|s| s.version.clone()).unwrap_or_default(),
                        up: st.is_some_and(|s| s.up),
                        primary_partitions: primary.get(&n.id).copied().unwrap_or(0),
                        owned_partitions: owned.get(&n.id).copied().unwrap_or(0),
                    }
                })
                .collect(),
            underreplicated: t.owners.iter().filter(|o| o.len() < rf).count() as u32,
            owners,
            owner_offsets,
            error: t.error.clone().unwrap_or_default(),
        }
    }

    fn publish_topology(&self, t: &Topology) {
        let p = self.topology_pb(t);
        *self.topology.lock() = p.clone();
        let _ = self.tx.send(event(pb::fleet_event::Event::Topology(p)));
    }

    async fn scrape(&self, addr: String) -> Result<Scrape, String> {
        let timeout = self.cluster.cfg.interval.max(Duration::from_millis(800));
        let resp = self
            .cluster
            .http
            .get(format!("http://{addr}/metrics"))
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| format!("metrics {addr}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("metrics {addr}: HTTP {}", resp.status()));
        }
        let text = resp
            .text()
            .await
            .map_err(|e| format!("metrics {addr}: {e}"))?;
        Ok(Scrape::parse(&text, now_ms()))
    }

    async fn poll(&self) {
        let topo = self.cluster.topology();
        let jobs = topo.nodes.iter().map(|n| {
            let addr = n.metrics_addr(&self.cluster.cfg);
            async move {
                let r = match addr {
                    Some(a) => self.scrape(a).await,
                    None => Err("no client address".into()),
                };
                (n.id, r)
            }
        });
        let results = futures_util::future::join_all(jobs).await;
        let ts = now_ms();
        let mut samples = Vec::with_capacity(results.len());
        let mut up_changed = false;
        {
            let mut nodes = self.nodes.lock();
            nodes.retain(|id, _| topo.node(*id).is_some());
            for (id, r) in results {
                let st = nodes.entry(id).or_default();
                let was_up = st.up;
                let sample = match r {
                    Ok(scrape) => {
                        let d = derive(st.last.as_ref(), &scrape);
                        st.last = Some(scrape);
                        st.up = true;
                        st.error = None;
                        if d.version.is_some() && st.version != d.version {
                            st.version = d.version.clone();
                            up_changed = true;
                        }
                        pb::NodeSample {
                            node: id,
                            up: true,
                            values: d.values,
                            commands: d
                                .commands
                                .into_iter()
                                .map(|(cmd, ops, p99, errors)| pb::CommandStat {
                                    cmd,
                                    ops,
                                    p99_seconds: p99,
                                    errors,
                                })
                                .collect(),
                            error: String::new(),
                        }
                    }
                    Err(e) => {
                        st.up = false;
                        st.last = None;
                        st.error = Some(e.clone());
                        pb::NodeSample {
                            node: id,
                            up: false,
                            values: vec![f64::NAN; SERIES.len()],
                            commands: Vec::new(),
                            error: e,
                        }
                    }
                };
                up_changed |= was_up != st.up;
                samples.push(sample);
            }
        }
        let tick = pb::Tick {
            ts_ms: ts,
            nodes: samples,
        };
        {
            let mut h = self.history.lock();
            h.push_back(tick.clone());
            let keep = self.cluster.cfg.history_len();
            while h.len() > keep {
                h.pop_front();
            }
        }
        if up_changed {
            self.publish_topology(&topo);
        }
        let _ = self.tx.send(event(pb::fleet_event::Event::Tick(tick)));
    }

    fn snapshot(&self, history_seconds: u32) -> pb::Snapshot {
        let since = if history_seconds == 0 {
            i64::MIN
        } else {
            now_ms() - history_seconds as i64 * 1000
        };
        pb::Snapshot {
            server: Some(self.server_info()),
            series: SERIES
                .iter()
                .map(|s| pb::Series {
                    id: s.id.into(),
                    label: s.label.into(),
                    unit: s.unit.into(),
                    combine: s.combine.into(),
                })
                .collect(),
            topology: Some(self.topology.lock().clone()),
            history: self
                .history
                .lock()
                .iter()
                .filter(|t| t.ts_ms >= since)
                .cloned()
                .collect(),
        }
    }
}

pub struct FleetSvc(pub Arc<Fleet>);

type EventStream = Pin<Box<dyn Stream<Item = Result<pb::FleetEvent, Status>> + Send>>;

#[tonic::async_trait]
impl pb::fleet_server::Fleet for FleetSvc {
    type WatchStream = EventStream;

    async fn watch(
        &self,
        req: Request<pb::WatchRequest>,
    ) -> Result<Response<Self::WatchStream>, Status> {
        let history = req.into_inner().history_seconds;
        let fleet = self.0.clone();
        let (out, rx) = mpsc::channel(64);
        tokio::spawn(async move {
            // Subscribe before the snapshot, so nothing falls between them.
            let mut sub = fleet.tx.subscribe();
            let snap = fleet.snapshot(history);
            let mut last_ts = snap.history.last().map_or(i64::MIN, |t| t.ts_ms);
            if out
                .send(Ok(event(pb::fleet_event::Event::Snapshot(snap))))
                .await
                .is_err()
            {
                return;
            }
            loop {
                match sub.recv().await {
                    Ok(e) => {
                        if let Some(pb::fleet_event::Event::Tick(t)) = &e.event {
                            if t.ts_ms <= last_ts {
                                continue;
                            }
                            last_ts = t.ts_ms;
                        }
                        if out.send(Ok(e)).await.is_err() {
                            return;
                        }
                    }
                    // A slow watcher missed events: start it over.
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let snap = fleet.snapshot(history);
                        last_ts = snap.history.last().map_or(last_ts, |t| t.ts_ms);
                        if out
                            .send(Ok(event(pb::fleet_event::Event::Snapshot(snap))))
                            .await
                            .is_err()
                        {
                            return;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }
}
