# The marekvs-ui design system

Paper and ink, one monospace face, one warm accent. The live reference is the
**Design** page of the running UI (`/design`), which renders every token and
component below.

## Principles

1. **One face.** JetBrains Mono for everything. Hierarchy comes from size,
   weight and case: uppercase, tracked labels (`.mk-label`) name things; large
   medium-weight figures are the data.
2. **Paper and ink.** Cool off-white paper, navy ink, hairline rules. One warm
   accent (`accent`, orange) marks what matters now: the current tab, the
   selection, a scan in progress. Never decorate with it.
3. **Square.** No rounded corners except status dots. No soft shadows: things
   that float (dialogs, toasts, tooltips) cast a hard offset block
   (`shadow-block`), like box-drawing art.
4. **Numbers first.** Tabular figures, right-aligned in tables, units smaller
   and muted beside the value.
5. **Tones, not colours.** Components take `tone` (`ok`, `warn`, `danger`,
   `accent`) and `variant`; only tokens hold colours.

## Tokens

All tokens live in [`tokens.json`](tokens.json) (W3C design-token format:
`$value`, `$description`). Edit them there, then:

```bash
npm --prefix web run tokens
```

This writes, and every web build regenerates:

- `web/src/styles/tokens.css`: CSS custom properties `--mk-<group>-<name>`,
  with the dark theme under `prefers-color-scheme` and `[data-theme]`.
- `web/src/design/tokens.ts`: the same values for canvas code, plus
  `cssVar()`, `seriesColor()` and `typeColor()`.

| Group | Use |
|---|---|
| `color.light`, `color.dark` | Semantic colours, the same names in both themes: `bg`, `bg-raised`, `bg-sunken`, `ink`, `ink-muted`, `line`, `accent`, `ok`, `danger`, … |
| `chart.series` | Eight categorical colours; node *n* is `series[n % 8]` everywhere |
| `chart.types` | One colour per marekvs data type, used by the explorer |
| `font` | Family, size scale (`2xs`–`3xl`), weights, leading, tracking |
| `space` | A 4 px grid |
| `radius`, `border`, `shadow`, `motion`, `layout` | The rest |

## Components

`web/src/ui/index.tsx`, styled by `web/src/styles/components.css`:

| Component | Class | Props |
|---|---|---|
| `Panel` | `.mk-panel` | `title`, `aside`, `tone="strong"`, `flush` |
| `Stats` / `Stat` | `.mk-stats`, `.mk-stat` | `label`, `value`, `unit`, `foot`, `tone` |
| `Button` | `.mk-btn` | `variant` (`primary`, `accent`, `ghost`, `danger`), `size="sm"` |
| `Segmented` | `.mk-btn-group` | `value`, `options`, `onChange` |
| `Tag`, `Dot`, `Swatch` | `.mk-tag`, `.mk-dot`, `.mk-swatch` | `tone`, `live` |
| `Bar`, `Progress` | `.mk-bar`, `.mk-progress` | `value` (0–1), `tone` |
| `Dialog`, `Drawer`, `Toasts` | `.mk-dialog`, `.mk-drawer`, `.mk-toast` | |
| `Banner`, `Empty`, `Code`, `Copy` | `.mk-banner`, `.mk-empty`, `.mk-code` | |

Tables use `.mk-table` (sticky header, striped, hover in `accent-soft`), forms
`.mk-input`, `.mk-select`, `.mk-textarea` and `.mk-field`. Charts live in
`web/src/charts` and read their colours from tokens at draw time, so they
follow the theme.

To reuse the system elsewhere, copy `design/` and `web/src/styles/`, run the
build script, and import `tokens.css`, `base.css` and `components.css`.
