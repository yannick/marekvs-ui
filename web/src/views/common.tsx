// Pieces shared by the fleet and node views.

import { createSignal } from "solid-js";
import { byNode, cluster, nodeIds, seriesIndex, series, times, version } from "../api/fleet";
import { TimeChart, type Line } from "../charts/TimeChart";
import { seriesColor } from "../design/tokens";
import { byUnit } from "../lib/format";
import { Panel, Segmented } from "../ui";

export const WINDOWS = [
  { value: "60", label: "1m" },
  { value: "300", label: "5m" },
  { value: "900", label: "15m" },
];

const [win, setWin] = createSignal(localStorage.getItem("mk.window") ?? "300");
export const windowSeconds = () => Number(win());
export function WindowPicker() {
  return (
    <Segmented
      size="sm"
      value={win()}
      options={WINDOWS}
      onChange={(v) => {
        localStorage.setItem("mk.window", v);
        setWin(v);
      }}
    />
  );
}

export function unitOf(id: string): string {
  return series().find((s) => s.id === id)?.unit ?? "count";
}

export function labelOf(id: string): string {
  return series().find((s) => s.id === id)?.label ?? id;
}

/** One line per node for a series. */
export function nodeLines(id: string, only?: number): Line[] {
  version();
  const i = seriesIndex(id);
  if (i < 0) return [];
  const ids = only == null ? nodeIds() : [only];
  return ids
    .filter((n) => byNode.has(n))
    .map((n) => ({ label: `node ${n}`, color: seriesColor(n), values: byNode.get(n)![i] }));
}

export function clusterValues(id: string): (number | null)[] {
  const i = seriesIndex(id);
  return i < 0 ? [] : (cluster[i] ?? []);
}

/** A panel with one series, per node (or for one node). */
export function SeriesPanel(props: { id: string; node?: number; height?: number; title?: string }) {
  const unit = () => unitOf(props.id);
  const big = () => {
    const vals = props.node == null ? clusterValues(props.id) : (nodeLines(props.id, props.node)[0]?.values ?? []);
    for (let k = vals.length - 1; k >= 0; k--) if (vals[k] != null) return byUnit(unit(), vals[k]);
    return "—";
  };
  return (
    <Panel title={props.title ?? labelOf(props.id)}>
      <TimeChart
        times={() => times}
        lines={() => nodeLines(props.id, props.node)}
        unit={unit()}
        height={props.height ?? 120}
        window={windowSeconds}
        version={version}
        big={big}
      />
    </Panel>
  );
}
