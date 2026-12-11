// The core process: read config, start, and stop cleanly on signals or when the shell goes away.
// When the portals switched on change (#201), core stops and exits with RESTART_EXIT_CODE; the
// shell starts it again, as it does after any exit, and the console reads the portals again.
import { ConfigError, loadConfig, SENSITIVE_ENV } from './config.ts'
import { RESTART_EXIT_CODE, startCore } from './core.ts'
import { HOME_IN_USE_EXIT_CODE, HomeInUseError } from './home-lock.ts'

async function main(): Promise<void> {
  const config = loadConfig(process.env)
  // Read once, then gone: nothing core spawns later inherits the bootstrap token.
  for (const name of SENSITIVE_ENV) Reflect.deleteProperty(process.env, name)
  let exitCode = 0
  const core = await startCore(config, {
    onRestart: (reason) => {
      exitCode = RESTART_EXIT_CODE
      shutdown(reason)
    },
  })

  const shutdown = (reason: string) => {
    core.stop(reason).then(
      () => process.exit(exitCode),
      (err: unknown) => {
        core.log.error({ err }, 'shutdown failed')
        process.exit(1)
      },
    )
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
    process.once(signal, () => {
      shutdown(signal)
    })
  }
  // The shell keeps core's stdin open; when the shell dies, stdin closes and core follows.
  if (config.lifeline === 'stdin') {
    process.stdin.once('close', () => {
      shutdown('lifeline closed')
    })
    process.stdin.resume()
  }
}

main().catch((err: unknown) => {
  const inUse = err instanceof HomeInUseError
  const message = err instanceof ConfigError || inUse ? err.message : String(err)
  console.error(`core failed to start: ${message}`)
  // Its own code, so whoever started this core can tell "another one is running" from a crash.
  process.exit(inUse ? HOME_IN_USE_EXIT_CODE : 1)
})
