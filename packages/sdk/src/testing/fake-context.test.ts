// fakeContext's secrets, blobs and loopback behave like core's: the same checks, and records a
// test can read back.
import { describe, expect, it } from 'vitest'
import { IMAGE_BLOB_TYPES, sniffBlobType, sniffImageType } from '../blobs.ts'
import type { PluginContext } from '../context.ts'
import type { DataEntry, DataUnit } from '../data-catalog.ts'
import { fakeContext } from './fake-context.ts'

const ascii = (text: string) => Array.from(new TextEncoder().encode(text))
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

describe('sniffImageType', () => {
  it.each([
    [[0xff, 0xd8, 0xff, 0xe1], 'image/jpeg'],
    [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'],
    [ascii('GIF89a'), 'image/gif'],
    [ascii('RIFF....WEBP'), 'image/webp'],
    [ascii('RIFF....WAVE'), null],
    [[0x25, 0x50, 0x44, 0x46], null],
    [[], null],
  ])('%j is %s', (bytes, type) => {
    expect(sniffImageType(new Uint8Array(bytes))).toBe(type)
  })
})

describe('sniffBlobType', () => {
  it('takes an ISO-BMFF ftyp box as MP4, unless its brand is a still image (HEIC)', () => {
    const box = (brand: string) => new Uint8Array([0, 0, 0, 0x18, ...ascii(`ftyp${brand}`), 0])
    expect(sniffBlobType(box('isom'))).toBe('video/mp4')
    expect(sniffBlobType(box('heic'))).toBeNull()
  })
})

describe('fakeContext', () => {
  it('keeps secrets in a map', async () => {
    const write = fakeContext({ secrets: new Map([['tokens', 'a']]) })
    expect(
      await write.ctx.secrets.rotate('tokens', (old) => Promise.resolve(`${String(old)}b`)),
    ).toBe('ab')
    expect(write.secrets.get('tokens')).toBe('ab')
    await expect(write.ctx.secrets.get('Bad Name')).rejects.toThrow(/not a valid/)
  })

  it('keeps blobs by their SHA-256, images and MP4s only', async () => {
    const { ctx, blobs } = fakeContext()
    const info = await ctx.blobs.put(PNG)
    expect(info).toMatchObject({ type: 'image/png', bytes: PNG.length })
    expect(info.id).toMatch(/^[0-9a-f]{64}$/)
    expect(blobs.get(info.id)).toBe(PNG)
    expect((await ctx.blobs.get(info.id))?.data).toBe(PNG)
    await expect(ctx.blobs.put(new Uint8Array([1, 2]))).rejects.toMatchObject({ status: 400 })

    const mp4 = new Uint8Array([0, 0, 0, 0x18, ...ascii('ftypisom'), 1, 2, 3])
    expect((await ctx.blobs.put(mp4)).type).toBe('video/mp4')
    await expect(ctx.blobs.put(mp4, { types: IMAGE_BLOB_TYPES })).rejects.toMatchObject({
      code: 'invalid_blob',
      message: 'Only JPEG, PNG, GIF and WebP images can be kept.',
    })
  })

  it('plays the provider for a loopback sign-in', async () => {
    const { ctx, opened } = fakeContext({ loopback: () => ({ code: 'abc' }) })
    const result = await ctx.loopback.receive({
      port: 8767,
      path: '/callback',
      url: (state) => `https://sign-in.example/?state=${state}`,
      handle: (q) => Promise.resolve({ ok: true, message: q.get('code') ?? '' }),
    })
    expect(result).toEqual({ ok: true, message: 'abc' })
    expect(opened).toEqual(['https://sign-in.example/?state=fake-state'])

    const nobody = fakeContext({ loopback: () => null })
    await expect(
      nobody.ctx.loopback.receive({
        port: 8767,
        path: '/callback',
        url: () => 'https://sign-in.example/',
        handle: () => Promise.resolve({ ok: true, message: '' }),
      }),
    ).rejects.toMatchObject({ code: 'timeout' })
  })
})

describe('ctx.browser in fakeContext (ADR-0052)', () => {
  it('answers a fetch and a drawn read apart, and checks a drawn read’s selectors', async () => {
    const empty = '<div class="card"></div>'
    const full = '<div class="card">Zorbulon lamp</div>'
    const f = fakeContext({
      browser: {
        state: { linked: true, allowed: ['shop.example.com'], drawn: ['shop.example.com'] },
        page: (_url, how) => ({ html: how.drawn ? full : empty }),
      },
    })
    const url = 'https://shop.example.com/orders'
    expect((await f.ctx.browser.get(url)).html).toBe(empty)
    expect((await f.ctx.browser.getDrawn(url, { gone: '.card:empty' })).html).toBe(full)
    expect(f.fetched).toEqual([url])
    expect(f.drawnReads).toEqual([url])
    expect((await f.ctx.browser.state()).drawn).toEqual(['shop.example.com'])
    await expect(f.ctx.browser.getDrawn(url, { ready: 'x'.repeat(201) })).rejects.toMatchObject({
      code: 'bad-selector',
    })
    // As core: off where the owner hasn't turned drawn reading on, and with an old extension.
    const off = fakeContext({ browser: { state: { linked: true }, page: () => ({ html: full }) } })
    await expect(off.ctx.browser.getDrawn(url)).rejects.toMatchObject({ code: 'drawn-not-granted' })
    const old = fakeContext({
      browser: { state: { drawn: ['shop.example.com'], extensionOld: true }, page: () => ({}) },
    })
    await expect(old.ctx.browser.getDrawn(url)).rejects.toMatchObject({ code: 'extension-too-old' })
    // The owner's pause (#1031): off unless the test says so.
    expect((await f.ctx.browser.state()).paused).toBe(false)
    const paused = fakeContext({ browser: { state: { linked: true, paused: true } } })
    expect((await paused.ctx.browser.state()).paused).toBe(true)
  })
})

describe('ctx.browser.act in fakeContext (ADR-0054)', () => {
  const host = 'shop.example.com'
  const steps = [
    { kind: 'open' as const, url: 'https://shop.example.com/cart' },
    { kind: 'click' as const, selector: 'input[name=proceed]' },
    { kind: 'read' as const },
  ]
  it('records an act and answers it from a fixture page, as core lets it go', async () => {
    const review = '<div id="review">Zorbulon lamp</div>'
    const f = fakeContext({
      browser: {
        state: { linked: true, acting: [host] },
        act: (s) => ({
          end: 'held',
          ticket: 't-1',
          page: { status: 200, url: 'https://shop.example.com/checkout', html: review },
          ran: s.length,
        }),
        place: () => ({ page: null }),
      },
    })
    const out = await f.ctx.browser.act(steps, { end: 'hold', never: ['#buy'] })
    expect(out).toMatchObject({ ran: 3, end: 'held', ticket: 't-1', stop: null })
    expect(out.page?.html).toBe(review)
    expect(f.acts).toEqual([{ steps, opts: { end: 'hold', never: ['#buy'] } }])
    expect(await f.ctx.browser.place('t-1', { control: '#placeOrder', expect: [] })).toEqual({
      page: null,
    })
    expect(f.places).toHaveLength(1)
    expect(await f.ctx.browser.release('t-1', 'close')).toBe(true)
    expect(f.releases).toEqual([{ ticket: 't-1', how: 'close' }])
  })

  it('refuses as core: outside the owner chain, without the press, off, or with bad steps', async () => {
    const play = { state: { linked: true, acting: [host] }, act: () => ({}), place: () => ({}) }
    const job = fakeContext({ browser: { ...play, owners: false } })
    await expect(job.ctx.browser.act(steps)).rejects.toMatchObject({ code: 'not-owners' })
    const chat = fakeContext({ browser: { ...play, pressed: false } })
    await expect(chat.ctx.browser.place('t', { control: '#p', expect: [] })).rejects.toMatchObject({
      code: 'not-pressed',
    })
    const off = fakeContext({ browser: { ...play, state: { linked: true } } })
    await expect(off.ctx.browser.act(steps)).rejects.toMatchObject({ code: 'act-not-granted' })
    const f = fakeContext({ browser: play })
    await expect(f.ctx.browser.act([{ kind: 'read' }])).rejects.toMatchObject({ code: 'bad-step' })
    expect(f.acts).toEqual([])
  })
})

describe("fakeContext's timeline (#105, ADR-0086)", () => {
  const entry = (name: string, kind: DataEntry['kind'], unit: DataUnit): DataEntry => ({
    name,
    kind,
    about: 'Synthetic numbers for the test',
    unit,
    granularity: kind === 'metric' ? 'day' : 'moment',
    class: 'general',
    readBy: [],
  })
  const manifest = {
    id: 'zorbulon',
    master: {
      knows: {
        data: [entry('zorbulon.hums', 'metric', 'count'), entry('zorbulon.hummed', 'event', 'ms')],
      },
    },
  }
  /** The synthetic hums kept per day, as a portal's own table would keep them. */
  const kept = new Map([
    ['2026-01-01', [{ at: '2026-01-01T08:00:00.000Z', ms: 1200, dial: 'dial-1' }]],
    ['2026-01-02', [{ at: '2026-01-02T09:30:00.000Z', ms: 800, dial: 'dial-2' }]],
  ])
  const writeDay = (ctx: PluginContext, day: string) =>
    ctx.timeline.rewriteDay(day, (w) => {
      const hums = kept.get(day) ?? []
      w.metric('hums', hums.length)
      for (const h of hums) w.event('hummed', { at: h.at, subject: h.dial, value: h.ms })
    })
  const backfill = async (ctx: PluginContext) => {
    for (const day of kept.keys()) await writeDay(ctx, day)
  }

  it('refuses a write with no catalog entry, as core does, and one with a bad value', async () => {
    const f = fakeContext({ manifest })
    const w = f.ctx.timeline
    await expect(w.metric('buzzes', '2026-01-01', 1)).rejects.toThrow(
      /"zorbulon\.buzzes" has no data catalog entry of kind 'metric'/,
    )
    // An event kind is no metric, and a full name is named back as the short one.
    await expect(w.metric('hummed', '2026-01-01', 1)).rejects.toThrow(/kind 'metric'/)
    await expect(w.event('zorbulon.hummed')).rejects.toThrow(/write "hummed"/)
    await expect(w.metric('hums', '2026-01-01', Number.NaN)).rejects.toThrow(/finite number/)
    await expect(w.metric('hums', '2026-02-30', 1)).rejects.toThrow(/calendar day/)
    await expect(w.metric('hums', '2026-01-01', 1, { subject: 'A name' })).rejects.toThrow(
      /never a name/,
    )
    await expect(
      w.rewriteDay('2026-01-01', (d) => {
        d.metric('hums', 1)
        d.metric('hums', 2)
      }),
    ).rejects.toThrow(/written twice/)
    expect(f.timeline.metrics).toEqual([])
    // With no manifest there is no catalog to read: every call rejects.
    await expect(fakeContext().ctx.timeline.metric('hums', '2026-01-01', 1)).rejects.toThrow(
      /pass \{ manifest \}/,
    )
  })

  it('rewrites a day whole, reads its own rows, and a backfill run twice leaves the same rows', async () => {
    const f = fakeContext({ manifest })
    await backfill(f.ctx)
    const first = { metrics: f.timeline.metrics, events: f.timeline.events }
    expect(first.metrics).toEqual([
      { metric: 'hums', subject: '', day: '2026-01-01', value: 1, unit: 'count' },
      { metric: 'hums', subject: '', day: '2026-01-02', value: 1, unit: 'count' },
    ])
    expect(first.events[0]).toEqual({
      kind: 'hummed',
      subject: 'dial-1',
      at: '2026-01-01T08:00:00.000Z',
      day: '2026-01-01',
      value: 1200,
      unit: 'ms',
    })
    await backfill(f.ctx)
    expect({ metrics: f.timeline.metrics, events: f.timeline.events }).toEqual(first)
    // A day rewritten with less keeps nothing of what it held, and no other day changes.
    await f.ctx.timeline.rewriteDay('2026-01-01', (w) => {
      w.metric('hums', 0)
    })
    expect(f.timeline.events.map((e) => e.day)).toEqual(['2026-01-02'])
    expect(
      await f.ctx.timeline.read({ metric: 'hums', from: '2026-01-01', to: '2026-01-01' }),
    ).toEqual([{ metric: 'hums', subject: '', day: '2026-01-01', value: 0, unit: 'count' }])
    const dial = { kind: 'hummed', from: '2026-01-01', to: '2026-12-31', subject: 'dial-2' }
    expect((await f.ctx.timeline.read(dial)).map((e) => e.value)).toEqual([800])
    // An event written alone counts on the owner's day of its time; clear empties a range.
    await f.ctx.timeline.event('hummed', { at: new Date('2026-01-05T10:00:00Z') })
    expect(f.timeline.events.at(-1)).toMatchObject({ day: '2026-01-05', value: null, unit: null })
    expect(await f.ctx.timeline.clear({ from: '2026-01-02' })).toEqual({ metrics: 1, events: 2 })
    expect(await f.ctx.timeline.clear()).toEqual({ metrics: 1, events: 0 })
  })
})
