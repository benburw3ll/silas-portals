// A portal's face in the desktop scene (#388, ADR-0030): the glyph its orb wears and its glance
// views, each a typed, bounded projection core serves under the portal's own scope or the scene's.
// A view carries no action and no button, a still is an image blob (never video), and a view reads
// only its own portal. The words for the four states live here too, so core's free `line` view and
// every widget's compact line say them the same way (packages/ui re-exports them).
import { z } from 'zod'
import { BLOB_ID } from './blobs.ts'
import type { PluginContext } from './context.ts'
import { MASTER_HOOK_TIMEOUT_MS } from './master.ts'
import type { PortalStatus } from './status.ts'
import { oneLine } from './text.ts'

/**
 * The orbs' silhouettes (the designer's of 2026-11-08, `bulb` for Red Light, #491, those of
 * 2026-11-26 so no two portals share one, and `banknote` for Money); `generic` for a portal with
 * none. The four no portal wore (`jar`, `monitor`, `parcel`, `house`) are gone (#1493).
 */
export const GLYPHS = [
  'lamp',
  'bulb',
  'door',
  'dish',
  'scale',
  'band',
  'frame',
  'chain',
  'hourglass',
  'speaker',
  'branch',
  'people',
  'tag',
  'figure',
  'banknote',
  'generic',
] as const
export type Glyph = (typeof GLYPHS)[number]

/**
 * The shapes a view may take; nothing else, so no projection can be a video or a control. The
 * fifth, `card` (ADR-0032), carries no payload: the portal's own page draws it in a slot window of
 * its own, under the portal's own token, so the scene page still calls nothing. The sixth,
 * `rings` (ADR-0048), is up to three ring gauges, each a label, a value and how full it is.
 */
export const GLANCE_SHAPES = ['line', 'still', 'graph', 'due', 'card', 'rings'] as const
export type GlanceShape = (typeof GLANCE_SHAPES)[number]

/** A view's tone, as packages/ui's tokens name them. */
export const GLANCE_TONES = ['good', 'warn', 'bad', 'info', 'neutral'] as const
export type GlanceTone = (typeof GLANCE_TONES)[number]

/** A view id: like the name part of an action's name ("today", "latestStill"), up to 32 long. */
export const GLANCE_VIEW_ID = /^[a-z][a-zA-Z0-9_]{0,31}$/
/** The free view's id, which every portal with a widget has (core builds it). */
export const FREE_LINE_VIEW = 'line'
export const MAX_GLANCE_VIEWS = 8
export const MAX_GLANCE_LABEL_CHARS = 40
/** The longest text a payload field carries (a caption, a title, a value); longer is cut. */
export const MAX_GLANCE_TEXT_CHARS = 80
export const MAX_GRAPH_POINTS = 60
/** The most rings a `rings` view carries (the first kept): three fill a console tile. */
export const MAX_GLANCE_RINGS = 3
/** How long a `glance` hook may take: the master's hooks' limit, as `dailyLine` has. */
export const GLANCE_TIMEOUT_MS = MASTER_HOOK_TIMEOUT_MS

export interface GlanceView {
  id: string
  /** What the slot's picker calls it, such as "Latest still". */
  label: string
  shape: GlanceShape
  /**
   * The line under the view's headline while it has nothing to show (#838): the owner's next step
   * there, such as "Log a weigh-in to start the trend", one line of up to MAX_GLANCE_TEXT_CHARS.
   * Leave it out for a view whose data arrives by itself: the tile then says only its headline.
   */
  empty?: string
}

/** The manifest's `scene` field. */
export interface SceneDeclaration {
  glyph: Glyph
  /** Its views; a portal with a widget also gets the free `line` view unless it declares a line. */
  glance?: readonly GlanceView[]
}

/** The words every portal's compact line and the free `line` view use for these states. */
export const COMPACT_STATE_TEXT = {
  needsSetup: 'Set up in the hub',
  failing: 'Not responding',
  offline: 'Offline',
  empty: 'No data yet',
} as const

/** The dot's tone for each of COMPACT_STATE_TEXT's states. */
export const COMPACT_STATE_TONE: Record<keyof typeof COMPACT_STATE_TEXT, GlanceTone> = {
  needsSetup: 'warn',
  failing: 'bad',
  offline: 'neutral',
  empty: 'neutral',
}

/** One line, cut to MAX_GLANCE_TEXT_CHARS: a hook's text is trimmed, never refused. */
const text = () => z.string().transform((s) => oneLine(s, MAX_GLANCE_TEXT_CHARS))

const Moment = z.union([z.iso.date(), z.iso.datetime({ offset: true })])

/** `line`: one value, a short state text and the dot's tone, as a widget's compact line. */
export const LinePayload = z.object({
  value: text(),
  state: text(),
  tone: z.enum(GLANCE_TONES),
})
/** `still`: an image blob of the portal's own (an id, never bytes), its caption and a state word. */
export const StillPayload = z.object({
  blob: z.string().regex(BLOB_ID).nullable(),
  caption: text(),
  state: text(),
})
/** `graph`: up to MAX_GRAPH_POINTS points (the latest kept), one value and one change, as text. */
export const GraphPayload = z.object({
  points: z
    .array(z.object({ at: Moment, value: z.number() }))
    .transform((p) => p.slice(-MAX_GRAPH_POINTS)),
  value: text(),
  change: text(),
})
/** `due`: what is due next, when (null when it has no clock time) and a state word. */
export const DuePayload = z.object({
  title: text(),
  at: z.iso.datetime({ offset: true }).nullable(),
  state: text(),
})

/** `card`: no payload; core answers the portal's state for it and nothing else (ADR-0032). */
export const CardPayload = z.null()

/**
 * One ring of a `rings` view: its label ("Recovery"), its value as text ("64%"), how full it is
 * (0 to 1, clamped; null draws an empty ring) and its tone.
 */
export const GlanceRing = z.object({
  label: text(),
  value: text(),
  fraction: z
    .number()
    .nullable()
    .transform((f) => (f === null || Number.isNaN(f) ? null : Math.min(1, Math.max(0, f)))),
  tone: z.enum(GLANCE_TONES),
})
/**
 * `rings` (ADR-0048): up to MAX_GLANCE_RINGS rings, the first kept; none reads as empty. `note` is
 * one short fact that isn't a score ("Avg bedtime 11:42 PM"), drawn beside the portal's name.
 */
export const RingsPayload = z.object({
  rings: z.array(GlanceRing).transform((r) => r.slice(0, MAX_GLANCE_RINGS)),
  note: text().optional(),
})

export const GLANCE_PAYLOADS = {
  line: LinePayload,
  still: StillPayload,
  graph: GraphPayload,
  due: DuePayload,
  card: CardPayload,
  rings: RingsPayload,
} as const

export type GlancePayloads = { [S in GlanceShape]: z.input<(typeof GLANCE_PAYLOADS)[S]> }
export type LineGlance = GlancePayloads['line']
export type StillGlance = GlancePayloads['still']
export type GraphGlance = GlancePayloads['graph']
export type DueGlance = GlancePayloads['due']
export type RingsGlance = GlancePayloads['rings']
export type GlancePayload = GlancePayloads[GlanceShape]

/**
 * The hook: the payload of the view `viewId`, in the shape it declares, from the portal's own
 * stored data (no network, no AI, no other portal), within GLANCE_TIMEOUT_MS. Null when the view
 * has nothing to show. One that is late or throws reads as the portal's state ("Not responding").
 * Like the master's hooks it gets the portal's full context and no AI: reading only its own data,
 * and writing nothing of its own accord, is the hook's rule to keep (review), not core's check.
 */
export type GlanceHook = (
  viewId: string,
  ctx: PluginContext,
) => Promise<GlancePayload | null> | GlancePayload | null

/**
 * The free `line` view: the portal's state words when it isn't ready, else its daily line (or
 * "No data yet" without one).
 */
export function freeLine(status: PortalStatus, dailyLine: string | null): LineGlance {
  const as = (key: keyof typeof COMPACT_STATE_TEXT): LineGlance => ({
    value: '--',
    state: COMPACT_STATE_TEXT[key],
    tone: COMPACT_STATE_TONE[key],
  })
  if (status.state === 'needs-setup') return as('needsSetup')
  if (status.state === 'failing') return as('failing')
  const line = dailyLine?.trim() ?? ''
  return line === '' ? as('empty') : { value: line, state: '', tone: 'neutral' }
}

/**
 * The views a portal offers, as core serves them: its declared ones, with the free `line` view
 * first when it has a widget and declares no `line` of its own; `generic` without a glyph.
 */
export function sceneOf(
  scene: SceneDeclaration | undefined,
  hasWidget: boolean,
): { glyph: Glyph; glance: GlanceView[] } {
  const declared = [...(scene?.glance ?? [])]
  const free = hasWidget && !declared.some((v) => v.shape === 'line')
  const line: GlanceView = { id: FREE_LINE_VIEW, label: 'At a glance', shape: 'line' }
  return { glyph: scene?.glyph ?? 'generic', glance: free ? [line, ...declared] : declared }
}

/** Problems with a manifest's `scene` field: a known glyph and up to eight well-formed views. */
export function sceneProblems(scene: unknown): string[] {
  if (scene === undefined) return []
  if (typeof scene !== 'object' || scene === null) return ['"scene" must be { glyph, glance }']
  const s = scene as { glyph?: unknown; glance?: unknown }
  const problems: string[] = []
  if (!(GLYPHS as readonly unknown[]).includes(s.glyph)) {
    problems.push(`"scene.glyph" is "${String(s.glyph)}"; it must be one of ${GLYPHS.join(', ')}`)
  }
  if (s.glance === undefined) return problems
  if (!Array.isArray(s.glance)) return [...problems, '"scene.glance" must be a list of views']
  if (s.glance.length > MAX_GLANCE_VIEWS) {
    problems.push(`"scene.glance" has more than ${String(MAX_GLANCE_VIEWS)} views`)
  }
  const seen = new Set<string>()
  for (const raw of s.glance as unknown[]) {
    const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const id = typeof v.id === 'string' ? v.id : String(v.id)
    if (!GLANCE_VIEW_ID.test(id)) {
      problems.push(`"scene.glance" view "${id}" needs an id like "today" (letters, digits, _)`)
    }
    if (seen.has(id)) problems.push(`"scene.glance" has the view id "${id}" twice`)
    seen.add(id)
    if (!(GLANCE_SHAPES as readonly unknown[]).includes(v.shape)) {
      problems.push(
        `"scene.glance" view "${id}" has the shape "${String(v.shape)}"; it must be one of ${GLANCE_SHAPES.join(', ')}`,
      )
    } else if (id === FREE_LINE_VIEW && v.shape !== 'line') {
      problems.push(`"scene.glance" view "${FREE_LINE_VIEW}" is the free line view's id`)
    }
    const label = typeof v.label === 'string' ? v.label.trim() : ''
    if (label === '' || label.length > MAX_GLANCE_LABEL_CHARS) {
      problems.push(
        `"scene.glance" view "${id}" needs a label of 1 to ${String(MAX_GLANCE_LABEL_CHARS)} characters`,
      )
    }
    if (
      v.empty !== undefined &&
      (typeof v.empty !== 'string' ||
        v.empty.trim() === '' ||
        v.empty.length > MAX_GLANCE_TEXT_CHARS ||
        /[\r\n]/.test(v.empty))
    ) {
      problems.push(
        `"scene.glance" view "${id}" has an empty line that isn't one line of 1 to ${String(MAX_GLANCE_TEXT_CHARS)} characters`,
      )
    }
  }
  return problems
}
