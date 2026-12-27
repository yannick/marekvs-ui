import { For, Show, createMemo } from "solid-js";
import { byNode, current, error, latest, nodeIds, seriesIndex, server, status, times, topology, version } from "../api/fleet";
import { PartitionMap } from "../charts/PartitionMap";
import { Sparkline } from "../charts/Sparkline";
import { TimeChart } from "../charts/TimeChart";
import { cssVar, seriesColor } from "../design/tokens";
import { themeVersion } from "../lib/state";
import { byUnit, bytes, duration, int, num, pct, seconds } from "../lib/format";
import { navigate } from "../lib/router";
import { Banner, Bar, Dot, Empty, Panel, Stat, Stats, Swatch, Tag } from "../ui";
import { SeriesPanel, WindowPicker, clusterValues, nodeLines, windowSeconds } from "./common";

export function phaseTone(phase: string) {
  return phase === "active" ? "ok" : phase === "leaving" ? "warn" : phase === "joining" ? "accent" : undefined;
}

const MORE = ["db_bytes", "entries", "disk_used", "compaction_debt", "cache_hit", "repl_backlog", "ae_repairs", "fetches", "expired", "errors", "storage_errors", "clients"];

export function FleetView() {
  const topo = topology;
  const nodes = () => topo()?.nodes ?? [];
  const up = () => nodes().filter((n) => n.up).length;
  const rf = createMemo(() => {
    const t = topo();
    if (!t || t.ownerOffsets.length < 2) return 0;
    const n = nodes().length;
    return n ? Math.round(t.owners.length / (t.ownerOffsets.length - 1)) : 0;
  });
  const disk = () => {
    const used = current("disk_used");
    const total = current("disk_total");
    return { used, total, ratio: used != null && total ? used / total : null };
  };
  const hasPg = () => (current("pg_lag") ?? null) != null;

  return (
    <>
      <div class="mk-page-head">
        <div class="mk-stack" style={{ gap: "4px" }}>
          <span class="mk-label">Cluster</span>
          <h1>Fleet</h1>
        </div>
        <span class="mk-sub">
          {nodes().length} nodes · epoch {String(topo()?.epoch ?? 0)} · polled every {server()?.intervalMs ?? 1000} ms
        </span>
        <span class="mk-spacer" />
        <WindowPicker />
      </div>

      <Show when={status() === "down" && error()}>
        <Banner tone="danger">
          <Dot tone="danger" /> Lost the server: {error()}. Reconnecting…
        </Banner>
      </Show>
      <Show when={topo()?.error}>
        <Banner tone="danger">
          <Dot tone="danger" /> Cannot read the cluster topology: {topo()!.error}
        </Banner>
      </Show>

      <Stats>
        <Stat label="Nodes up" value={`${up()}`} unit={`/ ${nodes().length}`} tone={up() < nodes().length ? "danger" : undefined} foot={rf() ? `${rf()} replicas per partition` : "—"} />
        <Stat label="Commands" value={num(current("ops"))} unit="/s" foot={`${num(current("errors"))}/s errors`} />
        <Stat label="Latency p99" value={seconds(current("p99"))} foot={`p50 ${seconds(current("p50"))}`} />
        <Stat label="Clients" value={int(current("clients"))} foot={`${byUnit("bytes_per_s", current("net_in"))} in`} />
        <Stat label="In tables" value={bytes(current("db_bytes"))} foot={`${num(current("entries"))} records flushed`} />
        <Stat label="Disk" value={pct(disk().ratio, 0)} foot={`${bytes(disk().used)} of ${bytes(disk().total)}`} tone={(disk().ratio ?? 0) > 0.85 ? "danger" : undefined} />
        <Stat label="Under-replicated" value={int(topo()?.underreplicated ?? 0)} unit="partitions" tone={(topo()?.underreplicated ?? 0) > 0 ? "danger" : undefined} foot={(topo()?.underreplicated ?? 0) > 0 ? "repairing" : "all partitions complete"} />
      </Stats>

      <div class="mk-grid mk-grid-2">
        <Panel title="Throughput">
          <TimeChart times={() => times} lines={() => nodeLines("ops")} unit="ops" height={200} window={windowSeconds} version={version} big={() => byUnit("ops", current("ops"))} />
        </Panel>
        <Panel title="Latency p99">
          <TimeChart
            times={() => times}
            lines={() => [...nodeLines("p99"), { label: "cluster p50", color: (themeVersion(), cssVar("ink-muted")), values: clusterValues("p50"), dash: true }]}
            unit="seconds"
            height={200}
            window={windowSeconds}
            version={version}
            big={() => seconds(current("p99"))}
          />
        </Panel>
      </div>

      <Panel title="Nodes" aside={<span>click a row for details</span>} flush>
        <Show
          when={nodes().length}
          fallback={
            <Empty art={"┏━━━━━━━━┓\n┃  ····  ┃\n┗━━━━━━━━┛"}>
              <span>{status() === "live" ? "No nodes found yet." : "Connecting to the cluster…"}</span>
            </Empty>
          }
        >
          <div class="mk-scroll">
            <table class="mk-table">
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Phase</th>
                  <th>Address</th>
                  <th>Version</th>
                  <th class="mk-num">Uptime</th>
                  <th>Commands</th>
                  <th class="mk-num">p99</th>
                  <th class="mk-num">Clients</th>
                  <th>Disk</th>
                  <th class="mk-num">In tables</th>
                  <th class="mk-num">Partitions</th>
                </tr>
              </thead>
              <tbody>
                <For each={nodes()}>
                  {(n) => {
                    const sample = () => latest().get(n.id);
                    const d = () => {
                      const u = current("disk_used", n.id);
                      const t = current("disk_total", n.id);
                      return u != null && t ? u / t : 0;
                    };
                    return (
                      <tr data-href onClick={() => navigate(`/nodes/${n.id}`)} title={sample()?.error || undefined}>
                        <td>
                          <span class="mk-row" style={{ "flex-wrap": "nowrap" }}>
                            <Dot tone={n.up ? "ok" : "danger"} live={n.up} />
                            <Swatch color={seriesColor(n.id)} />
                            <b>{n.id}</b>
                          </span>
                        </td>
                        <td>
                          <Tag tone={phaseTone(n.phase)}>{n.phase || "?"}</Tag>
                        </td>
                        <td class="mk-muted">{n.respAddr || "—"}</td>
                        <td>{n.version || "—"}</td>
                        <td class="mk-num">{duration(current("uptime", n.id))}</td>
                        <td>
                          <span class="mk-row" style={{ "flex-wrap": "nowrap" }}>
                            <Sparkline values={() => byNode.get(n.id)?.[seriesIndex("ops")] ?? []} version={version} color={seriesColor(n.id)} />
                            <span class="mk-num" style={{ "min-width": "64px" }}>
                              {byUnit("ops", current("ops", n.id))}
                            </span>
                          </span>
                        </td>
                        <td class="mk-num">{seconds(current("p99", n.id))}</td>
                        <td class="mk-num">{int(current("clients", n.id))}</td>
                        <td>
                          <span class="mk-row" style={{ "flex-wrap": "nowrap" }}>
                            <Bar value={d()} width="64px" tone={d() > 0.85 ? "danger" : d() > 0.7 ? "warn" : undefined} />
                            <span class="mk-muted">{pct(d(), 0)}</span>
                          </span>
                        </td>
                        <td class="mk-num">{bytes(current("db_bytes", n.id))}</td>
                        <td class="mk-num">
                          {int(n.primaryPartitions)} <span class="mk-faint">/ {int(n.ownedPartitions)}</span>
                        </td>
                      </tr>
                    );
                  }}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </Panel>

      <div class="mk-grid mk-grid-2">
        <Panel title="Partitions" aside={<span>4096 · primary owner</span>}>
          <PartitionMap topology={topo} />
        </Panel>
        <div class="mk-stack" style={{ gap: "var(--mk-space-4)" }}>
          <Panel title="Traffic">
            <TimeChart
              times={() => times}
              lines={() => (
                version(),
                [
                  { label: "client in", color: seriesColor(1), values: clusterValues("net_in") },
                  { label: "client out", color: seriesColor(0), values: clusterValues("net_out") },
                  { label: "mesh in", color: seriesColor(2), values: clusterValues("mesh_in"), dash: true },
                  { label: "mesh out", color: seriesColor(3), values: clusterValues("mesh_out"), dash: true },
                ]
              )}
              unit="bytes_per_s"
              height={150}
              window={windowSeconds}
              version={version}
            />
          </Panel>
          <Panel title="Replication">
            <TimeChart
              times={() => times}
              lines={() => (
                version(),
                [
                  { label: "sent", color: seriesColor(0), values: clusterValues("repl_sent") },
                  { label: "applied", color: seriesColor(2), values: clusterValues("repl_applied") },
                ]
              )}
              unit="ops"
              height={150}
              window={windowSeconds}
              version={version}
            />
          </Panel>
        </div>
      </div>

      <div class="mk-grid mk-grid-4">
        <For each={[...MORE, ...(hasPg() ? ["pg_lag"] : [])]}>{(id) => <SeriesPanel id={id} />}</For>
      </div>
      <Show when={nodeIds().length === 0 && status() === "live"}>
        <span class="mk-faint">Seeds: {server()?.seeds.join(", ")}</span>
      </Show>
    </>
  );
}
