// A plugin's own files (ADR-0016): images kept in its folder of the data home's blobs\, with
// what they belong to in its tables. Blobs are named by the SHA-256 of their bytes, so storing
// the same image twice keeps one copy, and an importer that runs again changes nothing.
// Allowed in every mode: like its tables, the folder is the plugin's own (ADR-0012).

export const BLOB_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
export type BlobType = (typeof BLOB_TYPES)[number]

/** The largest blob core keeps: 25 MB, more than any phone photo. */
export const MAX_BLOB_BYTES = 25 * 1024 * 1024

/** A blob id: the lowercase hex SHA-256 of its bytes. */
export const BLOB_ID = /^[0-9a-f]{64}$/

export interface BlobInfo {
  id: string
  type: BlobType
  bytes: number
}

export interface PluginBlobs {
  /**
   * Keeps `data` and returns its id. The type comes from the bytes themselves; anything that
   * isn't a JPEG, PNG, GIF or WebP image, is empty or is over MAX_BLOB_BYTES is refused with a
   * 400 ActionError. Storing bytes that are already kept changes nothing.
   */
  put(data: Uint8Array): Promise<BlobInfo>
  /** The blob and its bytes, or null when there's none with that id. */
  get(id: string): Promise<(BlobInfo & { data: Uint8Array }) | null>
  /** True if there was one. */
  delete(id: string): Promise<boolean>
}

const startsWith = (bytes: Uint8Array, prefix: ArrayLike<number>, at = 0) =>
  Array.from(prefix).every((b, i) => bytes[at + i] === b)

const ascii = (text: string) => new TextEncoder().encode(text)

/** The image type the bytes start with, or null for anything else. */
export function sniffImageType(bytes: Uint8Array): BlobType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif'
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp'
  return null
}

/** The file extension core stores a blob type under. */
export const blobExtension = (type: BlobType): string =>
  ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' })[type]
