// Plugins' secrets, blobs and loopback callbacks (ADR-0016): a plugin reaches only its own
// secrets and can't change them in shadow mode; blobs are images and MP4s named by their SHA-256; a
// sign-in listens on a declared port only while it waits, checks its state and frees the port.
// Synthetic values only.
import {
  defineManifest,
  definePlugin,
  IMAGE_BLOB_TYPES,
  SDK_API_VERSION,
  type LoopbackRequest,
  type PluginManifest,
  type PluginMode,
} from '@widgetbutler/sdk'
import { createHash, randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { BlobService, blobStats } from '../src/plugins/blobs.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { LoopbackService } from '../src/plugins/loopback.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { fakeAi, silentLogger, tempHome, testProfile } from './helpers.ts'

const manifest = (id: string, extra: Partial<PluginManifest> = {}) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
    ...extra,
  })

/** Bytes that start like a PNG or a JPEG: the type check reads only that. No image files. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(32)])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(32)])
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
/** An ISO-BMFF box header (size, "ftyp", the major brand), as an MP4 starts. */
const MP4 = new Uint8Array([0, 0, 0, 0x18, ...Buffer.from('ftypisom'), ...randomBytes(32)])

let home: string
let cleanup: () => Promise<void>
let db: Db
let store: SecretStore
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
  db = openDatabase(join(home, 'test.db'))
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  store = await SecretStore.open(db, randomBytes(32), new Scrubber())
})
afterEach(async () => {
  db.close()
  await cleanup()
})

function hostWith(
  plugins: Parameters<typeof definePlugin>[0][],
  extra: Partial<ConstructorParameters<typeof PluginHost>[1]> = {},
) {
  const { ai } = fakeAi()
  return new PluginHost(new PluginRegistry(plugins.map((p) => definePlugin(p))), {
    bus: new EventBus(silentLogger()),
    log: silentLogger(),
    ai,
    profile: () => testProfile(),
    secrets: store,
    blobs: new BlobService({ dir: join(home, 'blobs'), log: silentLogger() }),
    ...extra,
  })
}
const signal = () => new AbortController().signal

describe('ctx.secrets', () => {
  it('reaches only the plugin’s own names, stored under its id', async () => {
    await store.set('anthropic.api-key', 'core-only')
    await store.set('other.tokens', 'theirs')
    const host = hostWith([{ manifest: manifest('notes') }])
    const { secrets } = host.context('notes', signal())

    expect(await secrets.get('tokens')).toBeNull()
    expect(await secrets.get('api-key')).toBeNull()
    await secrets.set('tokens', 'mine')
    expect(await store.get('notes.tokens')).toBe('mine')
    expect(await secrets.has('tokens')).toBe(true)
    expect(await store.get('other.tokens')).toBe('theirs')

    expect(await secrets.rotate('tokens', (old) => Promise.resolve(`${String(old)}+1`))).toBe(
      'mine+1',
    )
    expect(await store.get('notes.tokens')).toBe('mine+1')
    expect(await secrets.delete('tokens')).toBe(true)
    expect(await secrets.delete('tokens')).toBe(false)
  })

  it.each(['Tokens', '../x', 'a b', 'other.', '', 'x'.repeat(33)])(
    'refuses the name %j',
    async (name) => {
      const { secrets } = hostWith([{ manifest: manifest('notes') }]).context('notes', signal())
      await expect(secrets.get(name)).rejects.toThrow(/not a valid secret name/)
    },
  )

  it('can be read but not changed in shadow mode', async () => {
    await store.set('notes.tokens', 'v0.1 owns this')
    const host = hostWith([
      { manifest: manifest('notes', { replaces: { widget: 'notes', actions: ['notes_get'] } }) },
    ])
    const { secrets } = host.context('notes', signal())
    expect(await secrets.get('tokens')).toBe('v0.1 owns this')
    const readOnly = { code: 'read_only', status: 409 }
    await expect(secrets.set('tokens', 'x')).rejects.toMatchObject(readOnly)
    await expect(secrets.rotate('tokens', () => Promise.resolve('x'))).rejects.toMatchObject(
      readOnly,
    )
    await expect(secrets.delete('tokens')).rejects.toMatchObject(readOnly)
    expect(await store.get('notes.tokens')).toBe('v0.1 owns this')
  })

  it('is unavailable in a host given no secret store', () => {
    const { ai } = fakeAi()
    const host = new PluginHost(new PluginRegistry([definePlugin({ manifest: manifest('n') })]), {
      bus: new EventBus(silentLogger()),
      log: silentLogger(),
      ai,
      profile: () => testProfile(),
    })
    expect(() => host.context('n', signal()).secrets.get('tokens')).toThrow(/no secrets/)
  })
})

describe('callback ports and reserved ids', () => {
  const registry = (...ms: PluginManifest[]) =>
    new PluginRegistry(ms.map((m) => definePlugin({ manifest: m })))

  it('accepts a declared port', () => {
    expect(() => registry(manifest('a', { callbackPorts: [8767] }))).not.toThrow()
  })

  it.each([
    [[8765], /v0.1's/],
    [[8766], /v0.1's/],
    [[80], /1024 to 65535/],
    [[70000], /1024 to 65535/],
    [[8767.5], /whole number/],
    [[8767, 8767], /listed twice/],
  ])('refuses %j', (ports, problem) => {
    expect(() => registry(manifest('a', { callbackPorts: ports }))).toThrow(problem)
  })

  it('refuses a port another plugin declares', () => {
    expect(() =>
      registry(manifest('a', { callbackPorts: [8767] }), manifest('b', { callbackPorts: [8767] })),
    ).toThrow(/already "a"'s/)
  })

  it('reserves "anthropic", where core keeps its Claude keys', () => {
    expect(() => registry(manifest('anthropic'))).toThrow(/reserved/)
  })
})

describe('ctx.blobs', () => {
  const blobs = (id = 'notes') =>
    new BlobService({ dir: join(home, 'blobs'), log: silentLogger() }).forPlugin(id)

  it('keeps an image under its SHA-256, once', async () => {
    const b = blobs()
    const info = await b.put(PNG)
    expect(info).toEqual({ id: sha(PNG), type: 'image/png', bytes: PNG.length })
    expect(await b.put(PNG)).toEqual(info)
    expect(await readdir(join(home, 'blobs', 'notes'))).toEqual([`${sha(PNG)}.png`])

    const got = await b.get(info.id)
    expect(got?.type).toBe('image/png')
    expect(Buffer.from(got?.data ?? []).equals(Buffer.from(PNG))).toBe(true)
    expect((await b.put(JPEG)).type).toBe('image/jpeg')
  })

  it('keeps an MP4 video too, unless the caller takes images only', async () => {
    const b = blobs()
    const info = await b.put(MP4)
    expect(info).toEqual({ id: sha(MP4), type: 'video/mp4', bytes: MP4.length })
    expect(await readdir(join(home, 'blobs', 'notes'))).toEqual([`${sha(MP4)}.mp4`])
    expect((await b.get(info.id))?.type).toBe('video/mp4')
    await expect(b.put(MP4, { types: IMAGE_BLOB_TYPES })).rejects.toMatchObject({
      code: 'invalid_blob',
      message: 'Only JPEG, PNG, GIF and WebP images can be kept.',
    })
  })

  it.each([
    ['text', new TextEncoder().encode('not an image')],
    ['empty', new Uint8Array()],
    ['too big', new Uint8Array(25 * 1024 * 1024 + 1).fill(0xff)],
  ])('refuses %s', async (_, data) => {
    await expect(blobs().put(data)).rejects.toMatchObject({ code: 'invalid_blob', status: 400 })
  })

  it('gets and deletes only the plugin’s own, by a valid id', async () => {
    const { id } = await blobs('a').put(PNG)
    expect(await blobs('b').get(id)).toBeNull()
    expect(await blobs('a').get('../a')).toBeNull()
    expect(await blobs('a').get('0'.repeat(64))).toBeNull()
    expect(await blobs('b').delete(id)).toBe(false)
    expect(await blobs('a').delete(id)).toBe(true)
    expect(await blobs('a').get(id)).toBeNull()
    expect(await blobs('a').delete(id)).toBe(false)
  })

  it('works in shadow mode: the folder is the plugin’s own', async () => {
    const host = hostWith([
      { manifest: manifest('notes', { replaces: { widget: 'notes', actions: ['notes_get'] } }) },
    ])
    expect((await host.context('notes', signal()).blobs.put(PNG)).id).toBe(sha(PNG))
  })

  it('counts what the folder holds, for the doctor', async () => {
    expect(await blobStats(join(home, 'blobs'))).toEqual({ plugins: 0, files: 0, bytes: 0 })
    await blobs('a').put(PNG)
    await blobs('a').put(JPEG)
    await blobs('b').put(PNG)
    expect(await blobStats(join(home, 'blobs'))).toEqual({
      plugins: 2,
      files: 3,
      bytes: PNG.length * 2 + JPEG.length,
    })
  })
})

/** A port free right now, to declare as a callback port. */
async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  const { port } = s.address() as AddressInfo
  await new Promise((resolve) => s.close(resolve))
  return port
}

/** A GET with any Host header (fetch can't set one). */
function get(port: number, path: string, host = `127.0.0.1:${String(port)}`) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (body += c))
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

describe('ctx.loopback', () => {
  let port: number
  let opened: string[]
  let onOpen: (url: URL) => void
  beforeEach(async () => {
    port = await freePort()
    opened = []
    onOpen = () => undefined
  })

  const loopback = () =>
    new LoopbackService({
      log: silentLogger(),
      hosts: ['127.0.0.1'],
      open: (url) => {
        opened.push(url)
        onOpen(new URL(url))
      },
    })
  const request = (over: Partial<LoopbackRequest> = {}): LoopbackRequest => ({
    port,
    path: '/callback',
    url: (state) => `https://sign-in.example/auth?state=${state}`,
    handle: (q) => Promise.resolve({ ok: true, message: `code ${q.get('code') ?? 'none'}` }),
    ...over,
  })
  const receive = (over: Partial<LoopbackRequest> = {}, mode: PluginMode = 'write') =>
    loopback().forPlugin('notes', [port], mode, signal()).receive(request(over))

  /** Plays the provider: sends the browser back with this query once the page opens. */
  const callBack = (query: (state: string) => string) => {
    const pages: Promise<{ status: number; body: string }>[] = []
    onOpen = (url) => {
      pages.push(get(port, `/callback?${query(url.searchParams.get('state') ?? '')}`))
    }
    return pages
  }

  it('opens the page, takes the callback with its state, answers and frees the port', async () => {
    const pages = callBack((state) => `code=abc&state=${state}`)
    expect(await receive()).toEqual({ ok: true, message: 'code abc' })
    expect(opened).toHaveLength(1)
    expect(new URL(opened[0] ?? '').searchParams.get('state')).toMatch(/^[\w-]{32}$/)
    const page = await pages[0]
    expect(page?.status).toBe(200)
    expect(page?.body).toContain('code abc')
    expect(await freePortIsFree(port)).toBe(true)
  })

  it('ignores a stale state, a wrong path and a foreign Host, and keeps waiting', async () => {
    let browser: Promise<number[]> = Promise.resolve([])
    onOpen = (url) => {
      const state = url.searchParams.get('state') ?? ''
      browser = (async () => [
        (await get(port, '/callback?code=old&state=stale')).status,
        (await get(port, `/other?state=${state}`)).status,
        (await get(port, `/callback?state=${state}`, 'evil.example')).status,
        (await get(port, `/callback?code=new&state=${state}`)).status,
      ])()
    }
    expect(await receive()).toEqual({ ok: true, message: 'code new' })
    expect(await browser).toEqual([400, 404, 400, 200])
  })

  it('escapes the message on the page', async () => {
    const pages = callBack((state) => `state=${state}`)
    await receive({ handle: () => Promise.resolve({ ok: false, message: '<b>no</b>' }) })
    expect((await pages[0])?.body).toContain('&lt;b&gt;no&lt;/b&gt;')
  })

  it('rejects with the plugin’s error when its handler throws', async () => {
    const pages = callBack((state) => `state=${state}`)
    await expect(receive({ handle: () => Promise.reject(new Error('boom')) })).rejects.toThrow(
      'boom',
    )
    expect((await pages[0])?.status).toBe(500)
    expect(await freePortIsFree(port)).toBe(true)
  })

  it('times out when nobody signs in', async () => {
    await expect(receive({ timeoutMs: 50 })).rejects.toMatchObject({ code: 'timeout' })
    expect(await freePortIsFree(port)).toBe(true)
  })

  it('stops when the call is aborted', async () => {
    const abort = new AbortController()
    const waiting = loopback().forPlugin('notes', [port], 'write', abort.signal).receive(request())
    abort.abort(new Error('core is stopping'))
    await expect(waiting).rejects.toThrow('core is stopping')
    expect(await freePortIsFree(port)).toBe(true)
  })

  it('refuses a second sign-in on the same port while one waits', async () => {
    const service = loopback()
    const abort = new AbortController()
    const first = service.forPlugin('notes', [port], 'write', abort.signal).receive(request())
    await expect(
      service.forPlugin('notes', [port], 'write', signal()).receive(request()),
    ).rejects.toMatchObject({ code: 'busy', status: 409 })
    abort.abort(new Error('done'))
    await expect(first).rejects.toThrow('done')
  })

  it('refuses a port another program holds', async () => {
    const other: Server = createServer()
    await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve))
    try {
      await expect(receive()).rejects.toMatchObject({ code: 'port_busy', status: 409 })
      expect(opened).toEqual([])
    } finally {
      await new Promise((resolve) => other.close(resolve))
    }
  })

  it('refuses shadow mode, undeclared ports, plain http and bad waits', async () => {
    await expect(receive({}, 'shadow')).rejects.toMatchObject({
      code: 'read_only',
    })
    await expect(receive({ port: port + 1 })).rejects.toThrow(/callbackPorts/)
    await expect(receive({ url: () => 'http://sign-in.example/' })).rejects.toThrow(/https/)
    await expect(receive({ timeoutMs: 11 * 60_000 })).rejects.toThrow(/at most/)
    await expect(receive({ path: 'callback' })).rejects.toThrow(/start with/)
    expect(opened).toEqual([])
  })

  it('listens on IPv6 loopback too by default, where the machine has it', async () => {
    const service = new LoopbackService({
      log: silentLogger(),
      open: (url) => {
        onOpen(new URL(url))
      },
    })
    const pages = callBack((state) => `code=v4&state=${state}`)
    const result = await service.forPlugin('notes', [port], 'write', signal()).receive(request())
    expect(result.message).toBe('code v4')
    expect((await pages[0])?.status).toBe(200)
    expect(await freePortIsFree(port)).toBe(true)
  })

  it('comes through ctx with the manifest’s ports and the plugin’s mode', async () => {
    const host = hostWith([{ manifest: manifest('notes', { callbackPorts: [port] }) }], {
      loopback: loopback(),
    })
    const pages = callBack((state) => `code=xyz&state=${state}`)
    expect(await host.context('notes', signal()).loopback.receive(request())).toEqual({
      ok: true,
      message: 'code xyz',
    })
    expect((await pages[0])?.status).toBe(200)
    expect(() =>
      hostWith([{ manifest: manifest('n') }])
        .context('n', signal())
        .loopback.receive(request()),
    ).toThrow(/no loopback/)
  })
})

/** True when nothing listens on the port any more. */
async function freePortIsFree(port: number): Promise<boolean> {
  const s = createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject)
      s.listen(port, '127.0.0.1', resolve)
    })
    return true
  } catch {
    return false
  } finally {
    await new Promise((resolve) => s.close(resolve))
  }
}
