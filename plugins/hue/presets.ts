// The built-in light themes and the animations' names (#938): plain data shared by the server,
// which paints and animates with them, and the widget, which draws their swatches and cards. No
// server code here. Colours are lowercase "#rrggbb" picked inside what Hue's colour lights show
// well (deep, dark colours come out dim or muddy, so none is darker than it must be).
import type { EffectId, Theme } from './contract.ts'

/** The themes every home has; the owner's own come after them, as `own-<n>`. */
export const BUILT_IN_THEMES: readonly Theme[] = Object.freeze([
  {
    id: 'neon-night',
    name: 'Neon night',
    builtIn: true,
    colors: ['#ff2bd6', '#7b2cff', '#00e5ff'],
    kelvin: 4000,
    brightness: 70,
  },
  {
    id: 'synthwave',
    name: 'Synthwave',
    builtIn: true,
    colors: ['#ff3e9a', '#9b30ff', '#ff8c1a'],
    kelvin: 3000,
    brightness: 65,
  },
  {
    id: 'aurora',
    name: 'Aurora',
    builtIn: true,
    colors: ['#19ffa3', '#00b8ff', '#7f5bff'],
    kelvin: 5000,
    brightness: 60,
  },
  {
    id: 'deep-sea',
    name: 'Deep sea',
    builtIn: true,
    colors: ['#0047ff', '#00a3ff', '#00ffd0'],
    kelvin: 6500,
    brightness: 55,
  },
  {
    id: 'sunset',
    name: 'Sunset',
    builtIn: true,
    colors: ['#ff4e00', '#ff9500', '#ff2d6f', '#b14cff'],
    kelvin: 2500,
    brightness: 70,
  },
  {
    id: 'ember',
    name: 'Ember',
    builtIn: true,
    colors: ['#ff3300', '#ff6a00', '#ffa31a'],
    kelvin: 2200,
    brightness: 45,
  },
  {
    id: 'forest',
    name: 'Forest',
    builtIn: true,
    colors: ['#2bff5a', '#a8ff3e', '#00c46a'],
    kelvin: 4000,
    brightness: 60,
  },
  {
    id: 'sakura',
    name: 'Sakura',
    builtIn: true,
    colors: ['#ff8fc8', '#ffb3d9', '#e0a3ff'],
    kelvin: 3500,
    brightness: 65,
  },
  {
    id: 'focus',
    name: 'Focus',
    builtIn: true,
    colors: [],
    kelvin: 5500,
    brightness: 100,
  },
  {
    id: 'reading',
    name: 'Reading',
    builtIn: true,
    colors: [],
    kelvin: 3800,
    brightness: 85,
  },
  {
    id: 'relax',
    name: 'Relax',
    builtIn: true,
    colors: [],
    kelvin: 2700,
    brightness: 55,
  },
  {
    id: 'nightlight',
    name: 'Nightlight',
    builtIn: true,
    colors: ['#ff4000'],
    kelvin: 2200,
    brightness: 8,
  },
])

export interface EffectInfo {
  id: EffectId
  name: string
  /** One line for the card. */
  description: string
  /** drift animates a theme the owner picks. */
  needsTheme: boolean
  /** sunrise: it runs once, over `minutes`, and ends on its last look. */
  once: boolean
}

/** The animations, in the order the widget shows them. */
export const EFFECTS: readonly EffectInfo[] = Object.freeze([
  {
    id: 'drift',
    name: 'Theme drift',
    description: "Each light glides through a theme's colours, out of step with the next.",
    needsTheme: true,
    once: false,
  },
  {
    id: 'aurora',
    name: 'Aurora',
    description: 'Greens, teals and violets rolling slowly across the room.',
    needsTheme: false,
    once: false,
  },
  {
    id: 'breathe',
    name: 'Breathe',
    description: 'The lights swell and fade, as they are, like slow breathing.',
    needsTheme: false,
    once: false,
  },
  {
    id: 'candle',
    name: 'Candle',
    description: 'A warm, low flicker, each light on its own.',
    needsTheme: false,
    once: false,
  },
  {
    id: 'party',
    name: 'Party',
    description: 'Bright colours hopping from light to light.',
    needsTheme: false,
    once: false,
  },
  {
    id: 'colorloop',
    name: 'Colour loop',
    description: "The bridge's own loop through every colour, smooth and steady.",
    needsTheme: false,
    once: false,
  },
  {
    id: 'sunrise',
    name: 'Sunrise',
    description: 'From a dim red glow to bright warm white, then it stays.',
    needsTheme: false,
    once: true,
  },
])
