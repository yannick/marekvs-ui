import { For, Show, createEffect, createMemo, createSignal, onMount } from "solid-js";
import { errorText, explorerClient, isAbort } from "../api/client";
import type { ScanProgress, TreeNode } from "../gen/marekvs/ui/v1/ui_pb";
import { Treemap, cellsOf } from "../charts/Treemap";
import { typeColor } from "../design/tokens";
import { bytes, int, num, text } from "../lib/format";
import { navigate, query } from "../lib/router";
import { Banner, Bar, Button, Empty, Panel, Progress, Segmented, Stat, Stats, Swatch, Tag } from "../ui";
import { KeyInspector } from "./KeyInspector";

// One scan is shared by visits to the page, so going back is instant.
const [progress, setProgress] = createSignal<ScanProgress | undefined>();
const [running, setRunning] = createSignal(false);
const [scanError, setScanError] = createSignal("");
let scanCtrl: AbortController | undefined;

export function startScan(match: string, delimiter: string, maxKeys: number) {
  scanCtrl?.abort();
  const ctrl = new AbortController();
  scanCtrl = ctrl;
  setRunning(true);
  setScanError("");
  setProgress(undefined);
  void (async () => {
    try {
      for await (const p of explorerClient.scan({ match, delimiter, maxKeys: BigInt(maxKeys), depth: 1 }, { signal: ctrl.signal })) {
        setProgress(p);
        if (p.error) setScanError(p.error);
      }
    } catch (e) {
      if (!isAbort(e)) setScanError(errorText(e));
    } finally {
      if (scanCtrl === ctrl) setRunning(false);
    }
  })();
}

function TypeBar(props: { node: TreeNode; by: "bytes" | "keys" }) {
  const total = () => props.node.types.reduce((a, t) => a + Number(props.by === "bytes" ? t.bytes : t.keys), 0) || 1;
  return (
    <div class="mk-stack" style={{ gap: "6px" }}>
      <div style={{ display: "flex", height: "10px", border: "1px solid var(--mk-line-strong)" }}>
        <For each={props.node.types}>
          {(t) => <i title={`${t.type}: ${int(Number(t.keys))} keys, ${bytes(Number(t.bytes))}`} style={{ width: `${(Number(props.by === "bytes" ? t.bytes : t.keys) / total()) * 100}%`, background: typeColor(t.type) }} />}
        </For>
      </div>
      <div class="mk-row" style={{ gap: "var(--mk-space-3)", "font-size": "var(--mk-font-size-xs)" }}>
        <For each={props.node.types}>
          {(t) => (
            <span class="mk-row" style={{ gap: "6px" }}>
              <Swatch color={typeColor(t.type)} />
              {t.type === "ReJSON-RL" ? "json" : t.type}
              <span class="mk-muted">{props.by === "bytes" ? bytes(Number(t.bytes)) : int(Number(t.keys))}</span>
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

export function ExplorerView() {
  const [match, setMatch] = createSignal(query("match") ?? "");
  const [delimiter, setDelimiter] = createSignal(":");
  const [maxKeys, setMaxKeys] = createSignal(100000);
  const [path, setPath] = createSignal<string[]>([]);
  const [by, setBy] = createSignal<"bytes" | "keys">("bytes");
  const [level, setLevel] = createSignal<TreeNode | undefined>();
  const [levelError, setLevelError] = createSignal("");
  const [selected, setSelected] = createSignal<Uint8Array | undefined>(query("key") ? new TextEncoder().encode(query("key")!) : undefined);

  onMount(() => {
    if (!progress() && !running()) startScan(match(), delimiter(), maxKeys());
  });

  // The level on screen: the root comes with every progress message, deeper
  // levels are fetched (and refetched while the scan runs).
  let fetchSeq = 0;
  const fetchLevel = async () => {
    const p = progress();
    if (!p) return;
    if (path().length === 0) {
      setLevel(p.root);
      return;
    }
    const seq = ++fetchSeq;
    try {
      const n = await explorerClient.tree({ scanId: p.scanId, path: path(), depth: 1, limit: 300 });
      if (seq === fetchSeq) {
        setLevel(n);
        setLevelError("");
      }
    } catch (e) {
      if (seq === fetchSeq) setLevelError(errorText(e));
    }
  };
  createEffect(() => {
    path();
    progress();
    void fetchLevel();
  });

  const sizesExact = () => progress()?.sizesExact ?? true;
  createEffect(() => {
    if (!sizesExact()) setBy("keys");
  });
  const cells = createMemo(() => (level() ? cellsOf(level()!) : []));
  const total = () => Number(by() === "bytes" ? level()?.bytes : level()?.keys) || 1;

  const openKey = (k: Uint8Array) => {
    setSelected(k);
    const t = text(k);
    navigate(`/explorer?key=${encodeURIComponent(t)}`, true);
  };
  const closeKey = () => {
    setSelected(undefined);
    navigate("/explorer", true);
  };

  const p = progress;
  const nodesDone = () => p()?.nodes.filter((n) => n.done).length ?? 0;

  return (
    <>
      <div class="mk-page-head">
        <div class="mk-stack" style={{ gap: "4px" }}>
          <span class="mk-label">Data</span>
          <h1>Explorer</h1>
        </div>
        <span class="mk-sub">every key in the cluster, by prefix, sized with MEMORY USAGE</span>
      </div>

      <div class="mk-row" style={{ gap: "var(--mk-space-3)", "align-items": "flex-end" }}>
      <form
        class="mk-row"
        style={{ gap: "var(--mk-space-3)", "align-items": "flex-end", flex: "1 1 600px" }}
        onSubmit={(e) => {
          e.preventDefault();
          setPath([]);
          startScan(match(), delimiter(), maxKeys());
        }}
      >
        <label class="mk-field" style={{ flex: "1 1 240px" }}>
          <span class="mk-label">Match</span>
          <input class="mk-input" placeholder="* (every key), user:*, {tenant1}*" value={match()} onInput={(e) => setMatch(e.currentTarget.value)} />
        </label>
        <label class="mk-field" style={{ width: "90px" }}>
          <span class="mk-label">Delimiter</span>
          <input class="mk-input" value={delimiter()} maxLength={4} onInput={(e) => setDelimiter(e.currentTarget.value)} />
        </label>
        <label class="mk-field" style={{ width: "140px" }}>
          <span class="mk-label">Max keys</span>
          <input class="mk-input" type="number" min="1" step="10000" value={maxKeys()} onInput={(e) => setMaxKeys(Math.max(1, Number(e.currentTarget.value) || 1))} />
        </label>
        <Button type="submit" variant="primary">
          {running() ? "Rescan" : "Scan"}
        </Button>
        <Show when={running()}>
          <Button
            onClick={() => {
              scanCtrl?.abort();
              setRunning(false);
            }}
          >
            Stop
          </Button>
        </Show>
      </form>
        <form
          class="mk-row"
          style={{ "margin-left": "auto" }}
          onSubmit={(e) => {
            e.preventDefault();
            const k = new FormData(e.currentTarget).get("key") as string;
            if (k) openKey(new TextEncoder().encode(k));
          }}
        >
          <label class="mk-field">
            <span class="mk-label">Open a key</span>
            <input class="mk-input" name="key" placeholder="exact key name" style={{ width: "220px" }} />
          </label>
        </form>
      </div>

      <div class="mk-stack" style={{ gap: "var(--mk-space-2)" }}>
        <Progress value={running() ? undefined : 1} />
        <Show when={scanError()}>
          <Banner tone="danger">{scanError()}</Banner>
        </Show>
        <Show when={p() && !sizesExact()}>
          <Banner>This cluster has no MEMORY USAGE (marekvs 0.7.1 adds it): sizes are unknown, the map is by key count.</Banner>
        </Show>
        <Show when={p()?.truncated}>
          <Banner>
            Stopped at {int(Number(p()!.keys))} keys (the limit). Raise <b>Max keys</b> or narrow <b>Match</b> to see the rest.
          </Banner>
        </Show>
      </div>

      <Stats>
        <Stat label="Keys" value={num(Number(p()?.keys ?? 0))} foot={running() ? "counting…" : p()?.done ? "complete" : "—"} tone={running() ? "accent" : undefined} />
        <Stat label="Size" value={sizesExact() ? bytes(Number(p()?.bytes ?? 0)) : "—"} foot="keys and values, before compression" />
        <Stat label="Average key" value={sizesExact() && Number(p()?.keys) ? bytes(Number(p()!.bytes) / Number(p()!.keys)) : "—"} />
        <Stat label="Nodes" value={`${nodesDone()}`} unit={`/ ${p()?.nodes.length ?? 0} done`} foot={p() ? `${(p()!.elapsedSeconds).toFixed(1)} s` : "—"} />
      </Stats>

      <div class="mk-grid" style={{ "grid-template-columns": "minmax(0, 3fr) minmax(320px, 2fr)" }}>
        <Panel
          tone="strong"
          title={
            <div class="mk-crumbs">
              <button aria-current={path().length === 0} onClick={() => setPath([])}>
                keyspace
              </button>
              <For each={path()}>
                {(seg, i) => (
                  <>
                    <i>{delimiter()}</i>
                    <button aria-current={i() === path().length - 1} onClick={() => setPath(path().slice(0, i() + 1))}>
                      {seg}
                    </button>
                  </>
                )}
              </For>
            </div>
          }
          aside={
            <Segmented
              size="sm"
              value={by()}
              options={[
                { value: "bytes", label: "bytes" },
                { value: "keys", label: "keys" },
              ]}
              onChange={(v) => setBy(v)}
            />
          }
        >
          <Show when={level()} fallback={<Empty art={"░░░░░░░░\n░░    ░░\n░░░░░░░░"}>{running() ? "Scanning…" : levelError() || "Nothing scanned yet."}</Empty>}>
            <div class="mk-stack" style={{ gap: "var(--mk-space-3)" }}>
              <TypeBar node={level()!} by={by()} />
              <Show when={cells().length} fallback={<Empty>No keys here.</Empty>}>
                <Treemap node={level} by={by} delimiter={delimiter} onPrefix={(n) => setPath(n.path)} onKey={openKey} />
              </Show>
            </div>
          </Show>
        </Panel>

        <Panel title="At this level" aside={<span>{int(Number(level()?.keys ?? 0))} keys</span>} flush>
          <div class="mk-scroll" style={{ "max-height": "640px" }}>
            <table class="mk-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th class="mk-num">Keys</th>
                  <th class="mk-num">{by() === "bytes" ? "Size" : "Share"}</th>
                  <th style={{ width: "70px" }} />
                </tr>
              </thead>
              <tbody>
                <For each={cells()}>
                  {(c) => (
                    <tr
                      data-href={c.kind === "other" ? undefined : ""}
                      onClick={() => {
                        if (c.kind === "prefix") setPath(c.node.path);
                        else if (c.kind === "key") openKey(c.key);
                      }}
                    >
                      <td class="mk-ellipsis" style={{ "max-width": "260px" }}>
                        <span class="mk-row" style={{ "flex-wrap": "nowrap" }}>
                          <Swatch color={typeColor(c.type)} />
                          <Show when={c.kind === "prefix"} fallback={<span class={c.kind === "other" ? "mk-muted" : ""}>{c.kind === "other" ? "(more)" : c.name}</span>}>
                            <b>
                              {c.name}
                              {delimiter()}
                            </b>
                            {c.kind === "prefix" && c.node.collapsed && <Tag>ids</Tag>}
                          </Show>
                        </span>
                      </td>
                      <td class="mk-num">{int(c.keys)}</td>
                      <td class="mk-num">{by() === "bytes" ? bytes(c.bytes) : `${((c.keys / total()) * 100).toFixed(1)}%`}</td>
                      <td>
                        <Bar value={(by() === "bytes" ? c.bytes : c.keys) / total()} tone="accent" />
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <Show when={selected()}>{(k) => <KeyInspector key={k()} onClose={closeKey} />}</Show>
    </>
  );
}
