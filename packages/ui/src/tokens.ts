// The design tokens: v0.1's look, measured from its WPF widgets and turned into a system.
// Three families: "glass" (translucent dark cards with iOS-style accents: echo, hue, meal,
// photos, physique, quit-that, red-light, ring, todo, weight, whoop), "panel" (opaque dashboard
// tiles with mono numbers: deals, github, money, people) and "console" (the desktop console's near-black instrument: hairlines, small radii,
// mono numbers, flat tones; docs/design/desktop-console.md section 4). A plugin picks glass or
// panel; console is set by the page that shows a body, through WidgetFamilyOverride. Dark only
// for now. styles/tokens.css holds the same values as CSS variables; a test keeps the two in
// step, so change both together.

export type Family = 'glass' | 'panel' | 'console'

/** Every family, in the gallery's order. */
export const FAMILIES: readonly Family[] = ['glass', 'panel', 'console']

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
    /** The primary colour, solid: an on-state, today's mark, a focus outline, text in that colour. */
    primary: string
    /** Dark ink for a light fill (the console switch's knob, a QR code, a tick on green). */
    primaryText: string
    /** The primary button's frosted glass: a see-through blue fill, its hover, its edge, its text. */
    primaryGlass: string
    primaryGlassHover: string
    primaryEdge: string
    primaryInk: string
    track: string
    trackBorder: string
    fill: string
  }
  /**
   * An open dropdown's list (#981), and every select's box: opaque and darker than the card, the
   * text bright (7:1 or more on the background), a placeholder row muted (4.5:1 or more), the
   * hovered row lighter and the chosen row marked. index.css's one select rule reads these.
   */
  menu: {
    background: string
    border: string
    text: string
    muted: string
    hover: string
    chosen: string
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
      primary: '#5b8cff',
      primaryText: '#1a1a1e',
      primaryGlass: 'rgb(59 130 246 / 0.26)',
      primaryGlassHover: 'rgb(59 130 246 / 0.38)',
      primaryEdge: 'rgb(147 197 253 / 0.5)',
      primaryInk: '#e0edff',
      track: 'rgb(0 0 0 / 0.22)',
      trackBorder: 'rgb(255 255 255 / 0.15)',
      fill: 'rgb(255 255 255 / 0.85)',
    },
    menu: {
      background: '#1a1a1f',
      border: '#3a3a43',
      text: '#ffffff',
      muted: '#a7a7b1',
      hover: '#2b2b32',
      chosen: '#35353d',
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
      primaryGlass: 'rgb(61 113 217 / 0.22)',
      primaryGlassHover: 'rgb(61 113 217 / 0.34)',
      primaryEdge: 'rgb(87 148 242 / 0.55)',
      primaryInk: '#dbe7ff',
      track: '#22252b',
      trackBorder: '#2a2d35',
      fill: '#5794f2',
    },
    menu: {
      background: '#0d0e12',
      border: '#2a2d35',
      text: '#ffffff',
      muted: '#9a9aab',
      hover: '#1f2228',
      chosen: '#2a2e36',
    },
    // v0.1's weight panel: daily green, the average yellow, bars blue, then orange.
    chart: {
      grid: '#262a31',
      empty: '#22252b',
      fillAlpha: 0.13,
      series: ['#73bf69', '#fade2a', '#5794f2', '#ff9830'],
    },
  },
  // The desktop console (O22): one instrument; every tone is flat (both ends the same colour).
  console: {
    font: {
      ui: "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
      number: "'Cascadia Mono', 'Cascadia Code', Consolas, ui-monospace, monospace",
    },
    window: {
      background: 'rgb(13 13 17 / 0.94)',
      border: 'rgb(255 255 255 / 0.09)',
      radius: 10,
      padding: '14px 18px 18px',
      shadow: '0 8px 32px rgb(0 0 0 / 0.5)',
    },
    card: {
      background: 'rgb(255 255 255 / 0.03)',
      border: 'rgb(255 255 255 / 0.09)',
      radius: 8,
      padding: '10px 12px 12px',
    },
    text: {
      primary: '#ececf1',
      secondary: 'rgb(236 236 241 / 0.78)',
      muted: 'rgb(236 236 241 / 0.62)',
      faint: 'rgb(236 236 241 / 0.5)',
    },
    tone: {
      good: ['#3ddc84', '#3ddc84'],
      warn: ['#ffb020', '#ffb020'],
      bad: ['#ff453a', '#ff453a'],
      info: ['#9d7bff', '#9d7bff'],
      neutral: ['rgb(236 236 241 / 0.62)', 'rgb(236 236 241 / 0.62)'],
    },
    control: {
      radius: 6,
      background: 'rgb(255 255 255 / 0.06)',
      border: 'rgb(255 255 255 / 0.1)',
      hoverBackground: 'rgb(255 255 255 / 0.11)',
      primary: '#5b8cff',
      primaryText: '#17130a',
      primaryGlass: 'rgb(59 130 246 / 0.18)',
      primaryGlassHover: 'rgb(59 130 246 / 0.28)',
      primaryEdge: 'rgb(96 165 250 / 0.45)',
      primaryInk: '#dbeafe',
      track: 'rgb(255 255 255 / 0.1)',
      trackBorder: 'rgb(255 255 255 / 0.06)',
      fill: '#ececf1',
    },
    menu: {
      background: '#111115',
      border: '#2e2e36',
      text: '#f4f4f7',
      muted: '#a5a5b0',
      hover: '#222228',
      chosen: '#2c2c34',
    },
    chart: {
      grid: 'rgb(255 255 255 / 0.06)',
      empty: 'rgb(255 255 255 / 0.12)',
      fillAlpha: 0.1,
      series: ['#9d7bff', '#ffd27a', '#5b8cff', '#ffb020'],
    },
  },
}

/** Glass accents for categories (v0.1's physique), beyond the tones. */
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
    '--wb-control-primary-glass': t.control.primaryGlass,
    '--wb-control-primary-glass-hover': t.control.primaryGlassHover,
    '--wb-control-primary-edge': t.control.primaryEdge,
    '--wb-control-primary-ink': t.control.primaryInk,
    '--wb-track': t.control.track,
    '--wb-track-border': t.control.trackBorder,
    '--wb-fill': t.control.fill,
    '--wb-menu-bg': t.menu.background,
    '--wb-menu-border': t.menu.border,
    '--wb-menu-text': t.menu.text,
    '--wb-menu-muted': t.menu.muted,
    '--wb-menu-hover': t.menu.hover,
    '--wb-menu-chosen': t.menu.chosen,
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
