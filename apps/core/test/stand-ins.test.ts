// Synthetic stand-in portals (#395): listings of the example for the scene's 20-portal runs. They
// list and answer glance views from memory, have no actions, switches or data of their own, and
// never shadow a real plugin. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SCENE } from '../src/auth/scopes.ts'
import { MAX_STAND_INS, STAND_IN_SENTENCE, standIns } from '../src/plugins/stand-ins.ts'
import { examplePlugin, tempHome, testApp, type TestApp } from './helpers.ts'

let t: TestApp
let cleanup: () => Promise<void>
const stands = standIns(11, new Set(['example']))

beforeEach(async () => {
  const home = await tempHome()
  cleanup = home.cleanup
  t = await testApp({ plugins: [examplePlugin], standIns: stands, blobsDir: `${home.home}/blobs` })
})

afterEach(async () => {
  await cleanup()
})

describe('the stand-ins', () => {
  it('are example-02 onwards, none without the example, and never a compiled-in id', () => {
    expect(stands.map((s) => s.id)).toEqual(
      Array.from({ length: 11 }, (_, i) => `example-${String(i + 2).padStart(2, '0')}`),
    )
    expect(standIns(5, new Set(['zorbulon']))).toEqual([])
    const skipped = standIns(2, new Set(['example']), new Set(['example', 'example-02']))
    expect(skipped.map((s) => s.id)).toEqual(['example-03', 'example-04'])
    expect(standIns(99, new Set(['example']))).toHaveLength(MAX_STAND_INS)
  })

  it('list to the scene with a widget, and every fifth has one view of each shape', async () => {
    const scene = (await t.tokens.create('stand-in-test', [SCENE])).token
    const res = await t.call('GET', '/v1/plugins', { token: scene })
    const { plugins } = (await res.json()) as {
      plugins: { id: string; widget: boolean; scene: { glance: { shape: string }[] } }[]
    }
    expect(plugins).toHaveLength(12)
    const five = plugins.find((p) => p.id === 'example-05')
    expect(five?.scene.glance.map((v) => v.shape)).toEqual([
      'line',
      'still',
      'graph',
      'due',
      'rings',
    ])
    const two = plugins.find((p) => p.id === 'example-02')
    expect([two?.widget, two?.scene.glance.map((v) => v.shape)]).toEqual([true, ['line']])
    for (const [path, shape] of [
      ['/v1/portals/example-02/glance/line', 'line'],
      ['/v1/portals/example-05/glance/week', 'graph'],
      ['/v1/portals/example-05/glance/next', 'due'],
    ] as const) {
      const answer = (await (await t.call('GET', path, { token: scene })).json()) as {
        shape: string
      }
      expect(answer.shape).toBe(shape)
    }
    expect(
      (await t.call('GET', '/v1/portals/example-02/glance/next', { token: scene })).status,
    ).toBe(404)
  })

  it('every third says a sentence-length line, as a daily line reads (#749)', async () => {
    const scene = (await t.tokens.create('stand-in-test', [SCENE])).token
    const lineOf = async (id: string) => {
      const res = await t.call('GET', `/v1/portals/${id}/glance/line`, { token: scene })
      return ((await res.json()) as { payload: { value: string; state: string } }).payload
    }
    expect(await lineOf('example-02')).toEqual({
      value: 'Example 02',
      state: 'Ready',
      tone: 'neutral',
    })
    expect(await lineOf('example-03')).toEqual({
      value: STAND_IN_SENTENCE,
      state: '',
      tone: 'neutral',
    })
    // Sentence-length: words with spaces, over 40 characters, inside the glance text cap.
    expect(STAND_IN_SENTENCE.split(' ').length).toBeGreaterThan(6)
    expect(STAND_IN_SENTENCE.length).toBeGreaterThan(40)
    expect(STAND_IN_SENTENCE.length).toBeLessThanOrEqual(80)
  })

  it("have no actions, no switch, and their own scope reaches nothing of the example's", async () => {
    const own = (await t.tokens.create('stand-in-test', ['plugin:example-02'])).token
    const call = await t.call('POST', '/v1/actions/example.listNotes', { token: own, body: {} })
    expect(call.status).toBe(403)
    expect((await t.call('GET', '/v1/portals/example/glance/today', { token: own })).status).toBe(
      403,
    )
    const missing = await t.call('POST', '/v1/actions/example-02.listNotes', {
      token: own,
      body: {},
    })
    expect(missing.status).toBe(404)
    const res = await t.call('GET', '/v1/plugins/switches', { token: t.admin })
    const { plugins } = (await res.json()) as { plugins: { id: string }[] }
    expect(plugins.map((p) => p.id)).toEqual(['example'])
    const patch = await t.call('PATCH', '/v1/plugins/switches/example-02', {
      token: t.admin,
      body: { on: false },
    })
    expect(patch.status).toBe(404)
  })
})
