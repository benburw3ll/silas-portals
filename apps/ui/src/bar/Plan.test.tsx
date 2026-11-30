// @vitest-environment jsdom
// An item core describes whole (#1351): headed by core's title, drawn as its lines alone, and its
// input's rows still shown when it may come from text the owner didn't type (#306). Invented
// portals and words only.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { nextPlan, PlanView, type PlanItem } from './Plan.tsx'

afterEach(cleanup)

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
