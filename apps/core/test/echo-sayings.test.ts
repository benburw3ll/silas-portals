// The Echo's `echo.say` (#494) through PluginHost.call(), as an automation's step or a nudge's
// makes it: it ships `may: ask`, so the host answers needs_ok and nothing flips until the owner
// sets it to auto in the Echo's portal master; then it runs. The bridge is a stand-in (matter.js's
// own controller sees the flip in plugins/echo/test/bridge.test.ts). Synthetic labels only.
import { describe, expect, it } from 'vitest'
import type { Bridge } from '../../../plugins/echo/server/bridge.ts'
import { echoPlugin } from '../../../plugins/echo/server/index.ts'
import { testApp } from './helpers.ts'

/** A paired stand-in bridge that notes each flip. */
function standIn() {
  const flips: [string, boolean][] = []
  const bridge = {
    port: 0,
    view: () => ({ commissioned: true, controllers: [], window: null }),
    windowOpen: () => false,
    addSaying: () => Promise.resolve(),
    setSaying: (id: string, open: boolean) => {
      flips.push([id, open])
      return Promise.resolve()
    },
    stop: () => Promise.resolve(),
  }
  return {
    flips,
    startBridge: (): Promise<Bridge> => Promise.resolve(bridge as unknown as Bridge),
  }
}

describe('echo.say through PluginHost.call()', () => {
  it("waits for the owner's OK at may: ask, from an automation or a nudge, and runs at auto", async () => {
    const fake = standIn()
    const echo = echoPlugin({ startBridge: fake.startBridge, sayAfter: () => () => undefined })
    const t = await testApp({ plugins: [echo] })
    try {
      await t.host.startServices(new Set(['echo']))
      // The owner's own add, from the widget.
      const added = await t.host.call('echo.addSaying', { label: 'Saying A' })
      if (!added.ok) throw new Error(`no saying: ${added.error}`)
      const sayingId = (added.output as { choices: { id: string }[] }).choices[0]?.id ?? ''
      const step = { caller: { kind: 'automation', id: 'core.exampleSaying' } } as const
      const cue = { caller: { kind: 'nudge', id: 'echo.exampleNudge' } } as const

      // Shipped `ask`: the host answers needs_ok before the action runs, for either caller.
      expect(await t.host.call('echo.say', { sayingId }, step)).toMatchObject({
        ok: false,
        error: 'needs_ok',
      })
      expect(await t.host.call('echo.say', { sayingId }, cue)).toMatchObject({
        ok: false,
        error: 'needs_ok',
      })
      expect(fake.flips).toEqual([])

      // The owner sets it to auto in the Echo's portal master: the step runs.
      await t.masters.update(echo, { may: { 'echo.say': 'auto' } })
      expect(await t.host.call('echo.say', { sayingId }, step)).toEqual({
        ok: true,
        output: { said: true },
      })
      expect(fake.flips).toEqual([[sayingId, true]])
    } finally {
      await t.host.stopServices()
    }
  })
})
