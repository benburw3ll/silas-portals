// fakeContext's secrets, blobs and loopback behave like core's: the same checks, and records a
// test can read back.
import { describe, expect, it } from 'vitest'
import { IMAGE_BLOB_TYPES, sniffBlobType, sniffImageType } from '../blobs.ts'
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
