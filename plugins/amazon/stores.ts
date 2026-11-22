// Amazon's own stores: the allow-list every link and every read is held to. Pure data, so the
// manifest (its `browserHosts` and the `store` want) and the widget can import it.

/** Amazon's stores, by the export's Website value without "www." (lowercase), with their currency. */
export const STORE_LIST = [
  ['amazon.com', 'USD'],
  ['amazon.co.uk', 'GBP'],
  ['amazon.ca', 'CAD'],
  ['amazon.de', 'EUR'],
  ['amazon.fr', 'EUR'],
  ['amazon.it', 'EUR'],
  ['amazon.es', 'EUR'],
  ['amazon.co.jp', 'JPY'],
  ['amazon.com.au', 'AUD'],
  ['amazon.in', 'INR'],
  ['amazon.com.mx', 'MXN'],
  ['amazon.nl', 'EUR'],
  ['amazon.se', 'SEK'],
  ['amazon.pl', 'PLN'],
  ['amazon.com.be', 'EUR'],
  ['amazon.sg', 'SGD'],
  ['amazon.ae', 'AED'],
  ['amazon.sa', 'SAR'],
  ['amazon.com.br', 'BRL'],
  ['amazon.com.tr', 'TRY'],
] as const

export type StoreName = (typeof STORE_LIST)[number][0]

/** The stores' names, for the `store` want: the owner's pick when no order says which. */
export const STORE_NAMES = STORE_LIST.map(([s]) => s) as [StoreName, ...StoreName[]]

export const STORES: ReadonlySet<string> = new Set(STORE_NAMES)

/** Every store's host, as the browser link reads them (the manifest's `browserHosts`). */
export const STORE_HOSTS: readonly string[] = STORE_NAMES.map((s) => `www.${s}`)
