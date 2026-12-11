import { describe, expect, it } from 'vitest'
import {
  ALLOW_MARKER,
  checkCommitMessage,
  checkPushRefs,
  forbiddenPaths,
  scanAddedLines,
} from './guards.ts'

// Fake secrets are assembled at runtime so this file never contains a secret-shaped literal.
const fake = {
  anthropic: 'sk-' + 'ant-' + 'a'.repeat(40),
  telegram: '123456789' + ':AA' + 'b'.repeat(33),
  privateKey: '-----BEGIN ' + 'PRIVATE KEY-----',
  silasPortals: 'wb' + '_' + 'c'.repeat(43),
}

const diffAdding = (file: string, lines: string[], start = 1) =>
  [
    `diff --git a/${file} b/${file}`,
    `+++ b/${file}`,
    `@@ -0,0 +${start},${lines.length} @@`,
    ...lines.map((l) => '+' + l),
  ].join('\n')

describe('forbiddenPaths', () => {
  it('rejects runtime data, secrets, archives and key-like files', () => {
    const bad = [
      'data/hub/bot.json',
      'secrets/x.json',
      'archive/old.ps1',
      'apps/core/.dev-home/wb.db',
      '.dev-bot-home/silas-portals.db',
      '.dev-fixture-home/silas-portals.db',
      '.e2e-home/silas-portals.db',
      '.readme-shots-home/blobs/a.jpg',
      '.evals/2026-01-02/transcript.json',
      'profile.local.json',
      'anthropic.key',
      '.env',
      'apps/core/.env.local',
    ]
    expect(forbiddenPaths(bad)).toHaveLength(bad.length)
  })

  it('allows normal source files, docs and the env example', () => {
    const ok = [
      'apps/core/src/main.ts',
      'docs/adr/README.md',
      '.env.example',
      'scripts/evals/home.ts',
      'apps/core/src/ops/legacy-home.ts',
    ]
    expect(forbiddenPaths(ok)).toEqual([])
  })

  it('only matches data/ at the repo root', () => {
    expect(forbiddenPaths(['plugins/weight/src/data/schema.ts'])).toEqual([])
  })
})

describe('scanAddedLines', () => {
  it('finds secrets in added lines with file and line, without echoing them', () => {
    const findings = scanAddedLines(
      diffAdding('src/a.ts', ['const ok = 1', `const k = '${fake.anthropic}'`], 10),
    )
    expect(findings).toEqual([{ file: 'src/a.ts', line: 11, kind: 'Anthropic API key' }])
    expect(JSON.stringify(findings)).not.toContain(fake.anthropic)
  })

  it('recognises Telegram tokens, private keys and our own API tokens', () => {
    const kinds = scanAddedLines(
      diffAdding('x.txt', [fake.telegram, fake.privateKey, fake.silasPortals]),
    ).map((f) => f.kind)
    expect(kinds).toEqual(['Telegram bot token', 'private key', 'Silas Portals API token'])
  })

  it('ignores removed and context lines, and lines with the allow marker', () => {
    const diff = [
      '+++ b/x.ts',
      '@@ -1,2 +1,1 @@',
      `-${fake.anthropic}`,
      `+const k = '${fake.anthropic}' // ${ALLOW_MARKER}`,
    ].join('\n')
    expect(scanAddedLines(diff)).toEqual([])
  })

  it('scans an added line that starts with "++ " and never takes it for a file name', () => {
    const findings = scanAddedLines(
      diffAdding('notes.md', [`++ ${fake.anthropic}`, `plain ${fake.anthropic}`]),
    )
    expect(findings).toEqual([
      { file: 'notes.md', line: 1, kind: 'Anthropic API key' },
      { file: 'notes.md', line: 2, kind: 'Anthropic API key' },
    ])
    expect(JSON.stringify(findings)).not.toContain(fake.anthropic)
  })

  it('does not flag a redaction regex', () => {
    expect(scanAddedLines(diffAdding('w.ps1', ["-replace 'sk-ant-[A-Za-z0-9_-]+','***'"]))).toEqual(
      [],
    )
  })
})

describe('checkCommitMessage', () => {
  it.each([
    'feat(usage): add the usage plugin',
    'fix(core): close auth holes',
    'docs: ADRs',
    'refactor(core)!: rename actions',
    'Merge branch main',
    'fixup! feat: x',
  ])('accepts %s', (msg) => {
    expect(checkCommitMessage(msg + '\n\nbody\n')).toBeNull()
  })

  it.each(['Lights reminder: add a button', 'feature: x', 'fix:no space', ''])(
    'rejects %j',
    (msg) => {
      expect(checkCommitMessage(msg)).toBeTypeOf('string')
    },
  )

  it('skips comment lines and rejects over-long headers', () => {
    expect(checkCommitMessage('# Please enter\nci: run checks')).toBeNull()
    expect(checkCommitMessage('docs: ' + 'x'.repeat(100))).toMatch(/keep it to 100/)
  })
})

describe('checkPushRefs', () => {
  const sha = 'a'.repeat(40)
  it('blocks pushes to main', () => {
    expect(checkPushRefs(`refs/heads/main ${sha} refs/heads/main ${sha}\n`)).toMatch(/blocked/)
  })
  it('allows branches and tags', () => {
    expect(
      checkPushRefs(
        `refs/heads/m0/hooks ${sha} refs/heads/m0/hooks ${sha}\nrefs/tags/v1 ${sha} refs/tags/v1 ${sha}`,
      ),
    ).toBeNull()
    expect(checkPushRefs('')).toBeNull()
  })
})
