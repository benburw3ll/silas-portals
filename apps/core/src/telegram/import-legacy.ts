// Copies v0.1's Telegram state (data\hub\config.json) at the cutover (ADR-0011): the one chat it
// answers, and the offset of the next update, so core neither asks for /start again nor replays
// updates v0.1 already handled. The offset never goes backwards, so a second run changes nothing.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { parseJsonOrUndefined, stripBom } from '../legacy/text.ts'
import type { TelegramStore } from './store.ts'

export type TelegramImport = 'imported' | 'missing' | 'invalid'

const HubConfig = z.object({
  chatId: z.number(),
  offset: z.int().min(0).optional(),
})

export async function importTelegramState(
  store: TelegramStore,
  legacyRoot: string,
): Promise<TelegramImport> {
  let raw: string
  try {
    raw = await readFile(join(legacyRoot, 'data', 'hub', 'config.json'), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw err
  }
  const parsed = HubConfig.safeParse(parseJsonOrUndefined(stripBom(raw)))
  if (!parsed.success) return 'invalid'
  const { offset } = await store.get()
  await store.update({
    chatId: parsed.data.chatId,
    offset: Math.max(offset, parsed.data.offset ?? 0),
  })
  return 'imported'
}
