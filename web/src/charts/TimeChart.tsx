// A live time-series chart on uPlot: flat, square, hairline grid, and a
// legend that shows the values under the cursor (or the latest ones).

import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { For, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { cssVar } from "../design/tokens";
import { byUnit } from "../lib/format";
import { themeVersion } from "../lib/state";
import { Swatch } from "../ui";

export type Line = {
  label: string;
  color: string;
  values: (number | null)[];
  width?: number;
  fill?: boolean;
  dash?: boolean;
};

export function TimeChart(props: {
  times: () => number[];
  lines: () => Line[];
  unit: string;
  height?: number;
  /** Seconds of history shown; the x axis ends at the newest point. */
  window?: () => number;
  version: () => number;
  /** A headline above the legend, e.g. the cluster total. */
  big?: () => string;
}) {
  let host!: HTMLDivElement;
  let plot: uPlot | undefined;
  let shape = "";
  const [cursor, setCursor] = createSignal<number | null>(null);

  const data = (): uPlot.AlignedData => [props.times(), ...props.lines().map((l) => l.values)] as uPlot.AlignedData;

  const build = () => {
    plot?.destroy();
    const lines = props.lines();
    const muted = cssVar("ink-muted");
    const grid = cssVar("line-faint");
    const font = `11px ${cssVar("font-family-mono")}`;
    const axis: uPlot.Axis = {
      stroke: muted,
      font,
      grid: { stroke: grid, width: 1 },
      ticks: { show: false },
      gap: 6,
    };
    const opts: uPlot.Options = {
      width: host.clientWidth || 400,
      height: props.height ?? 180,
      padding: [8, 4, 0, 0],
      cursor: {
        points: { size: 6, fill: (u, i) => u.series[i].stroke as string },
        drag: { x: false, y: false },
        y: false,
      },
      legend: { show: false },
      scales: {
        x: {
          time: true,
          range: (_u, min, max) => {
            const w = props.window?.();
            return w ? [max - w, max] : [min, max];
          },
        },
        y: { range: (_u, _min, max) => [0, max > 0 ? max * 1.12 : 1] },
      },
      axes: [
        { ...axis, space: 70, values: (_u, ticks) => ticks.map((t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })) },
        { ...axis, size: 64, values: (_u, ticks) => ticks.map((t) => byUnit(props.unit, t).replace("/s", "")) },
      ],
      series: [
        {},
        ...lines.map((l) => ({
          label: l.label,
          stroke: l.color,
          width: l.width ?? 1.5,
          dash: l.dash ? [4, 3] : undefined,
          fill: l.fill ? `${l.color}22` : undefined,
          points: { show: false },
          spanGaps: false,
        })),
      ],
      hooks: {
        setCursor: [(u) => setCursor(u.cursor.idx ?? null)],
      },
    };
    plot = new uPlot(opts, data(), host);
    shape = lines.map((l) => l.label + l.color).join("|");
  };

  onMount(() => {
    build();
    const ro = new ResizeObserver(() => plot?.setSize({ width: host.clientWidth, height: props.height ?? 180 }));
    ro.observe(host);
    onCleanup(() => {
      ro.disconnect();
      plot?.destroy();
    });
  });

  createEffect(on(themeVersion, () => plot && build(), { defer: true }));
  createEffect(
    on(props.version, () => {
      if (!plot) return;
      const now = props.lines().map((l) => l.label + l.color).join("|");
      if (now !== shape) build();
      else plot.setData(data());
    }),
  );

  const at = (values: (number | null)[]) => {
    const i = cursor();
    if (i != null) return values[i];
    for (let k = values.length - 1; k >= 0; k--) if (values[k] != null) return values[k];
    return null;
  };

  return (
    <div class="mk-chart">
      <div class="mk-chart-legend">
        {props.big && <span class="mk-chart-big">{props.big()}</span>}
        <For each={props.lines()}>
          {(l) => (
            <span>
              <Swatch color={l.color} />
              {l.label}
              <b>{(props.version(), byUnit(props.unit, at(l.values)))}</b>
            </span>
          )}
        </For>
      </div>
      <div ref={host} />
    </div>
  );
}
