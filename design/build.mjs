// Turns design/tokens.json into CSS custom properties and a typed module.
// Usage: node design/build.mjs   (also run by every web build)

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(readFileSync(join(here, "tokens.json"), "utf8"));
const out = join(here, "..", "web", "src");

const isToken = (v) => v && typeof v === "object" && "$value" in v;

/** Flattens a group into [["font-size-md", "13px"], …], skipping $-keys. */
function flatten(group, prefix) {
  const rows = [];
  for (const [k, v] of Object.entries(group)) {
    if (k.startsWith("$")) continue;
    const name = prefix ? `${prefix}-${k}` : k;
    if (isToken(v)) rows.push([name, v.$value]);
    else if (Array.isArray(v)) v.forEach((t, i) => rows.push([`${name}-${i}`, t.$value]));
    else rows.push(...flatten(v, name));
  }
  return rows;
}

const vars = (rows, indent = "  ") => rows.map(([n, v]) => `${indent}--mk-${n}: ${v};`).join("\n");

const light = flatten(tokens.color.light, "");
const dark = flatten(tokens.color.dark, "");
const shared = flatten({ chart: tokens.chart, font: tokens.font, space: tokens.space, radius: tokens.radius, border: tokens.border, shadow: tokens.shadow, motion: tokens.motion, layout: tokens.layout }, "");

const banner = "/* Generated from design/tokens.json by design/build.mjs. Do not edit. */\n";
const css = `${banner}
:root {
${vars(shared)}
${vars(light)}
  color-scheme: light;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${vars(dark, "    ")}
    color-scheme: dark;
  }
}

:root[data-theme="dark"] {
${vars(dark)}
  color-scheme: dark;
}
`;

const names = light.map(([n]) => n);
const ts = `${banner}
/** Semantic colour names; read the current theme's value with cssVar(). */
export const colorNames = ${JSON.stringify(names, null, 2)} as const;
export type ColorName = (typeof colorNames)[number];

/** Raw values, for places CSS cannot reach (canvas, exports). */
export const tokens = ${JSON.stringify({ light: Object.fromEntries(light), dark: Object.fromEntries(dark), chart: { series: tokens.chart.series.map((t) => t.$value), types: Object.fromEntries(flatten(tokens.chart.types, "")) }, space: Object.fromEntries(flatten(tokens.space, "")), font: Object.fromEntries(flatten(tokens.font, "")) }, null, 2)} as const;

/** The value of a token in the theme that is active right now. */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(\`--mk-\${name}\`).trim();
}

/** Series colour for an index (a node id, a series number). */
export function seriesColor(i: number): string {
  const s = tokens.chart.series;
  return s[((i % s.length) + s.length) % s.length];
}

/** Colour of a marekvs data type in the explorer. */
export function typeColor(type: string): string {
  const t = tokens.chart.types as Record<string, string>;
  return t[type] ?? t.other;
}
`;

mkdirSync(join(out, "styles"), { recursive: true });
mkdirSync(join(out, "design"), { recursive: true });
writeFileSync(join(out, "styles", "tokens.css"), css);
writeFileSync(join(out, "design", "tokens.ts"), ts);
console.log(`tokens: ${light.length} colours per theme, ${shared.length} shared tokens`);
