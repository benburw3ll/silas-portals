// `cli coach quiet [on|off]` (#513): the quiet check's switch, off by default. With it on, a
// portal used most days that goes quiet gets one question in the proposals inbox.
import { QuietSwitch } from '../coach/quiet.ts'
import type { Config } from '../config.ts'
import { CliError, withDatabase } from './database.ts'

export async function quietCommand(config: Config, args: readonly string[]): Promise<string> {
  const [to, ...more] = args
  if (more.length > 0 || (to !== undefined && to !== 'on' && to !== 'off')) {
    throw new CliError('Use: coach quiet [on|off]')
  }
  const on = await withDatabase(config, async (db) => {
    const sw = new QuietSwitch(db)
    return to === undefined ? await sw.get() : await sw.set(to === 'on')
  })
  return on
    ? 'The quiet check is on: a portal used most days that goes quiet gets one question.'
    : 'The quiet check is off.'
}
