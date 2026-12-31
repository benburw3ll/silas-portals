// Photos on the server (ADR-0041), with synthetic bytes behind a JPEG header: keeping, the bare
// photo's claim, the list and deleting.
import type { IncomingFile, IncomingPhoto } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { add, file, list, ListOutput, look, remove, send } from '../contract.ts'
import plugin, { extensionOf, fileNameOf, keep } from '../server/index.ts'
import { items } from '../server/schema.ts'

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

  it('keeps the row of an item whose bytes could not be deleted, and deletes the rest', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    for (let i = 0; i < 3; i++) await plugin.keepPhoto?.(photoOf(), fake.ctx)
    const rows = await fake.ctx.db.select().from(items)
    const held = rows[0]
    if (held === undefined) throw new Error('no rows')
    // A file held open (an antivirus scan, say) can't be removed.
    const ctx = {
      ...fake.ctx,
      blobs: {
        ...fake.ctx.blobs,
        delete: (blob: string) =>
          blob === held.blobId
            ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
            : fake.ctx.blobs.delete(blob),
      },
    }
    await expect(action(remove).run({ ids: rows.map((r) => r.id) }, ctx)).rejects.toMatchObject({
      code: 'delete_failed',
    })
    expect((await fake.ctx.db.select().from(items)).map((r) => r.id)).toEqual([held.id])
    expect([...fake.blobs.keys()]).toEqual([held.blobId])
    expect([...fake.files.keys()]).toEqual([held.fileName])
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
    expect(reply?.text).toBe('Saved to Files (1 photo today).')
  })

  it('keeps a video and any other file under their own tabs, and hands a file back as it came (ADR-0078)', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const mp4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from('ftypisom'), ...randomBytes(64)])
    const pdf = new Uint8Array([...Buffer.from('%PDF-1.7\n'), ...randomBytes(64)])
    const fileOf = (kind: 'video' | 'file', data: Uint8Array, name: string): IncomingFile => ({
      kind,
      data,
      name,
      mediaType: kind === 'video' ? 'video/mp4' : 'application/pdf',
      width: 0,
      height: 0,
      seconds: kind === 'video' ? 12 : 0,
      caption: '',
    })
    expect(await plugin.keepFile?.(fileOf('video', mp4, 'clip.mp4'), fake.ctx)).toBe(
      'Saved to Files (1 video today).',
    )
    expect(await plugin.keepFile?.(fileOf('file', pdf, 'example form.pdf'), fake.ctx)).toBe(
      'Saved to Files (1 video and 1 file today).',
    )
    expect(await plugin.keepFile?.(fileOf('file', pdf, 'again.pdf'), fake.ctx)).toBe(
      'That file is in Files already.',
    )
    const files = ListOutput.parse(
      await action(list).run({ kind: 'file', limit: 24, offset: 0 }, fake.ctx),
    )
    expect(files.counts).toEqual({ photo: 0, video: 1, file: 1 })
    expect(files.total).toBe(1)
    expect(files.items[0]).toMatchObject({
      kind: 'file',
      name: 'example form.pdf',
      mediaType: 'application/pdf',
    })
    expect(files.items[0]?.fileName).toMatch(/\.pdf$/)
    const got = (await action(file).run({ id: files.items[0]?.id }, fake.ctx)) as {
      type: string
      name: string
      data: string
    }
    expect(got.type).toBe('application/octet-stream')
    expect(got.name).toBe('example form.pdf')
    expect(Buffer.from(got.data, 'base64').equals(Buffer.from(pdf))).toBe(true)
    expect(await plugin.knows?.dailyLine('2026-01-02', fake.ctx)).toBe('1 video and 1 file kept.')
  })

  it('keeps a photo added in the widget, once, and refuses what is not a photo (ADR-0081)', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const jpeg = photoOf().data
    const input = { data: Buffer.from(jpeg).toString('base64'), width: 640, height: 480 }
    const first = (await action(add).run(input, fake.ctx)) as { id: string; added: boolean }
    expect(first.added).toBe(true)
    expect(await action(add).run(input, fake.ctx)).toEqual({ id: first.id, added: false, total: 1 })
    const rows = await fake.ctx.db.select().from(items)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'photo',
      source: 'desktop',
      width: 640,
      bytes: jpeg.length,
    })
    expect(fake.blobs.size).toBe(1)
    expect([...fake.files.keys()]).toEqual([rows[0]?.fileName])
    const text = { data: Buffer.from('not a photo at all').toString('base64'), width: 0, height: 0 }
    await expect(action(add).run(text, fake.ctx)).rejects.toMatchObject({
      code: 'not_a_photo',
      status: 400,
    })
  })

  it('sends a kept photo to the chat as its own alert, or the copy the widget made (ADR-0081)', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const jpeg = photoOf().data
    const webp = new Uint8Array([
      ...Buffer.from('RIFF'),
      0,
      0,
      0,
      0,
      ...Buffer.from('WEBP'),
      ...randomBytes(32),
    ])
    const kept = async (data: Uint8Array) =>
      (
        (await action(add).run(
          { data: Buffer.from(data).toString('base64'), width: 0, height: 0 },
          fake.ctx,
        )) as { id: string }
      ).id
    const id = await kept(jpeg)
    expect(await action(send).run({ id }, fake.ctx)).toEqual({ status: 'sent' })
    // Closed as it went: the same photo goes again.
    expect(await action(send).run({ id }, fake.ctx)).toEqual({ status: 'sent' })
    expect(fake.raised).toHaveLength(2)
    expect(fake.raised[0]).toMatchObject({ alert: 'photos.toPhone', key: id, status: 'sent' })
    expect(fake.raised[0]?.message.photo?.mediaType).toBe('image/jpeg')
    expect(Buffer.from(fake.raised[0]?.message.photo?.data ?? []).equals(Buffer.from(jpeg))).toBe(
      true,
    )

    // A WebP can't go as it is: the widget's JPEG copy goes in its place, checked by its bytes.
    const other = await kept(webp)
    await expect(action(send).run({ id: other }, fake.ctx)).rejects.toMatchObject({
      code: 'needs_copy',
    })
    const copy = Buffer.from(photoOf().data).toString('base64')
    expect(await action(send).run({ id: other, copy }, fake.ctx)).toEqual({ status: 'sent' })
    expect(fake.raised[2]?.message.photo?.data.length).toBe(68)
    await expect(
      action(send).run({ id: other, copy: Buffer.from(webp).toString('base64') }, fake.ctx),
    ).rejects.toMatchObject({ code: 'invalid_copy', status: 400 })
    expect(fake.raised).toHaveLength(3)

    const off = fakeContext({
      now: NOW,
      db: fake.ctx.db,
      blobs: fake.blobs,
      alertsOff: ['photos.toPhone'],
    })
    expect(await action(send).run({ id }, off.ctx)).toEqual({ status: 'off' })
  })

  it('hands a kept photo back to look at: by its id or the newest, never a video or a file (ADR-0098)', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    await expect(action(look).run({}, fake.ctx)).rejects.toMatchObject({ code: 'not_found' })
    const first = photoOf('a shelf')
    await plugin.keepPhoto?.(first, fake.ctx)
    const later = fakeContext({
      now: new Date(NOW.getTime() + 60_000),
      db: fake.ctx.db,
      blobs: fake.blobs,
    })
    const second = photoOf('a desk')
    await plugin.keepPhoto?.(second, later.ctx)
    // A file kept after them is never what 'the newest photo' means, and is never opened.
    const pdf = new Uint8Array([...Buffer.from('%PDF-1.7\n'), ...randomBytes(64)])
    const newest = fakeContext({
      now: new Date(NOW.getTime() + 120_000),
      db: fake.ctx.db,
      blobs: fake.blobs,
    })
    await plugin.keepFile?.(
      {
        kind: 'file',
        data: pdf,
        name: 'example form.pdf',
        mediaType: 'application/pdf',
        width: 0,
        height: 0,
        seconds: 0,
        caption: '',
      },
      newest.ctx,
    )
    const all = ListOutput.parse(await action(list).run({ limit: 24, offset: 0 }, newest.ctx))
    const idOf = (caption: string) => all.items.find((i) => i.caption === caption)?.id
    const b64 = (data: Uint8Array) => Buffer.from(data).toString('base64')

    expect(await action(look).run({}, newest.ctx)).toMatchObject({
      item: { id: idOf('a desk'), kind: 'photo' },
      lookPhoto: { type: 'image/jpeg', data: b64(second.data) },
    })
    expect(await action(look).run({ id: idOf('a shelf') }, newest.ctx)).toMatchObject({
      lookPhoto: { type: 'image/jpeg', data: b64(first.data) },
    })
    const fileId = all.items.find((i) => i.kind === 'file')?.id
    await expect(action(look).run({ id: fileId }, newest.ctx)).rejects.toMatchObject({
      code: 'not_a_photo',
    })
    expect(look.mutates).toBe(false)
  })

  it('names a file by when it came, in the owner’s time zone, with 8 random hex characters', () => {
    // Eight, not four: ten photos landing in one second must not share a folder file.
    expect(fileNameOf(NOW, 'UTC', 'image/png')).toMatch(/^2026-01-02 03\.04\.05-[0-9a-f]{8}\.png$/)
    // A file keeps its own extension, unless Windows would run it on a double-click.
    expect([extensionOf('form.PDF'), extensionOf('setup.exe'), extensionOf('noext')]).toEqual([
      'pdf',
      'bin',
      'bin',
    ])
  })
})
