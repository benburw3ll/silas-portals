import { describe, expect, it } from 'vitest'
import { ownerNameWords, scanFile } from './personal.ts'

// Assembled at runtime, so this file doesn't trip its own check.
const userFolder = ['C:', 'Users', 'someone', 'widgetbutler'].join('\\')
const zone = ['Europe', 'Paris'].join('/')

describe('scanFile', () => {
  it('finds a Windows user folder anywhere in new-platform code, tests included', () => {
    expect(scanFile('apps/core/src/x.ts', `const p = '${userFolder}'`, [])).toEqual([
      { file: 'apps/core/src/x.ts', line: 1, kind: 'user-path' },
    ])
    expect(
      scanFile('apps/core/test/x.test.ts', `\n'${userFolder.replaceAll('\\', '/')}'`, []),
    ).toEqual([{ file: 'apps/core/test/x.test.ts', line: 2, kind: 'user-path' }])
    expect(scanFile('apps/core/src/x.ts', ['C:', 'Users', 'Public'].join('\\'), [])).toEqual([])
  })

  it('covers the desktop shell: Rust, its config and its scripts', () => {
    for (const file of [
      'apps/desktop/src-tauri/src/config.rs',
      'apps/desktop/src-tauri/Cargo.toml',
      'apps/desktop/scripts/measure-tree.ps1',
    ]) {
      expect(scanFile(file, `r"${userFolder}"`, [])).toHaveLength(1)
    }
  })

  it('finds hard-coded time zones outside tests only', () => {
    expect(scanFile('plugins/weight/server/index.ts', `tz: '${zone}'`, [])).toHaveLength(1)
    expect(scanFile('plugins/weight/test/weight.test.ts', `tz: '${zone}'`, [])).toEqual([])
    expect(scanFile('apps/ui/e2e/smoke.spec.ts', `tz: '${zone}'`, [])).toEqual([])
    expect(scanFile('apps/core/src/x.ts', "timeZone: 'UTC'", [])).toEqual([])
  })

  it('finds the owner’s name as a whole word, in any case', () => {
    const names = ownerNameWords(JSON.stringify({ name: 'Sam Ri Doe-Smith' }))
    expect(names).toEqual(['Sam', 'Doe-Smith'])
    expect(scanFile('apps/ui/src/hello.tsx', 'Hello, SAM!', names)).toHaveLength(1)
    expect(scanFile('apps/ui/src/hello.tsx', 'samples', names)).toEqual([])
  })

  it('ignores v0.1, the docs and files that are not code', () => {
    expect(scanFile('hub/hub.mjs', `'${userFolder}'`, [])).toEqual([])
    expect(scanFile('docs/adr/0007.md', `'${userFolder}'`, [])).toEqual([])
    expect(scanFile('apps/core/README.md', `'${zone}'`, [])).toEqual([])
  })
})

describe('ownerNameWords', () => {
  it('reads the name from profile.local.json, and nothing from a broken or missing one', () => {
    expect(ownerNameWords(String.fromCharCode(0xfeff) + '{"name":"Alex"}')).toEqual(['Alex'])
    expect(ownerNameWords('{"name":')).toEqual([])
    expect(ownerNameWords('{"timeZone":"UTC"}')).toEqual([])
    expect(ownerNameWords(null)).toEqual([])
  })
})
