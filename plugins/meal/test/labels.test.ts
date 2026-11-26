// Every Meal action has an owner-facing name (#1277): the hub's "What Silas may do" lists actions
// by their label, and an action without one fell back to its raw name ("Fail days", "Toggle").
import { describe, expect, it } from 'vitest'
import * as contract from '../contract.ts'

interface Named {
  name: string
  label?: string
}

const actions = (Object.values(contract) as unknown[]).filter(
  (v): v is Named =>
    typeof v === 'object' && v !== null && 'name' in v && 'input' in v && 'output' in v,
)

describe('Meal action labels (#1277)', () => {
  it('gives every action a label', () => {
    expect(actions.length).toBeGreaterThan(10)
    expect(actions.filter((a) => (a.label ?? '') === '').map((a) => a.name)).toEqual([])
  })
})
