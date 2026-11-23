// The Echo portal without its bridge running: the switches, the example automation, the daily
// line, what its contract may carry, and that the portal's code loads no matter.js. Synthetic
// labels only ("Switch A").
import { AutomationSpec, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addSaying,
  addSwitch,
  forgetPairing,
  pair,
  removeSaying,
  removeSwitch,
  say,
  setAdapter,
  setSwitch,
  status,
  switched,
  switches,
  updated,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { switchAlert } from '../server/automations.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T03:04:05.000Z')
const action = (contract: { name: string }) => {
  const found = plugin.actions.find((a) => a.contract.name === contract.name)
  if (found === undefined) throw new Error('no such action')
  return found
}
/** Runs an action and parses its answer with the contract, as core does. */
const call = async <C extends { name: string; output: z.ZodType }>(
  contract: C,
  input: object,
  ctx: PluginContext,
): Promise<z.output<C['output']>> =>
  contract.output.parse(await action(contract).run(input, ctx)) as z.output<C['output']>
const home = () => fakeContext({ now: NOW, db: testDb(plugin.migrations) })

describe('the Echo portal without its bridge', () => {
  it('keeps switches: ids it makes, labels 1 to 40 characters, at most 20', async () => {
    const { ctx, emitted } = home()
    const added = await call(addSwitch, { label: 'Switch A' }, ctx)
    const [first] = added.choices
    expect(first).toMatchObject({ label: 'Switch A' })
    expect(first?.id).toMatch(/^sw-[a-z]{8}$/)
    expect(added.on).toEqual({ [first?.id ?? '']: false })
    expect(emitted).toContainEqual({
      topic: updated.topic,
      payload: { switches: 1, controllers: 0 },
    })
    expect(addSwitch.input.safeParse({ label: '' }).success).toBe(false)
    expect(addSwitch.input.safeParse({ label: 'x'.repeat(41) }).success).toBe(false)
    for (let i = 1; i < 20; i++) await call(addSwitch, { label: `Switch ${String(i)}` }, ctx)
    await expect(call(addSwitch, { label: 'Switch B' }, ctx)).rejects.toMatchObject({
      code: 'too_many',
    })
  })

  it("sets and removes a switch, and publishes no echo.switched for the hub's own change", async () => {
    const { ctx, emitted } = home()
    const { choices } = await call(addSwitch, { label: 'Switch A' }, ctx)
    const switchId = choices[0]?.id ?? ''
    expect(await call(setSwitch, { switchId, on: true }, ctx)).toEqual({ switchId, on: true })
    expect((await call(switches, {}, ctx)).on).toEqual({ [switchId]: true })
    expect(emitted.some((e) => e.topic === switched.topic)).toBe(false)
    expect((await call(removeSwitch, { switchId }, ctx)).choices).toEqual([])
    await expect(call(removeSwitch, { switchId }, ctx)).rejects.toMatchObject({
      code: 'unknown_switch',
    })
  })

  it('says a held switch or saying by its label, never its id (#1117)', async () => {
    const { ctx } = home()
    const switchId = (await call(addSwitch, { label: 'Switch A' }, ctx)).choices[0]?.id ?? ''
    const sayingId = (await call(addSaying, { label: 'Saying A' }, ctx)).choices[0]?.id ?? ''
    const line = async (contract: { name: string }, input: object) =>
      await action(contract).describe?.(input, ctx)
    expect(await line(setSwitch, { switchId, on: true })).toBe('Turn the Switch A switch on')
    expect(await line(removeSwitch, { switchId })).toBe('Remove the Switch A switch')
    expect(await line(say, { sayingId })).toBe('Say Saying A now')
    expect(await line(removeSaying, { sayingId })).toBe('Remove the saying Saying A')
    // A switch that is gone has no line: its id is all there is to show.
    expect(await line(removeSwitch, { switchId: 'sw-gonegone' })).toBeNull()
  })

  it('says the bridge is stopped until it runs', async () => {
    const { ctx } = home()
    expect(await call(status, {}, ctx)).toEqual({
      state: 'stopped',
      controllers: 0,
      paired: [],
      switches: 0,
      // This machine's adapters, unpinned.
      network: { adapters: expect.any(Array) as string[], pinned: null, missing: false },
    })
    expect(await plugin.status?.(ctx)).toMatchObject({ state: 'needs-setup' })
  })

  it('counts the switches that changed on a day, not those only added, or says nothing', async () => {
    const db = testDb(plugin.migrations)
    const { ctx } = fakeContext({ now: NOW, db })
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
    const { choices } = await call(addSwitch, { label: 'Switch A' }, ctx)
    await call(addSwitch, { label: 'Switch B' }, ctx)
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
    const later = fakeContext({ now: new Date(NOW.getTime() + 60_000), db }).ctx
    await call(setSwitch, { switchId: choices[0]?.id ?? '', on: true }, later)
    expect(await plugin.knows?.dailyLine(later.dayOf(), later)).toBe('1 Echo switch changed.')
    expect(await plugin.knows?.dailyLine('2026-01-01', later)).toBeNull()
  })

  it('ships echo.switchAlert, its choice listing the switches (core stores every shipped automation off)', async () => {
    expect(plugin.automations).toEqual([switchAlert])
    const spec = AutomationSpec.parse(switchAlert.spec)
    expect(spec.trigger).toEqual({ event: 'echo.switched' })
    expect(spec.params.switch).toMatchObject({ type: 'choice', from: switches.name })
    const { ctx } = home()
    await call(addSwitch, { label: 'Switch A' }, ctx)
    const listed = await call(switches, {}, ctx)
    expect(listed.choices.map((c) => c.label)).toEqual(['Switch A'])
  })

  it('keeps codes out of every event and every tool, and its writes ask first (conditions 2, 9)', () => {
    expect(Object.keys(switched.payload.shape)).toEqual(['switchId', 'on', 'at'])
    expect(Object.keys(updated.payload.shape)).toEqual(['switches', 'controllers'])
    for (const owner of [status, pair, forgetPairing, setAdapter]) {
      expect(owner.tool).toBe(false)
      expect(owner.automatable).toBe(false)
    }
    for (const owner of [status, setAdapter])
      expect(manifest.master?.may?.[owner.name]).toBe('never')
    // echo.say ships `ask` too (#494): an automation or a nudge runs it only once the owner sets auto.
    for (const write of [addSwitch, removeSwitch, setSwitch, addSaying, removeSaying, say]) {
      expect(write.mutates).toBe(true)
      expect(manifest.master?.may?.[write.name]).toBe('ask')
    }
    const tools = plugin.actions.filter((a) => a.contract.tool).map((a) => a.contract.name)
    expect(tools.sort()).toEqual([
      'echo.addSaying',
      'echo.addSwitch',
      'echo.removeSaying',
      'echo.removeSwitch',
      'echo.say',
      'echo.sayings',
      'echo.setSwitch',
      'echo.switches',
    ])
  })

  it('is off in every home until the owner switches it on, and no longer dev only', () => {
    expect(manifest.devOnly).toBeUndefined()
    expect(manifest.offByDefault).toBe(true)
  })

  it('loads no matter.js until the service starts (condition 1)', () => {
    const entry = fileURLToPath(new URL('../server/index.ts', import.meta.url))
    const probe = [
      "import { registerHooks } from 'node:module'",
      'const seen = []',
      'registerHooks({ resolve: (s, c, next) => { if (s.startsWith("@matter/")) seen.push(s); return next(s, c) } })',
      `await import(${JSON.stringify(new URL(`file:///${entry.replaceAll('\\', '/')}`).href)})`,
      'console.log(JSON.stringify(seen))',
    ].join('\n')
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
      encoding: 'utf8',
    })
    expect(JSON.parse(out.trim().split('\n').at(-1) ?? 'null')).toEqual([])
  })
})
