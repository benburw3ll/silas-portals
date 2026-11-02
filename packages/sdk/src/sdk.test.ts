import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ActionError,
  defineAction,
  defineEvent,
  defineJob,
  defineManifest,
  ownerOf,
  SDK_API_VERSION,
} from './index.ts'

const action = (name: string) =>
  defineAction({ name, description: 'test', input: z.object({}), output: z.object({}) })

describe('names', () => {
  it.each(['weight.log', 'hue-lights.setScene', 'legacy.hue_set'])('accepts %s', (name) => {
    expect(action(name).name).toBe(name)
  })

  it.each([
    'log',
    'Weight.log',
    'weight.Log',
    'weight.log.extra',
    'weight-.log',
    'weight.',
    'a.' + 'b'.repeat(63),
  ])('rejects %j', (name) => {
    expect(() => action(name)).toThrow(/<plugin>\.<name>/)
  })

  it('finds the plugin id of a name', () => {
    expect(ownerOf('hue-lights.setScene')).toBe('hue-lights')
    expect(ownerOf('nodot')).toBe('nodot')
  })

  it('checks plugin ids', () => {
    const manifest = (id: string) =>
      defineManifest({ id, name: 'x', version: '0.1.0', description: 'x', apiVersion: 1 })
    expect(manifest('hue-lights').id).toBe('hue-lights')
    for (const bad of ['Hue', 'hue_lights', '-hue', '']) expect(() => manifest(bad)).toThrow()
  })
})

describe('defaults', () => {
  it('makes actions read-only tools with a 30 s limit', () => {
    expect(action('a.b')).toMatchObject({ mutates: false, tool: true, timeoutMs: 30_000 })
  })

  it('retains events unless told not to', () => {
    const payload = z.object({})
    expect(defineEvent({ topic: 'a.b', description: 'x', payload }).retain).toBe(true)
    expect(defineEvent({ topic: 'a.c', description: 'x', payload, retain: false }).retain).toBe(
      false,
    )
  })

  it('catches jobs up and wraps synchronous ones in a promise', async () => {
    let ran = 0
    const job = defineJob({
      name: 'a.job',
      description: 'x',
      schedule: '* * * * *',
      run: () => {
        ran++
      },
    })
    expect(job).toMatchObject({ catchUp: true, timeoutMs: 600_000 })
    await job.run({} as never)
    expect(ran).toBe(1)
  })

  it('gives expected errors a code and an HTTP status', () => {
    const err = new ActionError('no_bridge', 'No Hue bridge is paired.', 503)
    expect(err).toMatchObject({ name: 'ActionError', code: 'no_bridge', status: 503 })
    expect(new ActionError('x', 'y').status).toBe(422)
    expect(SDK_API_VERSION).toBe(1)
  })
})
