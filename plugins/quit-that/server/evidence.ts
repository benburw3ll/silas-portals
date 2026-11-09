// Quit That's evidence library (#444): findings researched outside the app (a Claude session with
// web search), imported from a file as proposals, reviewed by the owner in the widget, and only
// then shown by the check-in. No AI here: the pick is plain rules. The text and links live in core's
// database only (ADR-0013); logs carry habit ids and counts, never a claim or a link.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { updated, type EvidenceItem, type EvidencePick, type EvidenceStatus } from '../contract.ts'
import type { HabitRow } from './habits.ts'
import { evidence } from './schema.ts'

type Item = z.output<typeof EvidenceItem>
type Pick = z.output<typeof EvidencePick>
export type EvidenceRow = typeof evidence.$inferSelect

/** A year in minutes: the longest window a finding may name. */
const MAX_MINUTES = 525_600
const MAX_URL = 500

/** The widget follows live (quit-that.updated, as changed() in habits.ts sends it). */
const changed = (ctx: PluginContext, habitId: string) => {
  ctx.emit(updated, { at: ctx.now().toISOString(), habitId })
}

/**
 * Text from a file on one line: whitespace runs become one space, and control and format
 * characters (line breaks, bidi overrides, zero-width marks) are dropped.
 */
const oneLine = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
const Text = (max: number) => z.string().transform(oneLine).pipe(z.string().min(1).max(max))

/** One research file item, as the README's "Research" section gives its shape. */
const FileItem = z.strictObject({
  claim: Text(300),
  fromMinutes: z.number().int().min(0).max(MAX_MINUTES),
  toMinutes: z.number().int().min(1).max(MAX_MINUTES),
  kind: z.enum(['mental', 'physical']),
  topic: z.enum(['benefit', 'recovery']),
  strength: z.enum(['strong', 'moderate', 'weak']),
  source: z.strictObject({
    title: Text(200),
    year: z.number().int().min(1900).max(2100),
    url: z.string().trim().min(1).max(MAX_URL),
  }),
})

/** Why a zod issue refuses an item, in a few words. */
function issueReason(path: readonly PropertyKey[], missing: boolean): string {
  const at = path.map(String).join('.')
  if (at === 'source') return 'no source'
  if (at === 'source.title') return missing ? 'no source title' : 'bad source title'
  if (at === 'source.year') return missing ? 'no source year' : 'bad source year'
  if (at === 'source.url') return missing ? 'no source link' : 'bad source link'
  if (at === '') return 'not an item'
  return missing ? `no ${at}` : `bad ${at}`
}

/** A new item waits for the owner's review. */
const PROPOSED = { status: 'proposed', reviewedAt: null } as const

/** The value at a zod issue's path in what was given. */
const valueAt = (raw: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>(
    (v, k) => (typeof v === 'object' && v !== null ? (v as Record<PropertyKey, unknown>)[k] : v),
    raw,
  )

/** An item checked and cleaned for storing, or why it is refused. */
export function checkItem(
  raw: unknown,
): { ok: true; item: z.output<typeof FileItem> } | { ok: false; reason: string } {
  const parsed = FileItem.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (issue?.code === 'unrecognized_keys') return { ok: false, reason: 'unknown field' }
    const path = issue?.path ?? []
    const value = path.length === 0 ? raw : valueAt(raw, path)
    const missing =
      value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
    return { ok: false, reason: issueReason(path, missing) }
  }
  const item = parsed.data
  let url: URL
  try {
    url = new URL(item.source.url)
  } catch {
    return { ok: false, reason: 'bad source link' }
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'not https' }
  // "https://name@host" shows a trusted name before the real host: refused.
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'link has a user' }
  if (url.href.length > MAX_URL) return { ok: false, reason: 'bad source link' }
  if (item.toMinutes <= item.fromMinutes) {
    return { ok: false, reason: 'window ends before it starts' }
  }
  return { ok: true, item: { ...item, source: { ...item.source, url: url.href } } }
}

export function toItem(row: EvidenceRow): Item {
  const { sourceTitle: title, sourceYear: year, sourceUrl: url, ...rest } = row
  return { ...rest, source: { title, year, url } }
}

/**
 * Stores a research file's valid, new items as proposals, together. An item whose claim and link
 * the habit already has, in any status, is skipped, so a re-run never touches a reviewed one.
 */
export async function importItems(
  ctx: PluginContext,
  row: HabitRow,
  raw: readonly unknown[],
): Promise<{ added: number; skipped: number; refused: { index: number; reason: string }[] }> {
  const have = await ctx.db
    .select({ claim: evidence.claim, url: evidence.sourceUrl })
    .from(evidence)
    .where(eq(evidence.habitId, row.id))
  const seen = new Set(have.map((h) => `${h.claim}\n${h.url}`))
  const refused: { index: number; reason: string }[] = []
  const now = ctx.now().toISOString()
  const fresh: (typeof evidence.$inferInsert)[] = []
  let skipped = 0
  raw.forEach((value, index) => {
    const checked = checkItem(value)
    if (!checked.ok) {
      refused.push({ index, reason: checked.reason })
      return
    }
    const { source, ...fields } = checked.item
    const key = `${fields.claim}\n${source.url}`
    if (seen.has(key)) {
      skipped++
      return
    }
    seen.add(key)
    const sourced = { sourceTitle: source.title, sourceYear: source.year, sourceUrl: source.url }
    fresh.push({ ...fields, ...sourced, habitId: row.id, ...PROPOSED, createdAt: now })
  })
  let added = 0
  if (fresh.length > 0) {
    // One statement, so the file lands whole or not at all; a row another import stored in the
    // meantime is left as it is (the unique index), and counted as skipped.
    const [saved = []] = await ctx.db.batch([
      ctx.db.insert(evidence).values(fresh).onConflictDoNothing().returning({ id: evidence.id }),
    ])
    added = saved.length
    skipped += fresh.length - added
  }
  ctx.log.info({ habit: row.id, added, skipped, refused: refused.length }, 'evidence imported')
  if (added > 0) changed(ctx, row.id)
  return { added, skipped, refused }
}

/** Approves or rejects one item; a decision can be changed later. */
export async function reviewItem(
  ctx: PluginContext,
  id: number,
  status: 'approved' | 'rejected',
): Promise<Item> {
  const reviewedAt = ctx.now().toISOString()
  const [saved] = await ctx.db
    .update(evidence)
    .set({ status, reviewedAt })
    .where(eq(evidence.id, id))
    .returning()
  if (saved === undefined) throw new ActionError('not_found', 'That research item is gone.', 404)
  ctx.log.info({ habit: saved.habitId, item: id, status }, 'evidence reviewed')
  changed(ctx, saved.habitId)
  return toItem(saved)
}

/** A habit's items, newest first; only one status when given. */
export async function itemsOf(
  ctx: PluginContext,
  habitId: string,
  status?: z.output<typeof EvidenceStatus>,
): Promise<Item[]> {
  const rows = await ctx.db
    .select()
    .from(evidence)
    .where(
      and(
        eq(evidence.habitId, habitId),
        ...(status === undefined ? [] : [eq(evidence.status, status)]),
      ),
    )
    .orderBy(desc(evidence.createdAt), desc(evidence.id))
  return rows.map(toItem)
}

const RANK = { strong: 0, moderate: 1, weak: 2 } as const

/**
 * The approved benefit the check-in shows `since` minutes after the last use (null: none):
 * 1. one that holds now, the strongest, then the narrowest window, then the oldest id;
 * 2. else the next to start, the soonest, then the strongest, then the oldest id, with how long;
 * 3. else none, and the check-in shows the drafted benefits.
 * Proposed, rejected and `recovery` items are never picked.
 */
export function pickEvidence(items: readonly Item[], since: number | null): Pick | null {
  if (since === null) return null
  const usable = items.filter((i) => i.status === 'approved' && i.topic === 'benefit')
  const now = usable
    .filter((i) => i.fromMinutes <= since && since < i.toMinutes)
    .sort(
      (a, b) =>
        RANK[a.strength] - RANK[b.strength] ||
        a.toMinutes - a.fromMinutes - (b.toMinutes - b.fromMinutes) ||
        a.id - b.id,
    )[0]
  const next = usable
    .filter((i) => i.fromMinutes > since)
    .sort(
      (a, b) => a.fromMinutes - b.fromMinutes || RANK[a.strength] - RANK[b.strength] || a.id - b.id,
    )[0]
  const pick = now ?? next
  if (pick === undefined) return null
  return {
    id: pick.id,
    claim: pick.claim,
    kind: pick.kind,
    strength: pick.strength,
    source: pick.source,
    inMinutes: Math.max(0, pick.fromMinutes - since),
  }
}
