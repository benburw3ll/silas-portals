// Silas's memory (#151), with synthetic facts only: the admin routes add, edit, pin, confirm,
// search and forget a fact; secrets, the secret class and card numbers are refused; the caps of
// 1,000 facts and 30 pinned hold; facts age on read; ctx.memory reads only its own portal's
// facts, and none while its memory is off; a memory proposal saves on Approve (as edited) and
// nothing on Reject; export and forget-all, over HTTP and the CLI, on a database opened again.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineManifest, definePlugin, SDK_API_VERSION, uuidv7 } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { memoryFacts } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { aged, MEMORY_RULES, type FactRow, type MemoryFact } from '../src/memory/fact.ts'
import { MemoryStore } from '../src/memory/store.ts'
import { exportMemory, forgetMemory, parseForgetArgs } from '../src/ops/memory.ts'
import { ensureDirs, resolvePaths } from '../src/paths.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { examplePlugin, silentLogger, tempHome, testApp, testConfig } from './helpers.ts'

// Assembled at runtime, so this file never holds a secret-shaped literal.
const FAKE_KEY = 'sk-' + 'ant-' + 'z'.repeat(40)
// A fine-grained GitHub token's shape: github_pat_ and 82 characters.
const FAKE_PAT = 'github_' + 'pat_' + 'Z'.repeat(22) + '_' + 'q'.repeat(59)
const TEXT = 'Zorbulon practice usually runs before the evening glow'

type Json = Record<string, unknown>
const json = async (res: Response): Promise<Json> => (await res.json()) as Json

describe('/v1/memory (#151)', () => {
  it('adds, edits, pins, confirms, searches and forgets a fact, logging no text', async () => {
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (s: string) => void lines.push(s) })
    const t = await testApp({ log })
    const call = (method: string, path: string, body?: unknown) =>
      t.call(method, path, { token: t.admin, ...(body === undefined ? {} : { body }) })

    const add = await call('POST', '/v1/memory', { text: `  ${TEXT}\n`, portal: 'example' })
    expect(add.status).toBe(201)
    const fact = (await json(add)).fact as MemoryFact
    expect(fact).toMatchObject({
      text: TEXT,
      portal: 'example',
      source: 'owner',
      confidence: 1,
      sensitivity: 'general',
      pinned: false,
      proposal: null,
      stale: false,
    })

    const edit = await call('PATCH', `/v1/memory/${fact.id}`, {
      text: 'Zorbulon practice runs before the glow',
      sensitivity: 'health',
    })
    expect((await json(edit)).fact).toMatchObject({
      text: 'Zorbulon practice runs before the glow',
      sensitivity: 'health',
    })
    expect((await json(await call('POST', `/v1/memory/${fact.id}/pin`))).fact).toMatchObject({
      pinned: true,
    })
    expect((await call('POST', `/v1/memory/${fact.id}/confirm`)).status).toBe(200)
    await call('POST', '/v1/memory', { text: 'Quux hums at noon' })

    const pinned = (await json(await call('GET', '/v1/memory?pinned=true'))).facts as MemoryFact[]
    expect(pinned.map((f) => f.id)).toEqual([fact.id])
    const found = (await json(await call('GET', '/v1/memory?q=GLOW%20nothing'))).facts as Json[]
    expect(found.map((f) => f.id)).toEqual([fact.id])
    expect((await json(await call('GET', '/v1/memory?portal=general'))).facts).toHaveLength(1)

    // A portal that isn't on, and an unknown id.
    const off = await call('POST', '/v1/memory', { text: 'Quux', portal: 'zorbulon' })
    expect(off.status).toBe(400)
    expect((await json(off)).error).toBe('unknown_portal')
    expect((await call('POST', `/v1/memory/${uuidv7()}/pin`)).status).toBe(404)

    expect((await call('DELETE', `/v1/memory/${fact.id}`)).status).toBe(200)
    expect((await call('DELETE', `/v1/memory/${fact.id}`)).status).toBe(404)
    expect(await t.memory.count()).toBe(1)
    expect(lines.join('\n')).not.toContain('Zorbulon practice')
    expect(lines.join('\n')).toContain('memory fact added')
  })

  it('refuses secret-shaped text, a stored secret, a card number and the secret class', async () => {
    const t = await testApp()
    await t.secrets.set('example.zorbulon-code', 'quux-glow-7731')
    const tries = [
      { text: `The zorbulon key is ${FAKE_KEY}` },
      { text: `The quux token is ${FAKE_PAT}` },
      { text: 'The quux door code is quux-glow-7731' },
      { text: 'The zorbulon card is 4111 1111 1111 1111' },
      { text: 'Quux likes the evening', sensitivity: 'secret' },
    ]
    for (const body of tries) {
      const res = await t.call('POST', '/v1/memory', { token: t.admin, body })
      expect(res.status).toBe(400)
      const answer = await res.text()
      expect(JSON.parse(answer)).toMatchObject({ error: 'secret' })
      expect(answer).not.toContain(FAKE_KEY)
      expect(answer).not.toContain(FAKE_PAT)
      expect(answer).not.toContain('quux-glow-7731')
    }
    expect(await t.memory.count()).toBe(0)
  })

  it('exports every fact with all its fields, and forget-all leaves none', async () => {
    const t = await testApp()
    await t.memory.add({ text: 'Example glows in the evening', portal: 'example', source: 'owner' })
    await t.memory.add({ text: 'Quux hums at noon', portal: 'general', source: 'owner' })
    const exp = await json(await t.call('GET', '/v1/memory/export', { token: t.admin }))
    expect(exp.count).toBe(2)
    expect(Object.keys((exp.facts as Json[])[0] ?? {}).sort()).toEqual(
      [
        'confidence',
        'createdAt',
        'finding',
        'id',
        'lastConfirmedAt',
        'pinned',
        'portal',
        'proposal',
        'sensitivity',
        'source',
        'text',
        'updatedAt',
      ].sort(),
    )
    const one = await t.call('POST', '/v1/memory/forget-all', {
      token: t.admin,
      body: { portal: 'example' },
    })
    expect(await json(one)).toEqual({ forgot: 1 })
    const all = await t.call('POST', '/v1/memory/forget-all', { token: t.admin, body: {} })
    expect(await json(all)).toEqual({ forgot: 1 })
    expect(await t.memory.count()).toBe(0)
  })
})

describe('the memory store (#151)', () => {
  it('keeps at most 30 pinned and 1,000 facts', async () => {
    const t = await testApp()
    for (let i = 0; i < MEMORY_RULES.maxPinned; i++) {
      await t.memory.add({
        text: `Pinned quux ${String(i)}`,
        portal: 'general',
        source: 'owner',
        pinned: true,
      })
    }
    const extra = { text: 'One pin too many', portal: 'general', source: 'owner' as const }
    await expect(t.memory.add({ ...extra, pinned: true })).rejects.toMatchObject({
      code: 'too_many_pinned',
    })
    const loose = await t.memory.add(extra)
    await expect(t.memory.pin(loose.id, true)).rejects.toMatchObject({ code: 'too_many_pinned' })
    const at = new Date().toISOString()
    const rest = MEMORY_RULES.maxFacts - MEMORY_RULES.maxPinned - 1
    await t.db.orm.insert(memoryFacts).values(
      Array.from({ length: rest }, (_, i) => ({
        id: uuidv7(),
        text: `Zorbulon filler ${String(i)}`,
        portal: 'general',
        source: 'owner' as const,
        confidence: 1,
        sensitivity: 'general' as const,
        createdAt: at,
        lastConfirmedAt: at,
        updatedAt: at,
        pinned: false,
      })),
    )
    expect(await t.memory.count()).toBe(MEMORY_RULES.maxFacts)
    await expect(t.memory.add({ ...extra, text: 'One fact too many' })).rejects.toMatchObject({
      code: 'too_many_facts',
    })
    // A fact said again needs no room: the one kept is confirmed.
    expect(await t.memory.add(extra)).toMatchObject({ id: loose.id })
  })

  it('keeps one fact when the same one is said again, confirmed now (a double submit)', async () => {
    const t = await testApp()
    const post = () => t.call('POST', '/v1/memory', { token: t.admin, body: { text: TEXT } })
    // Two at once, as a double press sends them.
    const [a, b] = await Promise.all([post(), post()])
    expect([a.status, b.status]).toEqual([201, 201])
    const first = (await json(a)).fact as MemoryFact
    expect(((await json(b)).fact as MemoryFact).id).toBe(first.id)
    expect(await t.memory.count()).toBe(1)
    // The same words in another case and spacing are the same fact; another portal's are not.
    const shouted = `  ${TEXT.toUpperCase()}\n`
    const again = await t.memory.add({ text: shouted, portal: 'general', source: 'chat' })
    expect(again).toMatchObject({ id: first.id, text: TEXT, source: 'owner' })
    await t.memory.add({ text: TEXT, portal: 'example', source: 'owner' })
    expect(await t.memory.count()).toBe(2)
    // Said again, a fact gone stale counts as confirmed now, and a pin asked for is given.
    const old = new Date(Date.now() - 1000 * 86_400_000).toISOString()
    await t.db.orm
      .update(memoryFacts)
      .set({ lastConfirmedAt: old })
      .where(eq(memoryFacts.id, first.id))
    expect((await t.memory.get(first.id))?.stale).toBe(true)
    const fresh = await t.memory.add({
      text: TEXT,
      portal: 'general',
      source: 'owner',
      pinned: true,
    })
    expect(fresh).toMatchObject({ id: first.id, stale: false, pinned: true })
    expect(await t.memory.count()).toBe(2)
  })

  it('said again, a fact takes the higher confidence, the owner as source and the stricter class', async () => {
    const t = await testApp()
    const stats = await t.memory.add({
      text: 'Quux hums louder after a long glow',
      portal: 'general',
      source: 'weekly-review',
      confidence: 0.5,
    })
    expect(stats).toMatchObject({
      source: 'weekly-review',
      confidence: 0.5,
      sensitivity: 'general',
    })
    // The owner says the same words with a stricter class: the owner's trust and the class win.
    const owned = await t.memory.add({
      text: 'Quux hums louder after a long glow',
      portal: 'general',
      source: 'owner',
      sensitivity: 'health',
    })
    expect(owned).toMatchObject({
      id: stats.id,
      source: 'owner',
      confidence: 1,
      sensitivity: 'health',
    })
    // Said again with a looser class, or by a weaker source, nothing is loosened or lowered.
    const loose = await t.memory.add({
      text: 'Quux hums louder after a long glow',
      portal: 'general',
      source: 'nudge-stats',
      confidence: 0.6,
      sensitivity: 'general',
    })
    expect(loose).toMatchObject({
      id: stats.id,
      source: 'owner',
      confidence: 1,
      sensitivity: 'health',
    })
    expect(await t.memory.list({ portal: 'general' })).toHaveLength(1)
  })

  it('ages a fact on read: halved at its half-life, stale below the floor unless pinned', () => {
    const now = new Date('2026-06-01T00:00:00Z')
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString()
    const row = (over: Partial<FactRow>): FactRow => ({
      id: uuidv7(),
      text: 'Quux',
      portal: 'general',
      source: 'owner',
      confidence: 1,
      sensitivity: 'general',
      createdAt: daysAgo(400),
      lastConfirmedAt: daysAgo(180),
      updatedAt: daysAgo(180),
      pinned: false,
      proposal: null,
      finding: null,
      ...over,
    })
    expect(aged(row({}), now)).toMatchObject({ effectiveConfidence: 0.5, stale: false })
    const stats = row({ source: 'nudge-stats', confidence: 0.8, lastConfirmedAt: daysAgo(120) })
    expect(aged(stats, now)).toMatchObject({ effectiveConfidence: 0.2, stale: true })
    expect(aged({ ...stats, pinned: true }, now).stale).toBe(false)
  })

  it("gives ctx.memory only its own portal's facts, and none while its memory is off", async () => {
    const zorbulon = definePlugin({
      manifest: defineManifest({
        id: 'zorbulon',
        name: 'Zorbulon',
        version: '0.1.0',
        description: 'A test portal with no master.',
        apiVersion: SDK_API_VERSION,
      }),
    })
    const t = await testApp({ plugins: [examplePlugin, zorbulon] })
    await t.memory.add({
      text: 'Example glows best in the evening',
      portal: 'example',
      source: 'owner',
    })
    await t.memory.add({
      text: 'Zorbulon hums in the evening',
      portal: 'zorbulon',
      source: 'owner',
    })
    await t.memory.add({ text: 'Quux evening fact', portal: 'general', source: 'owner' })
    const memoryOf = (id: string) => t.host.context(id, new AbortController().signal).memory

    // The example's master ships learns.memory off; zorbulon has no master at all.
    expect(await memoryOf('example').list()).toEqual([])
    expect(await memoryOf('zorbulon').search('evening')).toEqual([])

    await t.masters.update(examplePlugin, { memory: true })
    const own = await memoryOf('example').list()
    expect(own.map((f) => f.text)).toEqual(['Example glows best in the evening'])
    expect(Object.keys(own[0] ?? {}).sort()).toEqual(
      ['confidence', 'id', 'lastConfirmedAt', 'pinned', 'stale', 'text'].sort(),
    )
    expect((await memoryOf('example').search('EVENING hums')).map((f) => f.text)).toEqual([
      'Example glows best in the evening',
    ])
    expect(await memoryOf('zorbulon').list()).toEqual([])
  })

  it('saves an approved memory proposal as edited, and nothing for a rejected one', async () => {
    const t = await testApp()
    const propose = (text: string) =>
      t.proposals.propose(
        {
          kind: 'memory',
          from: 'silas',
          portal: 'example',
          title: 'Remember this about the glow',
          why: 'The owner said it twice this week',
          payload: { text, portal: 'example' },
        },
        'silas',
      )
    const declined = await propose('Quux hums at noon')
    await t.proposals.reject(declined.id, 'hub')
    expect(await t.memory.count()).toBe(0)

    const first = await propose('Example glows best in the evening')
    const edited = await t.proposals.edit(
      first.id,
      {
        payload: {
          text: 'Example glows best after dusk',
          portal: 'general',
          sensitivity: 'health',
        },
      },
      'hub',
    )
    expect(t.proposals.changeLine(edited)).toBe(
      'Remember (general, class health): "Example glows best after dusk"',
    )
    expect((await t.proposals.approve(edited.id, 'hub')).state).toBe('approved')
    expect(await t.memory.list()).toEqual([
      expect.objectContaining({
        text: 'Example glows best after dusk',
        portal: 'general',
        sensitivity: 'health',
        source: 'chat',
        confidence: 1,
        proposal: edited.id,
      }),
    ])
    // A secret shape never waits in the inbox.
    await expect(propose(`The zorbulon key is ${FAKE_KEY}`)).rejects.toMatchObject({
      code: 'invalid_proposal',
    })
  })

  it('a rejected memory suggestion is not filed again with the same text', async () => {
    const t = await testApp()
    const fact = (text: string, portal = 'example') => ({
      kind: 'memory',
      from: 'silas',
      portal,
      title: 'Remember this about the quux',
      why: 'The owner mentioned it in passing',
      payload: { text, portal },
    })
    const code = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: unknown) => (e as { code?: string }).code,
      )
    const declined = await t.proposals.propose(fact('Quux hums at noon'), 'silas')
    await t.proposals.reject(declined.id, 'telegram')
    // The same words in another case or spacing, under any portal: refused, and nothing filed.
    expect(await code(t.proposals.propose(fact('  quux HUMS   at Noon '), 'silas'))).toBe(
      'declined_before',
    )
    expect(await code(t.proposals.propose(fact('Quux hums at noon', 'general'), 'silas'))).toBe(
      'declined_before',
    )
    // Another fact is filed.
    const other = await t.proposals.propose(fact('Quux hums at dusk'), 'silas')
    expect(other.state).toBe('pending')
    // The owner's own edit may still say what the owner declined before.
    const edit = { payload: { text: 'Quux hums at noon', portal: 'example' } }
    expect(await code(t.proposals.edit(other.id, edit, 'hub'))).toBe('ok')
    // A declined one of another kind blocks no fact, and that kind may be suggested again.
    const rule = {
      kind: 'rule',
      from: 'portal:example',
      title: 'Dim the zorbulon',
      why: 'It glowed late again',
      payload: { text: 'Zorbulon dims at nine.' },
    }
    await t.proposals.reject((await t.proposals.propose(rule, 'portal')).id, 'hub')
    expect(await code(t.proposals.propose(fact('Zorbulon dims at nine.'), 'silas'))).toBe('ok')
    expect(await code(t.proposals.propose(rule, 'portal'))).toBe('ok')
    expect((await t.proposals.pending()).map((p) => JSON.parse(p.payload) as unknown)).toEqual([
      { text: 'Quux hums at noon', portal: 'example' },
      { text: 'Zorbulon dims at nine.', portal: 'example' },
      { text: 'Zorbulon dims at nine.' },
    ])
  })

  it('a portal is checked only against its own declined suggestions, never one declined elsewhere', async () => {
    const t = await testApp()
    await t.masters.update(examplePlugin, { memory: true })
    const payload = { text: 'Quux hums at noon', portal: 'example' }
    const fromPortal = () =>
      t.host.context('example', new AbortController().signal).proposals.propose({
        kind: 'memory',
        title: 'Remember the quux',
        why: 'The example heard it three noons running',
        payload,
      })
    // Silas files it and the owner declines it: the portal can't tell, and its own is filed.
    const silas = await t.proposals.propose(
      {
        kind: 'memory',
        from: 'silas',
        portal: 'example',
        title: 'Remember the quux',
        why: 'The owner mentioned it in passing',
        payload,
      },
      'silas',
    )
    await t.proposals.reject(silas.id, 'hub')
    const own = await fromPortal()
    expect(own.state).toBe('pending')
    // Its own, once declined, is refused for it.
    await t.proposals.reject(own.id, 'hub')
    await expect(fromPortal()).rejects.toMatchObject({ code: 'declined_before' })
  })

  it("takes a portal's suggested fact only under itself, while its memory is on", async () => {
    const t = await testApp()
    const propose = (portal: string) =>
      t.host.context('example', new AbortController().signal).proposals.propose({
        kind: 'memory',
        title: 'Remember the glow',
        why: 'The example saw it three evenings running',
        payload: { text: 'Example glows best in the evening', portal },
      })
    // The example's master ships learns.memory off.
    await expect(propose('example')).rejects.toMatchObject({
      code: 'invalid_proposal',
      message: expect.stringContaining('memory is off') as unknown,
    })
    await t.masters.update(examplePlugin, { memory: true })
    for (const other of ['zorbulon', 'general']) {
      await expect(propose(other)).rejects.toMatchObject({
        code: 'invalid_proposal',
        message: expect.stringContaining('only under itself') as unknown,
      })
    }
    expect(await t.proposals.store.pending()).toEqual([])

    const own = await propose('example')
    expect(own.state).toBe('pending')
    // The owner's Edit may still move it.
    const moved = await t.proposals.edit(
      own.id,
      { payload: { text: 'Example glows best in the evening', portal: 'general' } },
      'hub',
    )
    expect((await t.proposals.approve(moved.id, 'hub')).state).toBe('approved')
    expect((await t.memory.list()).map((f) => f.portal)).toEqual(['general'])
  })

  it('refuses a stored secret at propose and at edit, so it never waits in the inbox', async () => {
    const t = await testApp()
    await t.secrets.set('example.zorbulon-code', 'quux-glow-7731')
    const input = (text: string) => ({
      kind: 'memory',
      from: 'silas',
      portal: 'example',
      title: 'Remember the quux door',
      why: 'The owner mentioned it',
      payload: { text, portal: 'example' },
    })
    const err: unknown = await t.proposals
      .propose(input('The quux door code is quux-glow-7731'), 'silas')
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'invalid_proposal' })
    expect(JSON.stringify(err) + String(err)).not.toContain('quux-glow-7731')
    expect(await t.proposals.store.pending()).toEqual([])

    const clean = await t.proposals.propose(input('The quux door is blue'), 'silas')
    await expect(
      t.proposals.edit(
        clean.id,
        { payload: { text: 'The quux door code is quux-glow-7731', portal: 'example' } },
        'hub',
      ),
    ).rejects.toMatchObject({ code: 'invalid_proposal' })
    expect((await t.proposals.store.pending()).map((p) => p.id)).toEqual([clean.id])
  })

  it('refuses a fact whose text holds a stored secret with a tab in it', async () => {
    const t = await testApp()
    await t.secrets.set('example.zorbulon-pair', 'quux\tglow-7731')
    await expect(
      t.memory.add({
        text: 'The zorbulon pairing is quux\tglow-7731 tonight',
        portal: 'general',
        source: 'owner',
      }),
    ).rejects.toMatchObject({ code: 'secret' })
    expect(await t.memory.count()).toBe(0)
  })
})

describe('cli memory export and forget (#151)', () => {
  it('exports to a file outside the home, then forgets after the typed word only', async () => {
    const { home, cleanup } = await tempHome()
    const out = await mkdtemp(join(tmpdir(), 'silas-memory-out-'))
    try {
      const config = testConfig(home)
      const paths = resolvePaths(home)
      await ensureDirs(paths)
      const db = openDatabase(paths.db)
      await migrate(db.sqlite, [CORE_MIGRATIONS])
      const store = new MemoryStore({
        db,
        log: silentLogger(),
        secrets: new Scrubber(),
        portals: () => ['example'],
      })
      await store.add({ text: 'Example glows in the evening', portal: 'example', source: 'owner' })
      await store.add({ text: 'Quux hums at noon', portal: 'general', source: 'owner' })
      await store.add({
        text: 'Zorbulon is pinned',
        portal: 'general',
        source: 'owner',
        pinned: true,
      })
      db.close()

      // A fresh connection, as after a restart, sees all three.
      const file = join(out, 'memory.json')
      expect(await exportMemory(config, file)).toEqual({ file, count: 3 })
      const saved = JSON.parse(await readFile(file, 'utf8')) as { facts: FactRow[] }
      expect(saved.facts.map((f) => f.text).sort()).toEqual([
        'Example glows in the evening',
        'Quux hums at noon',
        'Zorbulon is pinned',
      ])
      await expect(exportMemory(config, join(home, 'memory.json'))).rejects.toThrow(
        /inside the data home/,
      )

      expect(parseForgetArgs(['--all', '--portal', 'example'])).toEqual({ portal: 'example' })
      expect(() => parseForgetArgs(['--portal', 'example'])).toThrow(/--all/)
      expect(await forgetMemory(config, { portal: null }, () => Promise.resolve('no'))).toBeNull()
      const ask = (answer: string) => () => Promise.resolve(answer)
      expect(await forgetMemory(config, { portal: 'example' }, ask('forget'))).toBe(1)
      expect(await forgetMemory(config, { portal: null }, ask(' forget\n'))).toBe(2)
      let asked = false
      const never = () => {
        asked = true
        return Promise.resolve('forget')
      }
      expect(await forgetMemory(config, { portal: null }, never)).toBe(0)
      expect(asked).toBe(false)
    } finally {
      await rm(out, { recursive: true, force: true })
      await cleanup()
    }
  })
})
