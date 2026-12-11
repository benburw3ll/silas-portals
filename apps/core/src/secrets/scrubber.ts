// Removes known secret values from every log line before it is written. Field-name redaction
// (log.ts) catches `token: ...`; this catches a secret inside a message, an error or a stack.
//
// Values are kept by holder: each secret by its store name ("echo.matter-state"), and one
// unnamed set for values with no secret name (core's tokens). A value is masked while any holder
// has it, so forgetting one secret's old value (`keepOnly`, for `set(..., { replace: true })`)
// never unmasks a string another secret or a token still has. Only a replace forgets anything,
// and only the earlier values of the secret it replaces; the unnamed set is never forgotten.

const MIN_LENGTH = 8
const MASK = '[secret]'

export class Scrubber {
  /** Every masked value, with how many holders have it. */
  readonly #holders = new Map<string, number>()
  /** Each secret's values, by its full store name. */
  readonly #named = new Map<string, Set<string>>()
  /** Values with no secret name: never forgotten. */
  readonly #unnamed = new Set<string>()
  /**
   * The masked values, longest first, so a value inside a longer one never breaks the longer one
   * before it is masked whole. Made again after a change.
   */
  #longestFirst: string[] | null = null

  /**
   * Registers a secret; JSON secrets also register each string inside them. With `name` (the
   * store's full name), the value is that secret's, which `keepOnly` can later forget.
   */
  add(value: string, name?: string): void {
    const holder = name === undefined ? this.#unnamed : this.#of(name)
    for (const v of strings(value)) {
      if (holder.has(v)) continue
      holder.add(v)
      this.#holders.set(v, (this.#holders.get(v) ?? 0) + 1)
      this.#longestFirst = null
    }
  }

  /**
   * Keeps only `value` (and the strings inside it) for the secret `name`, forgetting its earlier
   * values. A forgotten string stays masked while another secret or the unnamed set has it.
   */
  keepOnly(name: string, value: string): void {
    this.add(value, name)
    const keep = new Set(strings(value))
    const holder = this.#of(name)
    for (const v of [...holder]) {
      if (keep.has(v)) continue
      holder.delete(v)
      const left = (this.#holders.get(v) ?? 1) - 1
      if (left > 0) this.#holders.set(v, left)
      else {
        this.#holders.delete(v)
        this.#longestFirst = null
      }
    }
  }

  /** How many distinct values are masked. */
  get size(): number {
    return this.#holders.size
  }

  scrubText(text: string): string {
    this.#longestFirst ??= [...this.#holders.keys()].sort((a, b) => b.length - a.length)
    let out = text
    for (const v of this.#longestFirst) if (out.includes(v)) out = out.replaceAll(v, MASK)
    return out
  }

  #of(name: string): Set<string> {
    let holder = this.#named.get(name)
    if (holder === undefined) {
      holder = new Set()
      this.#named.set(name, holder)
    }
    return holder
  }
}

/** The value and each string of a JSON value, MIN_LENGTH characters or more. */
function strings(value: string): string[] {
  return [value, ...jsonStrings(value)].filter((v) => v.length >= MIN_LENGTH)
}

function jsonStrings(value: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return []
  }
  const out: string[] = []
  const walk = (v: unknown): void => {
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(parsed)
  return out
}
