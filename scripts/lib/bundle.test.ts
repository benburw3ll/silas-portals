import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rewriteAssetUrls } from './bundle.ts'

const repo = resolve('/', 'repo')
const file = join(repo, 'apps', 'core', 'src', 'db', 'sources.ts')

describe('rewriteAssetUrls', () => {
  it('points each relative import.meta.url URL at a copy under ./assets/', () => {
    const code = "dir: fileURLToPath(new URL('../../migrations/core/', import.meta.url)),"
    expect(rewriteAssetUrls(code, file, repo)).toEqual({
      code: "dir: fileURLToPath(new URL('./assets/apps/core/migrations/core/', import.meta.url)),",
      assets: [
        {
          from: join(repo, 'apps', 'core', 'migrations', 'core'),
          to: 'apps/core/migrations/core/',
        },
      ],
    })
  })

  it('handles double quotes and files as well as folders', () => {
    const r = rewriteAssetUrls('new URL("./data.json", import.meta.url)', file, repo)
    expect(r?.code).toBe('new URL("./assets/apps/core/src/db/data.json", import.meta.url)')
  })

  it('leaves code without such URLs alone, and refuses paths outside the repo', () => {
    expect(rewriteAssetUrls("new URL('https://example.com/')", file, repo)).toBeNull()
    expect(() =>
      rewriteAssetUrls("new URL('../../../../../x/', import.meta.url)", file, repo),
    ).toThrow(/outside the repo/)
  })
})
