// Removes known secret values from every log line before it is written. Field-name redaction
// (log.ts) catches `token: ...`; this catches a secret inside a message, an error or a stack.

const MIN_LENGTH = 8
const MASK = '[secret]'

export class Scrubber {
  readonly #values = new Set<string>()

  /** Registers a secret; JSON secrets also register each string inside them. */
  add(value: string): void {
    for (const v of [value, ...jsonStrings(value)]) {
      if (v.length >= MIN_LENGTH) this.#values.add(v)
    }
  }

  get size(): number {
    return this.#values.size
  }

  scrubText(text: string): string {
    let out = text
    for (const v of this.#values) if (out.includes(v)) out = out.replaceAll(v, MASK)
    return out
  }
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
