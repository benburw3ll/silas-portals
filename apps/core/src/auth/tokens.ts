// API tokens (ADR-0005). The registry only ever holds SHA-256 hashes, looked up in a Map, so a
// "token" like "constructor" or "__proto__" can never match an inherited property.
import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { tokens } from '../db/schema/core.ts'
import type { Scrubber } from '../secrets/scrubber.ts'

/** Recognisable prefix, so a leaked token is easy to spot (the pre-commit hook looks for it). */
export const TOKEN_PREFIX = 'wb_'
const MIN_TOKEN_LENGTH = 32

export interface TokenInfo {
  id: string
  name: string
  scopes: readonly string[]
  /** Ephemeral tokens (the shell's bootstrap token) live in memory only. */
  ephemeral: boolean
  createdAt: string
}

export interface CreatedToken extends TokenInfo {
  /** The secret token; returned once and never stored. */
  token: string
}

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex')
const newId = (): string => `tok_${randomBytes(6).toString('hex')}`
const newToken = (): string => TOKEN_PREFIX + randomBytes(32).toString('base64url')

export class TokenRegistry {
  readonly #db: Db
  readonly #scrubber: Scrubber
  readonly #byHash = new Map<string, TokenInfo>()

  private constructor(db: Db, scrubber: Scrubber) {
    this.#db = db
    this.#scrubber = scrubber
  }

  static async open(db: Db, scrubber: Scrubber): Promise<TokenRegistry> {
    const registry = new TokenRegistry(db, scrubber)
    for (const row of await db.orm.select().from(tokens)) {
      registry.#byHash.set(row.hash, {
        id: row.id,
        name: row.name,
        scopes: row.scopes,
        ephemeral: false,
        createdAt: row.createdAt,
      })
    }
    return registry
  }

  /** The token's holder, or null for anything unknown. */
  verify(token: string | undefined): TokenInfo | null {
    if (token === undefined || token.length < MIN_TOKEN_LENGTH) return null
    return this.#byHash.get(hashOf(token)) ?? null
  }

  async create(name: string, scopes: readonly string[]): Promise<CreatedToken> {
    const token = newToken()
    const info: TokenInfo = {
      id: newId(),
      name,
      scopes: [...scopes],
      ephemeral: false,
      createdAt: new Date().toISOString(),
    }
    const hash = hashOf(token)
    await this.#db.orm
      .insert(tokens)
      .values({ id: info.id, name, hash, scopes: [...scopes], createdAt: info.createdAt })
    this.#byHash.set(hash, info)
    this.#scrubber.add(token)
    return { ...info, token }
  }

  /** Registers a token that lives only as long as this process (the shell's bootstrap token). */
  addEphemeral(token: string, name: string, scopes: readonly string[]): TokenInfo {
    if (token.length < MIN_TOKEN_LENGTH) {
      throw new Error(`An ephemeral token must be at least ${String(MIN_TOKEN_LENGTH)} characters.`)
    }
    const info: TokenInfo = {
      id: newId(),
      name,
      scopes: [...scopes],
      ephemeral: true,
      createdAt: new Date().toISOString(),
    }
    this.#byHash.set(hashOf(token), info)
    this.#scrubber.add(token)
    return info
  }

  /** Makes a token that lives only as long as this process: the shell's one per window. */
  createEphemeral(name: string, scopes: readonly string[]): CreatedToken {
    const token = newToken()
    return { ...this.addEphemeral(token, name, scopes), token }
  }

  list(): TokenInfo[] {
    return [...this.#byHash.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async revoke(id: string): Promise<boolean> {
    for (const [hash, info] of this.#byHash) {
      if (info.id !== id) continue
      this.#byHash.delete(hash)
      if (!info.ephemeral) await this.#db.orm.delete(tokens).where(eq(tokens.id, id))
      return true
    }
    return false
  }
}
