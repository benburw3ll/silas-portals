// The words and tones a glance slot uses for its states (#391, docs/design/desktop-scene.md
// sections 5 and 8, the designer's matrix of 2026-11-08). The chip carries the shared state word;
// the headline and the detail line are the shape's own. One footprint for every state: the words
// change, the slot's size never does.
import { COMPACT_STATE_TEXT, COMPACT_STATE_TONE, type GlanceShape } from '@silas/sdk'
import type { Tone } from '../../tokens.ts'

/** What a slot is showing: the view itself, or why it can't. `urgent` is a "Live event". */
export type GlanceState = 'ready' | 'offline' | 'needsSetup' | 'failing' | 'empty' | 'urgent'

/** The state word a `due` or `still` payload carries for an urgent event (a doorbell's ring). */
export const URGENT_STATE_WORD = 'Live event'

/** The chip's shared word for each state. */
export const GLANCE_STATE_WORD: Record<GlanceState, string> = {
  ready: 'Ready',
  offline: COMPACT_STATE_TEXT.offline,
  needsSetup: 'Needs setup',
  failing: COMPACT_STATE_TEXT.failing,
  empty: COMPACT_STATE_TEXT.empty,
  urgent: URGENT_STATE_WORD,
}

/** The dot's tone for each state; an urgent event is `bad`, so it reads at a glance. */
export const GLANCE_STATE_TONE: Record<GlanceState, Tone> = {
  ready: 'good',
  offline: COMPACT_STATE_TONE.offline,
  needsSetup: COMPACT_STATE_TONE.needsSetup,
  failing: COMPACT_STATE_TONE.failing,
  empty: COMPACT_STATE_TONE.empty,
  urgent: 'bad',
}

/** The urgent event's plain headline and its one link (brand.md: a doorbell event stays plain). */
export const URGENT_HEADLINE = 'Someone at the front door'
export const URGENT_LINK = 'Open live view'

/**
 * The empty headline of each shape, from the designer's matrix. Every portal's `due` view shares
 * one, so it names no portal's thing (a meal, a birthday): the view's own `empty` says that.
 */
const EMPTY_HEADLINE: Record<GlanceShape, string> = {
  line: COMPACT_STATE_TEXT.empty,
  still: 'No recent events',
  due: 'Nothing coming up',
  graph: 'No measurements yet',
  card: 'Nothing to show yet',
  rings: 'No scores yet',
}

/**
 * A state that isn't `ready` or `urgent`: the slot's headline and detail line in plain words. An
 * empty view says its own next step (`emptyLine`, the view's declared `empty`, #838), or nothing
 * under its headline: most portals fill themselves, so "add some" would send the owner nowhere.
 */
export function stateWords(
  state: Exclude<GlanceState, 'ready' | 'urgent'>,
  shape: GlanceShape,
  portal: string,
  emptyLine: string | null = null,
): { headline: string; detail: string } {
  switch (state) {
    case 'offline':
      return shape === 'still'
        ? { headline: 'Camera offline', detail: 'Last live state is not shown as current' }
        : { headline: `${portal} offline`, detail: 'Last state is not shown as current' }
    case 'needsSetup':
      // The steps live on the portal's own page in the hub (and its body), not in Settings.
      return { headline: `Set up ${portal}`, detail: 'Its steps are on its page in the hub' }
    case 'failing':
      return { headline: `${portal} unavailable`, detail: `Open ${portal} for details` }
    case 'empty':
      return { headline: EMPTY_HEADLINE[shape], detail: emptyLine ?? '' }
  }
}

/** One view as core's glance route answers it (the parts a slot reads). */
export interface GlanceAnswerLike {
  shape: GlanceShape
  state: string
  payload: unknown
}

const field = (payload: unknown, name: string): unknown =>
  typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)[name]
    : undefined

/**
 * The slot's state from core's answer for a view of shape `shape`. Core answers a portal that
 * isn't ready, a hook that failed and a view with nothing to show with the free line's words in a
 * `line` payload, whatever the view's shape; the slot keeps its own shape and says the state.
 */
export function glanceStateOf(answer: GlanceAnswerLike, shape: GlanceShape): GlanceState {
  if (answer.state === 'needs-setup') return 'needsSetup'
  if (answer.state === 'failing') return 'failing'
  const p = answer.payload
  if (answer.shape !== shape || shape === 'line') {
    const words = field(p, 'state')
    if (words === COMPACT_STATE_TEXT.failing) return 'failing'
    if (words === COMPACT_STATE_TEXT.needsSetup) return 'needsSetup'
    if (words === COMPACT_STATE_TEXT.empty) return 'empty'
    return answer.shape === shape ? 'ready' : 'failing'
  }
  if ((shape === 'still' || shape === 'due') && field(p, 'state') === URGENT_STATE_WORD) {
    return 'urgent'
  }
  if (shape === 'still' && field(p, 'blob') === null) return 'empty'
  if (shape === 'graph') {
    const points = field(p, 'points')
    if (!Array.isArray(points) || points.length === 0) return 'empty'
  }
  if (shape === 'rings') {
    const rings = field(p, 'rings')
    if (!Array.isArray(rings) || rings.length === 0) return 'empty'
  }
  return 'ready'
}
