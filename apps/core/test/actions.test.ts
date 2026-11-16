import { beforeEach, describe, expect, it } from 'vitest'
import { examplePlugin, TEST_HOST, testApp, type TestApp } from './helpers.ts'

let t: TestApp
let widget: string
let other: string
beforeEach(async () => {
  t = await testApp()
  widget = (await t.tokens.create('widget:example', ['plugin:example'])).token
  other = (await t.tokens.create('widget:usage', ['plugin:usage'])).token
})

describe('GET /v1/actions', () => {
  it("lists the actions a token's scopes cover, with their JSON Schemas", async () => {
    const res = await t.call('GET', '/v1/actions', { token: widget })
    expect(res.status).toBe(200)
    const { actions } = (await res.json()) as { actions: Record<string, unknown>[] }
    expect(actions.map((a) => a.name)).toEqual([
      'example.echo',
      'example.convert',
      'example.ask',
      'example.addNote',
      'example.notes',
      'example.nudge',
      'example.fakeCue',
      'example.fakeLock',
      'example.fakeUnlock',
    ])
    expect(actions[0]).toMatchObject({
      mutates: false,
      tool: true,
      input: { type: 'object', required: ['text'] },
      output: { type: 'object', properties: { text: { type: 'string' } } },
    })

    const none = await t.call('GET', '/v1/actions', { token: other })
    expect(await none.json()).toEqual({ actions: [] })
  })

  it('needs a token', async () => {
    expect((await t.call('GET', '/v1/actions')).status).toBe(401)
  })
})

describe('GET /v1/plugins', () => {
  it("lists the loaded plugins a token's scopes cover, and which have a widget", async () => {
    const res = await t.call('GET', '/v1/plugins', { token: t.admin })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      plugins: [
        {
          id: 'example',
          name: expect.any(String) as string,
          version: expect.any(String) as string,
          description: expect.any(String) as string,
          widget: true,
          // Its orb and glance views (#388).
          scene: expect.objectContaining({ glyph: 'generic' }) as unknown,
        },
      ],
    })

    // A plugin on an unofficial API says so.
    const note = 'It uses an unofficial API.'
    const odd = await testApp({
      plugins: [{ ...examplePlugin, manifest: { ...examplePlugin.manifest, experimental: note } }],
    })
    const listed = await odd.call('GET', '/v1/plugins', { token: odd.admin })
    expect(await listed.json()).toMatchObject({ plugins: [{ id: 'example', experimental: note }] })
    // The hub's Assistant page shows it with the plugin's tools.
    const group = (await odd.assistant.view()).groups.find((g) => g.key === 'example')
    expect(group?.experimental).toBe(note)
    expect((await odd.assistant.view()).system).not.toContain(note)

    const own = await t.call('GET', '/v1/plugins', { token: widget })
    expect(((await own.json()) as { plugins: unknown[] }).plugins).toHaveLength(1)
    const none = await t.call('GET', '/v1/plugins', { token: other })
    expect(await none.json()).toEqual({ plugins: [] })
    expect((await t.call('GET', '/v1/plugins')).status).toBe(401)
  })
})

describe('POST /v1/actions/:name', () => {
  it('runs the action and returns its output', async () => {
    const res = await t.call('POST', '/v1/actions/example.echo', {
      token: widget,
      body: { text: 'hi', times: 2 },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ output: { text: 'hi hi' } })
  })

  it('answers bad input with 400 and the zod issues', async () => {
    const res = await t.call('POST', '/v1/actions/example.convert', { token: widget })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] }
    expect(body.error).toBe('invalid_input')
    expect(body.issues.map((i) => i.path[0])).toEqual(['value', 'from', 'to'])
  })

  it('answers a body that is not JSON with 400', async () => {
    const res = await t.app.request(`http://${TEST_HOST}/v1/actions/example.echo`, {
      method: 'POST',
      headers: { authorization: `Bearer ${widget}`, 'content-type': 'application/json' },
      body: '{not json',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_json' })
  })

  it('passes expected errors on', async () => {
    const res = await t.call('POST', '/v1/actions/example.echo', {
      token: widget,
      body: { text: '   ' },
    })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'blank_text',
      message: 'The text is only whitespace.',
    })
  })

  it("refuses other plugins' tokens before saying whether the action exists", async () => {
    for (const name of ['example.echo', 'example.nope']) {
      const res = await t.call('POST', `/v1/actions/${name}`, { token: other, body: {} })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden', scope: 'plugin:example' })
    }
    const unknown = await t.call('POST', '/v1/actions/example.nope', { token: t.admin, body: {} })
    expect(unknown.status).toBe(404)
  })
})

describe('/v1/jobs', () => {
  it('lists jobs and runs one on demand, for admins only', async () => {
    expect((await t.call('GET', '/v1/jobs', { token: widget })).status).toBe(403)

    const list = await t.call('GET', '/v1/jobs', { token: t.admin })
    expect(await list.json()).toMatchObject({
      jobs: [{ name: 'example.heartbeat', schedule: '*/10 * * * *', running: false }],
    })

    const beats: unknown[] = []
    t.bus.subscribe(['example.heartbeat'], (e) => beats.push(e.payload))
    const run = await t.call('POST', '/v1/jobs/example.heartbeat/run', { token: t.admin })
    expect(run.status).toBe(202)
    await t.scheduler.idle()
    expect(beats).toHaveLength(1)

    const after = (await (await t.call('GET', '/v1/jobs', { token: t.admin })).json()) as {
      jobs: { lastStatus: string }[]
    }
    expect(after.jobs[0]?.lastStatus).toBe('ok')
    expect((await t.call('POST', '/v1/jobs/nope/run', { token: t.admin })).status).toBe(404)
  })
})
