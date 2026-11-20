// Receipts (intake lane): one vision call reads the lines of a photo or a PDF. The file is never
// kept; only what was bought, where and for how much.
import type { PluginContext } from '@silas/sdk'
import type { RECEIPT_TYPES } from '../contract.ts'
import type { ReceiptRead } from './types.ts'

export const readReceiptFile = (
  _file: { mediaType: (typeof RECEIPT_TYPES)[number]; data: Uint8Array },
  _ctx: PluginContext,
): Promise<ReceiptRead> => Promise.reject(new Error('deals: readReceiptFile is not built yet'))
