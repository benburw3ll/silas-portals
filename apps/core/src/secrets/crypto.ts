import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const NONCE_BYTES = 12
const TAG_BYTES = 16

export class SecretTamperedError extends Error {
  override name = 'SecretTamperedError'
}

export interface Sealed {
  nonce: Buffer
  /** Ciphertext followed by the GCM tag. */
  ciphertext: Buffer
}

/** Encrypts `plaintext` under `key`, binding `name` so the result only decrypts under that name. */
export function seal(key: Buffer, name: string, plaintext: string): Sealed {
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(Buffer.from(name, 'utf8'))
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return { nonce, ciphertext: Buffer.concat([body, cipher.getAuthTag()]) }
}

export function open(key: Buffer, name: string, { nonce, ciphertext }: Sealed): string {
  if (ciphertext.length < TAG_BYTES) throw new SecretTamperedError(`Secret "${name}" is damaged.`)
  const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES })
  decipher.setAAD(Buffer.from(name, 'utf8'))
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - TAG_BYTES))
  try {
    return Buffer.concat([
      decipher.update(ciphertext.subarray(0, ciphertext.length - TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    throw new SecretTamperedError(
      `Secret "${name}" could not be decrypted: it was changed, or the master key is different.`,
    )
  }
}
