// Usage: the status on demand, and pushed to the widget every minute. Read-only, so it runs
// beside v0.1's usage widget until the cutover (docs/migration/cutover-template.md).
import { defineJob, definePlugin, implement, type PluginDef } from '@widgetbutler/sdk'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { status, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { usageStatus, type UsageSources } from './status.ts'

export const defaultSources = (): UsageSources => ({
  codexSessions: join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'),
})

export function usagePlugin(sources: UsageSources = defaultSources()): PluginDef {
  return definePlugin({
    manifest,
    actions: [implement(status, (_input, ctx) => usageStatus(ctx, sources))],
    events: [updated],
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
