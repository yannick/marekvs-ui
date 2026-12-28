// One key, live: the Inspect stream pushes its details whenever they change.
// With the admin token, it can also be edited.

import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup } from "solid-js";
import { adminClient, errorText, explorerClient, isAbort } from "../api/client";
import { server } from "../api/fleet";
import type { KeyDetail } from "../gen/marekvs/ui/v1/ui_pb";
import { typeColor } from "../design/tokens";
import { bytes, duration, enc, int, isUtf8, text } from "../lib/format";
import { splitArgs } from "../lib/args";
import { token, toast } from "../lib/state";
import { Banner, Button, Code, Copy, Dialog, Drawer, Empty, Swatch, Tag } from "../ui";

export async function exec(args: (string | Uint8Array)[]) {
  const r = await adminClient.exec({ args: args.map((a) => (typeof a === "string" ? enc.encode(a) : a)) });
  const k = r.reply?.kind;
  if (k?.case === "error") throw new Error(k.value);
  return r;
}

export function KeyInspector(props: { key: Uint8Array; onClose: () => void }) {
  const [detail, setDetail] = createSignal<KeyDetail | undefined>();
  const [error, setError] = createSignal("");
  const [cursor, setCursor] = createSignal("");
  const [pages, setPages] = createSignal<string[]>([]);
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 250);
  onCleanup(() => clearInterval(timer));

  createEffect(
    on([() => props.key, cursor], () => {
      const ctrl = new AbortController();
      setError("");
      void (async () => {
        try {
          for await (const d of explorerClient.inspect({ key: props.key, count: 200, cursor: cursor() }, { signal: ctrl.signal })) setDetail(d);
        } catch (e) {
          if (!isAbort(e)) setError(errorText(e));
        }
      })();
      onCleanup(() => ctrl.abort());
    }),
  );

  const admin = () => !!server()?.adminEnabled && !!token();
  const d = detail;
  const ttlLeft = () => {
    const x = d();
    if (!x || Number(x.ttlMs) < 0) return null;
    return Math.max(0, Number(x.ttlMs) - (now() - Number(x.readAtMs))) / 1000;
  };
  const isJson = () => d()?.type === "ReJSON-RL" || d()?.type === "proto";
  const keyText = () => text(props.key);

  const run = async (args: (string | Uint8Array)[], done: string) => {
    try {
      await exec(args);
      toast(done);
    } catch (e) {
      toast(errorText(e), "danger");
    }
  };

  const [confirmDel, setConfirmDel] = createSignal(false);
  const [editing, setEditing] = createSignal<null | { title: string; fields: { name: string; label: string; value: string; multiline?: boolean }[]; submit: (v: Record<string, string>) => Promise<void> }>(null);

  const editTtl = () =>
    setEditing({
      title: "Expiry",
      fields: [{ name: "s", label: "Seconds from now (empty: never expires)", value: ttlLeft() != null ? String(Math.ceil(ttlLeft()!)) : "" }],
      submit: async (v) => (v.s.trim() ? run(["EXPIRE", props.key, v.s.trim()], "expiry set") : run(["PERSIST", props.key], "expiry removed")),
    });

  const editValue = () => {
    const x = d()!;
    if (x.type === "string") {
      setEditing({
        title: "Edit value",
        fields: [{ name: "v", label: "Value", value: text(x.text), multiline: true }],
        submit: async (v) => run(["SET", props.key, v.v, "KEEPTTL"], "saved"),
      });
    } else if (x.type === "ReJSON-RL") {
      setEditing({
        title: "Edit document",
        fields: [{ name: "v", label: "JSON", value: pretty(text(x.text)), multiline: true }],
        submit: async (v) => {
          JSON.parse(v.v);
          await run(["JSON.SET", props.key, "$", v.v], "saved");
        },
      });
    }
  };

  const addEntry = () => {
    const t = d()!.type;
    const fields =
      t === "hash"
        ? [
            { name: "k", label: "Field", value: "" },
            { name: "v", label: "Value", value: "", multiline: true },
          ]
        : t === "zset"
          ? [
              { name: "k", label: "Member", value: "" },
              { name: "v", label: "Score", value: "0" },
            ]
          : t === "stream"
            ? [{ name: "v", label: "Fields (field value field value …)", value: "" }]
            : [{ name: "k", label: t === "list" ? "Value (pushed at the end)" : "Member", value: "" }];
    setEditing({
      title: "Add",
      fields,
      submit: async (v) => {
        if (t === "hash") return run(["HSET", props.key, v.k, v.v], "field set");
        if (t === "set") return run(["SADD", props.key, v.k], "member added");
        if (t === "zset") return run(["ZADD", props.key, v.v, v.k], "member added");
        if (t === "list") return run(["RPUSH", props.key, v.k], "pushed");
        if (t === "stream") return run(["XADD", props.key, "*", ...splitArgs(v.v)], "entry added");
      },
    });
  };

  const editEntry = (e: { key: Uint8Array; value: Uint8Array; score: number }) => {
    const t = d()!.type;
    if (t === "hash")
      setEditing({ title: `Field ${text(e.key)}`, fields: [{ name: "v", label: "Value", value: text(e.value), multiline: true }], submit: async (v) => run(["HSET", props.key, e.key, v.v], "field set") });
    else if (t === "zset")
      setEditing({ title: `Score of ${text(e.key)}`, fields: [{ name: "v", label: "Score", value: String(e.score) }], submit: async (v) => run(["ZADD", props.key, v.v, e.key], "score set") });
    else if (t === "list")
      setEditing({ title: `Index ${text(e.key)}`, fields: [{ name: "v", label: "Value", value: text(e.value), multiline: true }], submit: async (v) => run(["LSET", props.key, text(e.key), v.v], "saved") });
  };

  const removeEntry = (e: { key: Uint8Array; value: Uint8Array }) => {
    const t = d()!.type;
    if (t === "hash") return run(["HDEL", props.key, e.key], "field removed");
    if (t === "set") return run(["SREM", props.key, e.key], "member removed");
    if (t === "zset") return run(["ZREM", props.key, e.key], "member removed");
    if (t === "list") return run(["LREM", props.key, "1", e.value], "element removed");
    if (t === "stream") return run(["XDEL", props.key, e.key], "entry removed");
  };

  return (
    <Drawer
      title={
        <span class="mk-row" style={{ "flex-wrap": "nowrap" }}>
          <Show when={d()?.exists}>
            <Swatch color={typeColor(d()!.type)} />
          </Show>
          <b class="mk-ellipsis" title={keyText()}>
            {keyText()}
          </b>
        </span>
      }
      aside={<Copy text={keyText()} label="copy key" />}
      onClose={props.onClose}
    >
      <Show when={error()}>
        <Banner tone="danger">{error()}</Banner>
      </Show>
      <Show when={d()} fallback={<Empty>Reading…</Empty>}>
        <Show when={d()!.exists} fallback={<Empty art={"┌──────┐\n│  ∅   │\n└──────┘"}>This key does not exist (or no longer does). The view updates if it comes back.</Empty>}>
          <div class="mk-row">
            <Tag tone="accent">{d()!.type === "ReJSON-RL" ? "json" : d()!.type}</Tag>
            <Show when={d()!.encoding && d()!.encoding.toLowerCase() !== (d()!.type === "ReJSON-RL" ? "json" : d()!.type)}>
              <Tag>{d()!.encoding}</Tag>
            </Show>
            <Tag tone={ttlLeft() != null ? "warn" : undefined}>{ttlLeft() != null ? `expires in ${duration(ttlLeft()!)}` : "no expiry"}</Tag>
            <span class="mk-muted" style={{ "margin-left": "auto", "font-size": "var(--mk-font-size-xs)" }}>
              live · node {d()!.node} · {new Date(Number(d()!.readAtMs)).toLocaleTimeString([], { hourCycle: "h23" })}
            </span>
          </div>
          <dl class="mk-kv">
            <dt>size</dt>
            <dd>{Number(d()!.bytes) >= 0 ? `${bytes(Number(d()!.bytes))} (${int(Number(d()!.bytes))} bytes)` : "unknown"}</dd>
            <dt>{d()!.type === "string" ? "length" : d()!.type === "ReJSON-RL" || d()!.type === "proto" ? "json length" : "elements"}</dt>
            <dd>{int(Number(d()!.length))}</dd>
          </dl>

          <Show when={admin()}>
            <div class="mk-row">
              <Show when={d()!.type === "string" && isUtf8(d()!.text) && !d()!.textTruncated && d()!.encoding !== "hyperloglog"}>
                <Button size="sm" onClick={editValue}>
                  Edit value
                </Button>
              </Show>
              <Show when={d()!.type === "ReJSON-RL"}>
                <Button size="sm" onClick={editValue}>
                  Edit document
                </Button>
              </Show>
              <Show when={["hash", "set", "zset", "list", "stream"].includes(d()!.type)}>
                <Button size="sm" onClick={addEntry}>
                  Add
                </Button>
              </Show>
              <Button size="sm" onClick={editTtl}>
                Expiry
              </Button>
              <Button size="sm" variant="danger" onClick={() => setConfirmDel(true)}>
                Delete key
              </Button>
            </div>
          </Show>

          <Switch>
            <Match when={d()!.entries.length > 0 || ["hash", "set", "zset", "list", "stream"].includes(d()!.type)}>
              <div class="mk-panel">
                <table class="mk-table">
                  <thead>
                    <tr>
                      <th>{({ hash: "Field", set: "Member", zset: "Member", list: "Index", stream: "Id" } as Record<string, string>)[d()!.type] ?? "Key"}</th>
                      <Show when={d()!.type !== "set"}>
                        <th class={d()!.type === "zset" ? "mk-num" : ""}>{d()!.type === "zset" ? "Score" : d()!.type === "stream" ? "Fields" : "Value"}</th>
                      </Show>
                      <Show when={admin()}>
                        <th style={{ width: "1%" }} />
                      </Show>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={d()!.entries}>
                      {(e) => (
                        <tr>
                          <td style={{ "word-break": "break-all" }}>{text(e.key)}</td>
                          <Show when={d()!.type !== "set"}>
                            <td class={d()!.type === "zset" ? "mk-num" : ""} style={{ "word-break": "break-all" }}>
                              {d()!.type === "zset" ? e.score : d()!.type === "stream" ? e.fields.map(text).join(" ") : text(e.value)}
                            </td>
                          </Show>
                          <Show when={admin()}>
                            <td style={{ "white-space": "nowrap" }}>
                              <Show when={["hash", "zset", "list"].includes(d()!.type)}>
                                <Button size="sm" variant="ghost" onClick={() => editEntry(e)}>
                                  edit
                                </Button>
                              </Show>
                              <Button size="sm" variant="ghost" onClick={() => removeEntry(e)}>
                                remove
                              </Button>
                            </td>
                          </Show>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
              <div class="mk-row">
                <Show when={pages().length > 0}>
                  <Button
                    size="sm"
                    onClick={() => {
                      const p = [...pages()];
                      const prev = p.pop() ?? "";
                      setPages(p);
                      setCursor(prev);
                    }}
                  >
                    ← Previous
                  </Button>
                </Show>
                <Show when={d()!.nextCursor}>
                  <Button
                    size="sm"
                    onClick={() => {
                      setPages([...pages(), cursor()]);
                      setCursor(d()!.nextCursor);
                    }}
                  >
                    Next →
                  </Button>
                </Show>
                <span class="mk-muted" style={{ "margin-left": "auto", "font-size": "var(--mk-font-size-xs)" }}>
                  showing {d()!.entries.length} of {int(Number(d()!.length))}
                </span>
              </div>
            </Match>
            <Match when={d()!.text.length > 0}>
              <div class="mk-row" style={{ "justify-content": "flex-end" }}>
                <Copy text={text(d()!.text)} label="copy value" />
              </div>
              <Code text={text(d()!.text)} json={isJson() || looksJson(d()!.text)} />
              <Show when={d()!.textTruncated}>
                <span class="mk-muted">Showing the first 256 KiB.</span>
              </Show>
            </Match>
            <Match when={true}>
              <span class="mk-muted">(empty)</span>
            </Match>
          </Switch>
        </Show>
      </Show>

      <Show when={confirmDel()}>
        <Dialog
          title="Delete this key?"
          onClose={() => setConfirmDel(false)}
          foot={
            <>
              <Button onClick={() => setConfirmDel(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={async () => {
                  await run(["DEL", props.key], "deleted");
                  setConfirmDel(false);
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          <p>
            <b style={{ "word-break": "break-all" }}>{keyText()}</b> is removed on every node. This cannot be undone.
          </p>
        </Dialog>
      </Show>

      <Show when={editing()}>
        {(ed) => {
          const values: Record<string, string> = Object.fromEntries(ed().fields.map((f) => [f.name, f.value]));
          const [busy, setBusy] = createSignal(false);
          const [err, setErr] = createSignal("");
          return (
            <Dialog
              title={ed().title}
              onClose={() => setEditing(null)}
              foot={
                <>
                  <Button onClick={() => setEditing(null)}>Cancel</Button>
                  <Button
                    variant="primary"
                    disabled={busy()}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await ed().submit(values);
                        setEditing(null);
                      } catch (e) {
                        setErr(errorText(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Save
                  </Button>
                </>
              }
            >
              <For each={ed().fields}>
                {(f) => (
                  <label class="mk-field">
                    <span class="mk-label">{f.label}</span>
                    <Show when={f.multiline} fallback={<input class="mk-input" value={f.value} onInput={(e) => (values[f.name] = e.currentTarget.value)} />}>
                      <textarea class="mk-textarea" rows={8} value={f.value} onInput={(e) => (values[f.name] = e.currentTarget.value)} />
                    </Show>
                  </label>
                )}
              </For>
              <Show when={err()}>
                <Banner tone="danger">{err()}</Banner>
              </Show>
            </Dialog>
          );
        }}
      </Show>
    </Drawer>
  );
}

function looksJson(b: Uint8Array): boolean {
  const c = b[0];
  return (c === 0x7b || c === 0x5b) && b.length < 2_000_000;
}

function pretty(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}
