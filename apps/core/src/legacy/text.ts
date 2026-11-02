// Helpers for reading v0.1's files.

/** v0.1's PowerShell wrote some files with a UTF-8 byte order mark. */
export const stripBom = (text: string): string =>
  text.charCodeAt(0) === 0xfeff ? text.slice(1) : text

/** JSON.parse that returns undefined instead of throwing, for input zod checks next. */
export function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
