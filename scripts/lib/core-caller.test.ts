import { describe, expect, it } from 'vitest'
import { scanCoreCaller } from './core-caller.ts'

describe('scanCoreCaller', () => {
  it('finds a core caller in any quotes, on one line or across lines', () => {
    const text = [
      "await host.call('zorbulon.feed', {}, { caller: { kind: 'core', id: 'x' } })",
      'const a = { kind: "core", id: "y" }',
      'const b = {',
      '  id: `z`,',
      '  kind:',
      '    `core`,',
      '}',
      `const c = { 'kind': 'core' }`,
      'const d = { "kind": "core" }',
    ].join('\n')
    expect(scanCoreCaller('apps/core/src/zorbulon.ts', text).map((f) => f.line)).toEqual([
      1, 2, 5, 8, 9,
    ])
    expect(scanCoreCaller('plugins/zorbulon/server/index.ts', "{ kind: 'core' }")).toHaveLength(1)
    // A test's fixtures and helpers aren't tests: they may run as a live core.
    expect(scanCoreCaller('apps/core/test/helpers.ts', "{ kind: 'core' }")).toHaveLength(1)
  })

  it('passes other kinds, comparisons, comments, readonly fields and tests', () => {
    const text = [
      "if (caller?.kind === 'core') return",
      "const c = { kind: 'plugin', id: 'core' }",
      "// a comment may say kind: 'core'",
      " * so may a doc comment: kind: 'core'",
      "  readonly kind: 'core'",
      "  readonly kind = 'core'",
      "/** kind: 'core' in a doc comment's first line */",
    ].join('\n')
    expect(scanCoreCaller('apps/core/src/zorbulon.ts', text)).toEqual([])
    const caller = "{ kind: 'core', id: 'shell' }"
    for (const file of [
      'apps/core/test/zorbulon.test.ts',
      'plugins/zorbulon/test/zorbulon.test.ts',
      'docs/zorbulon.md',
    ]) {
      expect(scanCoreCaller(file, caller)).toEqual([])
    }
    expect(scanCoreCaller('apps/core/src/http/routes/actions.ts', caller)).toHaveLength(1)
    // The Telegram location's hand-off to Presence is gone (#1409): its old file has no pass.
    expect(scanCoreCaller('apps/core/src/telegram/location.ts', caller)).toHaveLength(1)
  })
})
