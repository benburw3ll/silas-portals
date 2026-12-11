import type * as Fs from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config.ts'
import {
  dataHome,
  LIMITS_FILE,
  saveDesktopUsage,
  statusline,
} from '../src/tools/claude-statusline.ts'

// A test can make the next write stop part-way, as a full disk does.
const fsHooks = vi.hoisted(() => ({ failWrite: false }))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof Fs>()
  return {
    ...real,
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
      if (fsHooks.failWrite) {
        fsHooks.failWrite = false
        // The first bytes land, then the disk is full. The script writes a JSON string.
        real.writeFileSync(args[0], (args[1] as string).slice(0, 5))
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      }
      real.writeFileSync(...args)
    },
  }
})

const NOW = new Date('2026-11-02T12:00:00Z')
const RESET = Date.parse('2026-11-02T14:00:00Z') / 1000

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'wb-statusline-'))
})
afterEach(async () => {
  fsHooks.failWrite = false
  await rm(home, { recursive: true, force: true })
})

const saved = async () => JSON.parse(await readFile(join(home, LIMITS_FILE), 'utf8')) as unknown

describe('the Claude statusline', () => {
  it('saves the rate limits, keeps a window it lacks from the last save, and prints the line', async () => {
    await writeFile(
      join(home, LIMITS_FILE),
      JSON.stringify({ seven_day: { used_percentage: 30, resets_at: RESET } }),
    )
    const input = {
      model: { display_name: 'Model X' },
      context_window: { used_percentage: 41.4 },
      rate_limits: { five_hour: { used_percentage: 12.5, resets_at: RESET } },
    }
    expect(statusline(JSON.stringify(input), home, NOW)).toBe('Model X · ctx 41% · 5h 13% · wk -')
    expect(await saved()).toEqual({
      five_hour: { used_percentage: 12.5, resets_at: RESET },
      seven_day: { used_percentage: 30, resets_at: RESET },
      updated_at: NOW.toISOString(),
    })
  })

  it('prints a line whatever it gets, and saves nothing without rate limits', async () => {
    expect(statusline('not json', home)).toBe('Claude')
    expect(statusline('{"model":{"display_name":"Model X"}}', home)).toBe('Model X')
    await expect(readFile(join(home, LIMITS_FILE))).rejects.toThrow()
    const limits = '{"rate_limits":{"five_hour":{"used_percentage":1}}}'
    expect(statusline(limits, join(home, 'missing'))).toBe('Claude · 5h 1% · wk -')
  })

  it('leaves no temporary file in the data home when the save fails', async () => {
    // A folder where the file goes: the rename over it fails on every platform.
    await mkdir(join(home, LIMITS_FILE))
    const limits = '{"rate_limits":{"five_hour":{"used_percentage":1}}}'
    expect(statusline(limits, home)).toBe('Claude · 5h 1% · wk -')
    const usage = { status: 'ok', windows: [{ label: '5-hour limit', percentUsed: 20 }] }
    expect(() => saveDesktopUsage(JSON.stringify(usage), home)).toThrow()
    expect(await readdir(home)).toEqual([LIMITS_FILE])
    // A write that stops part-way leaves no half a temporary file either.
    await rm(join(home, LIMITS_FILE), { recursive: true })
    fsHooks.failWrite = true
    expect(statusline(limits, home)).toBe('Claude · 5h 1% · wk -')
    expect(await readdir(home)).toEqual([])
  })

  it("saves the desktop app's plan limits, and refuses a result without them", async () => {
    const usage = {
      plan: {
        status: 'ok',
        windows: [
          { label: '5-hour limit', percentUsed: 20, resetsAt: '2026-11-02T14:00:00Z' },
          { label: 'Weekly (Opus)', percentUsed: 90, resetsAt: '2026-11-05T00:00:00Z' },
          { label: 'Weekly · all models', percentUsed: '35', resetsAt: '2026-11-06T00:00:00Z' },
        ],
      },
    }
    saveDesktopUsage(JSON.stringify(usage), home, NOW)
    expect(await saved()).toEqual({
      five_hour: { used_percentage: 20, resets_at: RESET },
      seven_day: { used_percentage: 35, resets_at: Date.parse('2026-11-06T00:00:00Z') / 1000 },
      updated_at: NOW.toISOString(),
      source: 'desktop-app',
    })
    expect(() => saveDesktopUsage('{"status":"unavailable"}', home)).toThrow(/unavailable/)
  })

  it('finds the data home as core does', () => {
    for (const env of [
      { SILAS_HOME: join(home, 'dev'), LOCALAPPDATA: home },
      { LOCALAPPDATA: home },
    ]) {
      expect(dataHome(env)).toBe(loadConfig(env).home)
    }
    expect(dataHome({})).toBeNull()
  })
})
