import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ActionError,
  answering,
  defineAction,
  defineEvent,
  defineJob,
  defineManifest,
  EventId,
  namedEventProblems,
  ownerOf,
  SDK_API_VERSION,
  sizesProblems,
  tabOfProblems,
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

  it('refuses a hubOnly action that Silas or an automation could run (#75)', () => {
    const base = { name: 'a.signIn', description: 'x', input: z.object({}), output: z.object({}) }
    expect(() => defineAction({ ...base, hubOnly: true })).toThrow(/hubOnly/)
    expect(() => defineAction({ ...base, hubOnly: true, tool: false })).toThrow(/hubOnly/)
    expect(() => defineAction({ ...base, hubOnly: true, automatable: false })).toThrow(/hubOnly/)
    expect(defineAction({ ...base, hubOnly: true, tool: false, automatable: false }).hubOnly).toBe(
      true,
    )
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

  it("answers a command's refusal as its reply, and throws anything else on (DC-22)", async () => {
    const refused = () => Promise.reject(new ActionError('no_list', 'That list is gone.'))
    await expect(answering(refused)).resolves.toEqual({ text: '⚠️ That list is gone.' })
    await expect(answering(() => Promise.resolve({ text: 'ok' }))).resolves.toEqual({
      text: 'ok',
    })
    await expect(answering(() => Promise.reject(new Error('bug')))).rejects.toThrow('bug')
  })
})

describe('named events (ADR-0026)', () => {
  const problems = (payload: z.ZodType) =>
    namedEventProblems(defineEvent({ topic: 'notes.added', description: 'x', payload }))

  it('takes ids, numbers, switches, enums, dates and times, each nullable or optional', () => {
    const ok = z.object({
      id: EventId.nullable(),
      count: z.int().min(0),
      share: z.number().optional(),
      done: z.boolean(),
      kind: z.enum(['a', 'b']),
      one: z.literal('x'),
      day: z.iso.date(),
      at: z.iso.datetime(),
      from: z.iso.time(),
    })
    expect(problems(ok)).toEqual([])
  })

  it.each<[string, z.ZodType]>([
    ['plain text', z.string()],
    ['lowercase text', z.string().lowercase()],
    ['a regex of its own', z.string().regex(/^.*$/)],
    ['text that includes a word', z.string().includes('a')],
    ['an email', z.email()],
    ['a URL', z.url()],
    ['a list', z.array(z.int())],
    ['an object', z.object({ n: z.int() })],
  ])('refuses %s', (_, field) => {
    expect(problems(z.object({ field }))).toEqual([
      expect.stringMatching(/"field" is free text, a list or an object$/),
    ])
  })

  it('refuses a payload that keeps fields outside its schema', () => {
    const closed = /must be a plain z\.object\(\): no z\.looseObject\(\) or \.catchall\(\)$/
    expect(problems(z.looseObject({ n: z.int() }))).toEqual([expect.stringMatching(closed)])
    expect(problems(z.object({ n: z.int() }).catchall(z.int()))).toEqual([
      expect.stringMatching(closed),
    ])
  })
})

describe('sizes (ADR-0069)', () => {
  const fine = { compact: { width: 360 }, wide: { width: 656, height: 760 }, tile: 1 } as const

  it('takes a compact width, a wide pane and a tile of 1 or 2', () => {
    expect(sizesProblems(undefined)).toEqual([])
    expect(sizesProblems(fine)).toEqual([])
    expect(sizesProblems({ ...fine, wide: { width: 1600, height: 1000 }, tile: 2 })).toEqual([])
  })

  it('names the field that is out of bounds', () => {
    expect(sizesProblems({ ...fine, compact: { width: 657 } })).toEqual([
      expect.stringContaining('sizes.compact.width'),
    ])
    expect(sizesProblems({ ...fine, wide: { width: 640, height: 1001 } })).toEqual([
      expect.stringContaining('sizes.wide.width'),
      expect.stringContaining('sizes.wide.height'),
    ])
    expect(sizesProblems({ ...fine, tile: 3 as 1 })).toEqual(['sizes.tile must be 1 or 2'])
    expect(sizesProblems({ tile: 1 } as never)).toHaveLength(3)
  })

  it('stops a manifest whose sizes are wrong', () => {
    expect(() =>
      defineManifest({
        id: 'zorb',
        name: 'Zorb',
        version: '0.1.0',
        description: 'x',
        apiVersion: SDK_API_VERSION,
        sizes: { ...fine, compact: { width: 12.5 } },
      }),
    ).toThrow(/sizes\.compact\.width/)
  })
})

describe('tabOf (ADR-0068 decision 7)', () => {
  const zorb = (tabOf: string) => ({
    id: 'zorb',
    name: 'Zorb',
    version: '0.1.0',
    description: 'x',
    apiVersion: SDK_API_VERSION,
    tabOf,
  })

  it("takes another portal's id, and refuses its own or one that is no id", () => {
    expect(tabOfProblems('zorb', undefined)).toEqual([])
    expect(defineManifest(zorb('quaxle')).tabOf).toBe('quaxle')
    expect(() => defineManifest(zorb('zorb'))).toThrow(/tabOf names the portal itself/)
    expect(() => defineManifest(zorb('Quaxle Lamp'))).toThrow(/tabOf must be a portal id/)
  })
})
