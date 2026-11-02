// Builds core into one folder a plain node.exe can run with nothing else installed:
//   core.mjs, cli.mjs  the service and the command line, each one ESM file
//   assets/            files the code finds through new URL(..., import.meta.url): migrations
//   node_modules/      only the keyring, whose native module can't be bundled
// Usage: node scripts/bundle-core.ts [outDir]   (default apps/core/dist)
import { cp, mkdir, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'rolldown'
import { rewriteAssetUrls, type Asset } from './lib/bundle.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const coreDir = join(repo, 'apps', 'core')
const out = process.argv[2] ?? join(coreDir, 'dist')

/** Loaded at runtime, not bundled: the keyring's native module, and ws's optional speed-ups. */
const KEYRING = '@napi-rs/keyring'
const EXTERNAL = [KEYRING, 'bufferutil', 'utf-8-validate']

const assets = new Map<string, Asset>()
const assetUrls: Plugin = {
  name: 'widgetbutler-asset-urls',
  transform(code, id) {
    if (id.includes('node_modules')) return null
    const rewritten = rewriteAssetUrls(code, id, repo)
    if (rewritten === null) return null
    for (const a of rewritten.assets) assets.set(a.to, a)
    return { code: rewritten.code }
  },
}

await rm(out, { recursive: true, force: true })
await build(
  (['main', 'cli'] as const).map((entry) => ({
    input: join(coreDir, 'src', `${entry}.ts`),
    platform: 'node' as const,
    external: EXTERNAL,
    plugins: [assetUrls],
    logLevel: 'warn' as const,
    output: {
      file: join(out, entry === 'main' ? 'core.mjs' : 'cli.mjs'),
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
}

async function copyPackage(dir: string, name: string): Promise<void> {
  const target = join(out, 'node_modules', ...name.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await cp(dir, target, {
    recursive: true,
    filter: (src) => !src.slice(dir.length).includes('node_modules'),
  })
}

console.log(
  `Bundled core into ${out}: core.mjs, cli.mjs, ${String(assets.size)} asset folders, ${copied.join(', ')}`,
)
