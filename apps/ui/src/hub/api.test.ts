import { describe, expect, it } from 'vitest'
import { Layout } from './api.ts'

describe('the layout schemas', () => {
  it('read core’s GET /v1/layout, before and after the shell reports monitors', () => {
    const base = {
      widgets: [{ widget: 'zorb', locked: true, cluster: 'mind', positions: [] }],
      dock: { monitor: 'primary', edge: 'right', gap: 0 },
      monitors: null,
      defaultClusters: { hue: 'home' },
    }
    expect(Layout.parse(base).widgets[0]?.cluster).toBe('mind')
    const reported = Layout.parse({
      ...base,
      monitors: {
        setup: 'setup-1',
        monitors: [{ key: 'mon-a', primary: true, work: { w: 1000, h: 600 }, scale: 1 }],
        updatedAt: '2026-11-07T00:00:00.000Z',
      },
    })
    expect(reported.monitors?.monitors[0]?.work).toEqual({ w: 1000, h: 600 })
    expect(() =>
      Layout.parse({ ...base, widgets: [{ widget: 'zorb', cluster: 'attic' }] }),
    ).toThrow()
  })

  it('reads the scene with or without the mode, the style, the sizes, the belt, the dock and compact (ADR-0039)', () => {
    const scene = {
      gate: { monitor: 'mon-a' },
      slots: { count: 1, views: [null] },
      kept: { ids: ['zorb'] },
    }
    const lean = { widgets: [], monitors: null, defaultClusters: {}, scene }
    const old = {
      ...lean,
      dock: { monitor: 'primary', edge: 'right', gap: 0 },
      compact: { default: 'on', widgets: {} },
      scene: {
        ...scene,
        mode: 'windows',
        gate: { monitor: 'mon-a', corner: 'bottom-left', style: 'door', doorScale: 1.1 },
        belt: { limit: 3, order: ['zorb'] },
        focus: { open: 'click' },
      },
    }
    for (const [answer, belt] of [
      [lean, {}],
      [old, { belt: { order: ['zorb'] } }],
    ] as const) {
      const read = Layout.parse(answer)
      // The belt keeps its order alone: the portal order (ADR-0039, decision 4).
      expect(read.scene).toEqual({ ...scene, ...belt })
      expect(Object.keys(read)).not.toContain('dock')
      expect(Object.keys(read)).not.toContain('compact')
    }
  })
})
