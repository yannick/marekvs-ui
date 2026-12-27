// The design system's components. Each maps to one class in components.css
// and takes only semantic props (tone, variant, size), never colours.

import { For, type JSX, Show, createSignal, onCleanup, onMount, splitProps } from "solid-js";
import { Portal } from "solid-js/web";
import { toasts } from "../lib/state";

export type Tone = "ok" | "warn" | "danger" | "accent" | undefined;

export function Panel(props: {
  title?: JSX.Element;
  aside?: JSX.Element;
  tone?: "strong";
  flush?: boolean;
  class?: string;
  style?: JSX.CSSProperties;
  children: JSX.Element;
}) {
  return (
    <section class={`mk-panel ${props.class ?? ""}`} data-tone={props.tone} style={props.style}>
      <Show when={props.title || props.aside}>
        <header class="mk-panel-head">
          <span class="mk-label">{props.title}</span>
          <div class="mk-panel-aside">{props.aside}</div>
        </header>
      </Show>
      <div class="mk-panel-body" data-flush={props.flush ? "" : undefined}>
        {props.children}
      </div>
    </section>
  );
}

export function Stats(props: { children: JSX.Element }) {
  return <div class="mk-stats">{props.children}</div>;
}

export function Stat(props: { label: string; value: JSX.Element; unit?: string; foot?: JSX.Element; tone?: Tone }) {
  return (
    <div class="mk-stat" data-tone={props.tone}>
      <span class="mk-label">{props.label}</span>
      <span class="mk-stat-value">
        {props.value}
        <Show when={props.unit}>
          <small>{props.unit}</small>
        </Show>
      </span>
      <Show when={props.foot}>
        <span class="mk-stat-foot">{props.foot}</span>
      </Show>
    </div>
  );
}

type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "accent" | "ghost" | "danger";
  size?: "sm";
};
export function Button(props: ButtonProps) {
  const [own, rest] = splitProps(props, ["variant", "size", "class", "type"]);
  return (
    <button
      {...rest}
      type={own.type ?? "button"}
      class={`mk-btn ${own.class ?? ""}`}
      data-variant={own.variant}
      data-size={own.size}
    />
  );
}

export function Segmented<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  size?: "sm";
}) {
  return (
    <div class="mk-btn-group" role="group">
      <For each={props.options}>
        {(o) => (
          <Button size={props.size} aria-pressed={props.value === o.value} onClick={() => props.onChange(o.value)}>
            {o.label}
          </Button>
        )}
      </For>
    </div>
  );
}

export function Tag(props: { tone?: Tone; children: JSX.Element; title?: string }) {
  return (
    <span class="mk-tag" data-tone={props.tone} title={props.title}>
      {props.children}
    </span>
  );
}

export function Dot(props: { tone?: Tone; live?: boolean; title?: string }) {
  return <i class="mk-dot" data-tone={props.tone} data-live={props.live ? "" : undefined} title={props.title} />;
}

export function Swatch(props: { color: string }) {
  return <i class="mk-swatch" style={{ background: props.color }} />;
}

export function Bar(props: { value: number; tone?: Tone; title?: string; width?: string }) {
  const w = () => `${Math.max(0, Math.min(1, Number.isFinite(props.value) ? props.value : 0)) * 100}%`;
  return (
    <div class="mk-bar" data-tone={props.tone} title={props.title} style={{ width: props.width }}>
      <i style={{ width: w() }} />
    </div>
  );
}

export function Progress(props: { value?: number }) {
  return (
    <div class="mk-progress" data-indeterminate={props.value == null ? "" : undefined}>
      <i style={{ width: `${(props.value ?? 0) * 100}%` }} />
    </div>
  );
}

export function Empty(props: { art?: string; children: JSX.Element }) {
  return (
    <div class="mk-empty">
      <Show when={props.art}>
        <pre>{props.art}</pre>
      </Show>
      {props.children}
    </div>
  );
}

export function Banner(props: { tone?: "danger"; children: JSX.Element }) {
  return (
    <div class="mk-banner" data-tone={props.tone}>
      {props.children}
    </div>
  );
}

export function Dialog(props: { title: string; onClose: () => void; children: JSX.Element; foot?: JSX.Element }) {
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
  onMount(() => document.addEventListener("keydown", onKey));
  onCleanup(() => document.removeEventListener("keydown", onKey));
  return (
    <Portal>
      <div class="mk-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
        <div class="mk-dialog" role="dialog" aria-modal="true" aria-label={props.title}>
          <header class="mk-panel-head">
            <span class="mk-label">{props.title}</span>
            <div class="mk-panel-aside">
              <Button variant="ghost" size="sm" onClick={props.onClose} aria-label="Close">
                ✕
              </Button>
            </div>
          </header>
          <div class="mk-dialog-body">{props.children}</div>
          <Show when={props.foot}>
            <footer class="mk-dialog-foot">{props.foot}</footer>
          </Show>
        </div>
      </div>
    </Portal>
  );
}

export function Drawer(props: { title: JSX.Element; aside?: JSX.Element; onClose: () => void; children: JSX.Element }) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) props.onClose();
  };
  onMount(() => document.addEventListener("keydown", onKey));
  onCleanup(() => document.removeEventListener("keydown", onKey));
  return (
    <Portal>
      <aside class="mk-drawer" role="dialog" aria-modal="false">
        <header class="mk-drawer-head">
          <div class="mk-ellipsis" style={{ flex: 1, "min-width": 0 }}>
            {props.title}
          </div>
          {props.aside}
          <Button variant="ghost" size="sm" onClick={props.onClose} aria-label="Close">
            ✕
          </Button>
        </header>
        <div class="mk-drawer-body">{props.children}</div>
      </aside>
    </Portal>
  );
}

export function Toasts() {
  return (
    <div class="mk-toasts" aria-live="polite">
      <For each={toasts()}>
        {(t) => (
          <div class="mk-toast" data-tone={t.tone}>
            {t.text}
          </div>
        )}
      </For>
    </div>
  );
}

/** JSON with light syntax colouring; falls back to plain text. */
export function Code(props: { text: string; json?: boolean }) {
  const html = () => {
    if (!props.json) return null;
    try {
      const pretty = JSON.stringify(JSON.parse(props.text), null, 2);
      const esc = pretty.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return esc.replace(
        /("(\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
        (m) => {
          const cls = /^"/.test(m) ? (/:$/.test(m) ? "j-key" : "j-str") : /true|false|null/.test(m) ? "j-lit" : "j-num";
          return `<span class="${cls}">${m}</span>`;
        },
      );
    } catch {
      return null;
    }
  };
  return (
    <Show when={html()} fallback={<pre class="mk-code">{props.text}</pre>}>
      <pre class="mk-code" innerHTML={html()!} />
    </Show>
  );
}

/** Hover-copy for keys and values. */
export function Copy(props: { text: string; label?: string }) {
  const [done, setDone] = createSignal(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={async () => {
        await navigator.clipboard.writeText(props.text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done() ? "copied" : (props.label ?? "copy")}
    </Button>
  );
}
