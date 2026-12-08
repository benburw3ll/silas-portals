// Each page gets window.__WB__ before any script runs, as the shell's init script gives it
// (apps/desktop/src-tauri/src/windows.rs): core's address, a token and core's API version. A
// portal's body (widget.html#/<id>) gets a token with the one scope `plugin:<id>`, as the shell
// mints its window's (#851) and the dev server's boot does (apps/ui/vite.config.ts); every other
// page gets the admin token (#1289: a body that read core under the admin's token got the admin's
// answer, in a shape its reader refuses). And no test passes while the page breaks core's content
// security policy (apps/core/src/http/ui.ts), or a body reads an answer in a shape it refuses.
import { test as base, expect } from '@playwright/test'

export { expect }

const adminToken = () => process.env.SILAS_E2E_TOKEN ?? ''

/** One `plugin:<id>` token per portal for the run's one core, minted once, as the shell does. */
let portalTokens: Promise<Record<string, string>> | null = null

async function mintPortalTokens(coreUrl: string): Promise<Record<string, string>> {
  const auth = { authorization: `Bearer ${adminToken()}` }
  const res = await fetch(`${coreUrl}/v1/plugins`, { headers: auth })
  if (!res.ok) throw new Error(`/v1/plugins answered ${String(res.status)}`)
  const { plugins } = (await res.json()) as { plugins: { id: string }[] }
  const out: Record<string, string> = {}
  for (const { id } of plugins) {
    const minted = await fetch(`${coreUrl}/v1/auth/tokens`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ name: `window:${id}`, scopes: [`plugin:${id}`], ephemeral: true }),
    })
    const body = (await minted.json().catch(() => null)) as { token?: unknown } | null
    if (minted.status !== 201 || typeof body?.token !== 'string') {
      throw new Error(`core refused a token for ${id} (${String(minted.status)})`)
    }
    out[id] = body.token
  }
  return out
}

export const test = base.extend({
  page: async ({ page, baseURL }, provide) => {
    const coreUrl = baseURL ?? ''
    const health = (await (await fetch(`${coreUrl}/v1/health`)).json()) as { apiVersion: number }
    portalTokens ??= mintPortalTokens(coreUrl).catch((err: unknown) => {
      portalTokens = null
      throw err
    })
    const boot = {
      coreUrl,
      admin: adminToken(),
      portals: await portalTokens,
      apiVersion: health.apiVersion,
    }
    await page.addInitScript((b) => {
      // The body's portal from its page, as the shell picks the window's token; else the admin's.
      const m =
        location.pathname === '/widget.html' ? /^#\/?([a-z][a-z0-9-]*)/.exec(location.hash) : null
      const token = (m === null ? undefined : b.portals[m[1] ?? '']) ?? b.admin
      ;(window as { __WB__?: unknown }).__WB__ = Object.freeze({
        coreUrl: b.coreUrl,
        token,
        apiVersion: b.apiVersion,
      })
    }, boot)
    const violations: string[] = []
    const refused: string[] = []
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      if (msg.text().includes('Content Security Policy')) violations.push(msg.text())
      if (msg.text().includes('answered in an unexpected shape')) refused.push(msg.text())
    })
    await provide(page)
    expect(violations).toEqual([])
    expect(refused).toEqual([])
  },
})

/** Calls a portal's action on the run's dev core as the owner (the bootstrap token is admin). */
async function act(baseURL: string, name: string, input: unknown): Promise<void> {
  const res = await fetch(`${baseURL}/v1/actions/${name}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken()}`,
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
 * with birthdays, two weeks of weigh-ins, a habit with two uses and two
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
  for (let n = 14; n >= 1; n--) {
    await act(baseURL, 'weight.log', { weight: 180 - n * 0.3 + (n % 3) * 0.4, date: daysAgo(n) })
  }
  await act(baseURL, 'quit-that.addHabit', { name: 'Zorbulon soda' })
  await act(baseURL, 'quit-that.log', { habit: 'Zorbulon soda', kind: 'had' })
  await act(baseURL, 'quit-that.log', { habit: 'Zorbulon soda', kind: 'waited' })
  await act(baseURL, 'physique.addCheckin', { weight: 178.2, note: 'Invented check-in.' })
  await act(baseURL, 'physique.addCheckin', { weight: 177.6, note: 'Another invented one.' })
}
