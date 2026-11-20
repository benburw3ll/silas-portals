// A photo turned into tips and tasks (todo.fromPhoto and the bot's photo claim): one capped
// Claude call, the reply kept in todo_suggestions so a Telegram button can add its tasks later.
// The photo itself is never kept. Builder 2 (smarts) owns this file; the lead wrote the signatures.
import type { AiImageType, PluginContext } from '@silas/sdk'
import type { PhotoAdvice } from '../contract.ts'

export interface PhotoInput {
  /** base64, no data: prefix. */
  image: string
  mediaType: AiImageType
  /** What the owner asked with it ("" for nothing). */
  question: string
  source: 'widget' | 'telegram'
}

export async function adviseFromPhoto(
  _ctx: PluginContext,
  _input: PhotoInput,
): Promise<PhotoAdvice> {
  await Promise.resolve()
  throw new Error('photo: not built yet')
}

export async function suggestionById(
  _ctx: PluginContext,
  _id: string,
): Promise<(PhotoAdvice & { addedAt: string | null }) | null> {
  await Promise.resolve()
  throw new Error('photo: not built yet')
}

export async function markSuggestionAdded(_ctx: PluginContext, _id: string): Promise<void> {
  await Promise.resolve()
  throw new Error('photo: not built yet')
}
