// The compact setting (#295): a default and each widget's override, kept in the layout store.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { LayoutError, LayoutStore } from '../src/layout/store.ts'
import { tempHome, testApp } from './helpers.ts'

let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
})
afterEach(async () => {
  await cleanup()
})

async function open() {
  const db = openDatabase(join(dir, 'layout.db'))
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, store: new LayoutStore(db) }
}

describe('LayoutStore compact', () => {
  it('is on by default, keeps other widgets on a clear, and survives a restart', async () => {
    const first = await open()
    expect(await first.store.compact()).toEqual({ default: 'on', widgets: {} })
    await first.store.setCompact('zorbulon', 'off')
    expect(await first.store.setCompact('example', 'on')).toEqual({
      default: 'on',
      widgets: { zorbulon: 'off', example: 'on' },
    })
    expect(await first.store.setCompactDefault('off')).toEqual({
      default: 'off',
      widgets: { zorbulon: 'off', example: 'on' },
    })
    expect(await first.store.setCompact('zorbulon', null)).toEqual({
      default: 'off',
      widgets: { example: 'on' },
    })
    first.db.close()

    const again = await open()
    expect(await again.store.compact()).toEqual({ default: 'off', widgets: { example: 'on' } })
    again.db.close()
  })

  it('refuses a bad value or widget id and writes nothing', async () => {
    const { db, store } = await open()
    await store.setCompact('example', 'off')
    await expect(store.setCompact('example', 'maybe')).rejects.toBeInstanceOf(LayoutError)
    await expect(store.setCompact('Not_A_Plugin', 'on')).rejects.toBeInstanceOf(LayoutError)
    await expect(store.setCompactDefault('yes')).rejects.toBeInstanceOf(LayoutError)
    expect(await store.compact()).toEqual({ default: 'on', widgets: { example: 'off' } })
    db.close()
  })

  it('reads a row that doesn’t fit field by field: a bad default is on, a bad entry drops alone', async () => {
    const { db, store } = await open()
    const value = JSON.stringify({
      default: 7,
      widgets: { example: 'on', Bad_Id: 'on', zorbulon: 'maybe' },
    })
    db.sqlite
      .prepare(
        "INSERT INTO settings (owner, key, value, updated_at) VALUES ('layout', 'compact', ?, ?)",
      )
      .run(value, '2026-01-01T00:00:00.000Z')
    expect(await store.compact()).toEqual({ default: 'on', widgets: { example: 'on' } })
    db.close()
  })
})

describe('/v1/layout compact', () => {
  it('sets the default and a widget’s override, clears it with null, and lists both', async () => {
    const t = await testApp()
    const def = await t.call('PUT', '/v1/layout/compact', {
      token: t.admin,
      body: { default: 'off' },
    })
    expect(await def.json()).toEqual({ compact: { default: 'off', widgets: {} } })
    const set = await t.call('PATCH', '/v1/layout/example/compact', {
      token: t.admin,
      body: { compact: 'on' },
    })
    expect(await set.json()).toEqual({ compact: { default: 'off', widgets: { example: 'on' } } })
    await t.call('PUT', '/v1/layout/zorbulon/compact', { token: t.admin, body: { compact: 'off' } })
    await t.call('PUT', '/v1/layout/example/compact', { token: t.admin, body: { compact: null } })
    const list = await t.call('GET', '/v1/layout', { token: t.admin })
    expect(((await list.json()) as { compact: unknown }).compact).toEqual({
      default: 'off',
      widgets: { zorbulon: 'off' },
    })
  })

  it.each([
    ['a value that isn’t on, off or null', '/v1/layout/example/compact', { compact: 'yes' }],
    ['a missing value', '/v1/layout/example/compact', {}],
    ['a bad widget id', '/v1/layout/Not_A_Plugin/compact', { compact: 'on' }],
    ['a null default', '/v1/layout/compact', { default: null }],
    ['an unknown field', '/v1/layout/compact', { default: 'on', extra: 1 }],
  ])('refuses %s with 400 and saves nothing', async (_, path, body) => {
    const t = await testApp()
    const res = await t.call('PUT', path, { token: t.admin, body })
    expect(res.status).toBe(400)
    expect(await t.layout.compact()).toEqual({ default: 'on', widgets: {} })
  })

  it('is the shell’s and the hub’s alone: a widget token gets 403', async () => {
    const t = await testApp()
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const res = await t.call('PUT', '/v1/layout/example/compact', {
      token: widget.token,
      body: { compact: 'off' },
    })
    expect(res.status).toBe(403)
  })

  it('lets a widget read only its own setting', async () => {
    const t = await testApp()
    await t.call('PUT', '/v1/layout/example/compact', { token: t.admin, body: { compact: 'off' } })
    const widget = t.tokens.createEphemeral('window:example', ['plugin:example'])
    const own = await t.call('GET', '/v1/layout/example/compact', { token: widget.token })
    expect(own.status).toBe(200)
    expect(await own.json()).toEqual({ setting: 'off', default: 'on' })
    const other = await t.call('GET', '/v1/layout/weight/compact', { token: widget.token })
    expect(other.status).toBe(403)
    // Only that read: a write, or another path, still meets the admin gate.
    const patch = await t.call('PATCH', '/v1/layout/example/compact', {
      token: widget.token,
      body: { compact: 'on' },
    })
    expect(patch.status).toBe(403)
    const slash = await t.call('GET', '/v1/layout/example/compact/', { token: widget.token })
    expect(slash.status).toBe(403)
  })
})
