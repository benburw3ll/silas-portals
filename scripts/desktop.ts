// `pnpm desktop <dev|build|check> [shell arguments]`: the desktop shell (apps/desktop). Windows only.
//   dev    builds the UI (core serves it to the windows, #204), then runs the shell from source
//          against core from source, on the dev data home with a file master key, dev plugins and
//          the fake AI client (like `pnpm dev`).
//          `pnpm desktop dev --selftest <report.json>` runs the window self-test instead, once: the
//          scene in the console, the only desktop (ADR-0039), with nothing to set first.
//          `--portals <n>` adds n synthetic stand-in portals (#395), dev homes only.
//   build  bundles core with the UI, builds the shell for release and puts a runnable copy in
//          apps/desktop/dist/: SilasPortals.exe, core\ (the bundle, the UI inside it), node.exe
//          (this Node) and findmy\ (the Find My helper with its pinned Python, which must answer
//          with the network off: scripts/findmy-stage.ts, ADR-0084).
//          core\build.json says which commit it is (scripts/lib/build-stamp.ts), shell.json which
//          shell (scripts/lib/shell-stamp.ts), and install.cmd installs it (docs/install.md).
//          The exe's symbols stay beside the Rust target folder (scripts/lib/shell-symbols.ts).
//   check  cargo fmt --check, clippy with warnings as errors, and the Rust tests (as CI does).
// Rust builds share one target folder across worktrees: CARGO_TARGET_DIR, by default
// %LOCALAPPDATA%\cargo-target\silas-portals.
//   SILAS_HOME       dev's data home (default <repo>/.dev-home)
//   SILAS_AI_CLIENT  dev's AI client: "anthropic" for real calls (default "fake")
import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { stageFindMy } from './findmy-stage.ts'
import { BUILD_FILE, gitIn, type BuildStamp } from './lib/build-stamp.ts'
import { selftestReport } from './lib/selftest-report.ts'
import { SHELL_FILE, shellStamp } from './lib/shell-stamp.ts'
import { keepSymbols } from './lib/shell-symbols.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const tauriDir = join(repo, 'apps', 'desktop', 'src-tauri')
const localAppData = process.env.LOCALAPPDATA
const targetDir =
  process.env.CARGO_TARGET_DIR ??
  (localAppData === undefined
    ? join(tauriDir, 'target')
    : join(localAppData, 'cargo-target', 'silas-portals'))
const cargoEnv = { ...process.env, CARGO_TARGET_DIR: targetDir }

function cargoStatus(args: string[], env: NodeJS.ProcessEnv = cargoEnv): number {
  const result = spawnSync('cargo', args, { cwd: tauriDir, env, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  return result.status ?? 1
}

function cargo(args: string[], env: NodeJS.ProcessEnv = cargoEnv): void {
  const status = cargoStatus(args, env)
  if (status !== 0) process.exit(status)
}

/**
 * The launcher at the stage's root: the one line the owner runs (docs/install.md). It runs core's
 * `cli install` on the stage's own Node, so it needs nothing the stage doesn't hold.
 */
const INSTALL_CMD = [
  '@echo off',
  'rem Installs this staged build of Silas Portals; --rollback puts the previous one back.',
  '"%~dp0node.exe" "%~dp0core\\cli.mjs" install %*',
  '',
].join('\r\n')

/**
 * Core from source serves apps/ui/dist to the windows (apps/core/src/http/ui.ts), so dev builds it
 * first. The exe embeds only its fallback page (src-tauri/fallback), and bundle-core builds the UI
 * into core\ itself.
 */
async function buildUi(): Promise<void> {
  await build({ configFile: join(repo, 'apps', 'ui', 'vite.config.ts'), logLevel: 'warn' })
}

const [command = '', ...shellArgs] = process.argv.slice(2)
switch (command) {
  case 'dev': {
    await buildUi()
    // --portals <n>: n synthetic stand-ins of the example on top (#395), for core, not the shell.
    const p = shellArgs.indexOf('--portals')
    const portals = p === -1 ? undefined : shellArgs.splice(p, 2)[1]
    const env = {
      ...cargoEnv,
      SILAS_HOME: process.env.SILAS_HOME ?? join(repo, '.dev-home'),
      SILAS_NODE: process.execPath,
      SILAS_CORE: join(repo, 'apps', 'core', 'src', 'main.ts'),
      SILAS_KEY_PROVIDER: 'file',
      SILAS_DEV_PLUGINS: '1',
      SILAS_AI_CLIENT: process.env.SILAS_AI_CLIENT ?? 'fake',
      ...(portals === undefined ? {} : { SILAS_SYNTHETIC_PORTALS: portals }),
    }
    // The shell runs in src-tauri, so the report's path is made absolute for both of us.
    const { args, report } = selftestReport(shellArgs, process.env.INIT_CWD ?? process.cwd())
    if (report === undefined) {
      cargo(['run', '--', ...args], env)
      break
    }
    // One self-test: the scene in the console, which core answers whatever the home saved
    // (ADR-0039). A report that says another mode, or a scene that placed no console, ran the
    // wrong stages, so it fails. An earlier run's report goes first, so it can't pass this one.
    await rm(report, { force: true })
    let status = cargoStatus(['run', '--', ...args], env)
    const ran = await readFile(report, 'utf8').then(
      (text) => JSON.parse(text) as { mode?: string; style?: string },
      () => undefined,
    )
    if (status === 0 && (ran?.mode !== 'scene' || ran.style !== 'console')) status = 1
    console.log(`Self-test: ${status === 0 ? 'passed' : 'FAILED'} (${report})`)
    if (status !== 0) process.exit(status)
    break
  }
  case 'build': {
    const bundled = spawnSync(process.execPath, [join(repo, 'scripts', 'bundle-core.ts')], {
      stdio: 'inherit',
    })
    if (bundled.status !== 0) process.exit(bundled.status ?? 1)
    cargo(['build', '--release'])
    const out = join(repo, 'apps', 'desktop', 'dist')
    await rm(out, { recursive: true, force: true })
    await mkdir(out, { recursive: true })
    await copyFile(join(targetDir, 'release', 'silas-portals.exe'), join(out, 'SilasPortals.exe'))
    // At once: another worktree's build writes to the same release folder.
    const symbols = await keepSymbols(
      join(targetDir, 'release'),
      'silas-portals.exe',
      join(targetDir, 'symbols'),
      localAppData === undefined
        ? undefined
        : join(localAppData, 'Programs', 'SilasPortals', 'SilasPortals.exe'),
    )
    console.log(`Kept the shell's symbols in ${symbols}.`)
    await cp(join(repo, 'apps', 'core', 'dist'), join(out, 'core'), { recursive: true })
    await copyFile(process.execPath, join(out, 'node.exe'))
    // The Find My helper beside core\, which finds it beside node.exe. Staging fails unless the
    // staged helper answers `version` and `selfTest` with the network off.
    const findmy = await stageFindMy(join(out, 'findmy'))
    console.log(`Staged findmy\\ (${(findmy / 2 ** 20).toFixed(1)} MB).`)
    // The bundle step stamped core\ before anything was built; the staged folder carries it.
    const stamp = JSON.parse(await readFile(join(out, 'core', BUILD_FILE), 'utf8')) as BuildStamp
    // Which shell this is, so a change only in core\ installs without stopping it (#198).
    const rustc = spawnSync('rustc', ['-V'], { cwd: tauriDir, encoding: 'utf8' })
    const shell = shellStamp({
      repo,
      tauriDir: 'apps/desktop/src-tauri',
      git: gitIn(repo),
      rustc: rustc.status === 0 ? rustc.stdout : 'unknown',
    })
    await writeFile(join(out, SHELL_FILE), JSON.stringify(shell, null, 2) + '\n')
    // Written last, so a stage that has its launcher has everything else.
    await writeFile(join(out, 'install.cmd'), INSTALL_CMD)
    console.log(
      `Built ${join(out, 'SilasPortals.exe')} (build ${stamp.id}), with core\\, node.exe and findmy\\ beside it.`,
    )
    console.log(`The owner installs it with:  & "${join(out, 'install.cmd')}"  (docs/install.md)`)
    break
  }
  case 'check': {
    cargo(['fmt', '--check'])
    cargo(['clippy', '--all-targets', '--', '-D', 'warnings'])
    cargo(['test'])
    break
  }
  default:
    console.error('Usage: pnpm desktop <dev|build|check> [shell arguments]')
    process.exit(2)
}
