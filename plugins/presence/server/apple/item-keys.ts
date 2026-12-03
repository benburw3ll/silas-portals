// The items' keys (#1377, ADR-0084 decisions 3 and 8). One secret, `presence.item-keys`, holds
// them as one JSON value, `{ "v": 1, "keys": { "<item id>": <ItemKey> } }`, written whole each
// time. Core's log scrubber masks every string value inside a JSON secret but not its object
// keys, so an item's id stays readable in a log while its key material is masked. A key never
// reaches a log line, an event, an answer, the AI or a blob. The body reads the exporter's file
// and sends only the ticked items' fields to `presence.importItems`; the file is never sent or
// kept.
import { randomUUIDv7 } from 'node:crypto'
import { ActionError, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { ItemKey, MAX_ITEMS, type importItems } from '../../contract.ts'
import { items } from '../schema.ts'

/** The secret (short name) that holds the keys: `presence.item-keys`. */
export const ITEM_KEYS_SECRET = 'item-keys'

const KeysValue = z.object({
  v: z.literal(1),
  keys: z.record(z.string().min(1).max(64), ItemKey),
})

/** The keys held, by item id: empty when there are none, or the secret doesn't read as keys. */
export async function readKeys(ctx: PluginContext): Promise<Map<string, ItemKey>> {
  const text = await ctx.secrets.get(ITEM_KEYS_SECRET)
  if (text === null) return new Map()
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  const parsed = KeysValue.safeParse(json)
  if (!parsed.success) {
    ctx.log.warn({}, "presence.item-keys doesn't read as keys")
    return new Map()
  }
  return new Map(Object.entries(parsed.data.keys))
}

/** Writes the keys whole; with none left, the secret goes. */
export async function writeKeys(
  ctx: PluginContext,
  keys: ReadonlyMap<string, ItemKey>,
): Promise<void> {
  if (keys.size === 0) {
    await ctx.secrets.delete(ITEM_KEYS_SECRET)
    return
  }
  const value = JSON.stringify({ v: 1, keys: Object.fromEntries(keys) })
  await ctx.secrets.set(ITEM_KEYS_SECRET, value, { replace: true })
}

/** The keys of the items that are there: what the poll asks about and the body counts. */
export async function heldKeys(ctx: PluginContext): Promise<Map<string, ItemKey>> {
  const keys = await readKeys(ctx)
  const ids = new Set((await ctx.db.select({ id: items.id }).from(items)).map((r) => r.id))
  for (const id of [...keys.keys()]) if (!ids.has(id)) keys.delete(id)
  return keys
}

/**
 * An item's first label, from the export's name (outside text): control characters and the
 * ones that turn the reading direction out, 40 at most.
 */
export function labelOf(name: string): string {
  const clean = name.replaceAll(/[\p{Cc}‪-‮⁦-⁩]/gu, '').trim()
  let label = ''
  for (const ch of clean) {
    if (label.length + ch.length > 40) break
    label += ch
  }
  return label.trim() === '' ? 'Item' : label.trim()
}

type Input = z.output<typeof importItems.input>

/**
 * `presence.importItems`: an item already held is matched by its key's identifier, else by its
 * private key, and its key replaced; a new one gets a row with a label cut from its name. At most
 * MAX_ITEMS in all. The rows land first, then the keys, so a key never names a missing item for
 * long. Answers counts only.
 */
export async function importKeys(
  ctx: PluginContext,
  input: Input,
): Promise<{ added: number; updated: number; held: number }> {
  const keys = await heldKeys(ctx)
  const n = (await ctx.db.select({ id: items.id }).from(items)).length
  const fresh: { id: string; label: string }[] = []
  let updated = 0
  for (const { name, key } of input.items) {
    const held = [...keys]
    const same =
      (key.identifier === null
        ? undefined
        : held.find(([, k]) => k.identifier === key.identifier)) ??
      held.find(([, k]) => k.privateKey === key.privateKey)
    if (same !== undefined) {
      keys.set(same[0], key)
      updated++
      continue
    }
    const id = randomUUIDv7()
    fresh.push({ id, label: labelOf(name) })
    keys.set(id, key)
  }
  if (n + fresh.length > MAX_ITEMS) {
    throw new ActionError('too_many_items', `At most ${String(MAX_ITEMS)} items.`, 409)
  }
  const at = ctx.now().toISOString()
  const [first, ...rest] = fresh.map(({ id, label }) =>
    ctx.db.insert(items).values({ id, label, addedAt: at, createdAt: at, updatedAt: at }),
  )
  if (first !== undefined) await ctx.db.batch([first, ...rest])
  await writeKeys(ctx, keys)
  const counts = { added: fresh.length, updated, held: keys.size }
  ctx.log.info(counts, 'presence items imported')
  return counts
}

/** `presence.removeItem`'s second half: the item's key leaves the secret. */
export async function dropKey(ctx: PluginContext, id: string): Promise<void> {
  const keys = await readKeys(ctx)
  if (keys.delete(id)) await writeKeys(ctx, keys)
}
