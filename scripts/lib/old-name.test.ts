import { describe, expect, it } from 'vitest'
import { scanOldName } from './old-name.ts'

// Assembled at runtime, so this file doesn't trip its own check.
const old = ['Widget', 'Butler'].join('')

describe('scanOldName', () => {
  it('finds the old name in any spelling, in code and docs alike', () => {
    const text = [
      'fine',
      `the ${old} hub`,
      `${old.toLowerCase()}.db`,
      ['widget', 'butler'].join(' '),
      ['widget', 'butler'].join('-'),
      ['WIDGET', 'BUTLER'].join('_'),
    ].join('\n')
    expect(scanOldName('apps/core/src/x.ts', text).map((f) => f.line)).toEqual([2, 3, 4, 5, 6])
    expect(scanOldName('README.md', old)).toEqual([{ file: 'README.md', line: 1 }])
  })

  it('allows history and the migration code, and skips binary files', () => {
    for (const file of [
      'docs/adr/0007-data-home-and-legacy-root.md',
      'docs/migration/status.md',
      'apps/core/src/ops/legacy-home.ts',
      'apps/desktop/src-tauri/icons/icon.ico',
    ]) {
      expect(scanOldName(file, old)).toEqual([])
    }
    expect(scanOldName('docs/adr/0019-later.md', old)).toHaveLength(1)
    expect(scanOldName('apps/desktop/src-tauri/src/main.rs', old)).toHaveLength(1)
  })
})
