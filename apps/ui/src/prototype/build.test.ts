import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import config from '../../vite.config.ts'

const ui = join(import.meta.dirname, '..', '..')
const src = join(ui, 'src')
const dist = join(ui, 'dist')

/** Every file under a folder, as paths relative to it with forward slashes. */
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).replaceAll('\\', '/'))

// Core serves whatever the built UI folder holds (ADR-0027), so the dev-only prototypes (the
// scene, #385; the board, #497) must never be a build input; scripts/bundle-core.ts refuses a
// build that holds prototype.html as well.
describe('the prototypes', () => {
  it('exist for the dev server', () => {
    expect(existsSync(join(ui, 'prototype.html'))).toBe(true)
    expect(existsSync(join(src, 'prototype', 'Board.tsx'))).toBe(true)
    expect(existsSync(join(src, 'prototype', 'slots-medium', 'SlotsMedium.tsx'))).toBe(true)
  })

  it('are not a build input', () => {
    expect(Object.keys(config.build?.rolldownOptions?.input ?? {}).sort()).toEqual([
      'bar',
      'finding',
      'hub',
      'scene',
      'widget',
    ])
  })

  it('are imported by nothing outside their folder', () => {
    // Any module path through prototype/: static, side-effect or dynamic imports alike.
    const importers = files(src)
      .filter((f) => !f.startsWith('prototype/') && /\.(ts|tsx)$/.test(f))
      .filter((f) => /['"`][^'"`]*\/prototype\//.test(readFileSync(join(src, f), 'utf8')))
    expect(importers).toEqual([])
  })

  // The built folder exists after `pnpm desktop dev`, `pnpm --filter @silas/app build` or a
  // bundle; a fresh checkout has none, and the two checks above cover it.
  it.runIf(existsSync(dist))('are not in the built UI folder', () => {
    expect(files(dist).filter((f) => /prototype|(^|\/)(board|medium)[.-]/i.test(f))).toEqual([])
    // Nor their code under another name: the board's synthetic portal ids are its marker, and
    // the medium slots' note under a card slot is theirs (#583).
    const code = files(dist).filter((f) => /\.(js|html)$/.test(f))
    const marked = code.filter((f) =>
      /example-portal-|A card has no medium size/.test(readFileSync(join(dist, f), 'utf8')),
    )
    expect(marked).toEqual([])
  })
})
