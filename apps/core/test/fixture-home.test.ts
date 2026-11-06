// `pnpm dev:fixture` (#257): #207's fixture goes into a new dev home, dated to that home's today,
// and never into the real data home, a home no dev core made, or one that already has data.
// Every home here is a scratch folder, and LOCALAPPDATA points at another one.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { devChatEnv } from '../src/ops/dev-door.ts'
import { resolvePaths } from '../src/paths.ts'
import { loadFixtureHome } from './fixtures/dev-home.ts'

const scratch: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(scratch.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

/** A scratch folder with a dev config for `<it>/home`, and LOCALAPPDATA at `<it>/local`. */
async function setup() {
  const base = await mkdtemp(join(tmpdir(), 'silas-fixture-'))
  scratch.push(base)
  const home = join(base, 'home')
  const local = join(base, 'local')
  return { home, local, config: devChatEnv({ SILAS_HOME: home, LOCALAPPDATA: local }, home).config }
}

// Noon UTC is the same day from UTC-11 to UTC+11, where the test machines run (the profile
// takes the machine's zone).
const NOW = new Date('2031-07-09T12:00:00.000Z')

describe('the fixture home in a dev home (#257)', () => {
  it("loads into a new dev home up to its today, with the past days' lines, and never twice", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const { config } = await setup()
    const loaded = await loadFixtureHome(config)
    expect(loaded.today).toBe('2031-07-09')
    expect(loaded.built).toHaveLength(14)
    expect(loaded.built).toEqual(expect.arrayContaining(['2031-06-25', '2031-07-08']))
    await expect(loadFixtureHome(config)).rejects.toThrow(/already has data/)
  }, 30_000)

  it('refuses the real data home, and a database no dev core made', async () => {
    const { home, local, config } = await setup()
    await expect(loadFixtureHome({ ...config, home: join(local, 'SilasPortals') })).rejects.toThrow(
      /real data home/,
    )
    await mkdir(home, { recursive: true })
    await writeFile(resolvePaths(home).db, '')
    await expect(loadFixtureHome(config)).rejects.toThrow(/no dev core made/)
  })
})
