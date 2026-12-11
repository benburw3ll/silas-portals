// The data home's storage, wired once at start (#1154): the migrations with their backup, the
// settings every start reads, the master key with the secrets it opens, and the tokens. A new
// setting or store that core opens at start goes here.
import { AssistantStore } from '../assistant/store.ts'
import { ADMIN } from '../auth/scopes.ts'
import { TokenRegistry } from '../auth/tokens.ts'
import { keyIdOf } from '../backup/format.ts'
import { premigrateSnapshot } from '../backup/run.ts'
import { readKeyId, recordKeyId } from '../backup/settings.ts'
import { Consent } from '../consent/consent.ts'
import { ConsentStore } from '../consent/store.ts'
import type { CoreBase } from '../core.ts'
import { backupDatabase, pruneBackups, verifiedSnapshotAt } from '../db/backup.ts'
import { migrate } from '../db/migrate.ts'
import { CORE_MIGRATIONS } from '../db/sources.ts'
import { LayoutStore } from '../layout/store.ts'
import { LogRotation } from '../log.ts'
import { MasterStore } from '../masters/masters.ts'
import { adoptLegacyKey, legacyLines } from '../ops/legacy-home.ts'
import type { PluginRegistry } from '../plugins/registry.ts'
import { ProfileStore } from '../profile/store.ts'
import { keyProviderFor } from '../secrets/key-provider.ts'
import { SecretStore } from '../secrets/store.ts'
import { dayKey } from '../time.ts'

/** What the open data home gives the other parts. */
export interface Stores {
  profile: ProfileStore
  /** The owner's time zone, asked each time, so a change applies at once. */
  timeZone: () => string
  /** The log's rotation (#298), which has already run once for this start. */
  logs: LogRotation
  /** Silas's settings: its name, voice and rules. */
  assistantStore: AssistantStore
  /** The owner's values for the portal masters (ADR-0025). */
  masters: MasterStore
  /** The desktop's layout (the scene). */
  layout: LayoutStore
  /** The home's master key: the secrets and every backup are sealed under it. */
  masterKey: Buffer
  secrets: SecretStore
  tokens: TokenRegistry
  /** The owner's consent by class (#112): read here once, and every reader asks it. */
  consent: Consent
}

/**
 * Migrates the database (backing it up first when it has data), then opens what every start
 * reads, in the order core has always started: the owner profile, the log rotation, Silas's
 * settings and the masters' values, then the key, the secrets and the tokens. Silas's settings
 * and the masters open here, not with the assistant, because their place is before the key.
 */
export async function wireStorage(base: CoreBase, registry: PluginRegistry): Promise<Stores> {
  const { config, opts, paths, db, log, scrubber } = base
  const keys = keyProviderFor(config)
  const { applied } = await migrate(db.sqlite, [CORE_MIGRATIONS, ...registry.migrationSources()], {
    beforeApply: async () => {
      // An encrypted snapshot in the data home (ADR-0021). A home whose key isn't in place
      // yet (an old home whose key moves after the migrations) gets a plain copy there.
      const key = await keys.loadKey()
      if (key === null) {
        const file = await backupDatabase(db.sqlite, paths.backups, 'premigrate')
        const pruned = await pruneBackups(paths.backups, await verifiedSnapshotAt(db))
        log.info({ file, pruned: pruned.length }, 'backed up the database before migrating')
        return
      }
      const name = await premigrateSnapshot({ sqlite: db.sqlite, paths, key, log })
      log.info({ name }, 'backed up the database before migrating')
    },
  })
  if (applied.length > 0) log.info({ applied }, 'database migrated')

  const profile = await ProfileStore.open(db, log)
  log.info({ timeZone: profile.timeZone(), saved: profile.updatedAt !== null }, 'owner profile')
  const timeZone = () => profile.timeZone()
  // The startup rotation (#298), once the owner's day is known: a log from an earlier day or
  // past 10 MB moves aside, with this start's first lines. The job does the same while it runs.
  const logs = new LogRotation({
    log,
    file: paths.logFile,
    timeZone,
    retentionDays: config.logRetentionDays,
  })
  await logs.run()
  const assistantStore = await AssistantStore.open(db, log, () =>
    dayKey(new Date(), profile.timeZone()),
  )
  const masters = await MasterStore.open(db)

  // Before the key loads: the new Credential Manager entry gets the old key, never a new one.
  const legacyKey = await adoptLegacyKey({ ...config, db, keyring: opts.keyring })
  for (const line of legacyLines(null, legacyKey)) log.info(line.fields, line.msg)
  const masterKey = await keys.loadOrCreateKey()
  const secrets = await SecretStore.open(db, masterKey, scrubber)
  // Which key this home's data is under, so "cli recovery-key import" can prove a key in a
  // home with no secrets (ADR-0021). Only once that key opened every stored secret: a key that
  // doesn't throws above. With no secret to prove it, a recorded id stays: a lost keyring entry
  // or a deleted dev key gives a new key here, and the id must still name the one to import.
  const keyId = keyIdOf(masterKey)
  const recorded = await readKeyId(db)
  if (recorded === null || (await secrets.list()).length > 0) await recordKeyId(db, keyId)
  else if (recorded !== keyId) {
    log.warn({}, 'the master key is not the one this home recorded; its key id is kept')
  }
  log.info({ keyProvider: keys.kind, secrets: scrubber.size }, 'secrets unlocked')

  const tokens = await TokenRegistry.open(db, scrubber, base.opts.now)
  if (config.bootstrapToken !== null) tokens.addEphemeral(config.bootstrapToken, 'shell', [ADMIN])

  const layout = new LayoutStore(db)
  // Which class of data may go where (#112), against the running portals' data catalog (#106).
  const consent = new Consent({
    store: await ConsentStore.open(db),
    plugins: () => registry.plugins,
    log,
  })
  return {
    profile,
    timeZone,
    logs,
    assistantStore,
    masters,
    layout,
    masterKey,
    secrets,
    tokens,
    consent,
  }
}
