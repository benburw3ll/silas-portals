// Usage: the status on demand, and pushed to the widget every minute. Read-only. The minute job
// also sends usage.windowReset once a plan window it saw ahead of time has reset.
import { defineJob, definePlugin, implement, READY, type PluginDef } from '@silas/sdk'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import { status, updated, windowReset, type UsageStatus } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { usageCommand } from './command.ts'
import { usageStatus, type UsageSources } from './status.ts'

export const defaultSources = (): UsageSources => ({
  codexSessions: join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'),
})

const TOOLS = ['claude', 'codex'] as const
const WINDOWS = ['fiveHour', 'weekly'] as const

/**
 * The windows that reset since the last look. Only a reset time first seen ahead counts, so a
 * restart doesn't announce resets that happened while core was down. In memory: a reset during a
 * restart is lost, as ADR-0026 accepts.
 */
function resetWatch(): (s: UsageStatus, now: Date) => z.input<typeof windowReset.payload>[] {
  const ahead = new Map<string, string>()
  return (s, now) =>
    TOOLS.flatMap((tool) =>
      WINDOWS.flatMap((window) => {
        const key = `${tool}.${window}`
        const seen = ahead.get(key)
        const resets =
          seen !== undefined && Date.parse(seen) <= now.getTime()
            ? [{ tool, window, at: seen }]
            : []
        if (resets.length > 0) ahead.delete(key)
        const next = s[tool][window]?.resetsAt
        if (next !== undefined && Date.parse(next) > now.getTime()) ahead.set(key, next)
        return resets
      }),
    )
}

export function usagePlugin(sources: UsageSources = defaultSources()): PluginDef {
  const resets = resetWatch()
  return definePlugin({
    manifest,
    // Nothing to connect: with no plan-limit files it still shows the AI spend (#206).
    status: () => READY,
    knows: {
      // Its numbers come from live sources, not tables of its own: nothing for the day.
      dailyLine: () => null,
    },
    actions: [implement(status, (_input, ctx) => usageStatus(ctx, sources))],
    events: [updated, windowReset],
    commands: [usageCommand],
    jobs: [
      defineJob({
        name: 'usage.refresh',
        description:
          'Reads the plan limits and AI spend every minute and sends usage.updated, and usage.windowReset when a window has reset.',
        schedule: '* * * * *',
        catchUp: false,
        timeoutMs: 30_000,
        run: async (ctx) => {
          const latest = await usageStatus(ctx, sources)
          ctx.emit(updated, latest)
          for (const reset of resets(latest, ctx.now())) ctx.emit(windowReset, reset)
        },
      }),
    ],
  })
}

export default usagePlugin()
