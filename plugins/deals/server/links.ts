// Links in offers (search lane): only https product pages, tracking and affiliate parts removed.
const todo = (what: string): never => {
  throw new Error(`deals: ${what} is not built yet`)
}

/** The link cleaned for the owner, or null when it is not a safe product page. */
export const cleanUrl = (_url: string): string | null => todo('cleanUrl')

/** "walmart.com" for a link, or null. */
export const hostOf = (_url: string): string | null => todo('hostOf')
