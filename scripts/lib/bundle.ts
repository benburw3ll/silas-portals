// Helpers for scripts/bundle-core.ts.
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export interface Asset {
  /** The file or folder in the repo. */
  from: string
  /** Where it goes under the bundle's assets/ folder, with "/" separators. */
  to: string
}

const ASSET_URL = /new URL\(\s*(['"])(\.\.?\/[^'"]*)\1\s*,\s*import\.meta\.url\s*\)/g

/**
 * Code finds its files (migration folders) with `new URL('<relative>', import.meta.url)`. In a
 * bundle `import.meta.url` is the bundle itself, so each such URL is pointed at a copy under
 * `./assets/`, laid out like the repo. Returns null when the module has none.
 */
export function rewriteAssetUrls(
  code: string,
  file: string,
  repoRoot: string,
): { code: string; assets: Asset[] } | null {
  const assets: Asset[] = []
  const out = code.replace(ASSET_URL, (_match, quote: string, rel: string) => {
    const from = resolve(dirname(file), rel)
    const inRepo = relative(repoRoot, from)
    if (inRepo.startsWith('..') || isAbsolute(inRepo)) {
      throw new Error(`${file} points outside the repo: ${rel}`)
    }
    const to = inRepo.split(sep).join('/') + (rel.endsWith('/') ? '/' : '')
    assets.push({ from, to })
    return `new URL(${quote}./assets/${to}${quote}, import.meta.url)`
  })
  return assets.length === 0 ? null : { code: out, assets }
}
