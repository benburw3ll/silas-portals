// The workshop wall's stand-in data (#582, direction B): invented portals, rooms, times and
// rules. Dev only; nothing here is anyone's data, and nothing is read from core.
// The packing and density rules were the hub's own (hub/wall.ts, #614); the hub's Portals page is a
// table now (ADR-0039), so they live here with the only page that still draws tiles.

/** The gap between two tiles, and between two shelves side by side. */
export const TILE_GAP = 12

/** How many tiles fit across a wall this wide: 150 px tiles or wider, 132 px on a narrow wall. */
export function columnsFor(width: number): number {
  const min = width < 800 ? 132 : 150
  return Math.max(1, Math.floor((width + TILE_GAP) / (min + TILE_GAP)))
}

/** A shelf is as long as its portals, at least two tiles (its name must fit), at most the wall. */
export const shelfSpan = (count: number, columns: number): number =>
  Math.max(1, Math.min(Math.max(count, 2), columns))

/** Under this window height the page shows compact rows instead of shelves of tiles. */
export const ROWS_UNDER_HEIGHT = 700
/** Past this many portals the page shows compact rows instead of shelves of tiles. */
export const ROWS_PAST_COUNT = 21

/** Compact rows when the window is too short for a shelf of tall tiles, or too many portals. */
export const compactRows = (height: number, count: number): boolean =>
  height < ROWS_UNDER_HEIGHT || count > ROWS_PAST_COUNT

export type Tone = 'good' | 'warn' | 'bad' | 'neutral'
export type Cluster = 'home' | 'body' | 'mind' | 'none'
export type Health = 'ready' | 'setup' | 'nodata' | 'failing'
export type May = 'auto' | 'ask' | 'never'

export const PAGES = [
  { id: 'portals', label: 'Portals' },
  { id: 'desktop', label: 'Desktop' },
  { id: 'automations', label: 'Automations' },
  { id: 'silas', label: 'Silas' },
  { id: 'usage', label: 'Usage' },
  { id: 'settings', label: 'Settings' },
  { id: 'system', label: 'System' },
] as const
export type PageId = (typeof PAGES)[number]['id']

export const CLUSTERS: readonly { id: Cluster; title: string }[] = [
  { id: 'home', title: 'Home' },
  { id: 'body', title: 'Body' },
  { id: 'mind', title: 'Mind' },
  { id: 'none', title: 'Not on the desktop' },
]

export interface WallPortal {
  id: string
  name: string
  glyph: string
  cluster: Cluster
  /** What it is, in one line. */
  about: string
  health: Health
  /** Switched on when the page opens. */
  on: boolean
}

const portal = (
  name: string,
  glyph: string,
  cluster: Cluster,
  about: string,
  health: Health = 'ready',
  on = true,
): WallPortal => ({
  id: `example-portal-${name.toLowerCase().replaceAll(' ', '-')}`,
  name,
  glyph,
  cluster,
  about,
  health,
  on,
})

/** Fourteen portals: three off, one to set up, one failing, one with no data yet. */
export const PORTALS: readonly WallPortal[] = [
  portal('Lamps', 'lamp', 'home', 'The lamps and their scenes, room by room.'),
  portal('Door camera', 'door', 'home', 'The latest still from the door, and who rang.'),
  portal('Thermostat', 'generic', 'home', 'The heating, and its plan for the day.', 'failing'),
  portal('Plants', 'bulb', 'home', 'Which pots want water today.'),
  portal('Laundry', 'generic', 'home', 'A timer for the wash and a reminder.', 'ready', false),
  portal('Scale', 'scale', 'body', 'A weigh-in a day and its fourteen-day line.'),
  portal('Meals', 'dish', 'body', 'The week of meals and what is due next.'),
  portal('Recovery', 'band', 'body', 'Sleep and strain from a wrist band.', 'setup'),
  portal('Steps', 'chain', 'body', 'Steps a day against a goal.'),
  portal('Journal', 'jar', 'mind', 'A few lines a day, and the streak they make.'),
  portal('Habits', 'chain', 'mind', 'Check-ins for the habits being built.', 'nodata'),
  portal('Timer', 'hourglass', 'mind', 'Focus blocks with a bell at the end.', 'ready', false),
  portal('Backup', 'generic', 'none', 'A nightly copy of the database.'),
  portal('Calendar feed', 'frame', 'none', 'Reads a calendar for the day view.', 'ready', false),
]

const SPARE_CLUSTERS: readonly Cluster[] = ['home', 'body', 'mind', 'none']
const SPARE_GLYPHS = ['generic', 'bulb', 'jar', 'frame'] as const

/**
 * The wall with 30 portals (`#page=portals&many`): the fourteen and sixteen invented spares, every
 * fifth one off, to show the compact rows a crowded wall turns into.
 */
export const MANY_PORTALS: readonly WallPortal[] = [
  ...PORTALS,
  ...Array.from({ length: 16 }, (_, i) =>
    portal(
      `Spare ${String(i + 1)}`,
      SPARE_GLYPHS[i % SPARE_GLYPHS.length] ?? 'generic',
      SPARE_CLUSTERS[i % SPARE_CLUSTERS.length] ?? 'none',
      'An invented portal that fills the wall.',
      'ready',
      i % 5 !== 4,
    ),
  ),
]

/** The portals the page shows: the fourteen, or thirty with `many` in the hash. */
export const portalsFor = (many: boolean): readonly WallPortal[] => (many ? MANY_PORTALS : PORTALS)

/** The portal the mockup opens by default: it has nudges and automations. */
export const FOCUS = 'example-portal-journal'
/** The portal that shows the setup step. */
export const NEEDS_SETUP = 'example-portal-recovery'

/** The state word and its tone, as the tiles and the list show them. */
export function stateOf(p: WallPortal, on: boolean): { word: string; tone: Tone } {
  if (!on) return { word: 'Off', tone: 'neutral' }
  if (p.health === 'setup') return { word: 'Set up in the hub', tone: 'warn' }
  if (p.health === 'nodata') return { word: 'No data yet', tone: 'neutral' }
  if (p.health === 'failing') return { word: 'Not responding', tone: 'bad' }
  return { word: 'Ready', tone: 'good' }
}

export interface Detail {
  goals: { label: string; value: string; kind: 'text' | 'time' }[]
  may: { action: string; level: May }[]
  nudges: { title: string; when: string; on: boolean; lock: boolean | null; room: string }[]
  automations: { title: string; summary: string; on: boolean; last: string; tone: Tone }[]
  views: { shape: string; name: string; slot: string }[]
  compact: 'Default' | 'On' | 'Off'
  belt: number | null
}

export const ROOMS = ['No room', 'Study', 'Workshop', 'Hall'] as const
export const SLOT_CHOICES = ['Not shown', 'Slot 1', 'Slot 2', 'Slot 3'] as const

const JOURNAL: Detail = {
  goals: [
    { label: 'Goal', value: 'Three lines every evening', kind: 'text' },
    { label: 'Evening pages by', value: '21:00', kind: 'time' },
    { label: 'Morning line by', value: '08:30', kind: 'time' },
  ],
  may: [
    { action: 'Read today’s entry', level: 'auto' },
    { action: 'Add a line to today', level: 'ask' },
    { action: 'Delete an entry', level: 'never' },
  ],
  nudges: [
    {
      title: 'Evening pages',
      when: 'At 21:00, the goal time',
      on: true,
      lock: true,
      room: 'Study',
    },
    {
      title: 'Morning line',
      when: 'At 08:30, the goal time',
      on: true,
      lock: false,
      room: 'No room',
    },
    { title: 'Week in review', when: 'Sundays at 18:00', on: false, lock: null, room: 'No room' },
  ],
  automations: [
    {
      title: 'Nothing written yet',
      summary: 'Every day at 21:30, if today has no entry: send a message.',
      on: true,
      last: 'Yesterday 21:30 · Skipped, an entry existed',
      tone: 'neutral',
    },
    {
      title: 'Streak lamp',
      summary: 'When an entry is saved, if the streak is 7 or more: light the Study for 1 minute.',
      on: false,
      last: 'Never run',
      tone: 'neutral',
    },
  ],
  views: [
    { shape: 'Line', name: 'Today’s entry', slot: 'Slot 2' },
    { shape: 'Graph', name: 'Streak, 14 days', slot: 'Not shown' },
  ],
  compact: 'Default',
  belt: 8,
}

/** Every other portal gets a small generic page, so stepping through the list always lands. */
export function detailOf(p: WallPortal): Detail {
  if (p.id === FOCUS) return JOURNAL
  return {
    goals: [{ label: 'Goal', value: `Look at ${p.name} once a day`, kind: 'text' }],
    may: [
      { action: `Read ${p.name}`, level: 'auto' },
      { action: `Change ${p.name}`, level: 'ask' },
    ],
    nudges: [],
    automations: [],
    views: p.cluster === 'none' ? [] : [{ shape: 'Line', name: 'Now', slot: 'Not shown' }],
    compact: 'Default',
    belt: p.cluster === 'none' ? null : 1,
  }
}

/** The belt: nine of twelve sockets filled, in order. */
export const BELT = PORTALS.filter((p) => p.cluster !== 'none' && p.on).slice(0, 9)
export const BELT_LIMIT = 12

export const SLOTS = [
  { portal: 'Door camera', view: 'Still' },
  { portal: 'Journal', view: 'Today’s entry' },
  { portal: 'Scale', view: 'Graph, 14 days' },
] as const

export const MONITORS = ['Primary', 'Example monitor 2'] as const

export const PROPOSALS = [
  {
    from: 'Silas',
    title: 'Water the plants on dry days',
    summary: 'Every day at 09:00, if Plants says dry: send a message.',
  },
  {
    from: 'Silas',
    title: 'Dim the lamps at bedtime',
    summary: 'Every day at 22:30: set the Hall to its night scene.',
  },
] as const

export const AUTOMATIONS = [
  {
    cluster: 'Home',
    owner: 'Lamps',
    title: 'Evening scene',
    summary: 'At sunset: set the Hall to its evening scene.',
    on: true,
    last: 'Today 17:12 · Success',
    tone: 'good',
  },
  {
    cluster: 'Home',
    owner: 'Door camera',
    title: 'Ring light',
    summary: 'When the bell rings, if the sun is down: light the Hall for 5 minutes.',
    on: true,
    last: 'Yesterday 19:40 · Success',
    tone: 'good',
  },
  {
    cluster: 'Home',
    owner: 'Thermostat',
    title: 'Night setback',
    summary: 'Every day at 22:00: lower the heating by 2 degrees.',
    on: false,
    last: 'Unavailable · Thermostat is not responding',
    tone: 'warn',
  },
  {
    cluster: 'Body',
    owner: 'Meals',
    title: 'Dinner reminder',
    summary: 'Every day at 17:30, if dinner is not logged: send a message.',
    on: true,
    last: 'Today 17:30 · Skipped, already logged',
    tone: 'neutral',
  },
  {
    cluster: 'Mind',
    owner: 'Journal',
    title: 'Nothing written yet',
    summary: 'Every day at 21:30, if today has no entry: send a message.',
    on: true,
    last: 'Yesterday 21:30 · Skipped, an entry existed',
    tone: 'neutral',
  },
  {
    cluster: 'Mind',
    owner: 'Journal',
    title: 'Streak lamp',
    summary: 'When an entry is saved, if the streak is 7 or more: light the Study for 1 minute.',
    on: false,
    last: 'Never run',
    tone: 'neutral',
  },
] as const satisfies readonly {
  cluster: string
  owner: string
  title: string
  summary: string
  on: boolean
  last: string
  tone: Tone
}[]
