import type { JobContext } from './context.ts'
import type { PluginMode } from './mode.ts'
import { assertQualifiedName } from './names.ts'

export const DEFAULT_JOB_TIMEOUT_MS = 10 * 60_000

export interface JobDef {
  /** "<plugin>.<name>", like "weight.export". */
  readonly name: string
  readonly description: string
  /** A cron pattern in the owner's timezone: "30 3 * * *" is 03:30 every day. */
  readonly schedule: string
  /**
   * When runs were missed (the PC slept or was off), run once as soon as possible instead of
   * waiting for the next scheduled time. Several missed runs still mean one catch-up run.
   */
  readonly catchUp: boolean
  readonly timeoutMs: number
  /** Runs only while the plugin is in this mode (ADR-0012); always when unset. */
  readonly mode?: PluginMode
  /** A frequent job (every few seconds): its successful runs are logged at debug, not info. */
  readonly quiet: boolean
  run(ctx: JobContext): Promise<void>
}

export function defineJob(def: {
  name: string
  description: string
  schedule: string
  catchUp?: boolean
  timeoutMs?: number
  mode?: PluginMode
  quiet?: boolean
  run: (ctx: JobContext) => void | Promise<void>
}): JobDef {
  assertQualifiedName('Job', def.name)
  const { run, ...rest } = def
  return {
    ...rest,
    catchUp: def.catchUp ?? true,
    quiet: def.quiet ?? false,
    timeoutMs: def.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS,
    run: async (ctx) => {
      await run(ctx)
    },
  }
}
