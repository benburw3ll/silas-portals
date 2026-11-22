// The scene's assets (#394, #163): SVG, WebP or AVIF only, 5 MB at most together, no fonts or
// images from the network. Everything the scene bundles comes from these folders. Since #727
// (ADR-0039) the scene has no image layers: the old looks' art and the code that drew it are gone.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const SCENE_ASSET_DIRS = ['apps/ui/src/scene', 'packages/ui/src/art']
const MAX_BYTES = 5 * 1024 * 1024

/** Every file under `dirs`, with its size, as paths from the repo with forward slashes. */
function filesUnder(dirs: string[]): { path: string; bytes: number }[] {
  // node_modules is never walked: pnpm's links lead into the whole package store, which made the
  // walk outlast the test's time limit on a loaded runner.
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      if (name === 'node_modules') return []
      const path = join(dir, name)
      return statSync(path).isDirectory() ? walk(path) : [path]
    })
  return dirs
    .map((d) => join(repo, d))
    .filter((d) => existsSync(d))
    .flatMap(walk)
    .map((path) => ({
      path: relative(repo, path).replaceAll('\\', '/'),
      bytes: statSync(path).size,
    }))
}

describe('the scene assets', () => {
  const files = filesUnder(SCENE_ASSET_DIRS)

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

describe('the old looks (#727, ADR-0039)', () => {
  // Every source's text, read once before the tests, which then search it in memory. The first,
  // cold read of the ~550 files is the slow part: 5.8 s on a loaded CI runner, past vitest's 5 s
  // for a test, against half a second for the same files read again. The read gets its own 60 s.
  let sources: { path: string; text: string }[] = []
  beforeAll(() => {
    sources = filesUnder(['apps/ui/src', 'packages/ui/src', 'plugins'])
      .filter((f) => /\.(tsx?|css)$/.test(f.path) && !f.path.includes('/node_modules/'))
      .map((f) => ({ path: f.path, text: readFileSync(join(repo, f.path), 'utf8') }))
  }, 60_000)

  it('ship no art: no public/scene folder, and no source names one of its files', () => {
    expect(sources.length).toBeGreaterThan(0)
    expect(existsSync(join(repo, 'apps/ui/public/scene'))).toBe(false)
    const art = /\/scene\/[a-z-]+\.webp/
    expect(sources.filter((f) => art.test(f.text)).map((f) => f.path)).toEqual([])
  })

  it('leave no file, and nothing imports one', () => {
    const gone = [
      'apps/ui/src/scene/Door.tsx',
      'apps/ui/src/scene/door.ts',
      'apps/ui/src/scene/Plate.tsx',
      'apps/ui/src/scene/Collection.tsx',
      'apps/ui/src/widget/ShellChrome.tsx',
      'apps/ui/src/widget/CompactChrome.tsx',
      'packages/ui/src/components/LockPin.tsx',
      'packages/ui/src/components/Lever.tsx',
      'packages/ui/src/art/layers.ts',
      'packages/ui/src/art/parts.tsx',
    ]
    for (const path of gone) expect(existsSync(join(repo, path)), path).toBe(false)
    const imports =
      /from '[^']*\/(Door|door|Plate|Collection|ShellChrome|CompactChrome|LockPin|Lever|layers|parts|slots|motion)\.tsx?'/
    const importers = sources.filter((f) => imports.test(f.text))
    expect(importers.map((f) => f.path)).toEqual([])
    // Outside tests, which may name them to prove they're gone, no code names their exports.
    const named = /\b(LockPin|Lever|WidgetChromeContext|SCENE_LAYERS|SCENE_FRAMES|useArtSlots)\b/
    const code = sources.filter((f) => !/\.test\.tsx?$/.test(f.path) && named.test(f.text))
    expect(code.map((f) => f.path)).toEqual([])
  })
})
