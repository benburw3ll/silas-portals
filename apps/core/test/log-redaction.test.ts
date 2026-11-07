// #298: an outside error's text never reaches the log. Every value here is invented.
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createLogger, flushLogger } from '../src/log.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { tempHome, testApp } from './helpers.ts'

// Assembled at runtime, so no secret-shaped string sits in the source.
const PLANTED = ['zorbulon', 'planted', 'Qx7Vb2', 'Lm9Tz4'].join('')
const CHAT = 'Zorbulon asked the moon for purple pancakes'
const HEALTH = '97.4321'

/** An outside service's error, with the seeded values everywhere an error can carry them. */
function outsideError(): Error {
  return Object.assign(new Error(`upstream refused: ${CHAT}`), {
    code: 'E_ZORBULON',
    status: 502,
    response: { data: { said: CHAT, pulse: HEALTH, key: PLANTED } },
    body: `{"pulse":${HEALTH}}`,
    errors: [new Error(PLANTED)],
    cause: new Error(`with ${PLANTED} for ${HEALTH}`),
  })
}

const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorb.fail',
        description: 'test',
        input: z.object({}),
        output: z.object({}),
        tool: false,
      }),
      () => {
        throw outsideError()
      },
    ),
  ],
})

let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
})
afterEach(async () => {
  vi.restoreAllMocks()
  await cleanup()
})

const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { msg: string; err?: unknown })

describe('outside errors in the log', () => {
  it('keeps no seeded secret, chat text or health value, from an action or a route', async () => {
    // A logger like core's, whose scrubber doesn't know the secret: errFields alone must drop it.
    const file = join(dir, 'logs', 'core.log')
    const log = createLogger({ level: 'info', file, stdout: false, scrubber: new Scrubber() })
    const t = await testApp({ plugins: [zorb], log })

    expect(await t.host.call('zorb.fail', {})).toEqual({
      ok: false,
      status: 500,
      error: 'action_failed',
    })
    vi.spyOn(t.scheduler, 'list').mockRejectedValue(outsideError())
    const res = await t.call('GET', '/v1/jobs', { token: t.admin })
    expect(res.status).toBe(500)
    await flushLogger(log)

    const text = await readFile(file, 'utf8')
    for (const seeded of [PLANTED, CHAT, HEALTH, 'upstream refused']) {
      expect(text).not.toContain(seeded)
    }
    const failed = lines(text).filter(
      (l) => l.msg === 'action failed' || l.msg === 'request failed',
    )
    expect(failed.map((l) => l.msg).sort()).toEqual(['action failed', 'request failed'])
    for (const line of failed) {
      expect(line.err).toEqual({ name: 'Error', code: 'E_ZORBULON', status: 502 })
    }
  })

  it('would have logged them whole without errFields (the control)', async () => {
    const file = join(dir, 'logs', 'control.log')
    const log = createLogger({ level: 'info', file, stdout: false, scrubber: new Scrubber() })
    log.error({ err: outsideError() }, 'the old way')
    await flushLogger(log)
    const text = await readFile(file, 'utf8')
    for (const seeded of [PLANTED, CHAT, HEALTH]) expect(text).toContain(seeded)
  })
})
