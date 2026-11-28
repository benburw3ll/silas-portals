// Builds the unpacked extension into dist/: the TypeScript compiled as ES modules, its manifest
// (version from package.json, the fixed key from identity.txt, the declared hosts and drawn hosts
// from src/hosts.gen.ts) and the popup's page. `pnpm --filter @silas/extension build`; the core
// bundle runs it too, so a staged build carries the extension (ADR-0051). `--out <folder>` builds
// the same into another folder (the tests build there, so dist/ is never touched by a test run).
import { spawnSync } from 'node:child_process'
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { BROWSER_HOSTS, DRAWN_HOSTS } from './src/hosts.gen.ts'
import { manifestOf } from './src/manifest.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const { values } = parseArgs({ options: { out: { type: 'string' } } })
const dist = values.out === undefined ? join(here, 'dist') : resolve(values.out)
// The folder is emptied first: never this package or a folder that holds it.
const fromOut = relative(dist, here)
if (fromOut === '' || (!fromOut.startsWith('..') && !isAbsolute(fromOut))) {
  throw new Error(`refusing to build into ${dist}`)
}

await rm(dist, { recursive: true, force: true })
const tsc = createRequire(join(here, 'package.json')).resolve('typescript/bin/tsc')
const built = spawnSync(
  process.execPath,
  [tsc, '-p', join(here, 'tsconfig.build.json'), '--outDir', dist],
  { stdio: 'inherit' },
)
if (built.status !== 0) throw new Error('the extension did not compile')

const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8')) as { version: string }
const key = (await readFile(join(here, 'identity.txt'), 'utf8')).trim()
const manifest = manifestOf({
  version: pkg.version,
  key,
  hosts: BROWSER_HOSTS,
  drawnHosts: DRAWN_HOSTS,
})
await writeFile(join(dist, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
await copyFile(join(here, 'popup.html'), join(dist, 'popup.html'))
console.log(`Built the extension ${pkg.version} in ${dist}`)
