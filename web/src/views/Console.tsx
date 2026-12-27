import { For, Show, createSignal, onMount } from "solid-js";
import { adminClient, errorText } from "../api/client";
import { server, topology } from "../api/fleet";
import type { RespValue } from "../gen/marekvs/ui/v1/ui_pb";
import { enc, text } from "../lib/format";
import { token } from "../lib/state";
import { Banner, Button } from "../ui";
import { splitArgs } from "../lib/args";

type Entry = { input: string; output: string; error?: boolean; meta?: string };

/** A reply as redis-cli prints it. */
export function render(v: RespValue | undefined, indent = 0): string {
  const k = v?.kind;
  if (!k || k.case === undefined) return "(nil)";
  const pad = " ".repeat(indent);
  switch (k.case) {
    case "simple":
      return k.value;
    case "error":
      return `(error) ${k.value}`;
    case "integer":
      return `(integer) ${k.value}`;
    case "bulk":
      return JSON.stringify(text(k.value));
    case "null":
      return "(nil)";
    case "double":
      return `(double) ${k.value}`;
    case "boolean":
      return k.value ? "(true)" : "(false)";
    case "array":
      if (k.value.items.length === 0) return "(empty array)";
      return k.value.items
        .map((x, i) => {
          const label = `${i + 1}) `;
          return (i === 0 ? "" : pad) + label + render(x, indent + label.length);
        })
        .join("\n");
    case "map":
      if (k.value.pairs.length === 0) return "(empty map)";
      return k.value.pairs
        .map((p, i) => {
          const label = `${i + 1}# ${render(p.key)} => `;
          return (i === 0 ? "" : pad) + label + render(p.value, indent + label.length);
        })
        .join("\n");
  }
}

const HISTORY_KEY = "mk.console.history";

export function ConsoleView() {
  const [log, setLog] = createSignal<Entry[]>([]);
  const [input, setInput] = createSignal("");
  const [node, setNode] = createSignal<string>("");
  const history: string[] = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
  let hpos = history.length;
  let logEl!: HTMLDivElement;
  let inputEl!: HTMLInputElement;
  onMount(() => inputEl.focus());

  const submit = async () => {
    const line = input().trim();
    if (!line) return;
    setInput("");
    if (history[history.length - 1] !== line) history.push(line);
    while (history.length > 200) history.shift();
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    hpos = history.length;
    if (line.toLowerCase() === "clear") {
      setLog([]);
      return;
    }
    const args = splitArgs(line);
    try {
      const r = await adminClient.exec({ args: args.map((a) => enc.encode(a)), node: node() === "" ? undefined : Number(node()) });
      setLog((l) => [...l, { input: line, output: render(r.reply), error: r.reply?.kind.case === "error", meta: `node ${r.node} · ${r.tookMs.toFixed(2)} ms` }]);
    } catch (e) {
      setLog((l) => [...l, { input: line, output: errorText(e), error: true }]);
    }
    queueMicrotask(() => (logEl.scrollTop = logEl.scrollHeight));
  };

  return (
    <>
      <div class="mk-page-head">
        <div class="mk-stack" style={{ gap: "4px" }}>
          <span class="mk-label">Admin</span>
          <h1>Console</h1>
        </div>
        <span class="mk-sub">run a command on the cluster · ↑↓ history · “clear”</span>
        <span class="mk-spacer" />
        <label class="mk-row">
          <span class="mk-label">Node</span>
          <select class="mk-select" value={node()} onChange={(e) => setNode(e.currentTarget.value)}>
            <option value="">owner of the key</option>
            <For each={topology()?.nodes ?? []}>{(n) => <option value={String(n.id)}>node {n.id}</option>}</For>
          </select>
        </label>
      </div>
      <Show when={!server()?.adminEnabled}>
        <Banner>The console needs admin access: start marekvs-ui with MAREKVS_UI_ADMIN_TOKEN.</Banner>
      </Show>
      <Show when={server()?.adminEnabled && !token()}>
        <Banner>Unlock admin (top right) to run commands.</Banner>
      </Show>
      <div class="mk-console">
        <div class="mk-console-log" ref={logEl}>
          <Show when={log().length === 0}>
            <pre class="c-out">{"Try:  INFO server   ·   CLUSTER MEMBERS   ·   MEMORY USAGE mykey   ·   SCAN 0 COUNT 20"}</pre>
          </Show>
          <For each={log()}>
            {(e) => (
              <>
                <pre class="c-in">{e.input}</pre>
                <pre class={e.error ? "c-err" : "c-out"}>
                  {e.output}
                  {e.meta ? `\n` : ""}
                  <Show when={e.meta}>
                    <span class="mk-faint" style={{ "font-size": "var(--mk-font-size-xs)" }}>
                      {e.meta}
                    </span>
                  </Show>
                </pre>
              </>
            )}
          </For>
        </div>
        <form
          class="mk-console-input"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <span>›</span>
          <input
            ref={inputEl}
            value={input()}
            spellcheck={false}
            autocomplete="off"
            placeholder="GET user:42"
            disabled={!server()?.adminEnabled || !token()}
            onInput={(e) => setInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && hpos > 0) {
                hpos--;
                setInput(history[hpos]);
                e.preventDefault();
              } else if (e.key === "ArrowDown") {
                hpos = Math.min(history.length, hpos + 1);
                setInput(history[hpos] ?? "");
                e.preventDefault();
              }
            }}
          />
          <Button type="submit" variant="primary" disabled={!server()?.adminEnabled || !token()} style={{ height: "40px" }}>
            Run
          </Button>
        </form>
      </div>
    </>
  );
}
