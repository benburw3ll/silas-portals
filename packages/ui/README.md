# @silas/ui

The design system: v0.1's look, measured from its WPF widgets and made into tokens and React components. Dark only for now.

## Families

| Family    | Look                                                                                                 | v0.1 widgets                                |
| --------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `glass`   | Translucent dark card (87% opaque, radius 20), soft white text, iOS-style accents, Segoe UI Variable | usage, hue, meal, gratitude, physique, ring |
| `panel`   | Opaque dashboard (#111217 window, #181B1F tiles, radius 6 and 3), Cascadia Mono numbers              | weight, whoop                               |
| `console` | Near-black instrument (94% opaque, hairlines, radius 10 and 8), flat tones, Cascadia Mono numbers    | none: the page sets it (O22's console)      |

`WidgetFrame` sets the family. Every component inside reads only `--wb-*` CSS variables, so the same `Stat` or `ProgressBar` takes on whichever family it sits in. A plugin picks `glass` or `panel`; a page that shows a body can wrap it in `<WidgetFamilyOverride value="console">`, and every frame under it takes that family instead (`useWidgetFamily(family)` reads it).

## Use

```tsx
import '@silas/ui/styles.css' // once per window
import { Card, ProgressBar, WidgetFrame } from '@silas/ui'

;<WidgetFrame family="glass" title="Usage" subtitle="Updated just now" width={340}>
  <Card title="Claude" accent="warn">
    <ProgressBar label="5-hour" value={64} valueText="64% left" />
  </Card>
</WidgetFrame>
```

Components: `WidgetFrame`, `Card`, `Stat`, `Dial`, `Sparkline`, `ProgressBar`, `Toggle`, `Slider`, `Button`, `LockPin`, `StaleBadge`, `Chip`. Each is accessible by role: switches, sliders, meters, labelled images and status badges.

**Charts** (v0.1's Grafana-style weight panels; any family): `TimeSeries` (daily points, a thicker trend line, v0.1's padded range and date ticks), `BarChart` (bars from a padded baseline, gaps for missing values, the latest solid), `Heatmap` (weeks across, Monday to Sunday down, the last day outlined), `Legend` and `RangePicker`. They draw SVG from the `--wb-chart-*` tokens, with series colours in a fixed order (`--wb-chart-series-1` to `-4`), give each mark a tooltip, and read out a `label` as `role="img"`. Days are `YYYY-MM-DD` keys in the owner's time zone; `addDays`, `daysBetween`, `weekStart` and friends do the arithmetic in UTC.

Widgets don't handle their pin or dragging. In the app, `WidgetChromeContext` (set by `apps/ui`) gives `WidgetFrame` the window's lock and drag:

- **Locked:** the frame shows v0.1's pin.
- **Unlocked:** the header drags the window, except from its buttons and other controls.
- **Edit mode:** a gold dashed outline covers the widget, which drags from anywhere while its content rests.

Without the context (the gallery, a browser, tests) there is no pin and nothing drags.

## Tokens

`src/tokens.ts` is the reference and `src/styles/tokens.css` holds the same values as CSS variables. A static file keeps the strict CSP (no injected styles). `tokens.test.ts` fails if the two drift apart, so change both together.

## Gallery

`pnpm --filter @silas/ui gallery` serves http://127.0.0.1:5180. It shows v0.1's widgets rebuilt with made-up data, three of them again inside the console override, every component in each family, and the tokens, over a choice of backdrops for judging the glass. The hub will mount the same `Gallery` at `/gallery` (`@silas/ui/gallery`).
