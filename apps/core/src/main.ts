// The core process: read config, start, and stop cleanly on signals or when the shell goes away.
import { ConfigError, loadConfig, SENSITIVE_ENV } from './config.ts'
import { startCore } from './core.ts'

async function main(): Promise<void> {
  const config = loadConfig(process.env)
  // Read once, then gone: nothing core spawns later inherits the bootstrap token.
  for (const name of SENSITIVE_ENV) Reflect.deleteProperty(process.env, name)
  const core = await startCore(config)

  const shutdown = (reason: string) => {
    core.stop(reason).then(
      () => process.exit(0),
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
  const message = err instanceof ConfigError ? err.message : String(err)
  console.error(`core failed to start: ${message}`)
  process.exit(1)
})
