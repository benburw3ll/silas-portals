// Tiny synthetic pictures for the photo tests: a real PNG header (so ctx.blobs keeps it and its
// size reads back) and a few made-up bytes, different for each seed so each is its own blob.

/** A PNG's signature and IHDR chunk saying `width` × `height`, then the seed's bytes. */
export function png(width: number, height: number, seed = 1): Uint8Array {
  const out = new Uint8Array(33 + 8)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0)
  out.set([0x49, 0x48, 0x44, 0x52], 12)
  const view = new DataView(out.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  out.set([8, 2, 0, 0, 0], 24)
  for (let i = 33; i < out.length; i++) out[i] = (seed * 31 + i) % 256
  return out
}

export const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
