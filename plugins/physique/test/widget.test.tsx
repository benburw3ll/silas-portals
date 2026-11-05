// @vitest-environment jsdom
// The Physique widget against a mock core, with synthetic data and a 1-pixel image.
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addCheckin,
  consent,
  CONSENT_VERSION,
  dashboard,
  judge,
  photo,
  type Dashboard,
} from '../contract.ts'
import Widget, { focusFor, scoreTone } from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const ID = 'a'.repeat(64)
const pic = (name: string) => ({ name, original: ID, view: null, thumb: null })

function data(over: Partial<z.input<typeof Dashboard>> = {}): z.input<typeof Dashboard> {
  return {
    mode: 'write',
    parity: null,
    unit: 'lb',
    checkins: [
      {
        index: 0,
        date: '2026-02-20',
        weight: 182,
        note: '',
        status: 'reviewed',
        scores: {
          'Shoulders/arms': 8,
          Chest: 6,
          'Back width': 5,
          Midsection: 4,
          Grooming: 6,
          Overall: 6,
        },
        focus: ['Area one', 'Area two', 'Area three'],
        photos: [],
        advice: {
          physique_notes: ['A synthetic note.'],
          priorities: ['Area one'],
          vs_inspiration: [],
          grooming: [],
          fashion: [],
          refs_used: 0,
          ref_note: null,
        },
        judgedAt: '2026-02-20T08:00:00.000-06:00',
        model: 'claude-sonnet-5-5',
      },
      {
        index: 1,
        date: '2026-03-01',
        weight: 181.4,
        note: 'Week one',
        status: 'pending review',
        scores: null,
        focus: null,
        photos: [pic('20260301-070000-1.jpg'), pic('20260301-070000-2.jpg')],
        advice: null,
        judgedAt: null,
        model: null,
      },
    ],
    defaultFocus: ['Focus A', 'Focus B', 'Focus C'],
    inspiration: [
      {
        id: 'i1',
        label: 'Look A',
        note: '',
        addedAt: '2026-03-02T09:00:00.000-06:00',
        photo: pic('i1.png'),
      },
    ],
    compare: true,
    prompt: 'A synthetic prompt.',
    defaultPrompt: 'The default prompt.',
    consent: { given: false, version: CONSENT_VERSION, at: null },
    ...over,
  }
}

/** A 1x1 transparent PNG, made up here. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

function show(mock: MockCore) {
  mock.handle(photo, () => ({ type: 'image/png', data: PIXEL }))
  client = mock.client({ plugin: 'physique' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the Physique widget', () => {
  it('shows the latest check-in: pending scores, the judged focus so far, the photos and the note', async () => {
    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText(/^Latest check-in 2026-03-01 +. +181.4 lb +. +scores pending review$/)
    expect(screen.getAllByText('pending')).toHaveLength(6)
    // The newest judged focus up to this check-in, as v0.1 shows it.
    expect(screen.getByText('Area one')).toBeTruthy()
    expect(await screen.findAllByRole('img', { name: /20260301-070000-\d\.jpg/ })).toHaveLength(2)
    expect(screen.getByText('“Week one”')).toBeTruthy()
    expect(screen.getByText('-0.6 lb since 2026-02-20')).toBeTruthy()
  })

  it('asks for consent before the first Judge me, then judges', async () => {
    const calls: string[] = []
    let given = false
    const mock = new MockCore()
      .handle(dashboard, () => data({ consent: { given, version: CONSENT_VERSION, at: null } }))
      .handle(consent, (input) => {
        calls.push(`consent:${String(input.given)}`)
        given = input.given
        return { given: input.given, version: CONSENT_VERSION }
      })
      .handle(judge, (input) => {
        calls.push(`judge:${String(input.index)}`)
        return { model: 'claude-sonnet-5-5', refsUsed: 1, refNote: null, usd: 0.04 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Judge me' }))
    expect(screen.getByText('Send photos to Claude?')).toBeTruthy()
    expect(screen.getByText(/this one has 2/)).toBeTruthy()
    expect(calls).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'I agree, judge me' }))
    await screen.findByText('Judged by claude-sonnet-5-5 vs 1 inspiration photo(s).')
    expect(calls).toEqual(['consent:true', 'judge:1'])
  })

  it('sends nothing when the owner says not now', async () => {
    const calls: string[] = []
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(judge, () => {
        calls.push('judge')
        return { model: 'm', refsUsed: 0, refNote: null, usd: 0 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Judge me' }))
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(calls).toEqual([])
    expect(screen.getByRole('button', { name: 'Judge me' })).toBeTruthy()
  })

  it('adds a check-in with a weight, and says what is missing first', async () => {
    const added: unknown[] = []
    const mock = new MockCore()
      .handle(dashboard, () => data())
      .handle(addCheckin, (input) => {
        added.push(input)
        return { index: 2, photos: 0 }
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: '+ Add check-in' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    expect(screen.getByRole('alert').textContent).toBe('Add photos or a weight')
    await userEvent.type(screen.getByLabelText('Weight (lb)'), '180.6')
    await userEvent.click(screen.getByRole('button', { name: 'Save check-in' }))
    await screen.findByText('Check-in saved.')
    expect(added).toEqual([{ weight: 180.6, note: '', photos: [] }])
  })

  it('in shadow mode changes nothing and shows the parity', async () => {
    show(
      new MockCore().handle(dashboard, () =>
        data({
          mode: 'shadow',
          parity: { state: 'match', differs: [], checkedAt: '2026-03-05T14:00:00.000Z' },
        }),
      ),
    )
    await screen.findByText("Shadow mode: matches v0.1's files.")
    for (const name of ['+ Add check-in', 'Judge me', '+ Add inspiration']) {
      expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true)
    }
  })
})

describe('helpers', () => {
  it.each([
    [8, 'good'],
    [6, 'info'],
    [5, 'warn'],
    [4.9, 'bad'],
  ] as const)('score %s is %s', (v, t) => {
    expect(scoreTone(v)).toBe(t)
  })

  it('focus falls back to the default before any judgement', () => {
    const d = data()
    const parsed = { ...d, checkins: d.checkins.map((c) => ({ ...c, focus: null })) }
    expect(focusFor(parsed as never, 1)).toEqual(['Focus A', 'Focus B', 'Focus C'])
  })
})
