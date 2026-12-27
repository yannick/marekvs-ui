// App-wide settings: theme, the admin token, and toasts.

import { createSignal } from "solid-js";

export type Theme = "system" | "light" | "dark";

const stored = (localStorage.getItem("mk.theme") as Theme | null) ?? "system";
const [theme, setThemeSignal] = createSignal<Theme>(stored);
export { theme };

/** Bumped when the resolved theme changes, so canvases can redraw. */
const [themeVersion, setThemeVersion] = createSignal(0);
export { themeVersion };

function apply(t: Theme) {
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  setThemeVersion((v) => v + 1);
}
apply(stored);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => setThemeVersion((v) => v + 1));

export function setTheme(t: Theme) {
  localStorage.setItem("mk.theme", t);
  setThemeSignal(t);
  apply(t);
}

export function isDark(): boolean {
  themeVersion();
  const t = theme();
  return t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
}

const [token, setTokenSignal] = createSignal(sessionStorage.getItem("mk.token") ?? "");
export { token };
export function setToken(t: string) {
  if (t) sessionStorage.setItem("mk.token", t);
  else sessionStorage.removeItem("mk.token");
  setTokenSignal(t);
}

export type Toast = { id: number; text: string; tone?: "danger" };
const [toasts, setToasts] = createSignal<Toast[]>([]);
export { toasts };
let toastId = 0;
export function toast(text: string, tone?: "danger") {
  const id = ++toastId;
  setToasts((t) => [...t, { id, text, tone }]);
  setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone ? 7000 : 3500);
}
