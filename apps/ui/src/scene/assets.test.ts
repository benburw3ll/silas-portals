// The scene's assets (#394, #163): SVG, WebP or AVIF only, 5 MB at most together, no fonts or
// images from the network. Everything the scene bundles comes from these folders.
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
})
