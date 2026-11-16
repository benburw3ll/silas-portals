// PUT /v1/activity/sample (#510, ADR-0036): only the shell's own `activity` token, core's internal
// call to the PC activity portal, nothing stored with the portal off or paused, and the portal's
// owner-only actions out of reach of automations and other portals. Invented values only.
import { describe, expect, it } from 'vitest'
import { activityPlugin } from '../../../plugins/activity/server/index.ts'
import { freshCause } from '../src/events/cause.ts'
import { PortalSwitches } from '../src/plugins/switches.ts'
import { randomToken, testApp, type TestApp } from './helpers.ts'

// The plugins' clock is the real one here; a sample is stamped with it.
const clock = () => new Date()
const now = clock

/** The portal running, with its home switch on, as the owner leaves it (it ships off). */
async function app(automations = false): Promise<TestApp> {
  const plugin = activityPlugin()
  const t = await testApp({ plugins: [plugin], now, automations })
  await new PortalSwitches(t.db, [plugin], false).set('activity', true)
  return t
}

function tokens(t: TestApp) {
  const make = (name: string, scopes: string[]) => {
    const token = randomToken()
    t.tokens.addEphemeral(token, name, scopes)
    return token
  }
  return {
    shell: make('shell:activity', ['activity']),
    widget: make('widget', ['plugin:activity']),
    every: make('every-plugin', ['plugin:*']),
    scene: make('window:scene', ['scene']),
    bar: make('window:bar', ['commands']),
  }
}

const sample = (t: TestApp, token: string, body: unknown) =>
  t.call('PUT', '/v1/activity/sample', { token, body })

const spanRows = (t: TestApp) =>
  t.db.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'activity_spans'").get()
    ?.n === 0
    ? 0
    : (t.db.sqlite.prepare('SELECT count(*) AS n FROM activity_spans').get()?.n as number)

const body = (exe = 'app-a.exe') => ({
  at: clock().toISOString(),
  exe,
  locked: false,
  idleSeconds: 0,
})

describe('PUT /v1/activity/sample', () => {
  it('takes the activity token alone, and answers what the shell reads next', async () => {
    const t = await app()
    const k = tokens(t)
    for (const token of [k.widget, k.every, k.scene, k.bar, t.admin]) {
      expect((await sample(t, token, body())).status).toBe(403)
    }
    expect(spanRows(t)).toBe(0)
    const res = await sample(t, k.shell, body())
    expect([res.status, await res.json()]).toEqual([200, { collect: true, titles: false }])
    expect(spanRows(t)).toBe(1)
  })

  it('refuses a body that is too big, has an unknown field, or a time far from the clock', async () => {
    const t = await app()
    const k = tokens(t)
    const big = await sample(t, k.shell, { ...body(), title: 'z'.repeat(4000) })
    expect(big.status).toBe(413)
    const extra = await sample(t, k.shell, { ...body(), keys: 'zorb' })
    expect(extra.status).toBe(400)
    const late = await sample(t, k.shell, { ...body(), at: '2030-01-01T00:00:00.000Z' })
    expect([late.status, await late.json()]).toEqual([400, { error: 'bad_time' }])
    expect(spanRows(t)).toBe(0)
  })

  it('with the portal off, calls nothing and answers collect: false', async () => {
    const t = await testApp({ plugins: [], off: [activityPlugin()], now })
    const k = tokens(t)
    const res = await sample(t, k.shell, body())
    expect([res.status, await res.json()]).toEqual([200, { collect: false, titles: false }])
    expect(spanRows(t)).toBe(0)
    // Running, but switched off since core started: off at once, before the restart it brings.
    const running = await app()
    await new PortalSwitches(running.db, [activityPlugin()], false).set('activity', false)
    const later = await sample(running, tokens(running).shell, body())
    expect(await later.json()).toEqual({ collect: false, titles: false })
    expect(spanRows(running)).toBe(0)
  })

  it('with the portal paused, stores nothing and answers collect: false', async () => {
    const t = await app()
    const k = tokens(t)
    const pause = await t.call('POST', '/v1/actions/activity.setPaused', {
      token: k.widget,
      body: { paused: true },
    })
    expect(pause.status).toBe(200)
    const res = await sample(t, k.shell, body())
    expect(await res.json()).toEqual({ collect: false, titles: false })
    expect(spanRows(t)).toBe(0)
  })
})

describe("PC activity's actions", () => {
  it('answers activity.sample over /v1/actions as an unknown action, and no automation may call it', async () => {
    const t = await app(true)
    const k = tokens(t)
    for (const token of [k.widget, t.admin]) {
      const res = await t.call('POST', '/v1/actions/activity.sample', { token, body: body() })
      expect([res.status, await res.json()]).toEqual([404, { error: 'unknown_action' }])
    }
    const saved = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: {
        slug: 'feed',
        title: 'Feed',
        spec: { trigger: { at: '07:00' }, actions: [{ call: 'activity.sample', input: body() }] },
      },
    })
    expect(saved.status).toBe(400)
    expect(JSON.stringify(await saved.json())).toContain(
      'no action \\"activity.sample\\" runs here',
    )
    expect(spanRows(t)).toBe(0)
  })

  it("keeps the owner's actions from automations and other portals, and not from the widget", async () => {
    const t = await app()
    const k = tokens(t)
    const owner = freshCause('http')
    for (const caller of [
      { kind: 'automation' as const, id: 'zorb.auto' },
      { kind: 'plugin' as const, id: 'zorb' },
      { kind: 'nudge' as const, id: 'zorb.ready' },
    ]) {
      for (const [name, input] of [
        ['activity.today', {}],
        ['activity.apps', {}],
        ['activity.saveApp', { label: 'App A', groupId: null, exes: ['app-a.exe'] }],
        ['activity.deleteApp', { id: 'app-00000000' }],
        ['activity.saveGroup', { label: 'Zorbulon focus' }],
        ['activity.deleteGroup', { id: 'grp-00000000' }],
        ['activity.setPaused', { paused: false }],
        ['activity.setSettings', { titles: true }],
        ['activity.forget', {}],
      ] as const) {
        expect(await t.host.call(name, input, { caller, cause: owner })).toMatchObject({
          ok: false,
          error: 'not_allowed',
        })
      }
    }
    const res = await t.call('POST', '/v1/actions/activity.apps', { token: k.widget, body: {} })
    expect(res.status).toBe(200)
  })
})
