import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { doctor } from '../src/ops/doctor.ts'
import { BUILD_FILE, DEV_BUILD, readBuild, sameBuild, type BuildInfo } from '../src/version.ts'
import { examplePlugin, tempHome, testConfig } from './helpers.ts'

let home: string
let cleanup: () => Promise<void>
let core: RunningCore | undefined
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  await cleanup()
})

/** Two made-up commits, as a stamp names them: their first 10 characters. */
const A = '1a2b3c4d5e'
const B = '5d6e7f8a9b'

/** A clean build of a made-up commit. */
const build = (commit: string, builtAt = '2026-01-02T03:04:05.000Z'): BuildInfo => ({
  id: commit,
  commit,
  commitTime: '2026-01-01T00:00:00.000Z',
  dirty: false,
  builtAt,
})

describe('the build stamp', () => {
  it('is read from beside the code: none is dev, a broken one is unknown', async () => {
    expect(readBuild(home)).toEqual(DEV_BUILD)

    const stamp = { ...build(A), id: `${A}-dirty`, dirty: true }
    await writeFile(join(home, BUILD_FILE), JSON.stringify(stamp))
    expect(readBuild(home)).toEqual(stamp)

    await writeFile(join(home, BUILD_FILE), '{ not json')
    expect(readBuild(home)).toEqual({ ...DEV_BUILD, id: 'unknown' })
    // A stamp can't claim to be a run from source.
    await writeFile(join(home, BUILD_FILE), '{"id":"dev"}')
    expect(readBuild(home).id).toBe('unknown')
  })

  it('tells a clean commit by its id, and a dirty build by its build time too', () => {
    expect(sameBuild(build(A), build(A, '2026-02-02T00:00:00.000Z'))).toBe(true)
    expect(sameBuild(build(A), build(B))).toBe(false)
    const dirty = (day: string): BuildInfo => ({
      ...build(A, `2026-01-${day}T00:00:00.000Z`),
      id: `${A}-dirty`,
      dirty: true,
    })
    expect(sameBuild(dirty('02'), dirty('02'))).toBe(true)
    expect(sameBuild(dirty('02'), dirty('03'))).toBe(false)
  })
})

describe('the build a home last started on', () => {
  const start = async (b: BuildInfo) => {
    core = await startCore(testConfig(home), {
      stdout: false,
      plugins: [examplePlugin],
      build: b,
      platform: 'linux',
    })
    return core
  }
  const restart = async (b: BuildInfo) => {
    await core?.stop('next start')
    return (await start(b)).build
  }
  const doctorOn = async (b: BuildInfo) => {
    const checks = await doctor(testConfig(home), {
      plugins: [examplePlugin],
      build: b,
      platform: 'linux',
    })
    return (name: string) => checks.find((c) => c.name === name)
  }

  it('tells the first start on a new build, and never counts a run from source', async () => {
    // An empty home: the first start on a build, with nothing before it.
    expect((await start(build(A))).build).toEqual({
      id: A,
      firstStartOnThisBuild: true,
      previousBuild: null,
    })
    const health = await fetch(`http://127.0.0.1:${String(core?.port)}/v1/health`)
    expect(await health.json()).toMatchObject({ ok: true, build: { id: A, dirty: false } })

    expect(await restart(build(A))).toEqual({
      id: A,
      firstStartOnThisBuild: false,
      previousBuild: null,
    })

    const next = { id: B, firstStartOnThisBuild: true, previousBuild: A }
    expect(await restart(build(B))).toEqual(next)

    // A run from source is quiet and leaves the record alone, so the build after it isn't new.
    expect(await restart(DEV_BUILD)).toEqual({
      id: 'dev',
      firstStartOnThisBuild: false,
      previousBuild: B,
    })
    expect(await restart(build(B))).toEqual({ ...next, firstStartOnThisBuild: false })

    // The doctor names its own build, and says when the running core is another stamped one.
    const staged = await doctorOn(build(A))
    expect(staged('Build')).toMatchObject({
      level: 'ok',
      detail: `${A}, committed 2026-01-01T00:00:00.000Z`,
    })
    expect(staged('Core')?.level).toBe('warn')
    expect(staged('Core')?.detail).toContain(`build ${B}, but this command line is build ${A}`)
    // From source it only names the running build: a restart can't make the two the same.
    const source = await doctorOn(DEV_BUILD)
    expect(source('Core')?.level).toBe('ok')
    expect(source('Core')?.detail).toMatch(new RegExp(`, build ${B}$`))
  })
})
