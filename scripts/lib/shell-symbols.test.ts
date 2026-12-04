import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { keepSymbols, symbolsId } from './shell-symbols.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'symbols-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

it("keeps each exe's symbols under its hash, the newest ones and the installed one's", async () => {
  const release = join(root, 'release')
  const symbols = join(root, 'symbols')
  await mkdir(release)
  const installed = join(root, 'installed.exe')
  await writeFile(installed, 'exe 1')
  const build = async (n: number): Promise<string> => {
    await writeFile(join(release, 'shell.exe'), `exe ${String(n)}`)
    await writeFile(join(release, 'silas_portals.pdb'), `pdb ${String(n)}`)
    const dir = await keepSymbols(release, 'shell.exe', symbols, installed, 2)
    // A day apart, so the order never hangs on the clock.
    await utimes(dir, n * 86_400, n * 86_400)
    return dir
  }
  const first = await build(1)
  const second = await build(2)
  const third = await build(3)
  const fourth = await build(4)

  expect(third).toBe(join(symbols, symbolsId(Buffer.from('exe 3'))))
  expect(await readFile(join(third, 'silas_portals.pdb'), 'utf8')).toBe('pdb 3')
  expect((await readdir(symbols)).map((name) => join(symbols, name)).sort()).toEqual(
    [first, third, fourth].sort(),
  )
  expect(first).not.toBe(second)
})
