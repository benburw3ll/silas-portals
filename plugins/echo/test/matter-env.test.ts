// matter.js's warnings and errors as the portal's own lines (ADR-0034 decision 7): the facility
// and a count at the line's own level, at most one a minute per facility, with no field the
// logger already writes and none of matter.js's text. Invented names and addresses only.
import '../server/matter-env.ts'

import { Logger } from '@matter/general'
import type { PluginLogger } from '@silas/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { LOG_EVERY_MS, logMatterTo } from '../server/matter-env.ts'

interface Line {
  level: 'debug' | 'info' | 'warn' | 'error'
  fields: object
  msg: string | undefined
}

/** A logger that keeps each line as the portal passed it. */
const capture = (): { log: PluginLogger; lines: Line[] } => {
  const lines: Line[] = []
  const at =
    (level: Line['level']) =>
    (fields: object, msg?: string): void => {
      lines.push({ level, fields, msg })
    }
  return {
    log: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') },
    lines,
  }
}

/** The keys core's logger writes itself: a field with one of these names is in the line twice. */
const LOGGER_KEYS = ['level', 'time', 'pid', 'plugin', 'msg']

describe("matter.js's log, as the portal's lines", () => {
  afterEach(() => {
    logMatterTo(null)
  })

  it('writes one line for a facility, with one level and none of the text', () => {
    const { log, lines } = capture()
    let now = 0
    logMatterTo(log, () => now)
    const matter = Logger.get('ZorbulonFacility')

    matter.warn('peer', 'fe80::5a:1', 'on fabric', 'zorbulon-fabric-7', 'gave no answer')
    matter.warn('peer', 'fe80::5a:1', 'gave no answer again')
    expect(lines).toEqual([
      {
        level: 'warn',
        fields: { facility: 'ZorbulonFacility', count: 1 },
        msg: 'matter.js reported warnings',
      },
    ])

    // A minute on, the second warning and an error come out as one error line.
    now += LOG_EVERY_MS
    matter.error('session', 'zorbulon-fabric-7', 'closed')
    expect(lines.slice(1)).toEqual([
      {
        level: 'error',
        fields: { facility: 'ZorbulonFacility', count: 2 },
        msg: 'matter.js reported errors',
      },
    ])

    for (const line of lines) {
      expect(Object.keys(line.fields).filter((k) => LOGGER_KEYS.includes(k))).toEqual([])
    }
    expect(JSON.stringify(lines)).not.toMatch(/fe80|zorbulon-fabric|answer|closed/)
  })
})
