// The payload of each proposal kind (#148), checked before a proposal is stored and again
// before it applies. What is stored is the parsed payload, so what the owner sees in the change
// line is what applies.
import { AutomationSpec, EventId, MAX_NAME_LENGTH, QUALIFIED_NAME } from '@silas/sdk'
import { z } from 'zod'
import { MAX_RULE_LEN, oneLine } from '../assistant/settings.ts'
import { OWNER_SLUG } from '../automations/engine.ts'
import { HHMM } from '../nudges/lock-rules.ts'

/**
 * The kinds v1 has, `nudge` (ADR-0037), `checkin` (#513, core's quiet check) and `may`
 * (#515); the table is open for `memory` and `goal`.
 */
export const PROPOSAL_KINDS = ['automation', 'rule', 'nudge', 'checkin', 'may'] as const
export type ProposalKind = (typeof PROPOSAL_KINDS)[number]

const NudgeName = z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH)

/**
 * A lock rule (ADR-0037 decisions 1 and 3): a lock nudge, the time its goal moves to, and either
 * the room it locks or the one light it adds (each an id from the lights portal, never a name).
 * Two strict objects, so a payload with both targets, or neither, is refused. Nothing else.
 */
export const NudgePayload = z.union([
  z.strictObject({ nudge: NudgeName, time: z.string().regex(HHMM), room: EventId }),
  z.strictObject({ nudge: NudgeName, time: z.string().regex(HHMM), light: EventId }),
])
export type NudgePayload = z.output<typeof NudgePayload>

/** Let one action run without asking (#515): only ever ask → auto, for one named action. */
export const MayPayload = z.strictObject({
  action: z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH),
  from: z.literal('ask'),
  to: z.literal('auto'),
})
export type MayPayload = z.output<typeof MayPayload>

/** A rule: one line, cleaned as the rules store cleans it, so the stored text is what applies. */
export const RulePayload = z.strictObject({
  text: z
    .string()
    .transform((s) => oneLine(s))
    .pipe(z.string().min(1).max(MAX_RULE_LEN)),
})
export type RulePayload = z.output<typeof RulePayload>

const Title = z
  .string()
  .transform((s) => oneLine(s))
  .pipe(z.string().min(1).max(100))

/** An automation, as `POST /v1/automations` takes it; `slug` defaults to one from the title. */
export const AutomationPayload = z
  .strictObject({
    slug: z.string().regex(OWNER_SLUG).optional(),
    title: Title,
    description: z
      .string()
      .transform((s) => oneLine(s))
      .pipe(z.string().max(500))
      .optional(),
    spec: AutomationSpec,
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .transform((p) => ({ ...p, slug: p.slug ?? slugOf(p.title) }))
export type AutomationPayload = z.output<typeof AutomationPayload>

/** "Zorbulon's hall light" → "zorbulonsHallLight": lowerCamelCase, as OWNER_SLUG wants. */
export function slugOf(title: string): string {
  const words = title
    .replace(/['’]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '')
  const camel = words
    .map((w, i) =>
      i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join('')
  const slug = /^[a-z]/.test(camel) ? camel : `proposal${camel}`
  return slug.slice(0, 59)
}

/** JSON with every object's keys sorted: the same payload is the same text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    )
  }
  return v
}
