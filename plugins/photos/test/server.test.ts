// Photos on the server (ADR-0041), with synthetic bytes behind a JPEG header: keeping, the bare
// photo's claim, the list and deleting.
import type { IncomingPhoto } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { list, ListOutput, remove } from '../contract.ts'
import plugin, { fileNameOf, keep } from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')
const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}
const photoOf = (caption = ''): IncomingPhoto => ({
  mediaType: 'image/jpeg',
  data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(64)]),
  width: 800,
  height: 600,
  caption,
})
const command = plugin.commands.find((c) => c.command === 'photos')

describe('photos on the server', () => {
  it('reports its state (#206) and keeps every photo only through keepPhoto', async () => {
    const { ctx } = fakeContext({ now: NOW })
    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
    expect(plugin.keepPhoto).not.toBeNull()
  })

  it('keeps a photo as one row, one blob and one file; the same bytes again change nothing', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const photo = photoOf('a porch light')
    await plugin.keepPhoto?.(photo, fake.ctx)
    await plugin.keepPhoto?.(photo, fake.ctx)
    const got = ListOutput.parse(await action(list).run({ limit: 24, offset: 0 }, fake.ctx))
    expect(got.total).toBe(1)
    expect(got.items[0]).toMatchObject({
      day: '2026-01-02',
      caption: 'a porch light',
      width: 800,
      bytes: photo.data.length,
      inFolder: false,
    })
    expect(fake.blobs.size).toBe(1)
    expect([...fake.files.keys()]).toEqual([got.items[0]?.fileName])
    expect(fake.emitted.filter((e) => e.topic === 'photos.kept')).toHaveLength(1)
    expect(await plugin.knows?.dailyLine('2026-01-02', fake.ctx)).toBe('1 photo kept.')

    const done = await action(remove).run({ ids: [got.items[0]?.id] }, fake.ctx)
    expect(done).toEqual({ deleted: 1, total: 0 })
    expect(fake.blobs.size).toBe(0)
    expect(fake.files.size).toBe(0)
  })

  it('keeps one file when the same photo arrives twice at once', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const photo = photoOf()
    // Both arrivals pass the "already kept?" read before either inserts: each write waits for the
    // other's. The loser of the insert removes the file it wrote, so none is left without its row.
    let arrived = 0
    const { promise: bothWriting, resolve: release } = Promise.withResolvers<null>()
    const ctx = {
      ...fake.ctx,
      exports: {
        ...fake.ctx.exports,
        write: async (path: string, data: string | Uint8Array) => {
          if (++arrived === 2) release(null)
          await bothWriting
          return fake.ctx.exports.write(path, data)
        },
      },
    }
    const both = await Promise.all([keep(photo, ctx), keep(photo, ctx)])
    expect(both.filter(Boolean)).toHaveLength(1)
    const got = ListOutput.parse(await action(list).run({ limit: 24, offset: 0 }, fake.ctx))
    expect(got.total).toBe(1)
    expect([...fake.files.keys()]).toEqual([got.items[0]?.fileName])
  })

  it('claims a bare photo as a fallback and says it was saved; a captioned one is not', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const claim = command?.photo
    expect(claim?.fallback).toBe(true)
    expect(await claim?.claim(photoOf('what is this'), fake.ctx)).toBeNull()
    const bare = photoOf()
    const arg = await claim?.claim(bare, fake.ctx)
    expect(arg).toBe('')
    await plugin.keepPhoto?.(bare, fake.ctx)
    const reply = await claim?.run(arg ?? '', bare, fake.ctx)
    expect(reply?.text).toBe('Saved to Photos (1 today).')
  })

  it('names a file by when it came, in the owner’s time zone', () => {
    expect(fileNameOf(NOW, 'UTC', 'image/png')).toMatch(/^2026-01-02 03\.04\.05-[0-9a-f]{4}\.png$/)
  })
})
