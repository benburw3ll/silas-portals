// `pnpm desktop <dev|build|check> [shell arguments]`: the desktop shell (apps/desktop). Windows only.
//   dev    builds the UI (core serves it to the windows, #204), then runs the shell from source
//          against core from source, on the dev data home with a file master key, dev plugins and
//          the fake AI client (like `pnpm dev`).
//          `pnpm desktop dev --selftest <report.json>` runs the window self-test instead, once per run:
//          in the layout's windows mode (that report), then in scene mode (<report>.scene.json,
//          ADR-0030), each set with `cli layout mode` on the dev home before the shell starts,
//          and windows mode set again after; the scene runs in the door style, then the classic
//          one (<report>.scene-classic.json, #594). SILAS_SELFTEST_MODES=scene (or windows, or
//          scene-classic) runs one.
//          `--portals <n>` adds n synthetic stand-in portals (#395), dev homes only.
//   build  bundles core with the UI, builds the shell for release and puts a runnable copy in
//          apps/desktop/dist/: SilasPortals.exe, core\ (the bundle, the UI inside it) and node.exe
//          (this Node).
//          core\build.json says which commit it is (scripts/lib/build-stamp.ts), shell.json which
//          shell (scripts/lib/shell-stamp.ts), and install.cmd installs it (docs/install.md).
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
import { BUILD_FILE, gitIn, type BuildStamp } from './lib/build-stamp.ts'
import { SHELL_FILE, shellStamp } from './lib/shell-stamp.ts'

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
 * `cli layout mode <mode>` on the dev home, with core quit (#387). A home with no database yet
 * (never started) is in windows mode already, so only scene mode must take.
 */
function setMode(env: NodeJS.ProcessEnv, mode: 'windows' | 'scene'): void {
  const cli = join(repo, 'apps', 'core', 'src', 'cli.ts')
  const result = spawnSync(process.execPath, [cli, 'layout', 'mode', mode], {
    env,
    stdio: 'inherit',
  })
  if (result.status !== 0 && mode === 'scene') throw new Error('cli layout mode scene failed')
}

/** `cli layout scene set gate` with the gate's style (#593) on the dev home, with core quit. */
function setStyle(env: NodeJS.ProcessEnv, style: 'door' | 'classic' | 'console'): void {
  const cli = join(repo, 'apps', 'core', 'src', 'cli.ts')
  const gate = JSON.stringify({ style })
  const result = spawnSync(process.execPath, [cli, 'layout', 'scene', 'set', 'gate', gate], {
    env,
    stdio: 'inherit',
  })
  if (result.status !== 0) throw new Error(`cli layout scene set gate ${style} failed`)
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
    const at = shellArgs.indexOf('--selftest')
    const report = at === -1 ? undefined : shellArgs[at + 1]
    if (report === undefined) {
      cargo(['run', '--', ...shellArgs], env)
      break
    }
    // The self-test in each layout mode (ADR-0030), the scene in each gate style (#594): a report
    // each, and windows mode and the door style left set.
    const modes = (process.env.SILAS_SELFTEST_MODES ?? 'windows,scene,scene-classic').split(',')
    const runs = [
      { name: 'windows', mode: 'windows', style: undefined, suffix: '' },
      { name: 'scene', mode: 'scene', style: 'door', suffix: '.scene.json' },
      { name: 'scene-classic', mode: 'scene', style: 'classic', suffix: '.scene-classic.json' },
    ] as const
    let failed = 0
    try {
      for (const run of runs) {
        if (!modes.includes(run.name)) continue
        setMode(env, run.mode)
        if (run.style !== undefined) setStyle(env, run.style)
        const out = run.suffix === '' ? report : report.replace(/(\.json)?$/, run.suffix)
        const args = shellArgs.map((a, i) => (i === at + 1 ? out : a))
        let status = cargoStatus(['run', '--', ...args], env)
        // A home whose mode or style didn't take would run the other's stages under this name.
        const ran = await readFile(out, 'utf8').then(
          (text) => JSON.parse(text) as { mode?: string; style?: string },
          () => undefined,
        )
        if (status === 0 && ran?.mode !== run.mode) status = 1
        if (status === 0 && run.style !== undefined && ran?.style !== run.style) status = 1
        console.log(`Self-test ${run.name}: ${status === 0 ? 'passed' : 'FAILED'} (${out})`)
        if (status !== 0) failed = status
      }
    } finally {
      setMode(env, 'windows')
      if (modes.includes('scene-classic')) setStyle(env, 'door')
    }
    if (failed !== 0) process.exit(failed)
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
    await cp(join(repo, 'apps', 'core', 'dist'), join(out, 'core'), { recursive: true })
    await copyFile(process.execPath, join(out, 'node.exe'))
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
      `Built ${join(out, 'SilasPortals.exe')} (build ${stamp.id}), with core\\ and node.exe beside it.`,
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
