// Loaded before every test file on CI only (vitest.config.ts). testing-library's findBy and waitFor
// give up after 1 s by default, and on the owner's busy runners a render that takes 50 ms alone can
// take longer than that (docs/ci-runners.md, "A busy PC"): ten times as long there. Only a file in
// a browser-like environment has a document, so only those load the library.
import { vi } from 'vitest'

if ('document' in globalThis) {
  const { configure } = await import('@testing-library/dom')
  configure({ asyncUtilTimeout: 10_000 })
}

// vitest's own vi.waitFor and vi.waitUntil give up after 1 s too, in any file: the same ten times,
// unless the call names its own timeout (expect.poll's allowance is in vitest.config.ts). The
// wrappers are marked, so a worker that keeps vi between files wraps it once.
const LONG_WAIT_MS = 10_000
const LONGER = Symbol.for('silas.ci.longer-wait')
type WaitOptions = number | { timeout?: number; interval?: number } | undefined
const longer = (options: WaitOptions) =>
  typeof options === 'number' ? options : { ...options, timeout: options?.timeout ?? LONG_WAIT_MS }
if (!(LONGER in vi.waitFor)) {
  const { waitFor, waitUntil } = vi
  vi.waitFor = Object.assign(
    ((callback, options) => waitFor(callback, longer(options))) as typeof waitFor,
    { [LONGER]: true },
  )
  vi.waitUntil = Object.assign(
    ((callback, options) => waitUntil(callback, longer(options))) as typeof waitUntil,
    { [LONGER]: true },
  )
}
