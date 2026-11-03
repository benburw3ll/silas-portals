// `pnpm desktop <dev|build|check> [shell arguments]`: the desktop shell (apps/desktop). Windows only.
//   dev    builds the UI, then runs the shell from source against core from source, on the dev
//          data home with a file master key, dev plugins and the fake AI client (like `pnpm dev`).
//          `pnpm desktop dev --selftest <report.json>` runs the window self-test instead.
//   build  bundles core and the UI, builds the shell for release and puts a runnable copy in
//          apps/desktop/dist/: WidgetButler.exe, core\ (the bundle) and node.exe (this Node).
//   check  cargo fmt --check, clippy with warnings as errors, and the Rust tests (as CI does).
// Rust builds share one target folder across worktrees: CARGO_TARGET_DIR, by default
// %LOCALAPPDATA%\cargo-target\widgetbutler.
//   WIDGETBUTLER_HOME       dev's data home (default <repo>/.dev-home)
//   WIDGETBUTLER_AI_CLIENT  dev's AI client: "anthropic" for real calls (default "fake")
import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const repo = fileURLToPath(new URL('..', import.meta.url))
const tauriDir = join(repo, 'apps', 'desktop', 'src-tauri')
const localAppData = process.env.LOCALAPPDATA
const targetDir =
  process.env.CARGO_TARGET_DIR ??
  (localAppData === undefined
    ? join(tauriDir, 'target')
    : join(localAppData, 'cargo-target', 'widgetbutler'))
const cargoEnv = { ...process.env, CARGO_TARGET_DIR: targetDir }

function cargo(args: string[], env: NodeJS.ProcessEnv = cargoEnv): void {
  const result = spawnSync('cargo', args, { cwd: tauriDir, env, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

/** The shell embeds the built UI (tauri.conf.json's frontendDist), so it's built first. */
async function buildUi(): Promise<void> {
  await build({ configFile: join(repo, 'apps', 'ui', 'vite.config.ts'), logLevel: 'warn' })
}

const [command = '', ...shellArgs] = process.argv.slice(2)
switch (command) {
  case 'dev': {
    await buildUi()
    cargo(['run', '--', ...shellArgs], {
      ...cargoEnv,
      WIDGETBUTLER_HOME: process.env.WIDGETBUTLER_HOME ?? join(repo, '.dev-home'),
      WIDGETBUTLER_NODE: process.execPath,
      WIDGETBUTLER_CORE: join(repo, 'apps', 'core', 'src', 'main.ts'),
      WIDGETBUTLER_KEY_PROVIDER: 'file',
      WIDGETBUTLER_DEV_PLUGINS: '1',
      WIDGETBUTLER_AI_CLIENT: process.env.WIDGETBUTLER_AI_CLIENT ?? 'fake',
    })
    break
  }
  case 'build': {
    const bundled = spawnSync(process.execPath, [join(repo, 'scripts', 'bundle-core.ts')], {
      stdio: 'inherit',
    })
    if (bundled.status !== 0) process.exit(bundled.status ?? 1)
    await buildUi()
    cargo(['build', '--release'])
    const out = join(repo, 'apps', 'desktop', 'dist')
    await rm(out, { recursive: true, force: true })
    await mkdir(out, { recursive: true })
    await copyFile(join(targetDir, 'release', 'widgetbutler.exe'), join(out, 'WidgetButler.exe'))
    await cp(join(repo, 'apps', 'core', 'dist'), join(out, 'core'), { recursive: true })
    await copyFile(process.execPath, join(out, 'node.exe'))
    console.log(`Built ${join(out, 'WidgetButler.exe')}, with core\\ and node.exe beside it.`)
    break
  }
  case 'check': {
    await buildUi()
    cargo(['fmt', '--check'])
    cargo(['clippy', '--all-targets', '--', '-D', 'warnings'])
    cargo(['test'])
    break
  }
  default:
    console.error('Usage: pnpm desktop <dev|build|check> [shell arguments]')
    process.exit(2)
}
