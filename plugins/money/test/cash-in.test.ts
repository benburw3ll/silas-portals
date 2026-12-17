// Cash in from Telegram (ADR-0096), run as core runs it (ADR-0014): the claim, the one call to
// the money site, Undo and Try again. A fake site, invented amounts, no network and no AI.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { Recent } from '../contract.ts'
import { moneyPlugin } from '../server/index.ts'
import { cashIn } from '../server/schema.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')
const CONNECTION = JSON.stringify({
  url: 'https://money.example.test',
  clientId: 'hub-client',
  clientSecret: 'not-a-real-secret',
})

type Answer = 'ok' | 'signin' | 'bad' | 'missing' | 'down'

/** A money site that keeps entries by id, and answers as told. */
function fakeSite() {
  const entries = new Map<string, { amount: number; date: string }>()
  const calls: { method: string; url: string; init: RequestInit }[] = []
  /** While set, the site answers only once it resolves: a call still in flight. */
  const site = { answer: 'ok' as Answer, entries, calls, hold: null as Promise<void> | null }
  const http: typeof fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input)
    calls.push({ method: init.method ?? 'GET', url, init })
    if (site.hold !== null) await site.hold
    if (site.answer === 'down') return Promise.reject(new TypeError('fetch failed'))
    if (site.answer === 'signin')
      return Promise.resolve(
        new Response(null, { status: 302, headers: { location: 'https://x' } }),
      )
    if (site.answer === 'bad')
      return Promise.resolve(Response.json({ error: 'no' }, { status: 400 }))
    const body = JSON.parse(init.body as string) as { id: string; amount: number; date: string }
    if (init.method === 'DELETE') {
      if (site.answer === 'missing' || !entries.delete(body.id))
        return Promise.resolve(Response.json({ error: 'Entry not found.' }, { status: 404 }))
    } else entries.set(body.id, { amount: body.amount, date: body.date })
    return Promise.resolve(Response.json({ ok: true }))
  }
  return { site, http }
}

function setup(opts: { connection?: string | null } = {}) {
  const { site, http } = fakeSite()
  const plugin = moneyPlugin({ fetch: http })
  const stored = opts.connection === undefined ? CONNECTION : opts.connection
  const f = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    secrets: new Map(stored === null ? [] : [['connection', stored]]),
    owner: { timeZone: 'Europe/Madrid' },
  })
  const command = plugin.commands[0]
  if (command === undefined) throw new Error('no /cashin')
  const run = (arg: string) => command.run(arg, f.ctx)
  /** A whole message: claimed and run, or null when it goes to Silas. */
  const say = async (text: string) => {
    const arg = (await command.claim?.(text, f.ctx)) ?? null
    return arg === null ? null : await run(arg)
  }
  /** Presses a reply's button by its words. */
  const press = async (reply: Awaited<ReturnType<typeof run>> | null, text: string) => {
    const button = (reply?.buttons ?? []).flat().find((b) => b.text === text)
    if (button === undefined) throw new Error(`no ${text} button`)
    expect(new TextEncoder().encode(`wb:${button.command}`).length).toBeLessThanOrEqual(64)
    return await run(button.command.replace('/cashin ', ''))
  }
  const list = async () => Recent.parse(await plugin.actions[0]?.run({ limit: 20 }, f.ctx))
  return { plugin, site, f, run, say, press, list }
}

describe('a message that is only a dollar amount', () => {
  it('is added to the money site as cash in for the owner’s day, with Undo', async () => {
    const t = setup()
    const reply = await t.say('$250')
    expect(reply?.text).toBe('💵 Cash in: **$250.00**, added for today.')
    expect([...t.site.entries.values()]).toEqual([{ amount: 25_000, date: '2026-03-05' }])
    const call = t.site.calls[0]
    expect(call?.method).toBe('POST')
    expect(call?.url).toBe('https://money.example.test/api/cash-in')
    expect(call?.init.redirect).toBe('manual')
    expect(call?.init.headers).toMatchObject({ 'cf-access-client-id': 'hub-client' })
    expect((await t.list()).entries).toMatchObject([{ cents: 25_000, state: 'sent' }])
    // The named event says that one was added, never how much.
    const added = t.f.emitted.filter((e) => e.topic === 'money.cashAdded')
    expect(added).toHaveLength(1)
    expect(Object.keys(added[0]?.payload as object).sort()).toEqual(['at', 'day', 'id'])
    expect(await t.plugin.knows?.dailyLine('2026-03-05', t.f.ctx)).toBe('Cash in: $250.00.')
  })

  it.each([
    ['$1,200.50', 120_050],
    ['$ 35', 3_500],
    ['  $7.5 ', 750],
    ['$0.99', 99],
  ])('reads %s as cents', async (text, cents) => {
    const t = setup()
    await t.say(text)
    expect([...t.site.entries.values()].map((e) => e.amount)).toEqual([cents])
  })

  it.each(['250', '$250 for lunch', 'under $250', '$4 $5', '-$20', '$1,20', '$4.205', '$', 'hi'])(
    'leaves %s to Silas',
    async (text) => {
      const t = setup()
      expect(await t.say(text)).toBeNull()
    },
  )

  it('adds nothing for zero or a slipped finger', async () => {
    const t = setup()
    expect((await t.say('$0'))?.text).toContain('Nothing added')
    expect((await t.say('$25000000'))?.text).toContain('at most $1,000,000.00')
    expect(t.site.calls).toEqual([])
    expect((await t.list()).entries).toEqual([])
  })
})

describe('when the site doesn’t take it', () => {
  it('keeps it, and Try again sends the same id, so it counts once', async () => {
    const t = setup()
    t.site.answer = 'down'
    const failed = await t.say('$55')
    expect(failed?.text).toContain("may not be added: I couldn't hear back")
    expect((await t.list()).entries).toMatchObject([{ cents: 5_500, state: 'waiting' }])
    expect((await t.list()).monthCents).toBe(0)
    t.site.answer = 'ok'
    expect((await t.press(failed, 'Try again')).text).toContain('added for today')
    expect((await t.press(failed, 'Try again')).text).toContain('is added already')
    expect(t.site.entries.size).toBe(1)
    const ids = t.site.calls.map((c) => (JSON.parse(c.init.body as string) as { id: string }).id)
    expect(new Set(ids).size).toBe(1)
    expect((await t.list()).monthCents).toBe(5_500)
  })

  it('finishes the one a restart cut off, then adds the next as its own', async () => {
    const t = setup()
    // Core stopped in the middle of the call 10 s ago: the site has it, and the row never heard.
    // However young, a row no call of this process holds is a cut-off one (#1494).
    const at = new Date(NOW.getTime() - 10_000).toISOString()
    const id = '019cbe0a-0000-7000-8000-000000000001'
    const row = { id, amountCents: 5_500, currency: 'USD', day: '2026-03-05' }
    await t.f.ctx.db
      .insert(cashIn)
      .values({ ...row, state: 'waiting', createdAt: at, updatedAt: at })
    t.site.entries.set(id, { amount: 5_500, date: '2026-03-05' })
    expect((await t.say('$55'))?.text).toContain('the one a restart cut off')
    expect([...t.site.entries.keys()]).toEqual([id])
    expect((await t.say('$55'))?.text).toBe('💵 Cash in: **$55.00**, added for today.')
    expect(t.site.entries.size).toBe(2)
  })

  it('adds the same amount twice when the first is still being sent, under two ids', async () => {
    const t = setup()
    let answer = (): void => undefined
    t.site.hold = new Promise<void>((resolve) => {
      answer = resolve
    })
    const first = t.say('$55')
    // The first call waits on the site: its row is kept and waiting, yet no restart cut it off.
    while (t.site.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    t.site.hold = null
    expect((await t.say('$55'))?.text).toBe('💵 Cash in: **$55.00**, added for today.')
    answer()
    expect((await first)?.text).toBe('💵 Cash in: **$55.00**, added for today.')
    expect(t.site.entries.size).toBe(2)
    const ids = t.site.calls.map((c) => (JSON.parse(c.init.body as string) as { id: string }).id)
    expect(new Set(ids).size).toBe(2)
  })

  it('reads a sign-in page as a refused connection, and says so in its state', async () => {
    const t = setup()
    t.site.answer = 'signin'
    expect((await t.say('$55'))?.text).toContain('refused the stored connection')
    expect(await t.plugin.status?.(t.f.ctx)).toMatchObject({ state: 'failing' })
    t.site.answer = 'bad'
    expect((await t.say('$55'))?.text).toContain("didn't accept it")
  })

  it('asks for the connection, and keeps nothing, until one is stored', async () => {
    for (const connection of [null, 'not json', '{"url":"http://money.example.test"}']) {
      const t = setup({ connection })
      expect((await t.say('$55'))?.text).toContain('cli secrets set money.connection')
      expect(await t.plugin.status?.(t.f.ctx)).toMatchObject({ state: 'needs-setup' })
      expect(t.site.calls).toEqual([])
      await expect(t.list()).rejects.toMatchObject({ code: 'not_set_up' })
    }
  })
})

describe('Undo', () => {
  it('takes it off the site once', async () => {
    const t = setup()
    const reply = await t.say('$20')
    expect((await t.press(reply, 'Undo')).text).toContain('Undone')
    expect(t.site.entries.size).toBe(0)
    expect((await t.press(reply, 'Undo')).text).toContain('was undone already')
    expect((await t.list()).entries).toMatchObject([{ state: 'undone' }])
    expect((await t.list()).monthCents).toBe(0)
  })

  it('settles one that never arrived, and keeps one the site couldn’t undo', async () => {
    const t = setup()
    t.site.answer = 'down'
    const failed = await t.say('$20')
    expect((await t.press(failed, 'Undo')).text).toContain("isn't undone")
    t.site.answer = 'missing'
    expect((await t.press(failed, 'Undo')).text).toContain('Undone')
  })
})

describe('the rail’s line', () => {
  it('says what waits, then the day’s cash in, then the month’s', async () => {
    const t = setup()
    const line = async () => await t.plugin.glance?.('line', t.f.ctx)
    expect(await line()).toBeNull()
    await t.f.ctx.db.insert(cashIn).values({
      id: 'earlier',
      amountCents: 4_000,
      currency: 'USD',
      day: '2026-03-02',
      state: 'sent',
      createdAt: '2026-03-02T12:00:00.000Z',
      updatedAt: '2026-03-02T12:00:00.000Z',
    })
    expect(await line()).toMatchObject({ value: 'Cash in this month: $40.00', tone: 'neutral' })
    await t.say('$20')
    expect(await line()).toMatchObject({ value: 'Cash in: $20.00.' })
    t.site.answer = 'down'
    await t.say('$30')
    expect(await line()).toMatchObject({ value: '$30.00 not confirmed', tone: 'warn' })
  })
})

describe('/cashin alone', () => {
  it('lists the last ones, with a button for one that waits', async () => {
    const t = setup()
    expect((await t.run('')).text).toContain('No cash in sent yet')
    await t.say('$20')
    t.site.answer = 'down'
    await t.say('$30')
    const reply = await t.run('')
    expect(reply.text).toContain('- 2026-03-05: $30.00, not confirmed\n- 2026-03-05: $20.00')
    expect(reply.buttons?.flat().map((b) => b.text)).toEqual(['Try $30.00 again'])
  })
})
