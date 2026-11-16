import { describe, expect, it } from 'vitest'
import {
  BOARD,
  BOARD_VECTORS,
  placeBoard,
  syntheticClusters,
  zoneFor,
  type BoardInput,
  type BoardPlan,
} from './board.ts'
import { inside, intersects, MONITORS, placeScene, workArea, type Rect } from './geometry.ts'

const xy = (r: Rect) => [r.x, r.y, r.width, r.height]
const order = (input: BoardInput) =>
  input.clusters
    .flatMap((c) => c.widgets.map((w) => w.id))
    .filter((id) => !input.hidden?.includes(id))
/** The scene's idle gate for a work area, as the vectors' zone is built around it. */
const gateOf = (input: BoardInput) =>
  placeScene({ workArea: input.workArea, gate: 620, cap: 1.11, slots: 0, orbs: 12 }).gate

/** Everything the rule promises for one plan. */
function holds(input: BoardInput, plan: BoardPlan) {
  const rects = plan.widgets.map((w) => w.rect)
  rects.forEach((a, i) => {
    rects.slice(i + 1).forEach((b) => {
      expect(intersects(a, b)).toBe(false)
    })
  })
  for (const r of [...rects, ...plan.panels.map((p) => p.rect)]) {
    expect(inside(r, input.workArea)).toBe(true)
    expect(inside(r, plan.area)).toBe(true)
    if (input.zone !== null) {
      expect(intersects(r, input.zone)).toBe(false)
      expect(intersects(r, gateOf(input))).toBe(false)
    }
  }
  plan.panels.forEach((a, i) => {
    plan.panels.slice(i + 1).forEach((b) => {
      expect(intersects(a.rect, b.rect)).toBe(false)
    })
  })
  for (const w of plan.widgets) {
    const panel = plan.panels.find((p) => p.cluster === w.cluster)
    expect(panel === undefined ? false : inside(w.rect, panel.rect)).toBe(true)
  }
  // Every shown widget has a place or is left off, never both; folded ones are placed.
  const ids = order(input)
  const placed = plan.widgets.map((w) => w.id)
  expect([...placed, ...plan.left].sort()).toEqual([...ids].sort())
  expect(
    plan.widgets
      .filter((w) => w.folded)
      .map((w) => w.id)
      .sort(),
  ).toEqual([...plan.folded].sort())
  // The last widgets first: left off from the end, then folded from the end of the rest.
  const kept = ids.slice(0, ids.length - plan.left.length)
  expect(plan.left).toEqual(ids.slice(kept.length).reverse())
  expect(plan.folded).toEqual(kept.slice(kept.length - plan.folded.length).reverse())
  // Folded widgets sit at the end of their cluster.
  for (const p of plan.panels) {
    const flags = plan.widgets.filter((w) => w.cluster === p.cluster).map((w) => w.folded)
    expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)))
  }
}

describe('the board placement rule', () => {
  for (const v of BOARD_VECTORS) {
    for (const scale of [1, 1.25, 1.75]) {
      it(`places ${v.name} at board scale ${String(scale)} with no overlap, folding the last first`, () => {
        const input = { ...v.input, scale }
        holds(input, placeBoard(input))
      })
    }
  }

  it('names its vectors for both shapes at 9, 12 and 20 synthetic portals', () => {
    expect(BOARD_VECTORS.map((v) => v.name)).toEqual([
      'landscape, 9 portals',
      'landscape, 12 portals',
      'landscape, 20 portals',
      'portrait, 9 portals',
      'portrait, 12 portals',
      'portrait, 20 portals',
    ])
    for (const v of BOARD_VECTORS) {
      expect(v.input.workArea.width >= v.input.workArea.height).toBe(v.name.startsWith('landscape'))
      for (const id of order(v.input)) expect(id).toMatch(/^example-portal-\d+$/)
    }
  })

  it('folds 5 of 9 at the default scale and none at 1.0 on both shapes, and more at 20', () => {
    const count = (name: string, scale: number) => {
      const v = BOARD_VECTORS.find((x) => x.name === name)
      if (v === undefined) throw new Error(name)
      const plan = placeBoard({ ...v.input, scale })
      return [plan.folded.length, plan.left.length]
    }
    for (const shape of ['landscape', 'portrait']) {
      expect(count(`${shape}, 9 portals`, 1.25)).toEqual([5, 0])
      expect(count(`${shape}, 9 portals`, 1)).toEqual([0, 0])
      expect(count(`${shape}, 20 portals`, 1.25)[0]).toBeGreaterThan(5)
    }
  })

  for (const [name, mon] of Object.entries(MONITORS)) {
    for (const dpi of [1, 1.25, 1.5]) {
      for (const bar of ['bottom', 'top', 'left', 'right'] as const) {
        it(`holds on ${name} at ${String(dpi * 100)}% with the taskbar ${bar}`, () => {
          const wa = workArea(mon, dpi, bar)
          for (const n of [0, 9, 20]) {
            const input = {
              workArea: wa,
              zone: zoneFor(wa, n),
              clusters: syntheticClusters(n),
              scale: 1.25,
            }
            holds(input, placeBoard(input))
          }
        })
      }
    }
  }

  it('lays columns 16 px apart and widgets 12 px apart, inside a panel with its name band', () => {
    const v = BOARD_VECTORS[0]
    if (v === undefined) throw new Error('no vectors')
    const plan = placeBoard({ ...v.input, scale: 1 })
    expect(plan.folded).toEqual([])
    const home = plan.panels[0]
    if (home === undefined) throw new Error('no panel')
    expect([home.cluster, home.name]).toEqual(['home', 'Home'])
    expect(xy(home.rect).slice(0, 2)).toEqual([plan.area.x, plan.area.y])
    const [a, b] = plan.widgets
    if (a === undefined || b === undefined) throw new Error('no widgets')
    expect([a.rect.x, a.rect.y]).toEqual([
      home.rect.x + BOARD.panelPad,
      home.rect.y + BOARD.panelHead,
    ])
    expect(b.rect.y - (a.rect.y + a.rect.height)).toBe(12)
    expect([a.rect.width, a.rect.height]).toEqual([402, 182])
    // The body cluster's second column starts 16 px right of its first.
    const body = plan.widgets.filter((w) => w.cluster === 'body')
    const xs = [...new Set(body.map((w) => w.rect.x))]
    expect(xs).toHaveLength(2)
    expect((xs[1] ?? 0) - (xs[0] ?? 0)).toBe(402 + 16)
  })

  it('scales every widget and column with the board scale, clamped to 1 to 1.75', () => {
    const v = BOARD_VECTORS[3]
    if (v === undefined) throw new Error('no vectors')
    const size = (scale: number) => {
      const w = placeBoard({ ...v.input, scale }).widgets[0]
      return w === undefined ? [] : [w.rect.width, w.rect.height]
    }
    expect(size(1.25)).toEqual([402 * 1.25, 182 * 1.25])
    expect(size(3)).toEqual(size(1.75))
    expect(size(0.5)).toEqual(size(1))
    expect(size(Number.NaN)).toEqual(size(1))
  })

  it('puts the board right of the zone on landscape and above it on portrait', () => {
    const [l, p] = [BOARD_VECTORS[0], BOARD_VECTORS[3]]
    if (l === undefined || p === undefined) throw new Error('no vectors')
    const lp = placeBoard(l.input)
    expect(lp.shape).toBe('landscape')
    expect(lp.area.x).toBe(l.input.zone.x + l.input.zone.width + 24)
    const pp = placeBoard(p.input)
    expect(pp.shape).toBe('portrait')
    expect(pp.area.y + pp.area.height).toBe(p.input.zone.y - 24)
  })

  it('opens no place for a hidden widget, and hiding one frees room', () => {
    const v = BOARD_VECTORS[0]
    if (v === undefined) throw new Error('no vectors')
    const before = placeBoard(v.input)
    expect(before.folded.length).toBeGreaterThan(0)
    const hidden = ['example-portal-5', 'example-portal-3']
    const input = { ...v.input, hidden }
    const after = placeBoard(input)
    holds(input, after)
    for (const id of hidden) {
      expect(after.widgets.some((w) => w.id === id)).toBe(false)
      expect([...after.folded, ...after.left]).not.toContain(id)
    }
    expect(after.folded.length).toBeLessThan(before.folded.length)
  })

  it('draws nothing for an empty home or a home whose widgets are all hidden', () => {
    const v = BOARD_VECTORS[0]
    if (v === undefined) throw new Error('no vectors')
    for (const input of [
      { ...v.input, clusters: syntheticClusters(0) },
      { ...v.input, hidden: order(v.input) },
    ]) {
      expect(placeBoard(input)).toMatchObject({ widgets: [], panels: [], folded: [], left: [] })
    }
  })

  it('caps a widget taller than the board to the column and keeps it whole', () => {
    const v = BOARD_VECTORS[0]
    if (v === undefined) throw new Error('no vectors')
    const tall = { id: 'example-portal-1', width: 402, height: 5000 }
    const input = { ...v.input, clusters: [{ id: 'home', name: 'Home', widgets: [tall] }] }
    const plan = placeBoard(input)
    holds(input, plan)
    expect(plan.widgets[0]?.rect.height).toBe(plan.column)
    expect(plan.folded).toEqual([])
  })

  it('leaves the last widgets off when even folded they do not fit, and folds again without them', () => {
    const wa = { x: 0, y: 0, width: 1500, height: 360 }
    const input = {
      workArea: wa,
      zone: { x: 24, y: 300, width: 400, height: 36 },
      clusters: syntheticClusters(9),
      scale: 1,
    }
    const plan = placeBoard(input)
    holds(input, plan)
    expect(plan.left.length).toBeGreaterThan(0)
    expect(plan.widgets.length).toBeGreaterThan(0)
    // Leaving off comes only after folding every widget that stays.
    expect(plan.widgets.every((w) => w.folded)).toBe(true)
  })

  it('takes the whole work area less 24 px on a monitor other than the gate’s', () => {
    const wa = workArea(MONITORS.landscape, 1)
    const input = { workArea: wa, zone: null, clusters: syntheticClusters(9), scale: 1.25 }
    const plan = placeBoard(input)
    holds(input, plan)
    expect(xy(plan.area)).toEqual([24, 24, wa.width - 48, wa.height - 48])
    expect(plan.folded).toEqual([])
  })

  it('is a pure function of its input', () => {
    const v = BOARD_VECTORS[5]
    if (v === undefined) throw new Error('no vectors')
    const frozen = Object.freeze({
      ...structuredClone(v.input),
      clusters: Object.freeze(
        v.input.clusters.map((c) =>
          Object.freeze({
            ...c,
            widgets: Object.freeze(c.widgets.map((w) => Object.freeze({ ...w }))),
          }),
        ),
      ),
    })
    expect(placeBoard(frozen)).toEqual(placeBoard(v.input))
  })
})
