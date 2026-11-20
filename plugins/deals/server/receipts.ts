// Receipts (intake lane): one vision call reads the lines of a photo or a PDF. The file is never
// kept; only what was bought, where and for how much.
import type { PluginContext } from '@silas/sdk'
import type { Item, RECEIPT_TYPES } from '../contract.ts'
import type { ReceiptRead } from './types.ts'

export const readReceiptFile = (
  _file: { mediaType: (typeof RECEIPT_TYPES)[number]; data: Uint8Array },
  _ctx: PluginContext,
): Promise<ReceiptRead> => Promise.reject(new Error('deals: readReceiptFile is not built yet'))

/**
 * Reads a receipt and notes every line as a purchase (staples.notePurchase), keeping a
 * deals_receipts row with the store, day, total and line count only. Used by the widget's
 * deals.readReceipt and by a photo captioned "receipt".
 */
export const readAndNote = (
  _file: { mediaType: (typeof RECEIPT_TYPES)[number]; data: Uint8Array },
  _ctx: PluginContext,
): Promise<{ store: string | null; day: string | null; lines: number; items: Item[] }> =>
  Promise.reject(new Error('deals: readAndNote is not built yet'))
