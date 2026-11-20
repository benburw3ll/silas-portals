// A product from a photo (intake lane): one small vision call.
import type { ImageBlobType, PluginContext } from '@silas/sdk'
import type { Identified } from './types.ts'

export const identifyPhoto = (
  _photo: { mediaType: ImageBlobType; data: Uint8Array },
  _ctx: PluginContext,
): Promise<Identified> => Promise.reject(new Error('deals: identifyPhoto is not built yet'))
