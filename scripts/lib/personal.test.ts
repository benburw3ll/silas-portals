import { describe, expect, it } from 'vitest'
import { isScanned, ownerNameWords, scanFile } from './personal.ts'

// Assembled at runtime, so this file doesn't trip its own check.
const userFolder = ['C:', 'Users', 'someone', 'silas-portals'].join('\\')
const zone = ['Europe', 'Paris'].join('/')
const usOffset = ['2026-01-02T08:00:00.123', '06:00'].join('-')
const listed = ['zorbul', 'ism'].join('')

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

  it('finds a fixture time stamp with an offset of the owner’s kind, tests included (#791)', () => {
    const kinds = (file: string, text: string) => scanFile(file, text, []).map((f) => f.kind)
    expect(kinds('plugins/whoop/test/golden/typical.api.json', `"start": "${usOffset}"`)).toEqual([
      'utc-offset',
    ])
    expect(
      kinds('plugins/weight/test/csv.test.ts', `'${usOffset.replace(':00.123', '')}'`),
    ).toEqual(['utc-offset'])
    // No colon, and the other US bands.
    expect(kinds('plugins/x/test/a.json', `"${usOffset.replace('-06:00', '-0600')}"`)).toEqual([
      'utc-offset',
    ])
    for (const band of ['04', '05', '07', '08', '09', '10']) {
      expect(kinds('plugins/x/test/a.json', usOffset.replace('-06:00', `-${band}:00`))).toEqual([
        'utc-offset',
      ])
    }
    // Z and the offsets a fixture may use (#790), a bare duration and a date range pass.
    for (const stamp of [
      '2026-01-02T08:00:00.123Z',
      '2026-01-02T08:00:00.123+01:00',
      '2026-01-02T08:00:00.123-03:00',
      '2026-01-02T08:00:00+05:30',
      '08:00-09:00',
      'quiet hours 22:00-07:00',
      '2026-01-02 08:00-06:00',
      '2026-01-02 08:00 to 2026-01-03',
    ]) {
      expect(kinds('plugins/x/test/a.json', stamp)).toEqual([])
    }
  })

  it('finds the owner’s name as a whole word, in any case', () => {
    const names = ownerNameWords(JSON.stringify({ name: 'Sam Ri Doe-Smith' }))
    expect(names).toEqual(['Sam', 'Doe-Smith'])
    expect(scanFile('apps/ui/src/hello.tsx', 'Hello, SAM!', names)).toHaveLength(1)
    expect(scanFile('apps/ui/src/hello.tsx', 'samples', names)).toEqual([])
  })

  it('scans the docs for a user folder, a time zone and the owner’s name, in every doc (#791)', () => {
    const names = ownerNameWords(JSON.stringify({ name: 'Sam Doe' }))
    for (const file of [
      'README.md',
      'AGENTS.md',
      'docs/ARCHITECTURE.md',
      'docs/adr/0007-x.md',
      'docs/lore/chronicle.md',
      '.claude/skills/scribe/SKILL.md',
      '.claude/skills/scribe/references/issue-shape.md',
      'plugins/weight/README.md',
      'apps/core/README.md',
    ]) {
      const text = `one\nthe folder \`${userFolder}\`\nzone ${zone}\nby Sam, at 2026-01-02T08:00:00${usOffset.slice(-6)}`
      expect(scanFile(file, text, names).map((f) => [f.line, f.kind])).toEqual([
        [2, 'user-path'],
        [3, 'time-zone'],
        [4, 'utc-offset'],
        [4, 'owner-name'],
      ])
    }
  })

  it('leaves LICENSE, the Project’s "Needs <name>" status and an ADR’s Deciders line alone', () => {
    const names = ownerNameWords(JSON.stringify({ name: 'Sam Doe' }))
    expect(isScanned('LICENSE')).toBe(false)
    expect(scanFile('LICENSE', 'Copyright Sam Doe', names)).toEqual([])
    expect(
      scanFile('AGENTS.md', 'Status Needs Sam waits on the owner; Todo `9dd9c4b0`', names),
    ).toEqual([])
    expect(scanFile('AGENTS.md', 'Needs Sam, and Sam reviews', names)).toHaveLength(1)
    expect(
      scanFile('docs/adr/0042-x.md', '- Deciders: Sam (owner); drafted by Claude', names),
    ).toEqual([])
    // Only an ADR's own Deciders line, and only the name on it.
    expect(scanFile('docs/design/x.md', '- Deciders: Sam', names)).toHaveLength(1)
    expect(scanFile('docs/adr/0042-x.md', `- Deciders: Sam, from ${userFolder}`, names)).toEqual([
      { file: 'docs/adr/0042-x.md', line: 1, kind: 'user-path' },
    ])
    expect(scanFile('docs/adr/0042-x.md', 'Deciders: Sam', names)).toHaveLength(1)
  })

  it('finds a listed word in a doc, in any case, and never in code (#791)', () => {
    for (const file of ['README.md', 'docs/brand.md', '.claude/skills/lorekeeper/SKILL.md']) {
      expect(scanFile(file, `The ${listed.toUpperCase()} goblin`, [])).toEqual([
        { file, line: 1, kind: 'listed-word' },
      ])
      expect(scanFile(file, `${listed}s and a ${listed}-ish word`, [])).toHaveLength(1)
      expect(scanFile(file, 'a plain line', [])).toEqual([])
    }
    expect(scanFile('apps/core/src/x.ts', `// ${listed}`, [])).toEqual([])
  })

  it('ignores files that are neither code nor docs', () => {
    for (const file of ['LICENSE', 'docs/readme/avatar.svg', 'data/notes.md', '.github/x.md']) {
      expect(isScanned(file)).toBe(false)
      expect(scanFile(file, `'${userFolder}' ${zone}`, [])).toEqual([])
    }
    expect(isScanned('docs/adr/0007.md')).toBe(true)
    expect(isScanned('apps/core/src/x.ts')).toBe(true)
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
