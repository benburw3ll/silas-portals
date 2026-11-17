// The scene's assets (#394, #163): SVG, WebP or AVIF only, 5 MB at most together, no fonts or
// images from the network. Everything the scene bundles comes from these folders. The image
// layers (#435) are WebP under apps/ui/public/scene, each at least twice its drawn size.
import { SCENE_FRAMES, SCENE_LAYERS } from '@silas/ui'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
export const SCENE_ASSET_DIRS = ['apps/ui/src/scene', 'packages/ui/src/art', 'apps/ui/public/scene']
export const MAX_BYTES = 5 * 1024 * 1024

/** Every file under the scene's folders, with its size. */
export function sceneFiles(root = repo): { path: string; bytes: number }[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? walk(path) : [path]
    })
  return SCENE_ASSET_DIRS.map((d) => join(root, d))
    .filter((d) => existsSync(d))
    .flatMap(walk)
    .map((path) => ({ path: relative(root, path), bytes: statSync(path).size }))
}

describe('the scene assets', () => {
  const files = sceneFiles()

  it('stay under 5 MB together', () => {
    expect(files.length).toBeGreaterThan(0)
    expect(files.reduce((sum, f) => sum + f.bytes, 0)).toBeLessThanOrEqual(MAX_BYTES)
  })

  it('include no PNG or JPEG, and no source names one', () => {
    expect(files.filter((f) => /\.(png|jpe?g)$/i.test(f.path))).toEqual([])
    const text = files.filter((f) => /\.(tsx?|css)$/.test(f.path) && !/\.test\.tsx?$/.test(f.path))
    for (const f of text) {
      expect(readFileSync(join(repo, f.path), 'utf8'), f.path).not.toMatch(/\.(png|jpe?g)\b/i)
    }
  })

  it('load no font or image from the network', () => {
    for (const f of files.filter((g) => g.path.endsWith('.css'))) {
      expect(readFileSync(join(repo, f.path), 'utf8'), f.path).not.toMatch(/url\(\s*['"]?https?:/i)
    }
  })

  it('serve only WebP layers and their README from public/scene (#435)', () => {
    const served = files.filter((f) => f.path.replaceAll('\\', '/').startsWith('apps/ui/public/'))
    expect(served.length).toBeGreaterThan(0)
    for (const f of served) expect(f.path).toMatch(/[\\/]scene[\\/]([a-z-]+\.webp|README\.md)$/)
  })

  it('hold every layer at least twice the size it is drawn at, for a 150% monitor (#435)', () => {
    const layers = [...Object.values(SCENE_LAYERS), ...Object.values(SCENE_FRAMES)]
    // Seven cut from the owner's renders, and door-jambs.webp derived from two of them (#595).
    expect(layers).toHaveLength(8)
    for (const layer of layers) {
      const size = webpSize(readFileSync(join(repo, 'apps/ui/public', layer.src)))
      expect(size, layer.src).toEqual({ width: layer.width, height: layer.height })
      if ('drawn' in layer) {
        expect(Math.max(size.width, size.height), layer.src).toBeGreaterThanOrEqual(2 * layer.drawn)
      } else {
        // A nine-slice: each edge's slice is drawn `border` px wide.
        expect(layer.slice, layer.src).toBeGreaterThanOrEqual(2 * layer.border)
        expect(Math.min(size.width, size.height), layer.src).toBeGreaterThan(2 * layer.slice)
      }
    }
  })
})

/** A WebP file's size in px, from its RIFF header (lossy, lossless or extended). */
export function webpSize(b: Buffer): { width: number; height: number } {
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('not a WebP file')
  }
  const chunk = b.toString('ascii', 12, 16)
  if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 }
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8 ') {
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
  }
  throw new Error(`unknown WebP chunk ${chunk}`)
}
