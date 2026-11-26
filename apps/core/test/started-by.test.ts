// ctx.startedBy (ADR-0067 decision 7): only the owner's HTTP door and Silas's own tool call, each
// at the top of a chain of its own, are named; everything else is `other`.
import { describe, expect, it } from 'vitest'
import { freshCause } from '../src/events/cause.ts'
import { startedByOf } from '../src/plugins/host.ts'

describe('startedByOf', () => {
  it('names the owner for a call the HTTP door made', () => {
    expect(startedByOf({ caller: { kind: 'http', id: 'plugin:example' } })).toBe('owner')
    expect(startedByOf({ caller: { kind: 'http', id: 'bar' }, via: 'http' })).toBe('owner')
  })

  it('names Silas for a tool call the assistant made', () => {
    expect(startedByOf({ caller: { kind: 'assistant', id: 'held' }, via: 'assistant' })).toBe(
      'silas',
    )
  })

  it('is other for no caller, a portal, an automation, a nudge, a command and core', () => {
    expect(startedByOf({})).toBe('other')
    for (const kind of ['plugin', 'automation', 'nudge', 'telegram', 'core'] as const) {
      expect(startedByOf({ caller: { kind, id: 'x' } })).toBe('other')
    }
  })

  it('is other for a call handed a chain that began elsewhere', () => {
    const cause = freshCause('http')
    expect(startedByOf({ caller: { kind: 'http', id: 'admin' }, cause })).toBe('other')
    expect(
      startedByOf({ caller: { kind: 'assistant', id: 'loop' }, via: 'assistant', cause }),
    ).toBe('other')
  })

  it('is other when the door and the caller disagree', () => {
    expect(startedByOf({ caller: { kind: 'http', id: 'admin' }, via: 'assistant' })).toBe('other')
    expect(startedByOf({ caller: { kind: 'assistant', id: 'loop' } })).toBe('other')
  })
})
