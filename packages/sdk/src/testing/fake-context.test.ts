// fakeContext's secrets, blobs and loopback behave like core's: the same checks, the same
// shadow refusals, and records a test can read back.
import { describe, expect, it } from 'vitest'
import { sniffImageType } from '../blobs.ts'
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

describe('fakeContext', () => {
  it('keeps secrets in a map, and refuses changes in shadow', async () => {
    const write = fakeContext({ secrets: new Map([['tokens', 'a']]) })
    expect(
      await write.ctx.secrets.rotate('tokens', (old) => Promise.resolve(`${String(old)}b`)),
    ).toBe('ab')
    expect(write.secrets.get('tokens')).toBe('ab')
    await expect(write.ctx.secrets.get('Bad Name')).rejects.toThrow(/not a valid/)

    const shadow = fakeContext({ mode: 'shadow', secrets: new Map([['tokens', 'a']]) })
    expect(await shadow.ctx.secrets.get('tokens')).toBe('a')
    await expect(shadow.ctx.secrets.set('tokens', 'x')).rejects.toMatchObject({
      code: 'read_only',
    })
  })

  it('keeps blobs by their SHA-256, images only', async () => {
    const { ctx, blobs } = fakeContext()
    const info = await ctx.blobs.put(PNG)
    expect(info).toMatchObject({ type: 'image/png', bytes: PNG.length })
    expect(info.id).toMatch(/^[0-9a-f]{64}$/)
    expect(blobs.get(info.id)).toBe(PNG)
    expect((await ctx.blobs.get(info.id))?.data).toBe(PNG)
    await expect(ctx.blobs.put(new Uint8Array([1, 2]))).rejects.toMatchObject({ status: 400 })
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
