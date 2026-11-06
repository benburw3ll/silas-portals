import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { shellStamp } from './shell-stamp.ts'

let repo: string
beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'silas-shell-stamp-'))
  await mkdir(join(repo, 'shell', 'src'), { recursive: true })
  await mkdir(join(repo, 'ui', 'assets'), { recursive: true })
  await writeFile(join(repo, 'shell', 'src', 'main.rs'), 'fn main() {}')
  await writeFile(join(repo, 'shell', 'fallback.html'), '<p>waiting</p>')
  await writeFile(join(repo, 'ui', 'assets', 'app.js'), 'console.log(1)')
})
afterEach(() => rm(repo, { recursive: true, force: true }))

const stamp = (rustc = 'rustc 1.99.1', git = () => 'shell/src/main.rs\0shell/fallback.html\0') =>
  shellStamp({ repo, tauriDir: 'shell', git, rustc }).id

describe('shellStamp', () => {
  it('is the same for the same inputs, and changes with the code, its page or the compiler', async () => {
    const first = stamp()
    expect(stamp()).toBe(first)
    expect(stamp('rustc 1.100.0')).not.toBe(first)
    await writeFile(join(repo, 'shell', 'fallback.html'), '<p>still waiting</p>')
    const page = stamp()
    expect(page).not.toBe(first)
    await writeFile(join(repo, 'shell', 'src', 'main.rs'), 'fn main() { }')
    expect(stamp()).not.toBe(page)
  })

  it('stays the same when only the UI changes: core serves it (#204)', async () => {
    const first = stamp()
    await writeFile(join(repo, 'ui', 'assets', 'app.js'), 'console.log(2)')
    expect(stamp()).toBe(first)
  })

  it('is never shared when git cannot be read', () => {
    const broken = () => {
      throw new Error('no git')
    }
    expect(stamp(undefined, broken)).not.toBe(stamp(undefined, broken))
  })
})
