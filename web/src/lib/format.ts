// Number formatting for a dense, monospace UI: short, fixed-ish width.

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

export function bytes(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 0) return "—";
  let i = 0;
  let v = n;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : digits)} ${BYTE_UNITS[i]}`;
}

export function num(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(digits)}G`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(digits)}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(digits)}k`;
  if (a >= 100 || Number.isInteger(n)) return Math.round(n).toLocaleString("en-US");
  return n.toFixed(a >= 10 ? 1 : 2);
}

export function int(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("en-US");
}

export function seconds(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s)) return "—";
  if (s < 1e-3) return `${(s * 1e6).toFixed(0)} µs`;
  if (s < 1) return `${(s * 1e3).toFixed(s < 0.01 ? 2 : 1)} ms`;
  if (s < 60) return `${s.toFixed(2)} s`;
  return duration(s);
}

export function duration(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(s) || s < 0) return "—";
  s = Math.floor(s);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

export function pct(r: number | null | undefined, digits = 1): string {
  if (r == null || !Number.isFinite(r)) return "—";
  return `${(r * 100).toFixed(digits)}%`;
}

/** Formats a value of a series unit, as named by the server. */
export function byUnit(unit: string, v: number | null | undefined): string {
  switch (unit) {
    case "bytes":
      return bytes(v);
    case "bytes_per_s":
      return v == null || !Number.isFinite(v) ? "—" : `${bytes(v)}/s`;
    case "seconds":
      return seconds(v);
    case "ratio":
      return pct(v);
    case "ops":
    case "per_s":
      return v == null || !Number.isFinite(v) ? "—" : `${num(v)}/s`;
    default:
      return num(v);
  }
}

/** A key or other binary value as text: UTF-8 when it is, escaped when not. */
const decoder = new TextDecoder("utf-8", { fatal: true });
export function text(b: Uint8Array): string {
  try {
    return decoder.decode(b);
  } catch {
    let s = "";
    for (const c of b) {
      s += c >= 0x20 && c < 0x7f && c !== 0x5c ? String.fromCharCode(c) : `\\x${c.toString(16).padStart(2, "0")}`;
    }
    return s;
  }
}

export function isUtf8(b: Uint8Array): boolean {
  try {
    decoder.decode(b);
    return true;
  } catch {
    return false;
  }
}

export const enc = new TextEncoder();
