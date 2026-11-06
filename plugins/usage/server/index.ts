// Usage: the status on demand, and pushed to the widget every minute. Read-only.
import { defineJob, definePlugin, implement, type PluginDef } from '@silas/sdk'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { status, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { usageCommand } from './command.ts'
import { usageStatus, type UsageSources } from './status.ts'

export const defaultSources = (): UsageSources => ({
  codexSessions: join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'),
})

export function usagePlugin(sources: UsageSources = defaultSources()): PluginDef {
  return definePlugin({
    manifest,
    knows: {
      // Its numbers come from live sources, not tables of its own: nothing for the day.
      dailyLine: () => null,
    },
    actions: [implement(status, (_input, ctx) => usageStatus(ctx, sources))],
    events: [updated],
    commands: [usageCommand],
    jobs: [
      defineJob({
        name: 'usage.refresh',
        description: 'Reads the plan limits and AI spend every minute and sends usage.updated.',
        schedule: '* * * * *',
        catchUp: false,
        timeoutMs: 30_000,
        run: async (ctx) => {
          ctx.emit(updated, await usageStatus(ctx, sources))
        },
      }),
    ],
  })
}

export default usagePlugin()
