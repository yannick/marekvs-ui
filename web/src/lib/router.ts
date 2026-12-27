// A small history router: the path is a signal, links are intercepted.

import { createSignal } from "solid-js";

const [path, setPath] = createSignal(location.pathname + location.search);
export { path };

export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  setPath(to);
  window.scrollTo({ top: 0 });
}

window.addEventListener("popstate", () => setPath(location.pathname + location.search));

/** Catches clicks on same-origin links so they do not reload the page. */
export function interceptLinks(root: HTMLElement) {
  root.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest("a");
    if (!a || a.target || a.hasAttribute("download") || a.origin !== location.origin) return;
    e.preventDefault();
    navigate(a.pathname + a.search);
  });
}

export function pathname(): string {
  return path().split("?")[0];
}

export function query(name: string): string | null {
  return new URLSearchParams(path().split("?")[1] ?? "").get(name);
}
