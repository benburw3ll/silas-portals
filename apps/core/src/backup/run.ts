// One backup run, for the `core.backup` job, `cli backup now` and core's start before a migration
// (ADR-0021). A run goes to the owner's backup folder, or to the data home's `backups\` while none
// is set. When the folder fails (offline, full, gone), the run says why, makes the snapshot in the
// data home instead, and `cli doctor` reports both. Retention runs only after the new snapshot has
// been written and read back, so a failed run never removes an older good one. Logs carry kinds,
// names and counts: never a path, a key or a blob's bytes.
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import { leadsIntoHome } from '../ops/inside.ts'
import type { Paths } from '../paths.ts'
import { exists } from './format.ts'
import { readFolder, readStatus, writeStatus, type Failure, type Place } from './settings.ts'
import {
  chooseKind,
  listSnapshots,
  makeSnapshot,
  pruneFolder,
  sweepLeftovers,
  type PruneResult,
  type SnapshotKind,
  type SnapshotOutcome,
} from './snapshot.ts'

/** The data home's own folder for plain copies while they are checked and sealed. */
export const workDirOf = (paths: Pick<Paths, 'backups'>): string => join(paths.backups, '.work')

/** A blob file no snapshot lists yet is kept this long: another process may be about to. */
export const BLOB_GRACE_MS = 6 * 60 * 60_000
const LEFTOVER_MS = 24 * 60 * 60_000

export interface RunDeps {
  db: Db
  paths: Pick<Paths, 'blobs' | 'backups'>
  key: Buffer
  log: Logger
  now?: () => Date
  signal?: AbortSignal | undefined
  /** Tests prune at once. */
  blobGraceMs?: number
  /**
   * The real data home and its old folder (`realHomes`), which the backup folder must not lead
   * into either; `cli backup now` passes them. Without them the folder is checked against this
   * home only.
   */
  otherHomes?: readonly string[]
}

export interface RunResult {
  outcome: SnapshotOutcome
  kind: SnapshotKind
  place: Place
  dir: string
  /** The backup folder failed, so this run went to the data home: why. */
  fellBack: Failure | null
  pruned: PruneResult | null
}

/** An error's message, its first line only. */
const firstLine = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? ''

/** For the log: the folders a file error may quote (the user name with them) become words. */
const forLog = (message: string, places: Record<string, string | null>): string => {
  let out = message
  for (const [word, dir] of Object.entries(places)) {
    if (dir !== null) out = out.split(dir).join(word).split(dir.replaceAll('\\', '/')).join(word)
  }
  return out
}

/** Runs in this process take turns: the job and a start's premigrate never overlap. */
let queue: Promise<unknown> = Promise.resolve()

/**
 * A scheduled run (the kind is chosen from what the folder has, and an hourly one with nothing
 * changed is skipped) or a manual one. Throws only when no snapshot could be made anywhere.
 */
export function runBackup(deps: RunDeps, mode: 'scheduled' | 'manual'): Promise<RunResult> {
  const run = queue.catch(() => undefined).then(() => runNow(deps, mode))
  queue = run
  return run
}

async function runNow(deps: RunDeps, mode: 'scheduled' | 'manual'): Promise<RunResult> {
  const clock = deps.now ?? (() => new Date())
  const now = clock()
  const folder = await readFolder(deps.db)
  const status = await readStatus(deps.db)
  const workDir = workDirOf(deps.paths)
  const places = { '<backup folder>': folder, '<data home backups>': deps.paths.backups }
  await sweepLeftovers(
    workDir,
    folder === null ? [deps.paths.backups] : [deps.paths.backups, folder],
    LEFTOVER_MS,
  )

  /**
   * One place. A fallback to the data home lists the portal files but seals none: the live ones
   * are on the same disk, so a second copy there adds nothing, and it is an hourly whatever the
   * folder was due, so retention lets it go within a day.
   */
  const attempt = async (
    place: Place,
    dir: string,
    fallback: boolean,
  ): Promise<Omit<RunResult, 'fellBack'>> => {
    if (place === 'folder') {
      // The owner's folder is never created here: a missing one is an unplugged disk or a share
      // that is offline, and a new folder in its place would only hide that. Asked first, and
      // without blocking: the link check below is synchronous, and on an offline share it would
      // hold core's event loop for the whole network timeout.
      if (!(await exists(dir))) throw new Error('the backup folder is missing or offline')
      // Checked again at each run, links and junctions followed, as `cli backup folder` checks it
      // when it is set: a folder swapped for a junction into the data home since then would be
      // lost with the home. The home is the backups folder's parent (paths.ts).
      if (leadsIntoHome(dir, dirname(deps.paths.backups), deps.otherHomes ?? [])) {
        throw new Error(
          'the backup folder leads into the data home (through a link or junction): a copy there is lost with it',
        )
      }
    } else await mkdir(dir, { recursive: true })
    const kind: SnapshotKind =
      mode === 'manual'
        ? 'manual'
        : fallback
          ? 'hourly'
          : chooseKind(now, await listSnapshots(dir, [deps.key]))
    const outcome = await makeSnapshot({
      sqlite: deps.db.sqlite,
      blobsDir: deps.paths.blobs,
      workDir,
      dest: dir,
      key: deps.key,
      kind,
      now: clock,
      copyBlobs: !fallback,
      unchanged: kind === 'hourly' && status.last?.dir === dir ? status.last.fingerprint : null,
      signal: deps.signal,
    })
    let pruned: PruneResult | null = null
    if (outcome.made) {
      try {
        pruned = await pruneFolder(dir, deps.key, {
          graceMs: deps.blobGraceMs ?? BLOB_GRACE_MS,
          now: new Date(),
          keep: outcome.name,
        })
      } catch (err) {
        pruned = { snapshots: [], blobs: 0, stopped: firstLine(err) }
      }
    }
    return { outcome, kind, place, dir, pruned }
  }

  let result: RunResult
  if (folder === null) {
    try {
      result = { ...(await attempt('home', deps.paths.backups, false)), fellBack: null }
    } catch (err) {
      await record(deps, { at: now.toISOString(), place: 'home', message: firstLine(err) })
      throw err
    }
  } else {
    try {
      result = { ...(await attempt('folder', folder, false)), fellBack: null }
    } catch (err) {
      deps.signal?.throwIfAborted()
      const failure: Failure = { at: now.toISOString(), place: 'folder', message: firstLine(err) }
      deps.log.warn(
        { err: forLog(failure.message, places) },
        'backup: the backup folder failed; using the data home',
      )
      try {
        result = { ...(await attempt('home', deps.paths.backups, true)), fellBack: failure }
      } catch (inner) {
        // Both failed: the data home was the last place tried, and the message names both.
        await record(deps, {
          at: now.toISOString(),
          place: 'home',
          message: `the backup folder failed (${failure.message}), and the data home too (${firstLine(inner)})`,
        })
        throw inner
      }
    }
  }

  const { outcome } = result
  if (outcome.made) {
    const last = {
      at: outcome.manifest.at,
      verifiedAt: outcome.verifiedAt.toISOString(),
      kind: outcome.manifest.kind,
      name: outcome.name,
      dir: result.dir,
      place: result.place,
      whole: outcome.whole,
      fingerprint: outcome.fingerprint,
    }
    await writeStatus(deps.db, {
      last,
      // A fallback doesn't hide how old the newest copy off this disk is.
      lastFolder: result.place === 'folder' ? last : status.lastFolder,
      failed: result.fellBack,
      pruneStopped: result.pruned?.stopped ?? null,
      blobProblems: outcome.problems,
    })
    deps.log.info(
      {
        kind: outcome.manifest.kind,
        name: outcome.name,
        place: result.place,
        blobs: outcome.manifest.blobs.length,
        newBlobs: outcome.newBlobs,
        whole: outcome.whole,
        pruned: result.pruned?.snapshots.length ?? 0,
        prunedBlobs: result.pruned?.blobs ?? 0,
      },
      'backup made and verified',
    )
    if (outcome.problems.length > 0) {
      deps.log.warn(
        { blobs: outcome.problems },
        "backup: portal files that are damaged or can't be read were left out or kept as before",
      )
    }
    if (result.pruned?.stopped != null) {
      deps.log.warn({ why: forLog(result.pruned.stopped, places) }, 'backup: nothing was pruned')
    }
  } else {
    if (result.fellBack !== null || status.failed !== null) {
      await writeStatus(deps.db, { ...status, failed: result.fellBack })
    }
    deps.log.debug({ place: result.place }, 'backup skipped: nothing changed')
  }
  return result
}

/** A run that made nothing anywhere: kept for the doctor, with the last good one untouched. */
async function record(deps: RunDeps, failure: Failure): Promise<void> {
  try {
    await writeStatus(deps.db, { ...(await readStatus(deps.db)), failed: failure })
  } catch (err) {
    deps.log.warn({ err: firstLine(err) }, "backup: couldn't record the failure")
  }
}

/**
 * The snapshot core takes before it applies migrations (ADR-0003): in the data home, at once.
 * It lists the portal files but seals none, so a start never waits on them: a migration never
 * touches them, and the live ones are on the same disk. It is whole only when the data home's
 * backups already hold them (while no backup folder is set).
 */
export async function premigrateSnapshot(
  deps: Omit<RunDeps, 'db'> & {
    sqlite: Db['sqlite']
  },
): Promise<string> {
  const run = queue
    .catch(() => undefined)
    .then(async () => {
      await mkdir(deps.paths.backups, { recursive: true })
      const outcome = await makeSnapshot({
        sqlite: deps.sqlite,
        blobsDir: deps.paths.blobs,
        workDir: workDirOf(deps.paths),
        dest: deps.paths.backups,
        key: deps.key,
        kind: 'premigrate',
        now: deps.now ?? (() => new Date()),
        copyBlobs: false,
        signal: deps.signal,
      })
      if (!outcome.made) throw new Error('the premigrate snapshot was skipped')
      try {
        await pruneFolder(deps.paths.backups, deps.key, {
          graceMs: deps.blobGraceMs ?? BLOB_GRACE_MS,
          now: new Date(),
          keep: outcome.name,
        })
      } catch (err) {
        deps.log.warn(
          { err: firstLine(err) },
          'backup: pruning after the premigrate snapshot failed',
        )
      }
      return outcome.name
    })
  queue = run
  return run
}
