// A portal's state as core reads it (#206), and a tool result too long for Claude.
import {
  defineManifest,
  definePlugin,
  MAX_STATUS_TEXT_CHARS,
  needsSetup,
  NotSetUpError,
  READY,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { MAX_RESULT_CHARS, resultText } from '../src/assistant/tool-result.ts'
import { EventBus } from '../src/events/bus.ts'
import type { PluginHost } from '../src/plugins/host.ts'
import { checkStatus, PortalStatuses } from '../src/plugins/status.ts'
import { silentLogger } from './helpers.ts'

const portal = (status: () => PortalStatus | Promise<PortalStatus>) =>
  definePlugin({
    manifest: defineManifest({
      id: 'sensor',
      name: 'Sensor',
      version: '0.1.0',
      description: 'A room sensor.',
      apiVersion: 1,
    }),
    status,
  })

const hostOf = (plugin: ReturnType<typeof portal>) =>
  ({
    context: () => ({}) as PluginContext,
    registry: { plugins: [plugin] },
  }) as unknown as Pick<PluginHost, 'context' | 'registry'>

describe('portal states', () => {
  it('cleans a step a hook throws, as it cleans one it answers', async () => {
    const thrown = portal(() => {
      throw new NotSetUpError(`Store the key.\n${'x'.repeat(300)}`)
    })
    const { status } = await checkStatus(hostOf(thrown), thrown, silentLogger())
    expect(status.state).toBe('needs-setup')
    const step = status.state === 'needs-setup' ? status.step : ''
    expect(step).toHaveLength(MAX_STATUS_TEXT_CHARS)
    expect(step).not.toContain('\n')
  })

  it('asks again after an "<id>.updated" that came while it was asking', async () => {
    let state: PortalStatus = needsSetup('Connect it.')
    let release: () => void = () => undefined
    const plugin = portal(async () => {
      const now = state
      await new Promise<void>((r) => {
        release = r
      })
      return now
    })
    const bus = new EventBus(silentLogger())
    const statuses = new PortalStatuses({ host: hostOf(plugin), log: silentLogger(), bus })
    const first = statuses.all()
    // Connected while the check runs: that check's answer is already old.
    state = READY
    bus.publish('sensor.updated', {}, { retain: false })
    release()
    expect((await first).get('sensor')).toMatchObject({ state: 'needs-setup' })
    const second = statuses.all()
    release()
    expect((await second).get('sensor')).toEqual(READY)
  })
})

describe('a tool result over the limit', () => {
  it('stays valid JSON when cutting texts and lists isn’t enough', () => {
    // Many short fields: nothing to cut but the JSON itself.
    const value = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`field${i}`, i]))
    const full = JSON.stringify(value)
    const text = resultText(value)
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    const out = JSON.parse(text) as { trimmed: string; start: string }
    expect(out.trimmed).toMatch(/this is the start of its JSON, cut off\.$/)
    expect(full.startsWith(out.start)).toBe(true)
    expect(out.start.length).toBeGreaterThan(MAX_RESULT_CHARS / 2)
  })
})
