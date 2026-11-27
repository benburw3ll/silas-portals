// `cli findings list|export <folder>` (#505): the owner's findings, and the file a findings run
// reads. An export writes only into the folder the owner names, never inside the data home
// (ADR-0013): every path is checked with links and junctions followed and case ignored, against
// this home and the real one, as a path and as the same folder on disk; a network or device path
// is refused. Each file is written beside its place and renamed over it, so a link there is
// replaced, never written through. It deletes nothing. Output names files and counts, never a
// finding's text beyond the list's line.
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pino } from 'pino'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { FindingsStore, type Finding } from '../findings/store.ts'
import { resolvePaths } from '../paths.ts'
import { BlobService } from '../plugins/blobs.ts'
import { ProfileStore } from '../profile/store.ts'
import { clockTime, dayKey } from '../time.ts'
import { CliError, withDatabase } from './database.ts'
import { canonical, realHomes, within } from './dev-door.ts'

const silent = pino({ level: 'silent' })

const storeOf = (config: Config, db: Db) =>
  new FindingsStore({
    db,
    blobs: new BlobService({ dir: resolvePaths(config.home).blobs, log: silent }).forCore(),
    log: silent,
  })

/** "2026-11-16 14:03" on the owner's clock. */
const stamp = (at: string, timeZone: string): string => {
  const d = new Date(at)
  return `${dayKey(d, timeZone)} ${clockTime(d, timeZone, d)}`
}

/** The findings, newest first, with the owner's time zone. */
export function listFindings(config: Config): Promise<{ findings: Finding[]; timeZone: string }> {
  return withDatabase(config, async (db) => {
    const timeZone = (await ProfileStore.open(db, silent)).timeZone()
    return { findings: storeOf(config, db).list(), timeZone }
  })
}

/** One line of `cli findings list`: id, time, source and the first 60 characters on one line. */
export function formatFinding(f: Finding, timeZone: string): string {
  const chars = Array.from(f.text.replace(/\s+/g, ' '))
  const text = chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : chars.join('')
  const pic = f.capture === null ? '' : ' [capture]'
  return `#${String(f.id)}  ${stamp(f.createdAt, timeZone)}  ${f.source.padEnd(8)}  ${text}${pic}`
}

/** The markdown a findings run reads: one heading per finding, its words quoted, its picture. */
export function findingsMarkdown(
  list: readonly Finding[],
  captured: ReadonlySet<number>,
  timeZone: string,
  day: string,
): string {
  const lines = [
    `# Findings, exported ${day}`,
    '',
    `${String(list.length)} findings, newest first.`,
  ]
  for (const f of list) {
    lines.push('', `## #${String(f.id)} · ${stamp(f.createdAt, timeZone)} · ${f.source}`, '')
    // Quoted, so a line of the owner's that starts with "#" stays inside its finding.
    lines.push(...f.text.split(/\r?\n/).map((l) => (l === '' ? '>' : `> ${l}`)))
    if (captured.has(f.id))
      lines.push('', `![Capture of #${String(f.id)}](captures/${String(f.id)}.png)`)
  }
  return `${lines.join('\n')}\n`
}

export interface ExportReport {
  file: string
  findings: number
  captures: number
  /** Findings whose capture file was gone: listed without a picture. */
  missing: number
}

/** A folder's identity on disk, or null when it isn't there. */
const idOf = (path: string): string | null => {
  try {
    const st = statSync(path, { bigint: true })
    return `${String(st.dev)}:${String(st.ino)}`
  } catch {
    return null
  }
}

/** Whether `path`, or the nearest part of it that exists, is one of `homes` or inside one. */
export function landsIn(path: string, homes: readonly string[]): boolean {
  if (homes.some((h) => within(path, h))) return true
  // The same folder by another name (a mapped or substituted drive): compare what's on disk.
  const ids = new Set(homes.map(idOf).filter((id) => id !== null))
  for (let at = canonical(path); ; at = dirname(at)) {
    const id = idOf(at)
    if (id !== null && ids.has(id)) return true
    if (dirname(at) === at) return false
  }
}

/** Writes beside `file` and renames over it: a link already there is replaced, not followed. */
export async function writeOver(file: string, data: Uint8Array | string): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, data, { flag: 'wx' })
    await rename(tmp, file)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}

/** A UNC or device path (two slashes first), which can name the home's disk another way. */
export const NETWORK = /^[\\/]{2}/

/**
 * Writes `findings-<day>.md` and `captures/<id>.png` into `folder` (made if needed), refusing a
 * folder, or any file it would write, that is or lands inside the data home (this one or the real
 * one), and a network or device path. A file of the same name is replaced; nothing else in the
 * folder is touched, and nothing in the home is deleted.
 */
export async function exportFindings(
  config: Config,
  folder: string,
  now: Date = new Date(),
): Promise<ExportReport> {
  const dest = resolve(folder)
  const homes = [resolvePaths(config.home).home, ...realHomes(config.localAppData)]
  const refuseInside = (path: string) => {
    if (NETWORK.test(path) || NETWORK.test(canonical(path))) {
      throw new CliError(`${dest}: name a folder on a drive, not a network or device path.`)
    }
    if (landsIn(path, homes)) {
      throw new CliError(
        `${dest} is inside the data home (or leads there): export to a folder outside it.`,
      )
    }
  }
  refuseInside(dest)
  return withDatabase(config, async (db) => {
    const timeZone = (await ProfileStore.open(db, silent)).timeZone()
    const store = storeOf(config, db)
    const list = store.list()
    const day = dayKey(now, timeZone)
    const pictures = join(dest, 'captures')
    // Made first, then checked again with links followed, so a junction made in between is seen.
    await mkdir(list.some((f) => f.capture !== null) ? pictures : dest, { recursive: true })
    refuseInside(dest)
    const captured = new Set<number>()
    let missing = 0
    for (const f of list) {
      if (f.capture === null) continue
      const data = await store.capture(f.id)
      if (data === null) {
        missing++
        continue
      }
      const file = join(pictures, `${String(f.id)}.png`)
      refuseInside(file)
      await writeOver(file, data)
      captured.add(f.id)
    }
    const file = join(dest, `findings-${day}.md`)
    refuseInside(file)
    await writeOver(file, findingsMarkdown(list, captured, timeZone, day))
    return { file, findings: list.length, captures: captured.size, missing }
  })
}
