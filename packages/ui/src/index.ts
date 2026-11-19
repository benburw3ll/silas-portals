// The design system. Import the styles once per window (`@silas/ui/styles.css`), then
// wrap each widget in a WidgetFrame of its family; everything inside follows that family.
// The components import CSS modules, so whatever compiles them needs Vite's types for those.
/// <reference types="vite/client" />
export { GLYPH_SMALL_BELOW, OrbGlyph } from './art/glyphs.tsx'
export { SCENE_FRAMES, SCENE_LAYERS, type FrameLayer, type ImageLayer } from './art/layers.ts'
export { useArtMotion } from './art/motion.ts'
export {
  ART_SLOT_NAMES,
  ART_SLOTS,
  ArtSlotsContext,
  useArtSlots,
  type ArtSlot,
  type ArtParts,
  type ArtSlotName,
  type ArtSlotProps,
  type ArtSlots,
} from './art/slots.ts'
export { BarChart, type Bar, type BarChartProps } from './charts/BarChart.tsx'
export {
  Legend,
  RangePicker,
  type LegendProps,
  type RangePickerProps,
} from './charts/ChartControls.tsx'
export {
  addDays,
  dayLabel,
  daysBetween,
  shortDate,
  weekdayIndex,
  weekStart,
} from './charts/days.ts'
export { ComboChart, type ComboChartProps, type ComboDay } from './charts/ComboChart.tsx'
export { Heatmap, heatmapDays, type HeatmapCell, type HeatmapProps } from './charts/Heatmap.tsx'
export {
  niceRange,
  TimeSeries,
  type ChartPoint,
  type TimeSeriesProps,
} from './charts/TimeSeries.tsx'
export { Button, type ButtonProps } from './components/Button.tsx'
export { Card, type CardProps } from './components/Card.tsx'
export { Chip, type ChipProps } from './components/Chip.tsx'
export { Dial, type DialProps } from './components/Dial.tsx'
export {
  CARD_NOTE,
  Glance,
  GlanceCard,
  GlanceDue,
  GlanceGraph,
  GlanceLine,
  GlanceStill,
  SlotCardFrame,
  type GlanceProps,
  type GlanceRect,
  type SlotCardFrameProps,
} from './components/glance/Glance.tsx'
export { SlotCardContext, useSlotCard, type SlotCard } from './components/glance/slotCard.ts'
export { GLANCE_STATE_WORD, glanceStateOf, type GlanceState } from './components/glance/state.ts'
export { Lever, type LeverProps } from './components/Lever.tsx'
export { LockPin, type LockPinProps } from './components/LockPin.tsx'
export { ProgressBar, type ProgressBarProps } from './components/ProgressBar.tsx'
export { Slider, type SliderProps } from './components/Slider.tsx'
export { Sparkline, sparkPoints, type SparklineProps } from './components/Sparkline.tsx'
export { formatAge, StaleBadge, type StaleBadgeProps } from './components/StaleBadge.tsx'
export { Stat, type StatProps } from './components/Stat.tsx'
export { Toggle, type ToggleProps } from './components/Toggle.tsx'
export {
  WidgetChromeContext,
  WidgetCompactContext,
  type WidgetChrome,
  type WidgetCompact,
} from './components/WidgetChrome.tsx'
export {
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  KeepGlyph,
  useWidgetFamily,
  useWidgetPage,
  WidgetCloseContext,
  WidgetFamilyOverride,
  WidgetFrame,
  WidgetKeepContext,
  WidgetPageContext,
  type CompactLine,
  type WidgetFrameProps,
  type WidgetKeep,
  type WidgetPage,
} from './components/WidgetFrame.tsx'
export {
  ACCENTS,
  cssVariables,
  FAMILIES,
  levelTone,
  TONES,
  tokens,
  type Accent,
  type Family,
  type Tone,
} from './tokens.ts'
