// Seeds the owner profile from profile.local.json in the v0.1 checkout, a gitignored file the
// owner writes by hand. It runs once: only while no profile has been saved. After that the
// database is the source of truth, and changes go through PATCH /v1/profile.
import { OwnerProfilePatch } from '@widgetbutler/sdk'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseJsonOrUndefined, stripBom } from '../legacy/text.ts'
import type { Logger } from '../log.ts'
import type { ProfileStore } from './store.ts'

export const PROFILE_FILE = 'profile.local.json'

export type ProfileImport = 'imported' | 'already-saved' | 'missing' | 'invalid'

export async function importProfile(
  store: ProfileStore,
  legacyRoot: string,
  log: Logger,
): Promise<ProfileImport> {
  if (store.updatedAt !== null) return 'already-saved'
  const file = join(legacyRoot, PROFILE_FILE)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw err
  }
  const parsed = OwnerProfilePatch.safeParse(parseJsonOrUndefined(stripBom(raw)))
  if (!parsed.success) {
    // Paths and codes only: the values are personal.
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.code}`)
    log.warn({ file, issues }, `${PROFILE_FILE} is invalid, so it was not imported`)
    return 'invalid'
  }
  await store.update(parsed.data)
  log.info({ fields: Object.keys(parsed.data) }, `owner profile imported from ${PROFILE_FILE}`)
  return 'imported'
}
