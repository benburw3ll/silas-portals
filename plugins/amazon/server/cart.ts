// Amazon links: the store's host, a product's page and the add-to-cart form. Pure: no ctx, no I/O.
// The add-to-cart form (https://<host>/gp/aws/cart/add.html?ASIN.1=..&Quantity.1=..) opens
// Amazon's own page, where the owner confirms the items go into their cart; nothing is bought.
// STUB from the lead: the lib lane replaces the bodies; the signatures stay.

/** The Amazon store most of the owner's orders came from ("www.amazon.co.uk"); amazon.com when unknown. */
export const amazonHost = (websites: readonly (string | null)[]): string => {
  void websites
  return 'www.amazon.com'
}

/** A product's page on that store. */
export const productUrl = (host: string, asin: string): string => `https://${host}/dp/${asin}`

/** The add-to-cart link for every line, or null for none. */
export const cartUrl = (
  host: string,
  items: readonly { asin: string; quantity: number }[],
): string | null => {
  if (items.length === 0) return null
  const q = items.map(
    (it, i) => `ASIN.${String(i + 1)}=${it.asin}&Quantity.${String(i + 1)}=${String(it.quantity)}`,
  )
  return `https://${host}/gp/aws/cart/add.html?${q.join('&')}`
}
