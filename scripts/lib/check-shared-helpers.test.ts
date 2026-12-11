import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkFiles } from './check-plugins.ts'
import { sharedHelperProblems, sharedHelpersDefined } from './check-shared-helpers.ts'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'silas-shared-helpers-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const write = async (file: string, content = '') => {
  await mkdir(join(dir, file, '..'), { recursive: true })
  await writeFile(join(dir, file), content)
}

/** A synthetic plugin folder that passes the file checks, with `files` added to it. */
async function plugin(files: Record<string, string>) {
  await write(
    'package.json',
    JSON.stringify({
      name: '@silas/plugin-notes',
      private: true,
      type: 'module',
      scripts: { typecheck: 'tsc' },
      dependencies: { '@silas/sdk': 'workspace:*' },
    }),
  )
  for (const f of ['tsconfig.json', 'manifest.ts', 'server/index.ts', 'README.md']) await write(f)
  await write('contract.ts', "import { defineAction } from '@silas/sdk'\n")
  await write('test/a.test.ts')
  for (const [file, content] of Object.entries(files)) await write(file, content)
}

describe('the shared-helpers rule in the plugin checks', () => {
  it('refuses a plugin that defines its own oneLine, and names the SDK export', async () => {
    await plugin({
      'server/text.ts':
        "export const oneLine = (s: string) => s.replace(/\\s+/g, ' ').trim()\n" +
        'export const title = (s: string) => oneLine(s)\n',
    })
    expect(await checkFiles(dir, 'notes')).toEqual([
      `server/text.ts defines its own "oneLine"; import { oneLine } from '@silas/sdk' instead (it exports oneLine, squash, clamp, noLinks, answering), or give a helper that works differently a name that says how`,
    ])
  })

  it('names @silas/ui for a hook it exports (DC-22)', async () => {
    // The rule reads names, not folders: a file under server/ keeps the synthetic plugin small.
    await plugin({
      'server/focus.ts': 'export function useFocusRing() {\n  return { ring: {} }\n}\n',
    })
    expect(await checkFiles(dir, 'notes')).toEqual([
      `server/focus.ts defines its own "useFocusRing"; import { useFocusRing } from '@silas/ui' instead (it exports useFocusRing), or give a helper that works differently a name that says how`,
    ])
  })

  it('passes a plugin that imports the three, and leaves its tests alone', async () => {
    await plugin({
      'server/text.ts':
        "import { clamp, oneLine, squash } from '@silas/sdk'\n" +
        'export const title = (s: string) => oneLine(squash(s), clamp(s.length, 1, 80))\n',
      'test/text.test.ts': "const oneLine = 'x'.repeat(300)\n",
      'server/text.test.ts': 'const clamp = 3\n',
    })
    expect(await checkFiles(dir, 'notes')).toEqual([])
  })
})

describe('sharedHelpersDefined', () => {
  it('finds a function or a constant with one of the names, wherever it is declared', () => {
    expect(sharedHelpersDefined('function clamp(n: number) {\n  return n\n}\n')).toEqual(['clamp'])
    expect(sharedHelpersDefined('export async function squash() {}\n')).toEqual(['squash'])
    expect(
      sharedHelpersDefined(
        'export function name(hex: string) {\n  const clamp = (v: number) => Math.max(0, v)\n  let squash\n}\n',
      ),
    ).toEqual(['clamp', 'squash'])
    // A style object is a constant too: it takes another name.
    expect(
      sharedHelpersDefined("const oneLine: CSSProperties = { whiteSpace: 'nowrap' }\n"),
    ).toEqual(['oneLine'])
  })

  it('passes a name that says how it differs, a use, a property and a comment', () => {
    const fine = [
      'const clampHue = (v: number) => clamp(Math.round(v), 0, 65535)',
      'export function cutAtWord(text: string) {}',
      'const oneLineText = (max: number) => z.string().max(max)',
      'const title = oneLine(raw, 80)',
      'const look = { clamp: 3, squash: true }',
      'const cut = (clamp: number) => clamp + 1',
      '// const clamp = (v: number) => v',
      '/**\n * Once this was:\nfunction oneLine(s: string) {}\n */',
    ]
    expect(sharedHelpersDefined(fine.join('\n'))).toEqual([])
    expect(sharedHelperProblems('server/text.ts', fine.join('\n'))).toEqual([])
  })
})
