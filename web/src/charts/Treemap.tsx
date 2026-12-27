// A squarified treemap of one level of the keyspace: prefixes, the largest
// keys and the rest, sized by bytes or by key count.

import { hierarchy, treemap, treemapSquarify } from "d3-hierarchy";
import { For, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { TreeNode } from "../gen/marekvs/ui/v1/ui_pb";
import { typeColor } from "../design/tokens";
import { bytes as fmtBytes, int, text } from "../lib/format";

export type Cell =
  | { kind: "prefix"; name: string; keys: number; bytes: number; type: string; node: TreeNode }
  | { kind: "key"; name: string; keys: 1; bytes: number; type: string; key: Uint8Array }
  | { kind: "other"; name: string; keys: number; bytes: number; type: string };

type Datum = { children?: Cell[] } | Cell;

export function cellsOf(node: TreeNode): Cell[] {
  const cells: Cell[] = [];
  for (const c of node.children) {
    cells.push({ kind: "prefix", name: c.name, keys: Number(c.keys), bytes: Number(c.bytes), type: c.types[0]?.type ?? "other", node: c });
  }
  for (const l of node.leaves) {
    const k = text(l.key);
    cells.push({ kind: "key", name: k, keys: 1, bytes: Number(l.bytes), type: l.type, key: l.key });
  }
  if (Number(node.otherKeys) > 0) {
    cells.push({ kind: "other", name: "other", keys: Number(node.otherKeys), bytes: Number(node.otherBytes), type: "other" });
  }
  return cells;
}

export function Treemap(props: {
  node: () => TreeNode | undefined;
  by: () => "bytes" | "keys";
  delimiter: () => string;
  onPrefix: (n: TreeNode) => void;
  onKey: (k: Uint8Array) => void;
}) {
  let host!: HTMLDivElement;
  const [size, setSize] = createSignal({ w: 800, h: 520 });
  onMount(() => {
    const ro = new ResizeObserver(() => setSize({ w: host.clientWidth, h: host.clientHeight }));
    ro.observe(host);
    onCleanup(() => ro.disconnect());
  });

  const layout = createMemo(() => {
    const n = props.node();
    if (!n) return [];
    const by = props.by();
    const cells = cellsOf(n).filter((c) => (by === "bytes" ? c.bytes : c.keys) > 0);
    if (cells.length === 0) return [];
    const root = hierarchy<Datum>({ children: cells })
      .sum((d) => ("kind" in d ? (by === "bytes" ? d.bytes : d.keys) : 0))
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    const { w, h } = size();
    treemap<Datum>().tile(treemapSquarify.ratio(1.4)).size([w, h]).paddingInner(0).round(true)(root);
    return root.leaves().map((l) => ({ cell: l.data as Cell, x: (l as any).x0 as number, y: (l as any).y0 as number, w: ((l as any).x1 - (l as any).x0) as number, h: ((l as any).y1 - (l as any).y0) as number }));
  });

  return (
    <div class="mk-treemap" ref={host}>
      <For each={layout()}>
        {(r) => {
          const c = r.cell;
          const label = c.kind === "prefix" ? `${c.name}${props.delimiter()}` : c.name;
          return (
            <div
              class="mk-tm-cell"
              data-kind={c.kind}
              style={{ left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, background: typeColor(c.type) }}
              title={`${label}\n${int(c.keys)} keys · ${fmtBytes(c.bytes)}`}
              onClick={() => {
                if (c.kind === "prefix") props.onPrefix(c.node);
                else if (c.kind === "key") props.onKey(c.key);
              }}
            >
              {r.w > 44 && r.h > 18 && <b>{label}</b>}
              {r.w > 70 && r.h > 34 && (
                <span>
                  {props.by() === "bytes" ? fmtBytes(c.bytes) : `${int(c.keys)} keys`}
                </span>
              )}
            </div>
          );
        }}
      </For>
    </div>
  );
}
