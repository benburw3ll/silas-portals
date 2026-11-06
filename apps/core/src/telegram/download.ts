// Files the owner sends the bot (#211's photos; #212's voice notes reuse it), fetched under a size
// cap that is checked twice: against the size Telegram reports before anything is downloaded, and
// while the body is read, since a reported size can be missing or wrong. The bytes stay in
// memory: never on disk, in a log or in chat memory. The bot token is part of a file's URL, so a
// URL is never logged, thrown or kept: errors name the method and a status only.
import type { TelegramClient } from './client.ts'

/** The file is over the cap: by Telegram's word, or as it was read. */
export class FileTooBig extends Error {
  override name = 'FileTooBig'

  constructor(maxBytes: number) {
    super(`the file is over ${String(maxBytes)} bytes`)
  }
}

/**
 * Reads a body to its end, or stops and throws FileTooBig as soon as it passes `maxBytes`: a
 * file is never read whole before its size is known.
 */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (body === null) return new Uint8Array()
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new FileTooBig(maxBytes)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

/** A fetched file, or why not: over the cap, or anything else that went wrong. */
export type Fetched =
  | { ok: true; data: Uint8Array }
  | { ok: false; why: 'too-big' }
  | { ok: false; why: 'failed'; error: unknown }

/**
 * Fetches one of the owner's files by its id, under `maxBytes`. `reported` is the size the
 * update gave, if any: a file over the cap by it, or by getFile's, is refused before any
 * download. Never throws but for an abort (core stopping, a turn's deadline), which goes on as
 * it is.
 */
export async function fetchCapped(
  client: TelegramClient,
  fileId: string,
  reported: number | undefined,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Fetched> {
  if (reported !== undefined && reported > maxBytes) return { ok: false, why: 'too-big' }
  try {
    const file = await client.getFile(fileId, signal)
    if (file.fileSize !== null && file.fileSize > maxBytes) return { ok: false, why: 'too-big' }
    if (file.filePath === null) {
      return { ok: false, why: 'failed', error: new Error('getFile gave no path') }
    }
    return { ok: true, data: await client.downloadFile(file.filePath, maxBytes, signal) }
  } catch (err) {
    if (signal.aborted) throw signal.reason
    // Telegram refuses to hand bots a file over 20 MB ("Bad Request: file is too big"). By name:
    // client.ts imports this module, so it isn't imported back.
    const refusedAsBig =
      err instanceof Error && err.name === 'TelegramError' && /too big/i.test(err.message)
    if (err instanceof FileTooBig || refusedAsBig) return { ok: false, why: 'too-big' }
    return { ok: false, why: 'failed', error: err }
  }
}
