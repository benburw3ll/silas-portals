// Each page gets window.__WB__ before any script runs, as the shell's init script gives it
// (apps/desktop/src-tauri/src/windows.rs): core's address, a token and core's API version. And
// no test passes while the page breaks core's content security policy (apps/core/src/http/ui.ts).
import { test as base, expect } from '@playwright/test'

export { expect }

export const test = base.extend({
  page: async ({ page, baseURL }, provide) => {
    const coreUrl = baseURL ?? ''
    const health = (await (await fetch(`${coreUrl}/v1/health`)).json()) as { apiVersion: number }
    const boot = {
      coreUrl,
      token: process.env.SILAS_E2E_TOKEN ?? '',
      apiVersion: health.apiVersion,
    }
    await page.addInitScript((b) => {
      ;(window as { __WB__?: unknown }).__WB__ = Object.freeze(b)
    }, boot)
    const violations: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) {
        violations.push(msg.text())
      }
    })
    await provide(page)
    expect(violations).toEqual([])
  },
})

/** Calls a portal's action on the run's dev core as the owner (the bootstrap token is admin). */
async function act(baseURL: string, name: string, input: unknown): Promise<void> {
  const res = await fetch(`${baseURL}/v1/actions/${name}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.SILAS_E2E_TOKEN ?? ''}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new Error(`${name} answered ${String(res.status)}: ${await res.text()}`)
}

/** A day before today, as YYYY-MM-DD: never today, so no time zone makes it tomorrow. */
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)

/**
 * Invented data for the room check (wide.spec.ts, #1271), through each portal's own actions, so
 * a body draws its layout with something in it rather than its empty state: people in circles
 * with birthdays, a gratitude entry, two weeks of weigh-ins, a habit with two uses and two
 * check-ins. Every name and value is made up. The tests that need a fresh home run before it
 * (the files run in order), and it adds to what they left.
 */
export async function seedRoom(baseURL: string): Promise<void> {
  const people = [
    { name: 'Ada Zorbulon', circle: 'Family', birthday: { month: 3, day: 14 } },
    { name: 'Bram Quillet', circle: 'Friends', birthday: { month: 7, day: 2 } },
    { name: 'Cleo Varnish', circle: 'Friends', birthday: { month: 11, day: 30 } },
    { name: 'Dov Ostrander', circle: 'Work', howMet: 'The team across the hall' },
    { name: 'Esme Lintwhistle', circle: 'Family', birthday: { month: 1, day: 9 } },
  ]
  for (const person of people) await act(baseURL, 'people.add', person)
  await act(baseURL, 'gratitude.add', { text: 'The bread rose on the first try.' })
  for (let n = 14; n >= 1; n--) {
    await act(baseURL, 'weight.log', { weight: 180 - n * 0.3 + (n % 3) * 0.4, date: daysAgo(n) })
  }
  await act(baseURL, 'quit-that.addHabit', { name: 'Zorbulon soda' })
  await act(baseURL, 'quit-that.log', { habit: 'Zorbulon soda', kind: 'had' })
  await act(baseURL, 'quit-that.log', { habit: 'Zorbulon soda', kind: 'waited' })
  await act(baseURL, 'physique.addCheckin', { weight: 178.2, note: 'Invented check-in.' })
  await act(baseURL, 'physique.addCheckin', { weight: 177.6, note: 'Another invented one.' })
}
