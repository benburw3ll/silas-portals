// What GitHub says without the network: its state (#206), its daily line (ADR-0025) and its
// glance view (#388), all from its own tables and secrets, each well within a second.
import {
  failing,
  freeLine,
  needsSetup,
  READY,
  type GlanceHook,
  type LineGlance,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { count, eq } from 'drizzle-orm'
import { TOKEN_SECRET } from './api.ts'
import { pulls } from './schema.ts'
import { readStored, type View } from './store.ts'

/** The one step that sets GitHub up, as the state and the actions say it. */
export const SETUP_STEP = 'Store a GitHub token: cli secrets set github.token'
export const REFUSED_CAUSE =
  'GitHub refused the stored token. Store a new one with `cli secrets set github.token`.'
/** Failed looks in a row before the portal reads as failing. */
const FAILURES = 3

/**
 * Needs setup without a token; failing after GitHub refused it on the last look, or three failed
 * looks in a row; else ready.
 */
export async function githubStatus(ctx: PluginContext): Promise<PortalStatus> {
  if (!(await ctx.secrets.has(TOKEN_SECRET))) return needsSetup(SETUP_STEP)
  const stored = await readStored(ctx)
  if (stored === null) return READY
  if (stored.refused) return failing(REFUSED_CAUSE)
  if (stored.failures >= FAILURES) {
    return failing(`${stored.view.error ?? "GitHub didn't answer."} Three looks in a row failed.`)
  }
  return READY
}

const pullsWord = (n: number) => (n === 1 ? 'pull request' : 'pull requests')

/** "2 of 6 runners down" while some runners are offline; null while every one is online. */
function runnersDown(totals: View['totals']): string | null {
  const down = totals.runnersTotal - totals.runnersOnline
  return down > 0 ? `${String(down)} of ${String(totals.runnersTotal)} runners down` : null
}

/**
 * "Merged 3 and opened 5 pull requests; 2 of 6 runners down.", from the pull requests seen on
 * the owner's `day`, and today the runners of the last look while some are down. Null when there
 * is nothing.
 */
export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const [m] = await ctx.db.select({ n: count() }).from(pulls).where(eq(pulls.mergedDay, day))
  const [o] = await ctx.db.select({ n: count() }).from(pulls).where(eq(pulls.openedDay, day))
  const merged = m?.n ?? 0
  const opened = o?.n ?? 0
  const prs =
    merged > 0 && opened > 0
      ? `Merged ${String(merged)} and opened ${String(opened)} ${pullsWord(merged > 1 || opened > 1 ? 2 : 1)}`
      : merged > 0
        ? `Merged ${String(merged)} ${pullsWord(merged)}`
        : opened > 0
          ? `Opened ${String(opened)} ${pullsWord(opened)}`
          : null
  let runners: string | null = null
  if (day === ctx.dayOf()) {
    const last = (await readStored(ctx))?.view
    if (last !== undefined && last.checkedAt !== null) runners = runnersDown(last.totals)
  }
  if (prs === null) return runners === null ? null : `${runners}.`
  return runners === null ? `${prs}.` : `${prs}; ${runners}.`
}

/**
 * The `pulls` line: the open count, then what is failing, and the runners only while some are
 * down ("1 failing, 2 of 6 runners down"), which reads red. The state keeps the count's word
 * ahead of them ("2 open · 1 failing"), since a tile shows the bare count beside the state (#1280);
 * the rail row shows the count alone.
 */
export function pullsLine(totals: View['totals']): LineGlance {
  const parts: string[] = []
  if (totals.failing > 0) parts.push(`${String(totals.failing)} failing`)
  const down = runnersDown(totals)
  if (down !== null) parts.push(down)
  const tone =
    totals.failing > 0 || down !== null
      ? 'bad'
      : totals.open > 0 || totals.runnersTotal > 0
        ? 'good'
        : 'neutral'
  return {
    value: String(totals.open),
    state:
      parts.length > 0
        ? `${String(totals.open)} open · ${parts.join(', ')}`
        : `${pullsWord(totals.open)} open`,
    tone,
  }
}

export const glance: GlanceHook = async (viewId, ctx) => {
  if (viewId !== 'pulls') return null
  const status = await githubStatus(ctx)
  const view = (await readStored(ctx))?.view
  if (status.state !== 'ready' || view === undefined || view.checkedAt === null) {
    return freeLine(status, null)
  }
  return pullsLine(view.totals)
}
