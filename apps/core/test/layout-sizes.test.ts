// GET /v1/layout's `portalSizes` (ADR-0069, decision 6): each portal on with a body that declares
// `sizes`, the compact width flat, for the shell. Synthetic sizes on the example portal only.
import type { PortalSizes } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { standIns } from '../src/plugins/stand-ins.ts'
import { examplePlugin, testApp } from './helpers.ts'

const SIZES: PortalSizes = { compact: { width: 412 }, wide: { width: 1000, height: 900 }, tile: 2 }

/** The example with these sizes, or with none. */
function example(sizes: PortalSizes | undefined) {
  const manifest = { ...examplePlugin.manifest }
  delete manifest.sizes
  return { ...examplePlugin, manifest: sizes === undefined ? manifest : { ...manifest, sizes } }
}

async function portalSizes(app: Awaited<ReturnType<typeof testApp>>): Promise<unknown> {
  const res = await app.call('GET', '/v1/layout', { token: app.admin })
  expect(res.status).toBe(200)
  return ((await res.json()) as { portalSizes?: unknown }).portalSizes
}

describe('GET /v1/layout portalSizes (ADR-0069)', () => {
  it('answers a portal on with a body by its id, and leaves out stand-ins that declare none', async () => {
    const app = await testApp({
      plugins: [example(SIZES)],
      standIns: standIns(2, new Set(['example'])),
    })
    expect(await portalSizes(app)).toEqual({
      example: { compact: 412, wide: { width: 1000, height: 900 }, tile: 2 },
    })
  })

  it('leaves out a portal with no body, one switched off and one that declares no sizes', async () => {
    expect(
      await portalSizes(await testApp({ plugins: [example(SIZES)], widgets: new Set() })),
    ).toEqual({})
    expect(await portalSizes(await testApp({ plugins: [], off: [example(SIZES)] }))).toEqual({})
    expect(await portalSizes(await testApp({ plugins: [example(undefined)] }))).toEqual({})
  })
})
