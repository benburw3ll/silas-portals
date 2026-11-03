import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkDefinition, checkFiles, importsOf } from './check-plugins.ts'

const plugins = fileURLToPath(new URL('../../plugins/', import.meta.url))

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-check-plugin-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const write = async (file: string, content = '') => {
  await mkdir(join(dir, file, '..'), { recursive: true })
  await writeFile(join(dir, file), content)
}

/** A minimal plugin folder that passes the file checks. */
async function goodPlugin() {
  await write(
    'package.json',
    JSON.stringify({
      name: '@widgetbutler/plugin-notes',
      private: true,
      type: 'module',
      scripts: { typecheck: 'tsc' },
      dependencies: { '@widgetbutler/sdk': 'workspace:*' },
    }),
  )
  for (const f of [
    'tsconfig.json',
    'manifest.ts',
    'server/index.ts',
    'README.md',
    'test/a.test.ts',
  ]) {
    await write(f)
  }
  await write(
    'contract.ts',
    "import { z } from 'zod'\nimport { defineAction } from '@widgetbutler/sdk'\n",
  )
}

describe('checkFiles', () => {
  it('passes a complete plugin', async () => {
    await goodPlugin()
    expect(await checkFiles(dir, 'notes')).toEqual([])
  })

  it('names each missing file and package setting', async () => {
    await write('package.json', JSON.stringify({ name: 'notes' }))
    expect(await checkFiles(dir, 'notes')).toEqual([
      'tsconfig.json is missing',
      'manifest.ts is missing',
      'contract.ts is missing',
      'server/index.ts is missing',
      'README.md is missing',
      'package.json "name" must be "@widgetbutler/plugin-notes"',
      'package.json must be "private": true',
      'package.json must be "type": "module"',
      'package.json must depend on "@widgetbutler/sdk": "workspace:*"',
      'package.json needs a "typecheck" script',
      'test/ has no *.test.ts or *.test.tsx files',
    ])
  })

  it('keeps Node and server code out of the contract and the widget', async () => {
    await goodPlugin()
    await write(
      'contract.ts',
      "import { readFile } from 'node:fs/promises'\nimport x from './server/db.ts'\n",
    )
    await write(
      'ui/index.tsx',
      "import os from 'os'\nexport default function W() { return null }\n",
    )
    await write('ui/tsconfig.json')
    expect(await checkFiles(dir, 'notes')).toEqual([
      'contract.ts imports a Node module ("node:fs/promises"); it must run in a widget too',
      'contract.ts imports server code ("./server/db.ts"); it must run in a widget too',
      'ui/index.tsx imports a Node module ("os"); it must run in a widget too',
    ])
  })

  it('wants a default export and the React tsconfigs for a widget', async () => {
    await goodPlugin()
    await write('ui/index.tsx', 'export function W() { return null }\n')
    await write('test/w.test.tsx')
    expect(await checkFiles(dir, 'notes')).toEqual([
      'ui/tsconfig.json is missing',
      'test/tsconfig.json is missing',
      'ui/index.tsx must export the widget as its default',
    ])
  })

  it('refuses a folder name that is not a plugin id', async () => {
    await goodPlugin()
    expect((await checkFiles(dir, 'My_Notes'))[0]).toMatch(/must be a plugin id/)
  })
})

describe('importsOf', () => {
  it('finds static, side-effect and dynamic imports', () => {
    expect(
      importsOf(
        "import a from 'a'\nimport 'b.css'\nexport { c } from \"c\"\nconst d = await import('d')",
      ),
    ).toEqual(['a', 'b.css', 'c', 'd'])
  })
})

describe('checkDefinition', () => {
  it('passes the real plugins', async () => {
    for (const id of ['example', 'usage']) {
      expect(await checkDefinition(join(plugins, id), id)).toEqual([])
    }
  })

  it('catches a manifest id that differs from the folder, and a server that fails to load', async () => {
    expect(await checkDefinition(join(plugins, 'usage'), 'usage-2')).toEqual([
      'the manifest\'s id is "usage", but the folder is "usage-2"',
    ])
    await write('server/index.ts', 'throw new Error("boom")')
    expect(await checkDefinition(dir, 'notes')).toEqual(["server/index.ts doesn't load: boom"])
  })
})
