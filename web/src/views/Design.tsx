// The design system, rendered by itself: tokens and every component.

import { For } from "solid-js";
import { colorNames, tokens } from "../design/tokens";
import { Banner, Bar, Button, Code, Dot, Empty, Panel, Progress, Segmented, Stat, Stats, Swatch, Tag } from "../ui";
import { createSignal } from "solid-js";

export function DesignView() {
  const [seg, setSeg] = createSignal("5m");
  return (
    <>
      <div class="mk-page-head">
        <div class="mk-stack" style={{ gap: "4px" }}>
          <span class="mk-label">Reference</span>
          <h1>Design system</h1>
        </div>
        <span class="mk-sub">tokens in design/tokens.json · components in web/src/ui</span>
      </div>

      <Panel title="Principles">
        <ul style={{ margin: 0, "padding-left": "18px", "line-height": 1.8 }}>
          <li>One face: a monospace for everything. Hierarchy comes from size, weight and case, not fonts.</li>
          <li>Paper and ink. One warm accent, used sparingly for what matters now.</li>
          <li>Square corners, hairline rules, dotted separators. Floating things cast a hard block shadow.</li>
          <li>Numbers are tabular and right-aligned; units are smaller and muted.</li>
          <li>Components take tones (ok, warn, danger, accent), never colours.</li>
        </ul>
      </Panel>

      <div class="mk-grid mk-grid-2">
        <For each={["light", "dark"] as const}>
          {(theme) => (
            <Panel title={`Colour · ${theme}`}>
              <div class="mk-grid" style={{ "grid-template-columns": "repeat(auto-fill, minmax(150px, 1fr))", gap: "var(--mk-space-2)" }}>
                <For each={colorNames}>
                  {(n) => (
                    <div class="mk-row" style={{ "flex-wrap": "nowrap", "font-size": "var(--mk-font-size-xs)" }}>
                      <i style={{ width: "28px", height: "28px", background: (tokens[theme] as Record<string, string>)[n], border: "1px solid var(--mk-line)", flex: "none" }} />
                      <span class="mk-stack" style={{ gap: 0 }}>
                        <b>{n}</b>
                        <span class="mk-muted">{(tokens[theme] as Record<string, string>)[n]}</span>
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Panel>
          )}
        </For>
      </div>

      <div class="mk-grid mk-grid-2">
        <Panel title="Chart series">
          <div class="mk-row">
            <For each={tokens.chart.series}>
              {(c, i) => (
                <span class="mk-row" style={{ gap: "6px" }}>
                  <Swatch color={c} /> {i()}
                </span>
              )}
            </For>
          </div>
          <hr />
          <div class="mk-row">
            <For each={Object.entries(tokens.chart.types)}>
              {([t, c]) => (
                <span class="mk-row" style={{ gap: "6px" }}>
                  <Swatch color={c} /> {t}
                </span>
              )}
            </For>
          </div>
        </Panel>
        <Panel title="Type scale">
          <For each={["3xl", "2xl", "xl", "lg", "md", "sm", "xs"]}>
            {(s) => (
              <div class="mk-row" style={{ "align-items": "baseline", "flex-wrap": "nowrap" }}>
                <span class="mk-label" style={{ width: "48px" }}>
                  {s}
                </span>
                <span style={{ "font-size": `var(--mk-font-size-${s})`, "white-space": "nowrap", overflow: "hidden" }}>12,345 ops/s · p99</span>
              </div>
            )}
          </For>
        </Panel>
      </div>

      <Panel title="Spacing">
        <div class="mk-row" style={{ "align-items": "flex-end" }}>
          <For each={Object.entries(tokens.space).filter(([k]) => k !== "0")}>
            {([k, v]) => (
              <div class="mk-stack" style={{ "align-items": "center", gap: "4px" }}>
                <i style={{ width: v, height: v, background: "var(--mk-accent)", border: "1px solid var(--mk-accent-ink)" }} />
                <span class="mk-label">{k}</span>
              </div>
            )}
          </For>
        </div>
      </Panel>

      <Stats>
        <Stat label="Stat" value="12.4k" unit="/s" foot="with a foot" />
        <Stat label="Accent" value="3" unit="/ 3" tone="accent" foot="tone=accent" />
        <Stat label="Danger" value="17" tone="danger" foot="tone=danger" />
      </Stats>

      <div class="mk-grid mk-grid-2">
        <Panel title="Buttons">
          <div class="mk-row">
            <Button>Default</Button>
            <Button variant="primary">Primary</Button>
            <Button variant="accent">Accent</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button disabled>Disabled</Button>
            <Button size="sm">Small</Button>
            <Segmented size="sm" value={seg()} onChange={setSeg} options={[{ value: "1m", label: "1m" }, { value: "5m", label: "5m" }, { value: "15m", label: "15m" }]} />
          </div>
        </Panel>
        <Panel title="Status">
          <div class="mk-row">
            <Tag>default</Tag>
            <Tag tone="ok">active</Tag>
            <Tag tone="warn">leaving</Tag>
            <Tag tone="danger">down</Tag>
            <Tag tone="accent">joining</Tag>
            <Dot tone="ok" live /> <Dot tone="warn" /> <Dot tone="danger" /> <Dot />
          </div>
          <hr />
          <div class="mk-stack">
            <Bar value={0.35} />
            <Bar value={0.6} tone="accent" />
            <Bar value={0.78} tone="warn" />
            <Bar value={0.93} tone="danger" />
            <Progress value={0.4} />
            <Progress />
          </div>
        </Panel>
      </div>

      <div class="mk-grid mk-grid-2">
        <Panel title="Inputs">
          <div class="mk-stack">
            <label class="mk-field">
              <span class="mk-label">Label</span>
              <input class="mk-input" placeholder="Placeholder" />
            </label>
            <select class="mk-select">
              <option>Select</option>
            </select>
            <textarea class="mk-textarea" rows={3} placeholder="Textarea" />
          </div>
        </Panel>
        <Panel title="Feedback">
          <div class="mk-stack">
            <Banner>A banner says something about the whole page.</Banner>
            <Banner tone="danger">A danger banner: something is broken.</Banner>
            <Code json text={'{"user":{"id":42,"name":"Ada","admin":true,"tags":null}}'} />
          </div>
        </Panel>
      </div>

      <Panel title="Table" flush>
        <table class="mk-table">
          <thead>
            <tr>
              <th>Name</th>
              <th class="mk-num">Keys</th>
              <th class="mk-num">Size</th>
            </tr>
          </thead>
          <tbody>
            <For each={[["user:", "1,204,551", "2.1 GiB"], ["session:", "88,020", "301 MiB"], ["config", "1", "212 B"]]}>
              {(r) => (
                <tr data-href>
                  <td>
                    <b>{r[0]}</b>
                  </td>
                  <td class="mk-num">{r[1]}</td>
                  <td class="mk-num">{r[2]}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Panel>

      <Panel title="Empty state">
        <Empty art={"┏━━━━━━━━┓\n┃  ····  ┃\n┗━━━━━━━━┛"}>Nothing here yet.</Empty>
      </Panel>
    </>
  );
}
