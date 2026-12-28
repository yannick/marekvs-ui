import { For, Show, createSignal } from "solid-js";
import { adminClient, errorText } from "../api/client";
import { current, latest, server, topology } from "../api/fleet";
import { seriesColor } from "../design/tokens";
import { bytes, duration, int, num, pct, seconds } from "../lib/format";
import { token, toast } from "../lib/state";
import { Banner, Button, Dialog, Dot, Empty, Panel, Stat, Stats, Swatch, Tag } from "../ui";
import { phaseTone } from "./Fleet";
import { SeriesPanel, WindowPicker } from "./common";

const CHARTS = ["ops", "p99", "p50", "errors", "clients", "net_in", "net_out", "mesh_in", "mesh_out", "repl_sent", "repl_applied", "repl_backlog", "db_bytes", "entries", "disk_used", "compaction_debt", "cache_hit", "ae_repairs", "fetches", "expired", "storage_errors", "owned"];

export function NodeView(props: { id: number }) {
  const node = () => topology()?.nodes.find((n) => n.id === props.id);
  const sample = () => latest().get(props.id);
  const [confirm, setConfirm] = createSignal<"drain" | "undrain" | null>(null);
  const [busy, setBusy] = createSignal(false);

  const drain = async (undrain: boolean) => {
    setBusy(true);
    try {
      const r = await adminClient.drain({ node: props.id, undrain });
      toast(`node ${props.id}: ${r.message || (undrain ? "undrained" : "draining")}`);
    } catch (e) {
      toast(errorText(e), "danger");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  return (
    <Show when={node()} fallback={<Empty art={"┏━━━━┓\n┃ ?? ┃\n┗━━━━┛"}>Node {props.id} is not in the cluster (yet).</Empty>}>
      {(n) => (
        <>
          <div class="mk-page-head">
            <div class="mk-stack" style={{ gap: "4px" }}>
              <a class="mk-label" href="/">
                ← Fleet
              </a>
              <h1 class="mk-row" style={{ gap: "var(--mk-space-3)" }}>
                <Swatch color={seriesColor(n().id)} /> node {n().id}
              </h1>
            </div>
            <Tag tone={phaseTone(n().phase)}>{n().phase}</Tag>
            <span class="mk-row mk-sub">
              <Dot tone={n().up ? "ok" : "danger"} live={n().up} /> {n().up ? "up" : "down"} · {n().respAddr} · metrics {n().metricsAddr} · v{n().version || "?"}
            </span>
            <span class="mk-spacer" />
            <Show when={server()?.drainEnabled}>
              <Button variant="danger" disabled={!token() || busy()} title={token() ? "" : "Unlock admin first"} onClick={() => setConfirm(n().phase === "leaving" ? "undrain" : "drain")}>
                {n().phase === "leaving" ? "Undrain" : "Drain"}
              </Button>
            </Show>
            <WindowPicker />
          </div>

          <Show when={sample()?.error}>
            <Banner tone="danger">
              <Dot tone="danger" /> {sample()!.error}
            </Banner>
          </Show>

          <Stats>
            <Stat label="Commands" value={num(current("ops", n().id))} unit="/s" foot={`${num(current("errors", n().id))}/s errors`} />
            <Stat label="p99" value={seconds(current("p99", n().id))} foot={`p50 ${seconds(current("p50", n().id))}`} />
            <Stat label="Clients" value={int(current("clients", n().id))} />
            <Stat label="In tables" value={bytes(current("db_bytes", n().id))} foot={`${num(current("entries", n().id))} records flushed`} />
            <Stat label="Disk" value={bytes(current("disk_used", n().id))} foot={`of ${bytes(current("disk_total", n().id))}`} />
            <Stat label="Partitions" value={int(n().primaryPartitions)} unit={`/ ${int(n().ownedPartitions)}`} foot="primary / owned" />
            <Stat label="Uptime" value={duration(current("uptime", n().id))} foot={`cache hits ${pct(current("cache_hit", n().id))}`} />
          </Stats>

          <Panel title="Busiest commands" aside={<span>this interval</span>} flush>
            <Show when={sample()?.commands.length} fallback={<Empty>No commands in the last interval.</Empty>}>
              <table class="mk-table">
                <thead>
                  <tr>
                    <th>Command</th>
                    <th class="mk-num">Calls/s</th>
                    <th class="mk-num">p99</th>
                    <th class="mk-num">Errors/s</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={sample()?.commands ?? []}>
                    {(c) => (
                      <tr>
                        <td>
                          <b>{c.cmd}</b>
                        </td>
                        <td class="mk-num">{num(c.ops)}</td>
                        <td class="mk-num">{seconds(c.p99Seconds)}</td>
                        <td class="mk-num" style={{ color: c.errors > 0 ? "var(--mk-danger)" : undefined }}>
                          {num(c.errors)}
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </Panel>

          <div class="mk-grid mk-grid-3">
            <For each={CHARTS}>{(id) => <SeriesPanel id={id} node={n().id} height={130} />}</For>
          </div>

          <Show when={confirm()}>
            <Dialog
              title={confirm() === "drain" ? `Drain node ${n().id}?` : `Undrain node ${n().id}?`}
              onClose={() => setConfirm(null)}
              foot={
                <>
                  <Button onClick={() => setConfirm(null)}>Cancel</Button>
                  <Button variant={confirm() === "drain" ? "danger" : "primary"} disabled={busy()} onClick={() => drain(confirm() === "undrain")}>
                    {confirm() === "drain" ? "Drain" : "Undrain"}
                  </Button>
                </>
              }
            >
              <p>
                {confirm() === "drain"
                  ? "The node becomes leaving: its partitions move to the other nodes, and it stops owning data. Do this before you remove it."
                  : "The node becomes active again and takes back partitions."}
              </p>
            </Dialog>
          </Show>
        </>
      )}
    </Show>
  );
}
