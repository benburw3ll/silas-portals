// core.json tells the shell and dev tools where the running core listens.
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'

export const CoreFileSchema = z.object({
  port: z.number().int().min(1).max(65535),
  pid: z.number().int().positive(),
  apiVersion: z.number().int().positive(),
  version: z.string(),
  startedAt: z.iso.datetime(),
})
export type CoreFile = z.infer<typeof CoreFileSchema>

/** Writes atomically (temp file + rename), so a reader never sees half a file. */
export async function writeCoreFile(path: string, info: CoreFile): Promise<void> {
  const tmp = `${path}.${String(process.pid)}.tmp`
  await writeFile(tmp, JSON.stringify(info, null, 2) + '\n', 'utf8')
  await rename(tmp, path)
}

/** The current core.json, or null when it is missing or not valid. */
export async function readCoreFile(path: string): Promise<CoreFile | null> {
  try {
    return CoreFileSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    return null
  }
}

/** Removes core.json only if it still describes this process (another core may have replaced it). */
export async function removeCoreFile(path: string, pid: number): Promise<void> {
  const current = await readCoreFile(path)
  if (current?.pid === pid) await rm(path, { force: true })
}
