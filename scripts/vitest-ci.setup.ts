// Loaded before every test file on CI only (vitest.config.ts). testing-library's findBy and waitFor
// give up after 1 s by default, and on the owner's busy runners a render that takes 50 ms alone can
// take longer than that (docs/ci-runners.md, "A busy PC"): ten times as long there. Only a file in
// a browser-like environment has a document, so only those load the library.
if ('document' in globalThis) {
  const { configure } = await import('@testing-library/dom')
  configure({ asyncUtilTimeout: 10_000 })
}
