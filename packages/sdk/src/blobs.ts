// A plugin's own files (ADR-0016): images and MP4 videos kept in its folder of the data home's
// blobs\, with what they belong to in its tables. Blobs are named by the SHA-256 of their bytes,
// so storing the same file twice keeps one copy, and an importer that runs again changes nothing.
// Allowed in every mode: like its tables, the folder is the plugin's own (ADR-0012).

/** The images core keeps; a caller that takes only these says so with `put(data, { types })`. */
export const IMAGE_BLOB_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
export type ImageBlobType = (typeof IMAGE_BLOB_TYPES)[number]

export const BLOB_TYPES = [...IMAGE_BLOB_TYPES, 'video/mp4'] as const
export type BlobType = (typeof BLOB_TYPES)[number]

/** The largest blob core keeps: 25 MB, more than any phone photo or doorbell clip. */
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
   * The types this caller takes; anything else is refused like an unknown file. Every type core
   * keeps when not given. An images-only caller passes IMAGE_BLOB_TYPES.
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

export const isImageBlobType = (type: BlobType): type is ImageBlobType =>
  (IMAGE_BLOB_TYPES as readonly string[]).includes(type)

const TYPE_NAMES: Record<BlobType, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'video/mp4': 'MP4',
}

/** What a refused put says: "Only JPEG, PNG, GIF and WebP images can be kept." */
export function blobTypesMessage(types: readonly BlobType[]): string {
  const names = (list: readonly BlobType[]) => {
    const n = list.map((t) => TYPE_NAMES[t])
    return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1) ?? ''}`
  }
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
  })[type]
