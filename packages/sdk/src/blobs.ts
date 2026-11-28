// A plugin's own files (ADR-0016): images and MP4 videos kept in its folder of the data home's
// blobs\, with what they belong to in its tables, and, only for a caller that asks for them by
// FILE_BLOB_TYPE, any other file, kept as opaque bytes nothing opens (ADR-0078). Blobs are named
// by the SHA-256 of their bytes, so storing the same file twice keeps one copy. Like its tables,
// the folder is the plugin's own.

/** The images core keeps; a caller that takes only these says so with `put(data, { types })`. */
export const IMAGE_BLOB_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
export type ImageBlobType = (typeof IMAGE_BLOB_TYPES)[number]

/**
 * Any other file (ADR-0078): bytes core can't tell, kept as they came under a `.bin` name and
 * never opened, shown or read by core, Silas or a widget; only handed back for the owner to save.
 * A put takes one only when the caller names this type.
 */
export const FILE_BLOB_TYPE = 'application/octet-stream'

export const BLOB_TYPES = [...IMAGE_BLOB_TYPES, 'video/mp4', FILE_BLOB_TYPE] as const
export type BlobType = (typeof BLOB_TYPES)[number]

/** What a put takes when the caller names no types: images and MP4 videos, never other files. */
export const DEFAULT_BLOB_TYPES: readonly BlobType[] = [...IMAGE_BLOB_TYPES, 'video/mp4']

/** Every type a put may take, other files too: for a portal that keeps whatever comes. */
export const ANY_BLOB_TYPES: readonly BlobType[] = BLOB_TYPES

/** The largest blob core keeps: 25 MB, more than any phone photo, doorbell clip or bot's file. */
export const MAX_BLOB_BYTES = 25 * 1024 * 1024

/** A blob id: the lowercase hex SHA-256 of its bytes. */
export const BLOB_ID = /^[0-9a-f]{64}$/

export interface BlobInfo {
  id: string
  type: BlobType
  bytes: number
}

export interface BlobPutOptions {
  /**
   * The types this caller takes; anything else is refused like an unknown file. Images and MP4
   * videos when not given (DEFAULT_BLOB_TYPES). An images-only caller passes IMAGE_BLOB_TYPES; one
   * that keeps any file passes ANY_BLOB_TYPES, FILE_BLOB_TYPE among them.
   */
  types?: readonly BlobType[]
}

export interface PluginBlobs {
  /**
   * Keeps `data` and returns its id. The type comes from the bytes themselves; anything that
   * isn't a JPEG, PNG, GIF or WebP image or an MP4 video (or one of `opts.types`), is empty or
   * is over MAX_BLOB_BYTES is refused with a 400 ActionError `invalid_blob`. Storing bytes that
   * are already kept changes nothing.
   */
  put(data: Uint8Array, opts?: BlobPutOptions): Promise<BlobInfo>
  /** The blob and its bytes, or null when there's none with that id. */
  get(id: string): Promise<(BlobInfo & { data: Uint8Array }) | null>
  /** True if there was one. */
  delete(id: string): Promise<boolean>
}

const startsWith = (bytes: Uint8Array, prefix: ArrayLike<number>, at = 0) =>
  Array.from(prefix).every((b, i) => bytes[at + i] === b)

const ascii = (text: string) => new TextEncoder().encode(text)

/** The image type the bytes start with, or null for anything else. */
export function sniffImageType(bytes: Uint8Array): ImageBlobType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif'
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp'
  return null
}

/** ISO-BMFF brands of still images (HEIF, AVIF), which share MP4's container but aren't video. */
const IMAGE_BRANDS: ReadonlySet<string> = new Set(['heic', 'heix', 'mif1', 'avif'])

/** The blob type the bytes are: an image, an MP4 video (an ISO-BMFF `ftyp` box first), or null. */
export function sniffBlobType(bytes: Uint8Array): BlobType | null {
  const image = sniffImageType(bytes)
  if (image !== null) return image
  if (bytes.length >= 12 && startsWith(bytes, ascii('ftyp'), 4)) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12))
    return IMAGE_BRANDS.has(brand) ? null : 'video/mp4'
  }
  return null
}

/**
 * The type a put keeps `data` as, or null to refuse it: the type its bytes are when the caller
 * takes that type, else FILE_BLOB_TYPE when the caller takes any file. Empty and size are the
 * caller's checks.
 */
export function blobTypeFor(data: Uint8Array, types: readonly BlobType[]): BlobType | null {
  const sniffed = sniffBlobType(data)
  if (sniffed !== null && types.includes(sniffed)) return sniffed
  return types.includes(FILE_BLOB_TYPE) ? FILE_BLOB_TYPE : null
}

export const isImageBlobType = (type: BlobType): type is ImageBlobType =>
  (IMAGE_BLOB_TYPES as readonly string[]).includes(type)

const TYPE_NAMES: Record<BlobType, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'video/mp4': 'MP4',
  [FILE_BLOB_TYPE]: 'other',
}

/** What a refused put says: "Only JPEG, PNG, GIF and WebP images can be kept." */
export function blobTypesMessage(types: readonly BlobType[]): string {
  const names = (list: readonly BlobType[]) => {
    const n = list.map((t) => TYPE_NAMES[t])
    return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1) ?? ''}`
  }
  if (types.includes(FILE_BLOB_TYPE)) return 'Only a file that is not empty can be kept.'
  const images = types.filter(isImageBlobType)
  const videos = types.filter((t) => !isImageBlobType(t))
  const parts = [
    ...(images.length > 0 ? [`${names(images)} images`] : []),
    ...(videos.length > 0 ? [`${names(videos)} videos`] : []),
  ]
  return `Only ${parts.join(' and ')} can be kept.`
}

/** The file extension core stores a blob type under. */
export const blobExtension = (type: BlobType): string =>
  ({
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'video/mp4': 'mp4',
    [FILE_BLOB_TYPE]: 'bin',
  })[type]
