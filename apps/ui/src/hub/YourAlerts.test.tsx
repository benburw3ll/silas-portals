// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { alertSlug, blankForm, formToSpec, specToForm } from './alertRule.ts'
import type { AutomationView } from './api.ts'
import { YourAlerts } from './YourAlerts.tsx'

/** A synthetic owner alert, as GET /v1/automations answers it. */
const alert = (over: Partial<AutomationView>): AutomationView => ({
  n: 1,
  id: 'core.x',
  owner: 'core',
  source: 'owner',
  title: 'Zorb alert',
  description: '',
  spec: {
    trigger: { event: 'zorbulon.rang' },
    conditions: [],
    actions: [{ alert: { text: 'It rang.' } }],
    params: {},
    cooldownSeconds: 60,
    maxRunsPerHour: 12,
  },
  params: {},
  values: {},
  on: true,
  gone: false,
  running: false,
  skips: {},
  lastSkipAt: null,
  lastSkipReason: null,
  warnings: [],
  summary: 'When the zorbulon rings: alert',
  available: true,
  reason: null,
  lastRun: null,
  choicesFrom: {},
  ok: 'none',
  asks: [],
  ...over,
})

/** A synthetic portal whose one event carries a number, a boolean and a choice. */
const catalog = {
  portals: [
    {
      id: 'zorbulon',
      name: 'Zorbulon',
      on: true,
      state: 'ready',
      events: [
        {
          topic: 'zorbulon.rang',
          description: 'Sent when the zorbulon rings. Carries how loud.',
          payload: {
            type: 'object',
            properties: {
              level: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              loud: { type: 'boolean' },
              mood: { type: 'string', enum: ['calm', 'wild'] },
            },
          },
        },
      ],
    },
  ],
}

function show(automations: AutomationView[]) {
  const list = structuredClone(automations)
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path: url.pathname, body })
    if (url.pathname === '/v1/automations' && method === 'GET') {
      return Promise.resolve(json({ automations: list }))
    }
    if (url.pathname === '/v1/automations' && method === 'POST')
      return Promise.resolve(json({}, 201))
    if (url.pathname === '/v1/catalog') return Promise.resolve(json(catalog))
    const a = list.find((x) => `/v1/automations/${x.id}` === url.pathname)
    if (a !== undefined && method === 'DELETE') {
      list.splice(list.indexOf(a), 1)
      return Promise.resolve(json({ deleted: true }))
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  render(
    <CoreProvider client={client}>
      <YourAlerts />
    </CoreProvider>,
  )
  return { sent: (m: string) => calls.filter((c) => c.method === m) }
}

const pick = (name: string, value: string) => {
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })
}

afterEach(() => {
  // A builder left open is kept for the next visit (UG-1): Cancel forgets it between tests.
  const cancel = screen.queryByRole('button', { name: 'Cancel' })
  if (cancel !== null) fireEvent.click(cancel)
  cleanup()
})

describe('your alerts', () => {
  it('builds an event alert with an "only if" and posts its spec', async () => {
    const core = show([])
    fireEvent.click(await screen.findByRole('button', { name: 'New alert' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Zorb rang!' },
    })
    await screen.findByRole('option', { name: 'Zorbulon' })
    pick('Portal', 'zorbulon')
    pick('Event', 'zorbulon.rang')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only if' }))
    pick('Field', 'level')
    pick('Comparison', 'gte')
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Value' }), { target: { value: '3' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: ' The zorbulon is loud. ' },
    })
    expect(screen.getByLabelText('Preview').textContent).toBe(
      'When Zorbulon reports rang, if level is at least 3, Silas sends: “The zorbulon is loud.”',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.sent('POST')).toHaveLength(1)
    })
    const body = core.sent('POST')[0]?.body as { slug: string }
    expect(body.slug).toMatch(/^zorbRang_[a-z0-9]{4}$/)
    expect(body).toEqual({
      slug: body.slug,
      title: 'Zorb rang!',
      spec: {
        trigger: { event: 'zorbulon.rang' },
        conditions: [{ payload: 'level', op: 'gte', value: 3 }],
        actions: [{ alert: { text: 'The zorbulon is loud.' } }],
        cooldownSeconds: 60,
      },
      on: true,
    })
    // A successful save closes the builder.
    expect(await screen.findByRole('button', { name: 'New alert' })).toBeTruthy()
  })

  it('keeps both of two day presses that land before the form draws again', async () => {
    show([])
    fireEvent.click(await screen.findByRole('button', { name: 'New alert' }))
    fireEvent.click(screen.getByRole('radio', { name: 'At a time' }))
    const mon = screen.getByRole('button', { name: 'Mon' })
    const tue = screen.getByRole('button', { name: 'Tue' })
    // Both presses in one batch: the second must not start from the days before the first.
    act(() => {
      mon.click()
      tue.click()
    })
    expect(screen.getByLabelText('Preview').textContent).toBe(
      'On Wed, Thu, Fri, Sat and Sun at 08:00, Silas sends: “…”',
    )
  })

  it('keeps a draft left for Settings until Cancel forgets it', async () => {
    show([])
    fireEvent.click(await screen.findByRole('button', { name: 'New alert' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Zorb dusk' },
    })
    fireEvent.click(screen.getByRole('radio', { name: 'Sunrise or sunset' }))
    // The sun hint's link opens Settings, which takes the Alerts page away.
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('#/settings')
    cleanup()
    show([])
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value).toBe('Zorb dusk')
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Sunrise or sunset' }).checked).toBe(
      true,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    cleanup()
    show([])
    expect(await screen.findByRole('button', { name: 'New alert' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
  })

  it('asks before deleting, then sends DELETE', async () => {
    const core = show([alert({})])
    expect(await screen.findByText('Not sent yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Zorb alert' }))
    expect(screen.getByText('Delete “Zorb alert”?')).toBeTruthy()
    expect(core.sent('DELETE')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(core.sent('DELETE').map((c) => c.path)).toEqual(['/v1/automations/core.x'])
    })
    expect(await screen.findByText(/An alert of your own/)).toBeTruthy()
  })

  it('turns a form into a spec and back, and leaves what it cannot show to Automations', () => {
    const base = { ...blankForm(), title: 'Zorb', text: 'Zorb.' }
    const time = { ...base, when: 'time', at: '07:30' } as const
    const weekend = { ...time, days: ['sat', 'sun'] as ('sat' | 'sun')[] }
    const sun = { ...base, when: 'sun', sun: 'sunrise', offsetMinutes: -30 } as const
    for (const form of [time, weekend, sun]) {
      expect(specToForm(formToSpec(form), 'Zorb')).toEqual(form)
    }
    expect(formToSpec(time).trigger).toEqual({ at: '07:30' })
    const twoActions = {
      ...formToSpec(time),
      actions: [{ alert: { text: 'a' } }, { alert: { text: 'b' } }],
    }
    expect(specToForm(twoActions, 'Zorb')).toBeNull()
    expect(alertSlug('9 lives', () => 0)).toBe('alert9Lives_aaaa')
  })
})
