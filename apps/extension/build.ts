// Builds the unpacked extension into dist/: the TypeScript compiled as ES modules, its manifest
// (version from package.json, the fixed key from identity.txt, the declared hosts and drawn hosts
// from src/hosts.gen.ts) and the popup's page. `pnpm --filter @silas/extension build`; the core
// bundle runs it too, so a staged build carries the extension (ADR-0051). `--out <folder>` builds
// the same into another folder (the tests build there, so dist/ is never touched by a test run).
//
// `--test-grants` builds a TEST build into its own folder (e2e/dist unless `--out` says another),
// for the real-Chromium spec against a local fake store (#1337): drawn reading and acting switched
// on for TEST_STORE by the worker itself (src/grants.ts), the store's host permission and
// `scripting` granted by its manifest, no `key` (so its id is one no native host allows: it never
// reaches a real core) and a name that says what it is. The real build is unchanged by it, and
// test/build.test.ts proves the real build holds none of it.
import { spawnSync } from 'node:child_process'
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { originOf } from './src/fetch.ts'
import { ACT_HOSTS, BROWSER_HOSTS, DRAWN_HOSTS } from './src/hosts.gen.ts'
import { manifestOf } from './src/manifest.ts'

/** The one store a test build switches on: the fake store the spec maps it to plays it. */
const TEST_STORE = 'www.amazon.com'

const here = fileURLToPath(new URL('.', import.meta.url))
const { values } = parseArgs({
  options: { out: { type: 'string' }, 'test-grants': { type: 'boolean', default: false } },
})
const test = values['test-grants']
const dist =
  values.out !== undefined
    ? resolve(values.out)
    : test
      ? join(here, 'e2e', 'dist')
      : join(here, 'dist')
// The folder is emptied first: never this package or a folder that holds it.
const fromOut = relative(dist, here)
if (fromOut === '' || (!fromOut.startsWith('..') && !isAbsolute(fromOut))) {
  throw new Error(`refusing to build into ${dist}`)
}
if (test && !(ACT_HOSTS.includes(TEST_STORE) && DRAWN_HOSTS.includes(TEST_STORE))) {
  throw new Error(`${TEST_STORE} is no longer a host a portal acts on`)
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
const real = manifestOf({
  version: pkg.version,
  key,
  hosts: BROWSER_HOSTS,
  drawnHosts: DRAWN_HOSTS,
})
let manifest: Record<string, unknown> = real
if (test) {
  // The test build only: the grants the owner's presses give, written in, and no fixed id.
  const rest: Partial<typeof real> = { ...real }
  delete rest.key
  const store = originOf(TEST_STORE)
  manifest = {
    ...rest,
    name: 'Silas Portals (test build)',
    permissions: [...real.permissions, 'scripting'],
    host_permissions: [store],
    optional_permissions: [],
    optional_host_permissions: real.optional_host_permissions.filter((o) => o !== store),
  }
  await writeFile(
    join(dist, 'grants.js'),
    `// A test build (build.ts --test-grants): never shipped.\nexport const TEST_GRANTS = ${JSON.stringify([TEST_STORE])};\n`,
  )
}
await writeFile(join(dist, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
await copyFile(join(here, 'popup.html'), join(dist, 'popup.html'))
console.log(`Built the ${test ? 'TEST ' : ''}extension ${pkg.version} in ${dist}`)
