// Who may change a switch: only the extension's own pages (the popup, or its page opened in a
// tab for one site, ADR-0053). A page's own script never reaches the worker's messages, but a
// script the extension ran in a site's tab (a drawn read's fixed function, in the isolated world)
// carries the extension's id with the site's URL: refused, as is anything that is not the
// extension's own address. No chrome.* here, so the tests run it in Node.

/** Whether `sender` is one of the extension's own pages. */
export function fromOwnPage(
  sender: unknown,
  runtime: { id: string; getURL(path: string): string },
) {
  if (typeof sender !== 'object' || sender === null) return false
  const s = sender as { id?: unknown; url?: unknown; origin?: unknown }
  if (s.id !== runtime.id) return false
  // chrome-extension://<id>/, and its origin without the slash.
  const base = runtime.getURL('')
  if (typeof s.url !== 'string' || !s.url.startsWith(base)) return false
  if (s.origin !== undefined && s.origin !== base.replace(/\/$/, '')) return false
  return true
}
