// Builds core into one folder a plain node.exe can run with nothing else installed:
//   core.mjs, cli.mjs  the service and the command line, each one ESM file
//   browser-host.mjs   the native messaging host the owner's browser starts for the Silas
//                      extension (src/tools/browser-host.ts, ADR-0051)
//   claude-statusline.mjs
//                      Claude Code's statusline, which saves Claude's plan limits to the data
//                      home (src/tools/claude-statusline.ts); Node built-ins only, so it's quick
//   assets/           files the code finds through new URL(..., import.meta.url): migrations,
//                      and the built UI (apps/ui/dist), which core serves to the shell's windows
//                      (src/http/ui.ts, #204), so a UI change installs as a core-only change,
//                      and the built Silas extension (apps/extension/dist), which linking a
//                      browser copies into the data home (ops/browser-link.ts)
//   node_modules/      only the keyring, whose native module can't be bundled
//   licences.json      every third-party package in the bundle and its licence, the UI's included
//   build.json         which commit this is (lib/build-stamp.ts); core reads it at start
// It fails, leaving no bundle, if any of those packages isn't permissively licensed (see
// lib/licences.ts) and isn't a reviewed exception in scripts/licences-allowed.json.
// Usage: node scripts/bundle-core.ts [outDir]   (default apps/core/dist)
import { spawnSync } from 'node:child_process'
import { cp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'rolldown'
import { build as buildVite } from 'vite'
import { BUILD_FILE, buildStamp, gitIn } from './lib/build-stamp.ts'
import { rewriteAssetUrls, type Asset } from './lib/bundle.ts'
import { checkLicences, packagesOf, readExceptions, unusedExceptions } from './lib/licences.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const coreDir = join(repo, 'apps', 'core')
const out = process.argv[2] ?? join(coreDir, 'dist')
// Read first, so the tree is judged as it was before this build wrote anything.
const stamp = buildStamp(gitIn(repo))

/** Every module whose code went into the bundle or the UI, for the licence check. */
const bundled = new Set<string>()

// The UI first: the bundle's assets/ takes a copy of apps/ui/dist (src/http/ui.ts finds it).
const ui = await buildVite({
  configFile: join(repo, 'apps', 'ui', 'vite.config.ts'),
  logLevel: 'warn',
})
for (const output of Array.isArray(ui) ? ui : [ui]) {
  if (!('output' in output)) throw new Error('the UI build did not finish')
  for (const file of output.output) {
    if (file.type === 'chunk') for (const id of file.moduleIds) bundled.add(id)
  }
}

// The extension next: ops/browser-link.ts points at apps/extension/dist, which assets/ copies.
const extension = spawnSync(process.execPath, [join(repo, 'apps', 'extension', 'build.ts')], {
  stdio: 'inherit',
})
if (extension.status !== 0) throw new Error('the extension build did not finish')

/** Loaded at runtime, not bundled: the keyring's native module, and ws's optional speed-ups. */
const KEYRING = '@napi-rs/keyring'
const EXTERNAL = [KEYRING, 'bufferutil', 'utf-8-validate']

const assets = new Map<string, Asset>()
const assetUrls: Plugin = {
  name: 'silas-asset-urls',
  transform(code, id) {
    if (id.includes('node_modules')) return null
    const rewritten = rewriteAssetUrls(code, id, repo)
    if (rewritten === null) return null
    for (const a of rewritten.assets) assets.set(a.to, a)
    return { code: rewritten.code }
  },
}

/**
 * Bun's own modules, which a dependency imports only when it runs under Bun (matter.js's SQLite
 * storage, `bun:sqlite`, which the Echo portal never uses): a stub that throws if ever used, since
 * Node can't load a "bun:" URL and the one-file bundle would fail at start otherwise.
 */
const BUN_STUB = '\0silas-bun-stub'
const bunOnly: Plugin = {
  name: 'silas-bun-only',
  resolveId(id) {
    return id.startsWith('bun:') ? BUN_STUB : null
  },
  load(id) {
    if (id !== BUN_STUB) return null
    return [
      'const bunOnly = () => { throw new Error("A Bun-only module was used under Node.") }',
      'export const constants = {}',
      'export class Database { constructor() { bunOnly() } }',
      'export default {}',
    ].join('\n')
  },
}

/** Each entry in apps/core/src, and the file it becomes. */
const ENTRIES = [
  ['main.ts', 'core.mjs'],
  ['cli.ts', 'cli.mjs'],
  ['tools/browser-host.ts', 'browser-host.mjs'],
  ['tools/claude-statusline.ts', 'claude-statusline.mjs'],
] as const

const moduleList: Plugin = {
  name: 'silas-module-list',
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === 'chunk') for (const id of file.moduleIds) bundled.add(id)
    }
  },
}

await rm(out, { recursive: true, force: true })
await build(
  ENTRIES.map(([entry, file]) => ({
    input: join(coreDir, 'src', entry),
    platform: 'node' as const,
    external: EXTERNAL,
    plugins: [assetUrls, bunOnly, moduleList],
    logLevel: 'warn' as const,
    output: {
      file: join(out, file),
      format: 'esm' as const,
      codeSplitting: false,
    },
  })),
)

for (const { from, to } of assets.values()) {
  await cp(from, join(out, 'assets', to), { recursive: true })
}

// The keyring package and whichever of its per-platform binaries is installed here.
const fromCore = createRequire(join(coreDir, 'package.json'))
const keyringDir = dirname(await realpath(fromCore.resolve(`${KEYRING}/package.json`)))
const keyringPkg = fromCore(`${KEYRING}/package.json`) as {
  optionalDependencies?: Record<string, string>
}
const copied = [KEYRING]
const copiedDirs = [keyringDir]
await copyPackage(keyringDir, KEYRING)
const fromKeyring = createRequire(join(keyringDir, 'package.json'))
for (const name of Object.keys(keyringPkg.optionalDependencies ?? {})) {
  let dir: string
  try {
    dir = dirname(await realpath(fromKeyring.resolve(`${name}/package.json`)))
  } catch {
    continue // another platform's binary, not installed here
  }
  await copyPackage(dir, name)
  copied.push(name)
  copiedDirs.push(dir)
}

// The licence check (ADR-0009): the bundled modules' packages plus the copied ones.
const packages = await packagesOf(
  [...bundled, ...copiedDirs.map((dir) => join(dir, 'package.json'))],
  (name) => name === 'silas-portals' || name.startsWith('@silas/'),
)
const exceptionsFile = join(repo, 'scripts', 'licences-allowed.json')
const exceptions = await readExceptions(exceptionsFile)
const problems = checkLicences(packages.values(), exceptions)
if (problems.length > 0) {
  await rm(out, { recursive: true, force: true })
  console.error(
    [
      'Licence check failed: these packages would ship in core without a permissive licence.',
      ...problems.map((p) => `  - ${p.name}@${p.version}: ${p.problem}`),
      `Drop or replace them, or add a reviewed exception to ${exceptionsFile}.`,
    ].join('\n'),
  )
  process.exit(1)
}
for (const e of unusedExceptions(packages.values(), exceptions)) {
  console.warn(`${exceptionsFile}: ${e.package} is no longer in the bundle; remove its exception.`)
}
const inventory = [...packages.values()].sort((a, b) =>
  a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
)
await writeFile(join(out, 'licences.json'), JSON.stringify(inventory, null, 2) + '\n')
await writeFile(join(out, BUILD_FILE), JSON.stringify(stamp, null, 2) + '\n')

async function copyPackage(dir: string, name: string): Promise<void> {
  const target = join(out, 'node_modules', ...name.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await cp(dir, target, {
    recursive: true,
    filter: (src) => !src.slice(dir.length).includes('node_modules'),
  })
}

console.log(
  `Bundled core (build ${stamp.id}) into ${out}: ${ENTRIES.map(([, file]) => file).join(', ')}, ${String(assets.size)} asset folders, ${copied.join(', ')}; ` +
    `licences checked for ${String(packages.size)} third-party packages`,
)
