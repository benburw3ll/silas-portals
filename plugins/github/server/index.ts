// GitHub on the server. github.poll looks at GitHub's REST API every minute (every five while
// fewer than 300 calls are left this hour) with the owner's token: the watched repositories'
// open pull requests and their checks, the ones merged in the last day, and the self-hosted
// runners. The snapshot lives in the database only (ADR-0013); github.status reads it back
// without the network. Logs carry counts, statuses and durations, never the token.
import { defineJob, definePlugin, implement, NotSetUpError, type PluginContext } from '@silas/sdk'
import {
  checksFailed,
  pullMerged,
  refresh,
  runnersChanged,
  setSettings,
  status,
  updated,
  type Snapshot,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { TOKEN_SECRET, type Fetch } from './api.ts'
import { dailyLine, githubStatus, glance, SETUP_STEP } from './knows.ts'
import { look } from './look.ts'
import { emptyView, readSettings, readStored, saveSettings, type Stored } from './store.ts'

/** Below this many calls left this hour, the poll looks only every PACED_MS. */
const FEW_CALLS = 300
const PACED_MS = 5 * 60_000
/** A minute's poll may come a little early: a look this close to PACED_MS ago counts as due. */
const EARLY_MS = 30_000

/** Whether the poll should leave GitHub alone this minute, to spare the hourly limit. */
export function paced(stored: Stored | null, now: Date): boolean {
  const left = stored?.view.callsLeft ?? null
  const at = stored?.lookedAt ?? null
  if (left === null || left >= FEW_CALLS || at === null) return false
  return now.getTime() - Date.parse(at) < PACED_MS - EARLY_MS
}

/** The stored snapshot with the settings. */
async function view(ctx: PluginContext): Promise<Snapshot> {
  const stored = await readStored(ctx)
  return { ...(stored?.view ?? emptyView()), settings: await readSettings(ctx) }
}

/** Without a token every action asks for one: the body shows it as its needs-setup line (#206). */
async function needToken(ctx: PluginContext): Promise<void> {
  if (!(await ctx.secrets.has(TOKEN_SECRET))) throw new NotSetUpError(SETUP_STEP)
}

/** The repositories as chosen, each once (GitHub's names ignore case), in the owner's order. */
function distinct(repos: readonly string[]): string[] {
  const seen = new Set<string>()
  return repos.filter((r) => {
    const key = r.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function githubPlugin(opts: { fetch?: Fetch } = {}) {
  const http: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  /** One look at a time: a refresh during the poll's look waits for that look. */
  let inflight: Promise<void> | null = null

  const lookNow = (ctx: PluginContext): Promise<void> => {
    inflight ??= look(ctx, http).finally(() => {
      inflight = null
    })
    return inflight
  }

  /** A look that starts after any running one, so it sees what was just saved. */
  const lookAfresh = async (ctx: PluginContext): Promise<void> => {
    if (inflight !== null) await inflight.catch(() => undefined)
    await lookNow(ctx)
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    status: githubStatus,
    glance,
    actions: [
      implement(status, async (_input, ctx) => {
        await needToken(ctx)
        return await view(ctx)
      }),

      implement(refresh, async (_input, ctx) => {
        await needToken(ctx)
        await lookNow(ctx)
        return await view(ctx)
      }),

      implement(setSettings, async (input, ctx) => {
        await needToken(ctx)
        await saveSettings(ctx, { repos: distinct(input.repos) })
        await lookAfresh(ctx)
        return await view(ctx)
      }),
    ],
    events: [updated, checksFailed, pullMerged, runnersChanged],
    jobs: [
      defineJob({
        name: 'github.poll',
        description:
          'Looks at GitHub: the watched repositories’ pull requests, their checks and the runners. Every minute, or every five while fewer than 300 calls are left this hour.',
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        run: async (ctx) => {
          if (!(await ctx.secrets.has(TOKEN_SECRET))) return
          const stored = await readStored(ctx)
          if (paced(stored, ctx.now())) {
            ctx.log.debug({ callsLeft: stored?.view.callsLeft ?? null }, 'GitHub look paced')
            return
          }
          await lookNow(ctx)
        },
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default githubPlugin()
