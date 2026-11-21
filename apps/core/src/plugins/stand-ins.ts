// Synthetic portals for the scene's validation (#395): SILAS_SYNTHETIC_PORTALS=<n> lists the dev-only
// example again under `example-02` … so a dev home shows the belt, the slots and the collection
// with up to 30 portals. A stand-in is a listing, not a plugin: core lists it in GET /v1/plugins
// and the scene's portals, and its glance views answer from values made here, in memory. It has
// no actions, events, jobs, listeners, tables, migrations, secrets, settings or switch rows, and
// the registry never sees it. Config refuses the variable on the real data home (#301).
import type { GlanceAnswer } from './glance.ts'
import {
  GLANCE_PAYLOADS,
  sceneOf,
  type GlanceShape,
  type GlanceView,
  type SceneDeclaration,
} from '@silas/sdk'

/** The most stand-ins a dev home may list. */
export const MAX_STAND_INS = 30
/**
 * The plugin whose listing the stand-ins copy. A stand-in's widget window (windows mode) finds no
 * body of its own and says so: there is nothing behind it to call.
 */
export const STAND_IN_OF = 'example'

export interface StandIn {
  id: string
  name: string
  description: string
  scene: SceneDeclaration
}

/** One view of each shape, on every fifth stand-in; the others have the free line only. */
const ALL_SHAPES: readonly GlanceView[] = [
  { id: 'today', label: 'Notes today', shape: 'line' },
  { id: 'picture', label: 'An invented picture', shape: 'still' },
  { id: 'week', label: 'Notes this week', shape: 'graph' },
  { id: 'next', label: 'Next chore', shape: 'due' },
  { id: 'scores', label: 'Invented scores', shape: 'rings' },
]

/**
 * The stand-ins for a count: `example-02` onwards, skipping any id a compiled-in plugin has (on
 * or off), so a stand-in never shadows one. None when the example itself doesn't run.
 */
export function standIns(
  count: number,
  running: ReadonlySet<string>,
  compiled: ReadonlySet<string> = running,
): StandIn[] {
  if (count <= 0 || !running.has(STAND_IN_OF)) return []
  const out: StandIn[] = []
  for (let n = 2; out.length < Math.min(count, MAX_STAND_INS); n++) {
    const id = `${STAND_IN_OF}-${String(n).padStart(2, '0')}`
    if (running.has(id) || compiled.has(id)) continue
    out.push({
      id,
      name: `Example ${String(n).padStart(2, '0')}`,
      description: 'A synthetic stand-in for the scene’s tests. Dev homes only.',
      scene: { glyph: 'generic', ...(n % 5 === 0 ? { glance: ALL_SHAPES } : {}) },
    })
  }
  return out
}

/** A stand-in's glyph and views, as GlanceService.views answers; it always has a widget. */
export const standInViews = (s: StandIn) => sceneOf(s.scene, true)

/**
 * A sentence-length line (#749), as a portal without a line view of its own shows its daily line:
 * every third stand-in has it, so a dev home shows how the tiles and the rail hold one.
 */
export const STAND_IN_SENTENCE = 'Polished 2 of 5 Zorbulons since breakfast, as last seen.'

/** The stand-in's number, from its id. */
const numberOf = (s: StandIn) => Number(s.id.slice(STAND_IN_OF.length + 1))

/** Invented payloads, one per shape, made in memory and checked against the shape. */
function payload(shape: GlanceShape, s: StandIn, now: Date): unknown {
  const raw = {
    line:
      numberOf(s) % 3 === 0
        ? { value: STAND_IN_SENTENCE, state: '', tone: 'neutral' }
        : { value: s.name, state: 'Ready', tone: 'neutral' },
    still: { blob: null, caption: 'A Zorbulon, invented', state: 'Still' },
    graph: {
      points: Array.from({ length: 7 }, (_, i) => ({
        at: new Date(now.getTime() - (6 - i) * 86_400_000).toISOString().slice(0, 10),
        value: (i * 3) % 5,
      })),
      value: '12 notes',
      change: 'this week',
    },
    due: { title: 'Polish the Zorbulon', at: null, state: 'Due' },
    // A stand-in has no page to draw a card, so it declares none (ADR-0032); kept for the type.
    card: null,
    rings: {
      rings: [
        { label: 'Shine', value: '72%', fraction: 0.72, tone: 'good' },
        { label: 'Hum', value: '41%', fraction: 0.41, tone: 'warn' },
        { label: 'Wobble', value: '8.4', fraction: 0.4, tone: 'info' },
      ],
    },
  }[shape]
  return GLANCE_PAYLOADS[shape].parse(raw)
}

/** One view's answer for a stand-in; null for a view it doesn't have. */
export function standInAnswer(s: StandIn, viewId: string, now: Date): GlanceAnswer | null {
  const view = standInViews(s).glance.find((v) => v.id === viewId)
  if (view === undefined) return null
  return {
    shape: view.shape,
    portal: s.id,
    view: view.id,
    state: 'ready',
    class: null,
    updatedAt: now.toISOString(),
    payload: payload(view.shape, s, now),
  }
}
