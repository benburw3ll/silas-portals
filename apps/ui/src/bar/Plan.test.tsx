// @vitest-environment jsdom
// An item core describes whole (#1351): headed by core's title, drawn as its lines alone, and its
// input's rows still shown when it may come from text the owner didn't type (#306). Invented
// portals and words only.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BESIDE_CHARS, byPortal, nextPlan, PlanView, type PlanItem } from './Plan.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the plan’s portal groups', () => {
  it('keeps two portals with one name apart, by their ids', () => {
    const one = (n: number, portal: string): PlanItem => ({
      n,
      portal,
      portalName: 'Same',
      action: `${portal}.glow`,
      label: `Glow ${String(n)}`,
      input: {},
    })
    const items = [one(1, 'a'), one(2, 'b')]
    expect(byPortal(items).map((g) => [g.portal, g.name])).toEqual([
      ['a', 'Same'],
      ['b', 'Same'],
    ])
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(
      <PlanView plan={nextPlan({ id: 1, expires: '2030-01-01T10:00:00.000Z', items }, 0, null)} />,
    )
    expect(screen.getAllByRole('group', { name: 'Same' })).toHaveLength(2)
    expect(said).not.toHaveBeenCalled()
  })
})

describe('a saved item’s result', () => {
  const item: PlanItem = {
    n: 1,
    portal: 'example',
    portalName: 'Example Portal',
    action: 'example.move',
    label: 'Move a thing',
    input: { id: 7 },
    line: 'Move Example Thing A to be due on Mon/Wed/Fri from next week onward',
    covers: true,
  }
  const saved = (message: string, ok = true) =>
    render(
      <PlanView
        plan={{
          ...nextPlan({ id: 1, expires: '2030-01-01T10:00:00.000Z', items: [item] }, 0, null),
          results: new Map([[1, { ok, message }]]),
        }}
      />,
    )
  const heading = () => screen.getByText(item.line ?? '').closest('label')

  it('sits beside the heading when short', () => {
    saved('Done')
    expect(heading()?.textContent).toContain('Done')
  })

  it('gets its own line under the heading when long, so the heading keeps the row', () => {
    const long = 'Moved Example Thing A to Mon/Wed/Fri; the next one is due on Monday morning.'
    expect(long.length).toBeGreaterThan(BESIDE_CHARS)
    saved(long)
    expect(heading()?.textContent).not.toContain(long)
    const own = screen.getByText(long)
    expect(own.tagName).toBe('P')
    expect(own.getAttribute('data-tone')).toBe('done')
    cleanup()
    // A long failure the same, in the failing tone.
    saved(long, false)
    expect(screen.getByText(long).getAttribute('data-tone')).toBe('bad')
  })
})

const automation = (more: Partial<PlanItem> = {}): PlanItem => ({
  n: 1,
  portal: 'assistant',
  portalName: 'Example Helper',
  action: 'assistant.automations',
  label: 'See, switch and make automations',
  input: { action: 'save', title: 'Example Room off after 2 hours', spec: '{"trigger":{}}' },
  show: {
    title: 'New automation: Example Room off after 2 hours',
    whole: true,
    lines: ['When: a room’s lights go on or off', 'Then: wait 2 hours'],
  },
  ...more,
})

const draw = (item: PlanItem) =>
  render(
    <PlanView
      plan={nextPlan({ id: 1, expires: '2030-01-01T10:00:00.000Z', items: [item] }, 0, null)}
    />,
  )

describe('a plan item core says whole (#1351)', () => {
  it('is headed by its title and draws its lines with no input rows', () => {
    draw(automation())
    expect(screen.getByText('New automation: Example Room off after 2 hours')).toBeTruthy()
    expect(screen.queryByText('See, switch and make automations')).toBeNull()
    expect(screen.getByText('Then: wait 2 hours')).toBeTruthy()
    // The raw input's rows are not drawn: the lines hold what it runs.
    expect(screen.queryByText('spec:')).toBeNull()
    expect(screen.queryByText('title:')).toBeNull()
  })

  it('still draws the rows when it is marked outside, and when it is not whole', () => {
    draw(automation({ outside: true }))
    expect(screen.getByText('spec:')).toBeTruthy()
    cleanup()
    draw(automation({ show: { lines: ['When: a room’s lights go on or off'] } }))
    expect(screen.getByText('spec:')).toBeTruthy()
    // With no title, the label heads it as before.
    expect(screen.getByText('See, switch and make automations')).toBeTruthy()
  })
})

describe('the "Without asking" box (#1353, ADR-0082)', () => {
  const box = { text: 'Without asking: this automation may set the glow by itself.', hides: [] }
  const asking = (more: Partial<PlanItem> = {}) =>
    automation({
      show: { whole: true, lines: ['Then: set the glow'], okBox: box },
      ...more,
    })

  it('shows unticked for an item with an ask call', () => {
    draw(asking())
    const check = screen.getByRole('checkbox', { name: /Without asking/ })
    expect((check as HTMLInputElement).checked).toBe(false)
  })

  it('keeps a tick only on the same call: never on a new item that took its number', () => {
    const before = {
      ...nextPlan({ id: 1, expires: '2030-01-01T10:00:00.000Z', items: [asking()] }, 0, null),
      ok: [1],
    }
    // The same call on a changed list keeps the owner's tick.
    const same = nextPlan(
      { id: 2, expires: '2030-01-01T10:00:00.000Z', items: [asking()] },
      0,
      before,
    )
    expect(same.ok).toEqual([1])
    // A fresh list numbered from 1 again, with another call at 1: the tick does not land on it.
    const other = asking({ input: { action: 'save', title: 'Another', spec: '{"trigger":{}}' } })
    const fresh = nextPlan(
      { id: 3, expires: '2030-01-01T10:00:00.000Z', items: [other] },
      0,
      before,
    )
    expect(fresh.ok).toEqual([])
  })

  it('is not drawn for an item marked outside, nor for one core gives no box (a Never call)', () => {
    draw(asking({ outside: true }))
    expect(screen.queryByRole('checkbox', { name: /Without asking/ })).toBeNull()
    cleanup()
    draw(automation({ show: { whole: true, lines: ['Then: hum a tune'] } }))
    expect(screen.queryByRole('checkbox', { name: /Without asking/ })).toBeNull()
  })
})
