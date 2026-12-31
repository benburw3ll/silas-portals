// `pnpm screen <check|dev|real-hub|build|boot> [app arguments]`: the screen app (apps/screen,
// ADR-0092), the small app a Mac uses to reach the hub. It builds on macOS and Windows.
//   check     cargo fmt --check, clippy with warnings as errors, and the Rust tests (as CI does).
//   dev       runs the app from source; `pnpm screen dev --hub <url>` sets the hub for this run,
//             such as a dev core's http://127.0.0.1:<port>. With a loopback hub, --pair-code
//             <code> pairs at start and --memory-store keeps the token out of the OS key store.
//   real-hub  the ignored test against a running core: SILAS_SCREEN_TEST_HUB and
//             SILAS_SCREEN_TEST_CODE (apps/screen/README.md).
//   boot   the built app against a dev core it starts on a throwaway home: paired, the hub's page
//          up, back after an outage, no window token left (scripts/screen-boot.ts, as CI does).
//   build  a release build. On macOS it assembles apps/screen/dist/Silas Portals.app (the binary,
//          an Info.plist with LSUIElement, an .icns from the placeholder icon), signs it ad hoc
//          and zips it to apps/screen/dist/Silas-Portals-mac.zip, its SHA-256 beside it for
//          scripts/install-mac.sh; on Windows it stages the .exe.
// The Rust target folder: CARGO_TARGET_DIR, by default %LOCALAPPDATA%\cargo-target\silas-portals
// (shared with the Windows shell, whose Tauri crates it reuses) or ~/Library/Caches on macOS.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot } from './screen-boot.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const tauriDir = join(repo, 'apps', 'screen', 'src-tauri')
const out = join(repo, 'apps', 'screen', 'dist')
const mac = process.platform === 'darwin'
const localAppData = process.env.LOCALAPPDATA
const targetDir =
  process.env.CARGO_TARGET_DIR ??
  (mac
    ? join(homedir(), 'Library', 'Caches', 'silas-portals', 'cargo-target')
    : localAppData === undefined
      ? join(tauriDir, 'target')
      : join(localAppData, 'cargo-target', 'silas-portals'))
const env = { ...process.env, CARGO_TARGET_DIR: targetDir }

function run(cmd: string, args: string[], cwd = tauriDir): void {
  const result = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const APP = 'Silas Portals.app'
const ZIP = 'Silas-Portals-mac.zip'
const BIN = 'silas-screen'
const iconPng = join(tauriDir, 'icons', 'icon.png')

/**
 * icons/icon.png, the menu-bar and window icon on macOS: the largest picture in the Windows
 * shell's placeholder icon.ico, which holds one PNG per size. Copied, never moved, and never
 * committed (PNGs are ignored, .gitignore): the .ico stays the one source of the mark.
 */
async function writeIconPng(): Promise<void> {
  const ico = await readFile(join(repo, 'apps', 'desktop', 'src-tauri', 'icons', 'icon.ico'))
  let best: { size: number; data: Buffer } | undefined
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + i * 16
    // A width byte of 0 means 256.
    const size = ico.readUInt8(entry) === 0 ? 256 : ico.readUInt8(entry)
    const offset = ico.readUInt32LE(entry + 12)
    const data = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8))
    const png = data.subarray(0, 4).toString('hex') === '89504e47'
    if (png && (best === undefined || size > best.size)) best = { size, data }
  }
  if (best === undefined) throw new Error('icon.ico holds no PNG picture')
  await mkdir(join(tauriDir, 'icons'), { recursive: true })
  await writeFile(iconPng, best.data)
}

/** Plain HTTP for one host, which macOS refuses in a bundled app unless it is named here. */
const httpFor = (host: string): string =>
  `<key>${host}</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>`

/**
 * The bundle's Info.plist: no Dock icon (LSUIElement), the app's own identifier, and plain HTTP to
 * this machine only, for a dev core here (hub.rs has the same rule).
 */
const infoPlist = (version: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Silas Portals</string>
  <key>CFBundleExecutable</key><string>${BIN}</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundleIdentifier</key><string>com.silasportals.screen</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Silas Portals</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSExceptionDomains</key>
    <dict>
      ${['127.0.0.1', '::1', 'localhost'].map(httpFor).join('\n      ')}
    </dict>
  </dict>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`

/** icon.icns from the placeholder icon's 256 px PNG, with the Mac's own sips and iconutil. */
async function makeIcns(dest: string): Promise<void> {
  const work = join(out, 'icon.iconset')
  await rm(work, { recursive: true, force: true })
  await mkdir(work, { recursive: true })
  const source = iconPng
  for (const size of [16, 32, 64, 128, 256]) {
    const s = String(size)
    run('sips', ['-z', s, s, source, '--out', join(work, `icon_${s}x${s}.png`)])
    if (size <= 128) {
      const d = String(size * 2)
      run('sips', ['-z', d, d, source, '--out', join(work, `icon_${s}x${s}@2x.png`)])
    }
  }
  run('iconutil', ['-c', 'icns', work, '-o', dest])
  await rm(work, { recursive: true, force: true })
}

async function bundleMac(): Promise<void> {
  const app = join(out, APP)
  const contents = join(app, 'Contents')
  await mkdir(join(contents, 'MacOS'), { recursive: true })
  await mkdir(join(contents, 'Resources'), { recursive: true })
  await copyFile(join(targetDir, 'release', BIN), join(contents, 'MacOS', BIN))
  const meta = spawnSync('cargo', ['pkgid'], { cwd: tauriDir, env, encoding: 'utf8' })
  const version = /[@#](\d+\.\d+\.\d+)\s*$/.exec(meta.stdout)?.[1] ?? '0.1.0'
  await writeFile(join(contents, 'Info.plist'), infoPlist(version))
  await makeIcns(join(contents, 'Resources', 'icon.icns'))
  // Ad hoc: Apple silicon runs nothing unsigned. Not notarized, so Gatekeeper still asks once.
  run('codesign', ['--force', '--deep', '--sign', '-', app])
  run('codesign', ['--verify', '--verbose', app])
  const zip = join(out, ZIP)
  run('ditto', ['-c', '-k', '--keepParent', app, zip])
  const sha256 = createHash('sha256')
    .update(await readFile(zip))
    .digest('hex')
  await writeFile(`${zip}.sha256`, `${sha256}  ${ZIP}\n`)
  console.log(`Built ${app} and ${zip}.`)
}

const [command = '', ...appArgs] = process.argv.slice(2)
await writeIconPng()
switch (command) {
  case 'check': {
    run('cargo', ['fmt', '--check'])
    run('cargo', ['clippy', '--all-targets', '--', '-D', 'warnings'])
    run('cargo', ['test'])
    break
  }
  case 'dev': {
    run('cargo', ['run', '--', ...appArgs])
    break
  }
  case 'real-hub': {
    run('cargo', ['test', '--', '--ignored', 'real_hub', '--nocapture'])
    break
  }
  case 'boot': {
    await boot(repo, appArgs)
    break
  }
  case 'build': {
    run('cargo', ['build', '--release'])
    await rm(out, { recursive: true, force: true })
    await mkdir(out, { recursive: true })
    if (mac) {
      await bundleMac()
    } else if (process.platform === 'win32') {
      const exe = join(out, 'SilasPortalsScreen.exe')
      await copyFile(join(targetDir, 'release', `${BIN}.exe`), exe)
      console.log(`Built ${exe}.`)
    } else {
      console.error('pnpm screen build: macOS and Windows only.')
      process.exit(2)
    }
    break
  }
  default:
    console.error('Usage: pnpm screen <check|dev|real-hub|build|boot> [app arguments]')
    process.exit(2)
}
