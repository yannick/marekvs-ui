// All 4096 partitions as a 64×64 grid of pixels, coloured by primary owner.
// Under-replicated partitions are marked; hover names a partition's owners.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { Topology } from "../gen/marekvs/ui/v1/ui_pb";
import { owners } from "../api/fleet";
import { cssVar, seriesColor } from "../design/tokens";
import { int } from "../lib/format";
import { themeVersion } from "../lib/state";
import { Swatch } from "../ui";

const SIDE = 64;

export function PartitionMap(props: { topology: () => Topology | undefined }) {
  let c!: HTMLCanvasElement;
  const [hover, setHover] = createSignal<number | null>(null);
  const [focus, setFocus] = createSignal<number | null>(null);

  const rf = createMemo(() => {
    const t = props.topology();
    if (!t) return 0;
    const counts = new Map<number, number>();
    for (let p = 0; p + 1 < t.ownerOffsets.length; p++) {
      const n = t.ownerOffsets[p + 1] - t.ownerOffsets[p];
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    let best = 0;
    let bestN = -1;
    for (const [n, k] of counts) if (k > bestN) [best, bestN] = [n, k];
    return best;
  });

  createEffect(() => {
    themeVersion();
    const t = props.topology();
    const f = focus();
    c.width = SIDE;
    c.height = SIDE;
    const g = c.getContext("2d")!;
    const img = g.createImageData(SIDE, SIDE);
    const empty = hex(cssVar("line"));
    const danger = hex(cssVar("danger"));
    const parts = t ? t.ownerOffsets.length - 1 : 0;
    const want = rf();
    for (let p = 0; p < SIDE * SIDE; p++) {
      let rgb = empty;
      let alpha = 255;
      if (t && p < parts) {
        const o = owners(t, p);
        if (o.length > 0) {
          rgb = hex(seriesColor(o[0]));
          if (f != null && !o.includes(f)) alpha = 40;
          else if (f != null && o[0] !== f) alpha = 130;
        }
        if (o.length < want) rgb = danger;
      }
      img.data.set([rgb[0], rgb[1], rgb[2], alpha], p * 4);
    }
    g.putImageData(img, 0, 0);
  });

  const onMove = (e: MouseEvent) => {
    const r = c.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * SIDE);
    const y = Math.floor(((e.clientY - r.top) / r.height) * SIDE);
    setHover(x >= 0 && y >= 0 && x < SIDE && y < SIDE ? y * SIDE + x : null);
  };

  const legend = createMemo(() => props.topology()?.nodes ?? []);

  return (
    <div class="mk-pmap">
      <canvas ref={c} onMouseMove={onMove} onMouseLeave={() => setHover(null)} aria-label="Partition map" />
      <div class="mk-stack" style={{ "font-size": "var(--mk-font-size-sm)" }}>
        <span class="mk-label">Primary owner</span>
        <For each={legend()}>
          {(n) => (
            <div
              class="mk-row"
              style={{ cursor: "pointer", opacity: focus() == null || focus() === n.id ? 1 : 0.5 }}
              onMouseEnter={() => setFocus(n.id)}
              onMouseLeave={() => setFocus(null)}
            >
              <Swatch color={seriesColor(n.id)} />
              node {n.id}
              <span class="mk-muted" style={{ "margin-left": "auto" }}>
                {int(n.primaryPartitions)}
              </span>
            </div>
          )}
        </For>
        <div class="mk-row">
          <Swatch color="var(--mk-danger)" /> fewer than {rf()} owners
        </div>
        <hr style={{ margin: "var(--mk-space-2) 0" }} />
        <Show when={hover() != null && props.topology()} fallback={<span class="mk-faint">Hover a partition</span>}>
          {(() => {
            const p = hover()!;
            const o = owners(props.topology()!, p);
            return (
              <div class="mk-stack" style={{ gap: "2px" }}>
                <b>partition {p}</b>
                <span class="mk-muted">
                  slots {p * 4}–{p * 4 + 3}
                </span>
                <span>{o.length ? `owners ${o.join(", ")}` : "no owner"}</span>
              </div>
            );
          })()}
        </Show>
      </div>
    </div>
  );
}

function hex(c: string): [number, number, number] {
  const m = c.trim().replace("#", "");
  if (m.length === 3) return [0, 1, 2].map((i) => parseInt(m[i] + m[i], 16)) as [number, number, number];
  return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16) || 0) as [number, number, number];
}
