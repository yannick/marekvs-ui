// The live fleet: one Watch stream, kept as aligned arrays that uPlot can
// draw directly. Reconnects on its own.

import { batch, createSignal } from "solid-js";
import type { NodeSample, Series, ServerInfo, Tick, Topology } from "../gen/marekvs/ui/v1/ui_pb";
import { errorText, fleetClient, isAbort } from "./client";

export type Status = "connecting" | "live" | "down";

const [status, setStatus] = createSignal<Status>("connecting");
const [error, setError] = createSignal("");
const [server, setServer] = createSignal<ServerInfo | undefined>();
const [series, setSeries] = createSignal<Series[]>([]);
const [topology, setTopology] = createSignal<Topology | undefined>();
/** Bumped on every tick; charts read it to know when to redraw. */
const [version, setVersion] = createSignal(0);
const [latest, setLatest] = createSignal<Map<number, NodeSample>>(new Map());

export { status, error, server, series, topology, version, latest };

/** Seconds since the epoch, one per tick. */
export let times: number[] = [];
/** node -> series index -> values aligned with `times` (null = unknown). */
export let byNode = new Map<number, (number | null)[][]>();
/** series index -> cluster values aligned with `times`. */
export let cluster: (number | null)[][] = [];

let capacity = 900;

export function seriesIndex(id: string): number {
  return series().findIndex((s) => s.id === id);
}

function combine(kind: string, vals: number[]): number | null {
  if (vals.length === 0) return null;
  switch (kind) {
    case "max":
      return Math.max(...vals);
    case "avg":
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    default:
      return vals.reduce((a, b) => a + b, 0);
  }
}

function clean(v: number): number | null {
  return Number.isFinite(v) ? v : null;
}

function push(t: Tick) {
  const cat = series();
  const n = times.length;
  times.push(Number(t.tsMs) / 1000);
  const seen = new Set<number>();
  for (const s of t.nodes) {
    seen.add(s.node);
    let rows = byNode.get(s.node);
    if (!rows) {
      rows = cat.map(() => new Array(n).fill(null));
      byNode.set(s.node, rows);
    }
    for (let i = 0; i < cat.length; i++) rows[i].push(s.up ? clean(s.values[i] ?? NaN) : null);
  }
  for (const [id, rows] of byNode) if (!seen.has(id)) for (const r of rows) r.push(null);
  for (let i = 0; i < cat.length; i++) {
    const vals: number[] = [];
    for (const s of t.nodes) {
      if (!s.up) continue;
      const v = s.values[i];
      if (v != null && Number.isFinite(v)) vals.push(v);
    }
    (cluster[i] ??= new Array(n).fill(null)).push(combine(cat[i].combine, vals));
  }
  if (times.length > capacity) {
    const drop = times.length - capacity;
    times.splice(0, drop);
    for (const rows of byNode.values()) for (const r of rows) r.splice(0, drop);
    for (const r of cluster) r.splice(0, drop);
  }
}

function reset() {
  times = [];
  byNode = new Map();
  cluster = [];
}

function latestFrom(t: Tick | undefined) {
  const m = new Map<number, NodeSample>();
  for (const s of t?.nodes ?? []) m.set(s.node, s);
  return m;
}

async function run() {
  let backoff = 500;
  for (;;) {
    const ctrl = new AbortController();
    try {
      setStatus("connecting");
      for await (const ev of fleetClient.watch({ historySeconds: 0 }, { signal: ctrl.signal })) {
        const e = ev.event;
        if (e.case === "snapshot") {
          const snap = e.value;
          batch(() => {
            setServer(snap.server);
            setSeries(snap.series);
            setTopology(snap.topology);
            capacity = Math.max(60, Math.round(((snap.server?.historySeconds ?? 900) * 1000) / (snap.server?.intervalMs || 1000)));
            reset();
            for (const t of snap.history) push(t);
            setLatest(latestFrom(snap.history[snap.history.length - 1]));
            setStatus("live");
            setError("");
            setVersion((v) => v + 1);
          });
          backoff = 500;
        } else if (e.case === "tick") {
          const t = e.value;
          push(t);
          batch(() => {
            setLatest(latestFrom(t));
            setVersion((v) => v + 1);
          });
        } else if (e.case === "topology") {
          setTopology(e.value);
        }
      }
      setError("the stream ended");
    } catch (err) {
      if (!isAbort(err)) setError(errorText(err));
    }
    setStatus("down");
    await new Promise((r) => setTimeout(r, backoff));
    backoff = Math.min(backoff * 2, 8000);
  }
}

let started = false;
export function startFleet() {
  if (started) return;
  started = true;
  void run();
}

/** Latest value of a series for a node, or the cluster when node is null. */
export function current(id: string, node: number | null = null): number | null {
  version();
  const i = seriesIndex(id);
  if (i < 0) return null;
  const rows = node == null ? cluster[i] : byNode.get(node)?.[i];
  if (!rows) return null;
  for (let k = rows.length - 1; k >= Math.max(0, rows.length - 3); k--) {
    const v = rows[k];
    if (v != null) return v;
  }
  return null;
}

export function nodeIds(): number[] {
  const t = topology();
  return (t?.nodes ?? []).map((n) => n.id).sort((a, b) => a - b);
}

/** Owners of a partition, primary first. */
export function owners(t: Topology, pid: number): number[] {
  const a = t.ownerOffsets[pid] ?? 0;
  const b = t.ownerOffsets[pid + 1] ?? a;
  return t.owners.slice(a, b);
}
