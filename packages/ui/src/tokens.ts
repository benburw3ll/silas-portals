// The design tokens: v0.1's look, measured from its WPF widgets and turned into a system.
// Two families: "glass" (translucent dark cards with iOS-style accents: usage, hue, meal,
// gratitude, physique, ring) and "panel" (opaque dashboard tiles with mono numbers: weight,
// whoop). Dark only for now. styles/tokens.css holds the same values as CSS variables; a test
// keeps the two in step, so change both together.

export type Family = 'glass' | 'panel'

/** Semantic colours a component can be told to use. */
export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral'

export const TONES: readonly Tone[] = ['good', 'warn', 'bad', 'info', 'neutral']

interface FamilyTokens {
  font: { ui: string; number: string }
  /** The widget window. */
  window: { background: string; border: string; radius: number; padding: string; shadow: string }
  /** A card inside the window: a glass section, or a panel tile. */
  card: { background: string; border: string; radius: number; padding: string }
  text: { primary: string; secondary: string; muted: string; faint: string }
  /** Each tone as [from, to]; solid tones repeat the colour. */
  tone: Record<Tone, readonly [string, string]>
  control: {
    radius: number
    background: string
    border: string
    hoverBackground: string
    /** The emphasised button. */
    primary: string
    primaryText: string
    track: string
    trackBorder: string
    fill: string
  }
  /** Series colours in a fixed order: the first series always gets the first colour. */
  chart: { grid: string; empty: string; fillAlpha: number; series: readonly string[] }
}

const SEGOE = "'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif"
const MONO = "'Cascadia Mono', Consolas, ui-monospace, monospace"

export const tokens: Readonly<Record<Family, FamilyTokens>> = {
  glass: {
    font: { ui: SEGOE, number: SEGOE },
    window: {
      background: 'rgb(22 22 26 / 0.87)',
      border: 'rgb(255 255 255 / 0.13)',
      radius: 20,
      padding: '14px 16px 16px',
      shadow: '0 4px 24px rgb(0 0 0 / 0.55)',
    },
    card: {
      background: 'rgb(255 255 255 / 0.08)',
      border: 'rgb(255 255 255 / 0.08)',
      radius: 16,
      padding: '10px 14px 12px',
    },
    text: {
      primary: '#ffffff',
      secondary: 'rgb(255 255 255 / 0.8)',
      muted: 'rgb(255 255 255 / 0.6)',
      faint: 'rgb(255 255 255 / 0.53)',
    },
    tone: {
      good: ['#34c759', '#7be08a'],
      warn: ['#ff9f0a', '#ffc861'],
      bad: ['#ff453a', '#ff7a70'],
      info: ['#5b8cff', '#8fb8ff'],
      neutral: ['rgb(255 255 255 / 0.6)', 'rgb(255 255 255 / 0.85)'],
    },
    control: {
      radius: 12,
      background: 'rgb(255 255 255 / 0.19)',
      border: 'rgb(255 255 255 / 0.19)',
      hoverBackground: 'rgb(255 255 255 / 0.33)',
      primary: '#ffd27a',
      primaryText: '#1a1a1e',
      track: 'rgb(0 0 0 / 0.22)',
      trackBorder: 'rgb(255 255 255 / 0.15)',
      fill: 'rgb(255 255 255 / 0.85)',
    },
    chart: {
      grid: 'rgb(255 255 255 / 0.08)',
      empty: 'rgb(255 255 255 / 0.18)',
      fillAlpha: 0.18,
      series: ['#7be08a', '#ffd27a', '#8fb8ff', '#ffb86b'],
    },
  },
  panel: {
    font: { ui: "'Segoe UI', system-ui, sans-serif", number: MONO },
    window: {
      background: '#111217',
      border: '#2a2d35',
      radius: 6,
      padding: '10px 12px 12px',
      shadow: '0 4px 22px rgb(0 0 0 / 0.55)',
    },
    card: { background: '#181b1f', border: '#2a2d35', radius: 3, padding: '5px 8px 6px' },
    text: { primary: '#ffffff', secondary: '#ccccdc', muted: '#8e8e9e', faint: '#6e6e7e' },
    tone: {
      good: ['#73bf69', '#73bf69'],
      warn: ['#ff9830', '#ff9830'],
      bad: ['#f2495c', '#f2495c'],
      info: ['#5794f2', '#5794f2'],
      neutral: ['#8e8e9e', '#8e8e9e'],
    },
    control: {
      radius: 2,
      background: '#22252b',
      border: '#2a2d35',
      hoverBackground: '#2a2d35',
      primary: '#3d71d9',
      primaryText: '#ffffff',
      track: '#22252b',
      trackBorder: '#2a2d35',
      fill: '#5794f2',
    },
    // v0.1's weight panel: daily green, the average yellow, bars blue, then orange.
    chart: {
      grid: '#262a31',
      empty: '#22252b',
      fillAlpha: 0.13,
      series: ['#73bf69', '#fade2a', '#5794f2', '#ff9830'],
    },
  },
}

/** Glass accents v0.1 uses for categories (gratitude, physique), beyond the tones. */
export const ACCENTS = {
  gold: '#ffd27a',
  orange: '#ffb86b',
  blue: '#8fb8ff',
  green: '#7be08a',
  red: '#ff7a7a',
} as const

export type Accent = keyof typeof ACCENTS

/** v0.1's usage colours: good from 50% left, a warning from 20%, bad below. */
export function levelTone(percentLeft: number, at = { good: 50, warn: 20 }): Tone {
  if (percentLeft >= at.good) return 'good'
  if (percentLeft >= at.warn) return 'warn'
  return 'bad'
}

/** Every family token as the CSS custom property tokens.css must define. */
export function cssVariables(family: Family): Record<string, string> {
  const t = tokens[family]
  const vars: Record<string, string> = {
    '--wb-font-ui': t.font.ui,
    '--wb-font-number': t.font.number,
    '--wb-window-bg': t.window.background,
    '--wb-window-border': t.window.border,
    '--wb-window-radius': `${String(t.window.radius)}px`,
    '--wb-window-padding': t.window.padding,
    '--wb-window-shadow': t.window.shadow,
    '--wb-card-bg': t.card.background,
    '--wb-card-border': t.card.border,
    '--wb-card-radius': `${String(t.card.radius)}px`,
    '--wb-card-padding': t.card.padding,
    '--wb-text': t.text.primary,
    '--wb-text-secondary': t.text.secondary,
    '--wb-text-muted': t.text.muted,
    '--wb-text-faint': t.text.faint,
    '--wb-control-radius': `${String(t.control.radius)}px`,
    '--wb-control-bg': t.control.background,
    '--wb-control-border': t.control.border,
    '--wb-control-hover-bg': t.control.hoverBackground,
    '--wb-control-primary': t.control.primary,
    '--wb-control-primary-text': t.control.primaryText,
    '--wb-track': t.control.track,
    '--wb-track-border': t.control.trackBorder,
    '--wb-fill': t.control.fill,
    '--wb-chart-grid': t.chart.grid,
    '--wb-chart-empty': t.chart.empty,
    '--wb-chart-fill-alpha': String(t.chart.fillAlpha),
  }
  t.chart.series.forEach((color, i) => {
    vars[`--wb-chart-series-${String(i + 1)}`] = color
  })
  for (const tone of TONES) {
    const [from, to] = t.tone[tone]
    vars[`--wb-tone-${tone}`] = from
    vars[`--wb-tone-${tone}-to`] = to
  }
  return vars
}
