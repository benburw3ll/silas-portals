import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodeText, isScanned, ownerNameWords, ownerNamesFrom, scanFile } from './personal.ts'

// Assembled at runtime, so this file doesn't trip its own check.
const userFolder = ['C:', 'Users', 'someone', 'silas-portals'].join('\\')
const zone = ['Europe', 'Paris'].join('/')
const usOffset = ['2026-01-02T08:00:00.123', '06:00'].join('-')
const listed = ['zorbul', 'ism'].join('')
const kinds = (file: string, text: string, names: string[] = []) =>
  scanFile(file, text, names).map((f) => f.kind)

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

  it('finds a user folder as Git Bash and WSL spell it (#791)', () => {
    const gitBash = ['', 'c', 'Users', 'someone', 'x'].join('/')
    const wsl = ['', 'mnt', 'd', 'users', 'someone'].join('/')
    for (const p of [gitBash, wsl, `file://${gitBash}`]) {
      expect(kinds('scripts/x.ts', `'${p}'`)).toEqual(['user-path'])
    }
    for (const p of ['src/c/Users/x', './c/Users/x', ['', 'c', 'Users', 'Public'].join('/')]) {
      expect(kinds('scripts/x.ts', `'${p}'`)).toEqual([])
    }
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

  it('finds a time zone in any case, and the legacy US/ and Canada/ names (#791)', () => {
    for (const z of [
      zone.toLowerCase(),
      ['america', 'chicago'].join('/'),
      ['US', 'Central'].join('/'),
      ['us', 'eastern'].join('/'),
      ['Canada', 'Mountain'].join('/'),
      ['Mexico', 'General'].join('/'),
      ['CST6', 'CDT'].join(''),
      ['etc', 'gmt+6'].join('/'),
    ]) {
      expect(kinds('apps/core/src/x.ts', `tz: '${z}'`)).toEqual(['time-zone'])
    }
    // A locale in a URL is not a zone.
    expect(kinds('README.md', 'https://learn.example.com/en-us/windows/terminal')).toEqual([])
  })

  it('finds a fixture time stamp with an offset of the owner’s kind, tests included (#791)', () => {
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
    // A space before the time when seconds are there, an hour-only offset, the compact form.
    for (const stamp of [
      ['2026-01-02 08:00:00', '06:00'].join('-'),
      ['2026-01-02 08:00:00.5', '0500'].join('-'),
      ['2026-01-02T08:00:00', '06'].join('-'),
      ['20260102T080000', '0600'].join('-'),
      ['20260102T0800', '07'].join('-'),
      // git's own date formats: a space before the offset.
      ['2026-11-20 03:43:45', '0600'].join(' -'),
      ['Fri Nov 20 03:43:45 2026', '0600'].join(' -'),
    ]) {
      expect(kinds('plugins/x/test/a.json', `"${stamp}"`)).toEqual(['utc-offset'])
    }
    // Z and the offsets a fixture may use (#790), a bare duration and a date range pass.
    for (const stamp of [
      '2026-01-02T08:00:00-06:30',
      '20260102T080000-0630',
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
      '.claude/scribe.md',
      '.claude/skills/lorekeeper/references/lore-map.md',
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
    // Only "Needs " exactly: another case or another word before the name is the name.
    for (const line of ['this needs Sam', 'NEEDS Sam', 'Kneeds Sam', 'Needs  Sam']) {
      expect(scanFile('AGENTS.md', line, names)).toHaveLength(1)
    }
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

  it('scans every Markdown file and the skills’ scripts, and nothing else (#791)', () => {
    for (const file of ['LICENSE', 'LICENSE.md', 'docs/readme/avatar.svg', 'docs/readme/a.png']) {
      expect(isScanned(file)).toBe(false)
      expect(scanFile(file, `'${userFolder}' ${zone}`, [])).toEqual([])
    }
    for (const file of [
      'CLAUDE.md',
      'SECURITY.md',
      '.github/ISSUE_TEMPLATE/bug.md',
      'docs/x.mdx',
      'NOTES.MD',
      '.claude/skills/assayer/scripts/pulse.mjs',
      '.claude/scribe-facts.mjs',
      'scripts/templates/plugin/README.md.tmpl',
      'scripts/templates/plugin/server/index.ts.tmpl',
      'docs/adr/0007.md',
      'apps/core/src/x.ts',
    ]) {
      expect(isScanned(file)).toBe(true)
      expect(kinds(file, `'${userFolder}'`)).toEqual(['user-path'])
    }
  })

  it('scans migrations, the helper and shell scripts, CI, the docs’ pages and the root configs', () => {
    for (const file of [
      'plugins/weight/migrations/0001_init/migration.sql',
      'apps/core/migrations/core/0001_init/migration.sql',
      'scripts/templates/plugin/migrations/__STAMP___init/migration.sql.tmpl',
      'plugins/presence/helper/main.py',
      'scripts/ci/setup.sh',
      'apps/desktop/scripts/install.cmd',
      'apps/desktop/scripts/run.bat',
      '.github/workflows/ci.yml',
      '.github/dependabot.yml',
      'docs/design/console-concept.html',
      'package.json',
      'pnpm-lock.yaml',
      'lefthook.yml',
      'vitest.config.ts',
      'eslint.config.mjs',
      '.pnpmfile.cjs',
    ]) {
      expect(isScanned(file), file).toBe(true)
      expect(kinds(file, `'${userFolder}' ${zone}`), file).toEqual(['user-path', 'time-zone'])
    }
  })
})

describe('decodeText', () => {
  it('decodes by byte-order mark, and refuses NULs without one', () => {
    const text = `zone ${zone}`
    const le = Buffer.from(`\uFEFF${text}`, 'utf16le')
    expect(decodeText(le)).toBe(text)
    expect(decodeText(Buffer.from(le).swap16())).toBe(text)
    expect(decodeText(Buffer.from(`\uFEFF${text}`, 'utf8'))).toBe(text)
    expect(decodeText(Buffer.from(text, 'utf16le'))).toBeNull()
    expect(decodeText(Buffer.from([0xfe, 0xff, 0x00]))).toBeNull()
    // UTF-32 starts like UTF-16 LE, and still holds NULs once decoded.
    expect(decodeText(Buffer.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0]))).toBeNull()
  })
})

describe('ownerNamesFrom', () => {
  const root = join('main', 'checkout')
  const common = join(root, '.git')
  const source = (profile: string | null, userName: string | null, commonDir: string | null) => ({
    gitCommonDir: () => commonDir,
    readFile: (path: string) => (path === join(root, 'profile.local.json') ? profile : null),
    gitUserName: () => userName,
  })

  it("reads the main checkout's profile, else git's user.name, else nothing", () => {
    const named = JSON.stringify({ name: 'Zorbulon Quux' })
    expect(ownerNamesFrom(source(named, 'Other Person', common))).toEqual(['Zorbulon', 'Quux'])
    const unnamed = JSON.stringify({ timeZone: 'UTC' })
    expect(ownerNamesFrom(source(unnamed, 'Zorbulon Quux', common))).toEqual(['Zorbulon', 'Quux'])
    expect(ownerNamesFrom(source(named, null, null))).toEqual([])
    expect(ownerNamesFrom(source(null, null, common))).toEqual([])
    const names = ownerNamesFrom(source(null, 'Zorbulon Quux', common))
    expect(kinds('.github/ISSUE_TEMPLATE/bug.md', 'ask zorbulon', names)).toEqual(['owner-name'])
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
