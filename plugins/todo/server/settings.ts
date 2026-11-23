// The owner's timer settings: one row in todo_settings (id 1), missing until the owner changes
// one, so an empty home reads the defaults. Muted finding kinds expire on their day.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  DEFAULT_BLOCK_MINUTES,
  DEFAULT_BREAK_MINUTES,
  DEFAULT_DAY_CAP,
  DEFAULT_ROOM_QUIET_DAYS,
  FINDING_KINDS,
  type FindingKind,
  type Settings,
} from '../contract.ts'
import { settings } from './schema.ts'
import { addDays } from './time.ts'

/** How long "Not useful" mutes a finding kind. */
export const MUTE_DAYS = 30

export const DEFAULT_SETTINGS: Settings = {
  blockMinutes: DEFAULT_BLOCK_MINUTES,
  breakMinutes: DEFAULT_BREAK_MINUTES,
  chime: true,
  dayCap: DEFAULT_DAY_CAP,
  roomQuietDays: DEFAULT_ROOM_QUIET_DAYS,
  muted: [],
}

const Muted = z.object({ kind: z.enum(FINDING_KINDS), until: z.iso.date() })
/** Kinds stored under an old name (ADR-0055): the list review's backlog is now waiting. */
const RENAMED: Readonly<Record<string, FindingKind>> = { backlog: 'waiting' }

/**
 * The muted kinds as stored, a broken value read as none; expired ones left out. Each entry is
 * read alone, so a kind that no longer exists (stuck) drops out without taking the rest with it.
 */
function mutedOf(raw: string, today: string): Settings['muted'] {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    const renamed =
      typeof entry === 'object' && entry !== null && 'kind' in entry
        ? { ...entry, kind: RENAMED[String(entry.kind)] ?? entry.kind }
        : entry
    const parsed = Muted.safeParse(renamed)
    return parsed.success && parsed.data.until >= today ? [parsed.data] : []
  })
}

export async function getSettings(ctx: PluginContext): Promise<Settings> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.id, 1))
  if (row === undefined) return { ...DEFAULT_SETTINGS }
  return {
    blockMinutes: row.blockMinutes,
    breakMinutes: row.breakMinutes,
    chime: row.chime !== 0,
    dayCap: row.dayCap,
    roomQuietDays: row.roomQuietDays,
    muted: mutedOf(row.muted, ctx.dayOf()),
  }
}

async function save(ctx: PluginContext, next: Settings): Promise<Settings> {
  const at = ctx.now().toISOString()
  const values = {
    blockMinutes: next.blockMinutes,
    breakMinutes: next.breakMinutes,
    chime: next.chime ? 1 : 0,
    dayCap: next.dayCap,
    roomQuietDays: next.roomQuietDays,
    muted: JSON.stringify(next.muted),
    updatedAt: at,
  }
  await ctx.db
    .insert(settings)
    .values({ id: 1, ...values, createdAt: at })
    .onConflictDoUpdate({ target: settings.id, set: values })
  return next
}

export async function updateSettings(
  ctx: PluginContext,
  patch: { [K in Exclude<keyof Settings, 'muted'>]?: Settings[K] | undefined },
): Promise<Settings> {
  const current = await getSettings(ctx)
  return await save(ctx, {
    ...current,
    ...(patch.blockMinutes === undefined ? {} : { blockMinutes: patch.blockMinutes }),
    ...(patch.breakMinutes === undefined ? {} : { breakMinutes: patch.breakMinutes }),
    ...(patch.chime === undefined ? {} : { chime: patch.chime }),
    ...(patch.dayCap === undefined ? {} : { dayCap: patch.dayCap }),
    ...(patch.roomQuietDays === undefined ? {} : { roomQuietDays: patch.roomQuietDays }),
  })
}

/** "Not useful": mutes one finding kind for MUTE_DAYS days from today. */
export async function muteKind(ctx: PluginContext, kind: FindingKind): Promise<Settings> {
  const current = await getSettings(ctx)
  const until = addDays(ctx.dayOf(), MUTE_DAYS)
  return await save(ctx, {
    ...current,
    muted: [...current.muted.filter((m) => m.kind !== kind), { kind, until }],
  })
}
