// Linking the owner's browser (ADR-0051, #1015): `cli browser link|unlink|status`, and the hub's
// Settings row through /v1/browser-link, which run this same code.
//
// Linking, and nothing before it:
//   1. copies the Silas extension staged with this build into <home>\browser\extension\, the
//      folder the owner loads in the browser (so an install never waits on a browser holding
//      the installed folder's files);
//   2. makes a token with only the `browser` scope, and keeps its plain value in Windows
//      Credential Manager beside the master key (a file in the home for a dev home);
//   3. writes the native messaging host's manifest and its .cmd into <home>\browser\, with
//      `allowed_origins` naming only this extension's id;
//   4. writes the guide page, <home>\browser\connect.html (ADR-0053): the four clicks that load
//      the extension and its folder, the one page core may open in a browser (browser-launcher.ts);
//   5. registers the manifest for Chrome and Edge under the current user's NativeMessagingHosts
//      keys (HKCU only, never the machine's).
// A step that fails undoes the ones before it. Unlinking removes the keys, the folder (the guide
// with it), the token and what the extension last said of itself.
//
// The extension's copy is refreshed at link and again at every core start while linked
// (refreshExtensionCopy, called from core.ts) whenever the staged version differs: a core install
// carries a new extension into <home>\browser\extension, and core tells an older one that says
// hello to reload itself from there. When the browser still runs an older one, the doctor and
// `cli browser status` say so, and the owner presses Reload on the browser's extensions page. Only one home per Windows user can be linked: the host's name is fixed, so linking a
// second home is refused until the first is unlinked.
import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AsyncEntry } from '@napi-rs/keyring'
import {
  CONNECT_LAST,
  CONNECT_STEPS,
  CONNECT_TITLE,
  CONNECT_WHY,
  EXTENSIONS_ADDRESS,
} from '@silas/sdk'
import { BROWSER } from '../auth/scopes.ts'
import { TokenRegistry } from '../auth/tokens.ts'
import type { Config } from '../config.ts'
import { KEYRING_SERVICE } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { EXTENSION_ID, HOST_NAME, linkAccount, linkFolder, linkKeyFile } from './browser-names.ts'
import { CliError, withDatabase } from './database.ts'
import { compareVersions, type ExtensionSeen } from '../plugins/browser.ts'
import { clearSeen, readSeen } from '../plugins/browser-seen.ts'

export { EXTENSION_ID, HOST_NAME, linkAccount, linkFolder, linkKeyFile }

/** The token's name in the registry of tokens. */
export const LINK_TOKEN_NAME = 'browser-link'

/** The current user's keys the browsers read a native host's manifest path from. */
export const REGISTRY_KEYS = Object.freeze({
  chrome: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
  edge: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
})

/** The current user's registry: a key's default value. */
export interface UserRegistry {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

/** Where the link's plain token is kept, by account. */
export interface LinkKeyStore {
  get(account: string): Promise<string | null>
  set(account: string, value: string): Promise<void>
  delete(account: string): Promise<void>
}

/** The registry of tokens, as far as linking needs it. */
export interface LinkTokens {
  create(name: string, scopes: readonly string[]): Promise<{ id: string; token: string }>
  list(): readonly { id: string; name: string; scopes: readonly string[] }[]
  revoke(id: string): Promise<boolean>
}

export interface BrowserLinkStatus {
  /** A `browser` token exists in this home. */
  linked: boolean
  /** Which browsers have this home's host registered. */
  registered: { chrome: boolean; edge: boolean }
  /** The folder to load in the browser (developer mode, Load unpacked). */
  extensionFolder: string
  extensionId: string
  /** What the extension last said of itself (ADR-0052): its version and the drawn sites. */
  seen: ExtensionSeen | null
  /** The version of the extension this build ships, or null when none was built. */
  shippedVersion: string | null
}

export interface BrowserLinkOps {
  status(): Promise<BrowserLinkStatus>
  link(): Promise<BrowserLinkStatus>
  unlink(): Promise<BrowserLinkStatus>
  /** Writes the guide page again (ADR-0053) and answers its path; linked homes only. */
  writeGuide(): Promise<string>
}

export interface BrowserLinkDeps {
  home: string
  tokens: LinkTokens
  registry: UserRegistry
  keys: LinkKeyStore
  /** 'keyring' keeps the token in Credential Manager; 'file' in the home (dev homes only). */
  keyProvider: 'keyring' | 'file'
  /** The extension as this build staged it; null when none was built. */
  stagedExtension: string | null
  /** The node.exe that runs the host program, and the program itself. */
  node: string
  hostScript: string
  platform?: NodeJS.Platform
  /** What the extension last said of itself, kept in the database; none when not given. */
  seen?: { read: () => Promise<ExtensionSeen | null>; clear: () => Promise<void> }
}

export const hostManifestPath = (home: string): string =>
  join(linkFolder(home), `${HOST_NAME}.json`)
const hostCmdPath = (home: string): string => join(linkFolder(home), 'host.cmd')
/** The guide page core opens in a browser (ADR-0053): the four clicks and the folder. */
export const guidePath = (home: string): string => join(linkFolder(home), 'connect.html')
/** The folder the owner loads in the browser. */
export const extensionCopyPath = (home: string): string => join(linkFolder(home), 'extension')

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`)

/**
 * The guide page: static, self-contained and dark, with no network, no token and nothing of the
 * home but the extension's folder. Its one small script copies a line and, in Edge, shows Edge's
 * address. The words are the SDK's, so a portal's Set-up says the same.
 */
export function guideHtml(folder: string): string {
  const [first, ...rest] = CONNECT_STEPS
  const copy = (id: string, text: string) =>
    `<div class="copy"><code id="${id}">${escapeHtml(text)}</code><button type="button" data-copy="${id}">Copy</button></div>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(CONNECT_TITLE)}</title>
<style>
:root { color-scheme: dark; }
body { margin: 0; background: #111114; color: #e8e8ec; font: 15px/1.5 system-ui, sans-serif; }
main { max-width: 640px; margin: 48px auto; padding: 0 16px; }
h1 { font-size: 22px; font-weight: 600; margin: 0 0 20px; }
ol { padding-left: 22px; margin: 0 0 20px; }
li { margin: 0 0 14px; }
.copy { display: flex; gap: 8px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
code { background: #1d1d23; border: 1px solid #2c2c34; border-radius: 6px; padding: 4px 8px; word-break: break-all; font-size: 13px; }
button { background: #26262e; color: #e8e8ec; border: 1px solid #3a3a44; border-radius: 6px; padding: 4px 12px; font: inherit; font-size: 13px; cursor: pointer; }
button:hover { background: #2f2f38; }
.last { color: #f0b429; }
.why { color: #9a9aa6; font-size: 13px; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(CONNECT_TITLE)}</h1>
<ol>
<li>${escapeHtml(first ?? '')}${copy('address', EXTENSIONS_ADDRESS.chrome)}</li>
${rest.map((s, i) => `<li>${escapeHtml(s)}${i === rest.length - 1 ? copy('folder', folder) : ''}</li>`).join('\n')}
</ol>
<p class="last">${escapeHtml(CONNECT_LAST)}</p>
<p class="why">${escapeHtml(CONNECT_WHY)}</p>
</main>
<script>
if (/\\bEdg\\//.test(navigator.userAgent)) document.getElementById('address').textContent = ${JSON.stringify(EXTENSIONS_ADDRESS.edge)}
for (const b of document.querySelectorAll('button[data-copy]')) {
  b.addEventListener('click', () => {
    const el = document.getElementById(b.dataset.copy)
    const done = () => { b.textContent = 'Copied' }
    navigator.clipboard.writeText(el.textContent).then(done, () => {
      getSelection().selectAllChildren(el)
      if (document.execCommand('copy')) done()
    })
  })
}
</script>
</body>
</html>
`
}

/** Writes the guide page into the link's folder; answers its path. */
export async function writeGuide(home: string): Promise<string> {
  await mkdir(linkFolder(home), { recursive: true })
  const path = guidePath(home)
  await writeFile(path, guideHtml(extensionCopyPath(home)))
  return path
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

/** The staged extension's version, from its manifest; null when there is none. */
export async function extensionVersion(dir: string | null): Promise<string | null> {
  if (dir === null) return null
  try {
    const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof m.version === 'string' ? m.version : null
  } catch {
    return null
  }
}

/**
 * Copies the staged extension over the home's copy when the staged one is newer (or the copy is
 * missing), so a running browser loads the new files when core tells it to reload.
 */
export async function refreshExtensionCopy(home: string, staged: string | null): Promise<boolean> {
  const stagedVersion = await extensionVersion(staged)
  if (staged === null || stagedVersion === null) return false
  const copy = join(linkFolder(home), 'extension')
  const current = await extensionVersion(copy)
  if (current === stagedVersion) return false
  await rm(copy, { recursive: true, force: true })
  await cp(staged, copy, { recursive: true })
  return true
}

/** The .cmd the browser starts: the host program with this home, nothing from the page. */
const hostCmd = (deps: BrowserLinkDeps): string =>
  [
    '@echo off',
    `"${deps.node}" "${deps.hostScript}" --home "${deps.home}" --keys ${deps.keyProvider} %1`,
    '',
  ].join('\r\n')

const hostManifest = (home: string): string =>
  `${JSON.stringify(
    {
      name: HOST_NAME,
      description: 'Silas Portals: fetches the pages a portal asks for, read-only.',
      path: hostCmdPath(home),
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    },
    null,
    2,
  )}\n`

export function browserLink(deps: BrowserLinkDeps): BrowserLinkOps {
  const platform = deps.platform ?? process.platform
  const manifestPath = hostManifestPath(deps.home)
  const account = linkAccount(deps.home)
  const linkTokens = () => deps.tokens.list().filter((t) => t.scopes.includes(BROWSER))

  const status = async (): Promise<BrowserLinkStatus> => {
    const registered = { chrome: false, edge: false }
    if (platform === 'win32') {
      registered.chrome = (await deps.registry.get(REGISTRY_KEYS.chrome)) === manifestPath
      registered.edge = (await deps.registry.get(REGISTRY_KEYS.edge)) === manifestPath
    }
    const linked = linkTokens().length > 0
    return {
      linked,
      registered,
      extensionFolder: extensionCopyPath(deps.home),
      extensionId: EXTENSION_ID,
      seen: linked ? ((await deps.seen?.read()) ?? null) : null,
      shippedVersion: await extensionVersion(deps.stagedExtension),
    }
  }

  const unlink = async (): Promise<BrowserLinkStatus> => {
    if (platform === 'win32') {
      for (const key of Object.values(REGISTRY_KEYS)) {
        // Only this home's registration: another home's stays.
        if ((await deps.registry.get(key)) === manifestPath) await deps.registry.remove(key)
      }
    }
    if (deps.keyProvider === 'keyring') await deps.keys.delete(account)
    for (const t of linkTokens()) await deps.tokens.revoke(t.id)
    await deps.seen?.clear()
    await rm(linkFolder(deps.home), { recursive: true, force: true })
    return status()
  }

  const link = async (): Promise<BrowserLinkStatus> => {
    if (platform !== 'win32') {
      throw new CliError('Linking a browser works on Windows only for now (Chrome and Edge).')
    }
    for (const key of Object.values(REGISTRY_KEYS)) {
      const other = await deps.registry.get(key)
      if (other !== null && other !== manifestPath) {
        throw new CliError(
          'Another data home is linked to a browser for this Windows user. Unlink it there first.',
        )
      }
    }
    // The .cmd quotes each path; cmd.exe would still expand a "%" and end a quote at a '"'.
    if ([deps.home, deps.node, deps.hostScript].some((p) => /["%\r\n]/.test(p))) {
      throw new CliError('A path of this home or build holds a character the host program refuses.')
    }
    if ((await extensionVersion(deps.stagedExtension)) === null) {
      throw new CliError(
        'This build has no Silas extension staged (build it with pnpm --filter @silas/extension build).',
      )
    }
    // A new link replaces an old one: one token at a time.
    for (const t of linkTokens()) await deps.tokens.revoke(t.id)
    try {
      await mkdir(linkFolder(deps.home), { recursive: true })
      await refreshExtensionCopy(deps.home, deps.stagedExtension)
      const made = await deps.tokens.create(LINK_TOKEN_NAME, [BROWSER])
      if (deps.keyProvider === 'keyring') {
        await deps.keys.set(account, made.token)
      } else {
        await writeFile(linkKeyFile(deps.home), made.token, { mode: 0o600 })
      }
      await writeFile(hostCmdPath(deps.home), hostCmd(deps))
      await writeFile(manifestPath, hostManifest(deps.home))
      await writeGuide(deps.home)
      await deps.registry.set(REGISTRY_KEYS.chrome, manifestPath)
      await deps.registry.set(REGISTRY_KEYS.edge, manifestPath)
    } catch (err) {
      await unlink().catch(() => undefined)
      throw err
    }
    return status()
  }

  const guide = async (): Promise<string> => {
    if (linkTokens().length === 0) throw new CliError('No browser is linked yet.')
    return writeGuide(deps.home)
  }

  return { status, link, unlink, writeGuide: guide }
}

/** A registry that lives in memory: the dev fake browser's, so a dev Link writes no key. */
export function memoryRegistry(): UserRegistry {
  const keys = new Map<string, string>()
  return {
    get: (key) => Promise.resolve(keys.get(key) ?? null),
    set: (key, value) => {
      keys.set(key, value)
      return Promise.resolve()
    },
    remove: (key) => {
      keys.delete(key)
      return Promise.resolve()
    },
  }
}

/** A key store that lives in memory: the dev fake browser's, so a dev Link writes no credential. */
export function memoryKeys(): LinkKeyStore {
  const keys = new Map<string, string>()
  return {
    get: (account) => Promise.resolve(keys.get(account) ?? null),
    set: (account, value) => {
      keys.set(account, value)
      return Promise.resolve()
    },
    delete: (account) => {
      keys.delete(account)
      return Promise.resolve()
    },
  }
}

/**
 * Watches the database for a link the CLI made or undid while core runs: core's token registry
 * holds tokens in memory, so `onChange` restarts core to load them (as a portal switch does).
 */
export function watchBrowserLink(opts: {
  read: () => Promise<readonly string[]>
  known: () => readonly string[]
  everyMs: number
  log: { warn: (obj: object, msg?: string) => void }
  onChange: () => void
}): () => void {
  let stopped = false
  let busy = false
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((id) => b.includes(id))
  const timer = setInterval(() => {
    if (busy || stopped) return
    busy = true
    opts.read().then(
      (stored) => {
        busy = false
        if (stopped || same(stored, opts.known())) return
        stopped = true
        clearInterval(timer)
        opts.onChange()
      },
      (err: unknown) => {
        busy = false
        opts.log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'link watch failed')
      },
    )
  }, opts.everyMs)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

// --- The real registry and key store -------------------------------------------------------

const run = promisify(execFile)

/** HKCU through reg.exe: no shell, every value an argument. */
export const windowsRegistry: UserRegistry = {
  get: async (key) => {
    if (!key.startsWith('HKCU\\')) throw new Error('Only the current user’s keys.')
    try {
      const { stdout } = await run('reg.exe', ['query', key, '/ve'], { windowsHide: true })
      const line = stdout.split(/\r?\n/).find((l) => l.includes('REG_SZ'))
      return line === undefined ? null : line.slice(line.indexOf('REG_SZ') + 6).trim()
    } catch {
      return null
    }
  },
  set: async (key, value) => {
    if (!key.startsWith('HKCU\\')) throw new Error('Only the current user’s keys.')
    await run('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f'], {
      windowsHide: true,
    })
  },
  remove: async (key) => {
    if (!key.startsWith('HKCU\\')) throw new Error('Only the current user’s keys.')
    await run('reg.exe', ['delete', key, '/f'], { windowsHide: true }).catch(() => undefined)
  },
}

export const keyringStore: LinkKeyStore = {
  get: (account) => new AsyncEntry(KEYRING_SERVICE, account).getPassword(),
  set: (account, value) => new AsyncEntry(KEYRING_SERVICE, account).setPassword(value),
  delete: async (account) => {
    await new AsyncEntry(KEYRING_SERVICE, account).deletePassword().catch(() => false)
  },
}

/** The extension as this build staged it: beside core's code, or apps/extension/dist in dev. */
export const STAGED_EXTENSION = fileURLToPath(new URL('../../../extension/dist/', import.meta.url))

/** The host program: browser-host.mjs beside a bundled core, the .ts in dev. */
export function hostScriptPath(): string {
  const name = import.meta.url.endsWith('.mjs') ? 'browser-host.mjs' : '../tools/browser-host.ts'
  return fileURLToPath(new URL(name, import.meta.url))
}

/** The CLI's link: this home's database, the real registry and Credential Manager. */
export async function browserLinkCommand(
  config: Config,
  sub: 'link' | 'unlink' | 'status',
): Promise<BrowserLinkStatus> {
  return withDatabase(config, async (db) => {
    const tokens = await TokenRegistry.open(db, new Scrubber())
    const ops = browserLink({
      home: config.home,
      tokens,
      registry: windowsRegistry,
      keys: keyringStore,
      keyProvider: config.keyProvider,
      stagedExtension: (await exists(STAGED_EXTENSION)) ? STAGED_EXTENSION : null,
      node: process.execPath,
      hostScript: hostScriptPath(),
      seen: { read: () => readSeen(db), clear: () => clearSeen(db) },
    })
    return ops[sub]()
  })
}

/** The status, as `cli browser status` prints it. */
export function formatLinkStatus(s: BrowserLinkStatus): string[] {
  if (!s.linked) return ['Not linked. Link a browser with: cli browser link']
  const where = [s.registered.chrome ? 'Chrome' : null, s.registered.edge ? 'Edge' : null]
    .filter((b) => b !== null)
    .join(' and ')
  return [
    `Linked${where === '' ? ', but no browser has the host registered: link again' : ` for ${where}`}.`,
    `Load the extension once (developer mode, Load unpacked): ${s.extensionFolder}`,
    `Its id is ${s.extensionId}.`,
    ...extensionLines(s),
  ]
}

/** Whether the extension that last said hello is older than the one this build ships. */
export const extensionOlder = (s: Pick<BrowserLinkStatus, 'seen' | 'shippedVersion'>): boolean =>
  s.seen !== null &&
  s.shippedVersion !== null &&
  compareVersions(s.seen.version, s.shippedVersion) < 0

/**
 * What `cli browser status` and the doctor say while the extension last said it was paused
 * (#1031): nothing is read until the owner resumes it there, which core can't do.
 */
export const PAUSED_IN_EXTENSION = 'paused in the extension: press Resume reading there'

/**
 * What the extension said of itself: whether it is paused, its drawn sites (ADR-0052), and
 * whether it needs a Reload.
 */
export function extensionLines(s: Pick<BrowserLinkStatus, 'seen' | 'shippedVersion'>): string[] {
  if (s.seen === null) return ['The extension has not said hello yet.']
  const lines = [
    ...(s.seen.paused ? [`Reading is ${PAUSED_IN_EXTENSION}.`] : []),
    s.seen.drawn.length === 0
      ? 'Reads drawn pages on no site (off until the owner turns it on in the extension).'
      : `Reads drawn pages on ${s.seen.drawn.join(', ')}.`,
    // The third switch (ADR-0054), named only where it is on.
    ...((s.seen.acting ?? []).length === 0
      ? []
      : [
          `Clicks and types on ${(s.seen.acting ?? []).join(', ')} (only the owner's Buy now places an order).`,
        ]),
  ]
  if (extensionOlder(s)) {
    lines.push(
      `The extension in the browser is ${s.seen.version}, older than this build's ${String(s.shippedVersion)}: press Reload on the browser's extensions page.`,
    )
  }
  return lines
}
