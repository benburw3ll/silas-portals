// The ledger mockup's stand-in data (#582): fourteen synthetic portals in their clusters, one
// portal's page in full, and what the Desktop, Silas and other pages show. Dev only; every name,
// room, time and number here is invented, and nothing is read from core.
export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral'
export type Cluster = 'home' | 'body' | 'mind' | 'none'
export type PortalState = 'ready' | 'needs-setup' | 'no-data' | 'failing'
export type May = 'auto' | 'ask' | 'never'
/** The Show filter; `needs` is the portals that are on and want the owner: setup, or failing. */
export type Show = 'all' | 'on' | 'off' | 'needs'

export interface LedgerPortal {
  id: string
  name: string
  glyph: string
  cluster: Cluster
  on: boolean
  state: PortalState
  /** What it is, in one line. */
  what: string
  /** What it says now, beside its state word on its own page. */
  detail: string
  /** The setup step, when the state is needs-setup. */
  setup?: string
}

const portal = (
  name: string,
  glyph: string,
  cluster: Cluster,
  what: string,
  detail: string,
  rest: Partial<Pick<LedgerPortal, 'on' | 'state' | 'setup'>> = {},
): LedgerPortal => ({
  id: `example-portal-${name.toLowerCase().replaceAll(' ', '-')}`,
  name,
  glyph,
  cluster,
  on: true,
  state: 'ready',
  what,
  detail,
  ...rest,
})

/** Fourteen portals: three off, one needing setup, one failing, one without data yet. */
export const PORTALS: LedgerPortal[] = [
  portal('Lamps', 'lamp', 'home', 'Switches the lamps and scenes, room by room.', '3 lamps on'),
  portal('Front door', 'door', 'home', 'Shows who is at the door.', 'Idle since 14:05'),
  portal('Reading light', 'bulb', 'home', 'One light that follows a timer.', 'Switched off', {
    on: false,
  }),
  portal(
    'Plants',
    'generic',
    'home',
    'Says when the plants want water.',
    'No answer for 5 minutes',
    {
      state: 'failing',
    },
  ),
  portal('Timer', 'hourglass', 'home', 'Kitchen timers, by name.', 'Rings in 12 minutes'),
  portal('Scale', 'scale', 'body', 'Keeps the weigh-ins and their trend.', '42.0, level this week'),
  portal('Meals', 'dish', 'body', 'The meal plan and what is due next.', 'Example dish at 18:30'),
  portal('Sleep band', 'band', 'body', 'Reads sleep and recovery from a band.', 'Not connected', {
    state: 'needs-setup',
    setup: 'Connect the band’s account, then it starts reading.',
  }),
  portal('Check-in', 'frame', 'body', 'A photo check-in every few weeks.', 'Nothing logged yet', {
    state: 'no-data',
  }),
  portal('Steps', 'generic', 'body', 'Counts the steps of the day.', 'Switched off', { on: false }),
  portal('Journal', 'jar', 'mind', 'Three lines at the end of the day.', '1 entry today'),
  portal('Habits', 'chain', 'mind', 'Check-ins for the habits being built.', '2 of 3 done today'),
  portal('Budget', 'hourglass', 'mind', 'What the month has used so far.', 'Switched off', {
    on: false,
  }),
  portal(
    'Example Portal',
    'generic',
    'none',
    'A portal with no widget: it only answers.',
    'All quiet',
  ),
]

/** A portal by its name; the data is fixed, so a miss is a mistake in this file. */
export function named(name: string): LedgerPortal {
  const p = PORTALS.find((x) => x.name === name)
  if (p === undefined) throw new Error(`no portal named ${name}`)
  return p
}

export const CLUSTERS: readonly { id: Cluster; title: string }[] = [
  { id: 'home', title: 'Home' },
  { id: 'body', title: 'Body' },
  { id: 'mind', title: 'Mind' },
  { id: 'none', title: 'Not on the desktop' },
]

/** The search field shows from this many tiles up. */
export const SEARCH_FROM = 12

const WORDS: Record<PortalState, { word: string; tone: Tone }> = {
  ready: { word: 'Ready', tone: 'good' },
  'needs-setup': { word: 'Set up in the hub', tone: 'warn' },
  'no-data': { word: 'No data yet', tone: 'neutral' },
  failing: { word: 'Not responding', tone: 'bad' },
}

/** The state word and its tone; a portal that is off says Off, whatever it said before. */
export const stateWord = (p: LedgerPortal, on: boolean): { word: string; tone: Tone } =>
  on ? WORDS[p.state] : { word: 'Off', tone: 'neutral' }

const shown = (p: LedgerPortal, on: boolean, show: Show): boolean =>
  show === 'all' ||
  (show === 'needs'
    ? on && (p.state === 'needs-setup' || p.state === 'failing')
    : on === (show === 'on'))

/** How many tiles each Show choice would leave, for the counts on the filter. */
export const counts = (
  portals: readonly LedgerPortal[],
  isOn: (id: string) => boolean,
): Record<Show, number> => {
  const n = (show: Show) => portals.filter((p) => shown(p, isOn(p.id), show)).length
  return { all: n('all'), on: n('on'), off: n('off'), needs: n('needs') }
}

/** The tiles a search and the Show filter leave, cluster by cluster; empty clusters drop out. */
export function grouped(
  portals: readonly LedgerPortal[],
  isOn: (id: string) => boolean,
  query: string,
  show: Show,
): { id: Cluster; title: string; portals: LedgerPortal[] }[] {
  const q = query.trim().toLowerCase()
  const keep = (p: LedgerPortal) =>
    (q === '' || p.name.toLowerCase().includes(q)) && shown(p, isOn(p.id), show)
  return CLUSTERS.map((c) => ({
    ...c,
    portals: portals.filter((p) => p.cluster === c.id && keep(p)),
  })).filter((c) => c.portals.length > 0)
}

// One portal's page.
export interface Want {
  label: string
  kind: 'time' | 'number' | 'switch' | 'text'
  value: string | boolean
  unit?: string
}
export interface Nudge {
  id: string
  title: string
  on: boolean
  /** When it starts, and how it has gone. */
  line: string
  lock?: { on: boolean; room: string }
}
export interface Automation {
  id: string
  name: string
  when: string
  state: 'Live' | 'Draft'
  on: boolean
}
export interface View {
  id: string
  name: string
  shape: 'Line' | 'Still' | 'Graph' | 'Due item'
  /** The slot that shows it, counted from 1; null while none does. */
  slot: number | null
}
export interface Detail {
  wants: Want[]
  memory: boolean
  may: { action: string; label: string; may: May }[]
  nudges: Nudge[]
  automations: Automation[]
  waiting: number
  views: View[]
  compact: 'default' | 'on' | 'off'
}

export const ROOMS = ['Study', 'Hall', 'Workshop', 'Attic'] as const

const LAMPS: Detail = {
  wants: [
    { label: 'Evening scene starts at', kind: 'time', value: '20:30' },
    { label: 'Lamps out by', kind: 'time', value: '23:00' },
    { label: 'Brightest in the evening', kind: 'number', value: '60', unit: '%' },
    { label: 'Wake the lamps on work days', kind: 'switch', value: true },
  ],
  memory: true,
  may: [
    { action: 'lamps.switch', label: 'Switch a lamp on or off', may: 'auto' },
    { action: 'lamps.scene', label: 'Set a scene', may: 'auto' },
    { action: 'lamps.lock', label: 'Lock a room’s lamps', may: 'ask' },
    { action: 'lamps.rename', label: 'Rename a room', may: 'never' },
  ],
  nudges: [
    {
      id: 'wind-down',
      title: 'Wind down',
      on: true,
      line: 'Starts at 20:30, next on Tuesday. Kept 9 of the last 14.',
      lock: { on: true, room: 'Study' },
    },
    {
      id: 'lamps-out',
      title: 'Lamps out',
      on: true,
      line: 'Starts at 23:00, next on Tuesday. Kept 11 of the last 14.',
      lock: { on: false, room: 'Hall' },
    },
    { id: 'morning', title: 'Morning light', on: false, line: 'Starts at 07:00 on work days.' },
  ],
  automations: [
    {
      id: 'a1',
      name: 'Evening scene at dusk',
      when: 'Every day at dusk',
      state: 'Live',
      on: true,
    },
    {
      id: 'a2',
      name: 'Hall lamp when the door opens',
      when: 'When Front door sees someone',
      state: 'Live',
      on: true,
    },
    {
      id: 'a3',
      name: 'All out when away',
      when: 'After 30 minutes of no one',
      state: 'Draft',
      on: false,
    },
  ],
  waiting: 1,
  views: [
    { id: 'on-now', name: 'Lamps on now', shape: 'Line', slot: 1 },
    { id: 'next-scene', name: 'Next scene', shape: 'Due item', slot: null },
    { id: 'evening', name: 'Evening brightness', shape: 'Graph', slot: null },
  ],
  compact: 'default',
}

/** A portal's page: Lamps in full, the others with the least a portal has. */
export function detailOf(p: LedgerPortal): Detail {
  if (p.name === 'Lamps') return LAMPS
  return {
    wants: [{ label: `What ${p.name} is for, in your words`, kind: 'text', value: '' }],
    memory: false,
    may: [
      { action: 'read', label: `Read what ${p.name} knows`, may: 'auto' },
      { action: 'write', label: `Change something in ${p.name}`, may: 'ask' },
    ],
    nudges: [],
    automations: [],
    waiting: 0,
    views:
      p.cluster === 'none' ? [] : [{ id: 'now', name: `${p.name} now`, shape: 'Line', slot: null }],
    compact: 'default',
  }
}

// The Desktop page.
/** The belt: nine portals in ten sockets, in the scene's order. */
export const BELT_LIMIT = 10
export const BELT: string[] = [
  'Lamps',
  'Front door',
  'Timer',
  'Scale',
  'Meals',
  'Sleep band',
  'Check-in',
  'Journal',
  'Habits',
]
export const MONITORS = ['Primary', 'Monitor 1 · 2560×1392 (primary)', 'Monitor 2 · 1440×2512']
export const SLOTS: { portal: string; view: string; shape: View['shape'] }[] = [
  { portal: 'Lamps', view: 'Lamps on now', shape: 'Line' },
  { portal: 'Meals', view: 'Next meal', shape: 'Due item' },
  { portal: 'Scale', view: 'Last 14 days', shape: 'Graph' },
]

// The Silas page.
export const SILAS = {
  name: 'Silas',
  tone: 'Dry and brief',
  voice: 'Short sentences. One joke at most.',
  rules: [
    'Answer in three lines or fewer.',
    'Never message during a meeting.',
    'Ask before buying anything.',
  ],
  always: [
    'Asks before anything that costs money.',
    'Never shares what a portal knows outside the home.',
    'Stops when a cap is reached.',
  ],
  alerts: [
    { title: 'A portal stops responding', on: true },
    { title: 'A cap passes 80%', on: true },
    { title: 'A proposal waits a day', on: false },
  ],
  days: [
    { day: 'Yesterday', line: '14 turns · 3 nudges · $0.21' },
    { day: 'Today', line: '6 turns · 1 nudge · $0.08' },
  ],
  prompt:
    'You are the assistant of one home. You speak for its portals.\nRules: answer in three lines or fewer; never message during a meeting; ask before buying anything.\nPortals on: 11. Waiting for a yes: 2.',
  answer: 'Three lamps are on. The evening scene starts at 20:30.',
}

// The other pages.
/** One of the Lamps page's automations, for the Automations page's list. */
function auto(i: number): Automation {
  const a = LAMPS.automations[i]
  if (a === undefined) throw new Error(`no automation ${String(i)}`)
  return a
}
export const WAITING = 2
export const AUTOMATIONS: (Automation & { owner: string; last: string })[] = [
  { ...auto(0), owner: 'Lamps', last: 'Ran yesterday at dusk' },
  { ...auto(1), owner: 'Lamps', last: 'Ran 2 hours ago' },
  {
    id: 'b1',
    name: 'Weigh-in reminder',
    when: 'Work days at 07:15',
    state: 'Live',
    on: true,
    owner: 'Scale',
    last: 'Ran today',
  },
  {
    id: 'b2',
    name: 'Evening three lines',
    when: 'Every day at 21:00',
    state: 'Live',
    on: true,
    owner: 'Journal',
    last: 'Ran yesterday',
  },
  { ...auto(2), owner: 'Lamps', last: 'Never ran' },
]
export const CAPS = [
  { label: 'Today', spent: 0.29, cap: 1 },
  { label: 'This month', spent: 6.4, cap: 15 },
]
export const CALLERS = [
  { name: 'Silas', spent: 0.19 },
  { name: 'Lamps', spent: 0.06 },
  { name: 'Journal', spent: 0.04 },
]
export const HOTKEYS = [
  { label: 'Open the hub', keys: 'Ctrl+Alt+H' },
  { label: 'Command bar', keys: 'Ctrl+Alt+Space' },
  { label: 'Save a finding', keys: 'Ctrl+Alt+F' },
]
export const JOBS = [
  { name: 'lamps.sync', every: 'Every minute', last: 'A moment ago', ok: true },
  { name: 'scale.trend', every: 'Every day at 03:00', last: 'Today at 03:00', ok: true },
  { name: 'plants.poll', every: 'Every 5 minutes', last: 'Failed 5 minutes ago', ok: false },
]
export const FINDINGS = [
  { name: 'Finding 1', when: 'Today at 09:12', note: 'The tile’s name is cut on a narrow window.' },
  { name: 'Finding 2', when: 'Yesterday at 18:40', note: 'The gate covers the first slot.' },
]
