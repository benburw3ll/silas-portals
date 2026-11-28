// The browser link, wired once at start (#1154, ADR-0051): the owner's own browser, linked so
// portals can read signed-in pages. It has a file of its own because three parts use it and none
// owns it: the host hands its source to portals as ctx.browser, the HTTP server serves its card
// and its socket, and core restarts when the link changes.
import { BROWSER } from '../auth/scopes.ts'
import type { TokenRegistry } from '../auth/tokens.ts'
import type { CoreBase } from '../core.ts'
import { tokens as tokenRows } from '../db/schema/core.ts'
import { fakeLauncher, windowsLauncher, type BrowserLauncher } from '../ops/browser-launcher.ts'
import {
  browserLink,
  extensionVersion,
  guidePath,
  hostScriptPath,
  keyringStore,
  memoryKeys,
  memoryRegistry,
  refreshExtensionCopy,
  STAGED_EXTENSION,
  watchBrowserLink,
  windowsRegistry,
  writeGuide,
  type BrowserLinkOps,
} from '../ops/browser-link.ts'
import type { CallAudit } from '../plugins/audit.ts'
import { FakeBrowser } from '../plugins/browser-fake.ts'
import { clearSeen, readSeen, writeSeen } from '../plugins/browser-seen.ts'
import {
  actAuditAction,
  auditAction,
  BEFORE_LEAVING,
  BrowserService,
  type BrowserSource,
} from '../plugins/browser.ts'
import type { PluginRegistry } from '../plugins/registry.ts'

export interface BrowserWiring {
  /** ctx.browser's source (ADR-0051): the linked extension, or the dev fake. */
  source: BrowserSource
  /** The extension's end of the link, when it is the real one. */
  service: BrowserService | null
  link: BrowserLinkOps
  /** What opens core's guide page in a browser (ADR-0053): Explorer's, or the dev fake. */
  launcher: BrowserLauncher
  /**
   * Once core listens: a link made or undone by the CLI while core runs asks for a restart, so
   * the token registry knows it. Returns the stop.
   */
  watch: () => () => void
}

/** Nothing is written until the owner links a browser (#1015). */
export async function wireBrowser(
  base: CoreBase,
  deps: { tokens: TokenRegistry; registry: PluginRegistry; audit: CallAudit },
): Promise<BrowserWiring> {
  const { config, opts, db, log } = base
  const { tokens, registry, audit } = deps
  const linked = () => tokens.list().some((t) => t.scopes.includes(BROWSER))
  // The sites the loaded portals declare drawn (ADR-0052), for the hub's card.
  const drawnSites = [
    ...new Set(registry.plugins.flatMap((p) => p.manifest.browserDrawnHosts ?? [])),
  ].sort()
  // And the sites they click and type on (ADR-0054).
  const actSites = [
    ...new Set(registry.plugins.flatMap((p) => p.manifest.browserActHosts ?? [])),
  ].sort()
  let source: BrowserSource
  let service: BrowserService | null = null
  let launcher: BrowserLauncher
  // The fake browser's link never touches this machine: its registry keys and token stay in
  // memory, and its launcher opens nothing (ADR-0053).
  const fakeBrowser = config.browserClient !== 'extension'
  if (fakeBrowser) {
    const fake = new FakeBrowser({
      dir: config.browserPages,
      log,
      drawnSites,
      actSites,
      ...(config.browserClient === 'fake-setup'
        ? { setup: { linked, stepMs: config.browserStepMs } }
        : {}),
    })
    source = fake
    launcher = fakeLauncher(() => {
      fake.extensionLoaded()
    })
  } else {
    if (linked()) {
      await refreshExtensionCopy(config.home, STAGED_EXTENSION).catch((err: unknown) => {
        log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'extension copy kept')
      })
      // The guide page follows the build's words (ADR-0053).
      await writeGuide(config.home).catch((err: unknown) => {
        log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'guide page kept')
      })
    }
    launcher = windowsLauncher({ guide: guidePath(config.home) })
    service = new BrowserService({
      log,
      linked,
      stagedVersion: await extensionVersion(STAGED_EXTENSION),
      drawnSites,
      actSites,
      // A fill the owner asked for may start the linked browser (ADR-0079): through Explorer.
      launch: async () => (await launcher.startBrowser()) !== null,
      record: (row) =>
        audit.record({
          at: row.at,
          callerKind: 'plugin',
          callerId: row.plugin,
          action:
            row.kind === undefined
              ? auditAction(row.host, row.drawn)
              : actAuditAction(row.host, row.kind),
          outcome: row.outcome,
          ms: row.ms,
          causeId: row.causeId,
          depth: 0,
        }),
      pastFetches: (host, since) =>
        audit.timesOf(
          [auditAction(host), auditAction(host, true), actAuditAction(host, 'act')],
          since,
          BEFORE_LEAVING,
        ),
      remember: (seen) => writeSeen(db, seen),
    })
    source = service
  }
  const link = browserLink({
    home: config.home,
    tokens,
    registry: fakeBrowser ? memoryRegistry() : windowsRegistry,
    keys: fakeBrowser ? memoryKeys() : keyringStore,
    keyProvider: config.keyProvider,
    stagedExtension: STAGED_EXTENSION,
    node: process.execPath,
    hostScript: hostScriptPath(),
    seen: { read: () => readSeen(db), clear: () => clearSeen(db) },
  })

  const watch = () =>
    watchBrowserLink({
      read: async () =>
        (await db.orm.select({ id: tokenRows.id, scopes: tokenRows.scopes }).from(tokenRows))
          .filter((t) => t.scopes.includes(BROWSER))
          .map((t) => t.id),
      known: () =>
        tokens
          .list()
          .filter((t) => t.scopes.includes(BROWSER))
          .map((t) => t.id),
      everyMs: Math.max(2_000, opts.switchWatch?.everyMs ?? 2_000),
      log,
      onChange: () => {
        log.info({}, 'browser link changed: core restarts to apply it')
        opts.onRestart?.('browser link changed')
      },
    })
  return { source, service, link, launcher, watch }
}
