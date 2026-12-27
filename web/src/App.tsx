import { Match, Show, Switch, createSignal, onMount } from "solid-js";
import { error, server, startFleet, status } from "./api/fleet";
import { interceptLinks, pathname } from "./lib/router";
import { setTheme, setToken, theme, token, toast } from "./lib/state";
import { Button, Dialog, Dot, Toasts } from "./ui";
import { ConsoleView } from "./views/Console";
import { DesignView } from "./views/Design";
import { ExplorerView } from "./views/Explorer";
import { FleetView } from "./views/Fleet";
import { NodeView } from "./views/Node";

function NavLink(props: { href: string; children: string; exact?: boolean }) {
  const active = () => (props.exact ? pathname() === props.href : pathname().startsWith(props.href));
  return (
    <a href={props.href} aria-current={active() ? "page" : undefined}>
      {props.children}
    </a>
  );
}

function TokenDialog(props: { onClose: () => void }) {
  const [value, setValue] = createSignal(token());
  return (
    <Dialog
      title="Admin access"
      onClose={props.onClose}
      foot={
        <>
          <Show when={token()}>
            <Button
              variant="ghost"
              onClick={() => {
                setToken("");
                toast("admin locked");
                props.onClose();
              }}
            >
              Lock
            </Button>
          </Show>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              setToken(value().trim());
              toast(value().trim() ? "admin unlocked for this tab" : "admin locked");
              props.onClose();
            }}
          >
            Unlock
          </Button>
        </>
      }
    >
      <Show when={server()?.adminEnabled} fallback={<p>Admin is off on this server. Start marekvs-ui with MAREKVS_UI_ADMIN_TOKEN to edit keys, use the console and drain nodes.</p>}>
        <p class="mk-muted">The token from MAREKVS_UI_ADMIN_TOKEN. It is kept in this tab only and sent with each edit.</p>
        <input
          class="mk-input"
          type="password"
          autocomplete="off"
          placeholder="token"
          value={value()}
          onInput={(e) => setValue(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              setToken(value().trim());
              props.onClose();
            }
          }}
          ref={(el) => setTimeout(() => el.focus())}
        />
      </Show>
    </Dialog>
  );
}

export function App() {
  let shell!: HTMLDivElement;
  const [tokenOpen, setTokenOpen] = createSignal(false);
  onMount(() => {
    interceptLinks(shell);
    startFleet();
  });
  const nextTheme = () => (theme() === "system" ? "light" : theme() === "light" ? "dark" : "system");
  const nodeId = () => {
    const m = pathname().match(/^\/nodes\/(\d+)/);
    return m ? Number(m[1]) : null;
  };

  return (
    <div class="mk-shell" ref={shell}>
      <header class="mk-header">
        <a class="mk-brand" href="/">
          <span class="mk-brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          marekvs <small>/ui</small>
        </a>
        <nav class="mk-nav">
          <NavLink href="/" exact>
            Fleet
          </NavLink>
          <NavLink href="/explorer">Explorer</NavLink>
          <NavLink href="/console">Console</NavLink>
          <NavLink href="/design">Design</NavLink>
        </nav>
        <div class="mk-header-end">
          <span class="mk-row mk-muted" style={{ "font-size": "var(--mk-font-size-xs)", "flex-wrap": "nowrap" }} title={error() || undefined}>
            <Dot tone={status() === "live" ? "ok" : status() === "down" ? "danger" : "warn"} live={status() === "live"} />
            {status() === "live" ? `live · ${server()?.intervalMs ?? 1000} ms` : status()}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setTheme(nextTheme())} title="Theme: system, light, dark">
            {theme() === "system" ? "◐ auto" : theme() === "light" ? "○ light" : "● dark"}
          </Button>
          <Button size="sm" variant={token() ? "accent" : undefined} onClick={() => setTokenOpen(true)}>
            {token() ? "admin" : "read-only"}
          </Button>
        </div>
      </header>
      <main class="mk-main">
        <Switch fallback={<FleetView />}>
          <Match when={nodeId() != null}>
            <NodeView id={nodeId()!} />
          </Match>
          <Match when={pathname().startsWith("/explorer")}>
            <ExplorerView />
          </Match>
          <Match when={pathname().startsWith("/console")}>
            <ConsoleView />
          </Match>
          <Match when={pathname().startsWith("/design")}>
            <DesignView />
          </Match>
        </Switch>
      </main>
      <Show when={tokenOpen()}>
        <TokenDialog onClose={() => setTokenOpen(false)} />
      </Show>
      <Toasts />
    </div>
  );
}
