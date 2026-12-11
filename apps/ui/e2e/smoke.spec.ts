import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EXAMPLE_PICTURE } from '../../../plugins/example/server/glance.ts'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/**
 * How long a test's own core may take to start. A quiet machine starts one in a few seconds; a CI
 * runner sharing the PC with the other jobs once took over 30 s (#1060), so this is generous, and
 * the tests that start one set their own timeouts to match.
 */
const CORE_START_MS = 90_000

/**
 * A core of the test's own on its own home (the run's dev core stays up for the other tests), so
 * the test can restart it. The UI it serves is the one the dev server built.
 */
async function ownCore(
  home: string,
  token: string,
  port: number,
  extra: Record<string, string> = {},
) {
  const url = `http://127.0.0.1:${String(port)}`
  const core = spawn(process.execPath, [join(import.meta.dirname, '../../core/src/main.ts')], {
    env: {
      ...process.env,
      SILAS_HOME: home,
      SILAS_PORT: String(port),
      // The pages it serves call it from its own origin, as scripts/dev.ts allows.
      SILAS_DEV_ORIGINS: url,
      SILAS_KEY_PROVIDER: 'file',
      SILAS_DEV_PLUGINS: '1',
      SILAS_AI_CLIENT: 'fake',
      SILAS_TELEGRAM_CLIENT: 'fake',
      SILAS_TELEGRAM_KEY: 'dev',
      SILAS_LIFELINE: 'stdin',
      SILAS_LOG_LEVEL: 'warn',
      SILAS_BOOTSTRAP_TOKEN: token,
      ...extra,
    },
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  // A deadline, not a count of tries: on a busy machine each read and sleep takes longer.
  const deadline = Date.now() + CORE_START_MS
  for (;;) {
    const info = await readFile(join(home, 'core.json'), 'utf8').then(
      (s) => JSON.parse(s) as { pid?: number },
      () => null,
    )
    if (info?.pid === core.pid) {
      const stop = () =>
        new Promise<void>((resolve) => {
          if (core.exitCode !== null) {
            resolve()
            return
          }
          core.once('exit', () => {
            resolve()
          })
          core.stdin.end()
        })
      return { url, stop }
    }
    // A core that exited (a port taken in the gap, say) fails now; one that hangs is killed.
    if (core.exitCode !== null) throw new Error(`the test core exited (${String(core.exitCode)})`)
    if (Date.now() > deadline) {
      core.kill()
      throw new Error(`the test core did not start within ${String(CORE_START_MS / 1000)} s`)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/**
 * Puts a portal at a glance with this view through the Desktop page's table (#730, ADR-0040), and
 * waits until core has it: the control is enabled again once the layout is read back.
 */
async function atAGlance(page: Page, name: string, view: string) {
  const header = page.getByRole('rowheader', { name, exact: true })
  const row = page.getByRole('row').filter({ has: header })
  const show = row.getByRole('group', { name: `${name} on the desktop` })
  await show.getByRole('button', { name: 'Glance' }).click()
  const choice = row.getByRole('group', { name: `${name}'s glance` }).getByRole('button', {
    name: view,
  })
  await choice.click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await expect(choice).toBeEnabled()
}

// The dev home's portals (13), then those with ten synthetic stand-ins on top (#395): the console's
// rail lists them all, and a chosen slot survives a restart.
for (const [synthetic, name] of [
  [0, 'Example'],
  [10, 'Example 05'],
] as const) {
  test(`a glance slot picked in the hub shows on the scene page and survives a core restart (${String(synthetic)} stand-ins)`, async ({
    page,
  }) => {
    // Two core starts (CORE_START_MS each, at worst) and the pages between them.
    test.setTimeout(2 * CORE_START_MS + 60_000)
    const home = join(tmpdir(), `silas-e2e-slots-${String(synthetic)}-${String(process.pid)}`)
    await rm(home, { recursive: true, force: true })
    const token = process.env.SILAS_E2E_TOKEN ?? ''
    // A free port, kept across the restart so the pages' origin stays the same.
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address() as AddressInfo
        probe.close(() => {
          resolve(free)
        })
      })
    })
    const extra = { SILAS_SYNTHETIC_PORTALS: String(synthetic) }
    let core = await ownCore(home, token, port, extra)
    // This page's windows talk to the test's core: its boot replaces the fixture's.
    const boot = { coreUrl: core.url, token, apiVersion: 1 }
    await page.addInitScript((b) => {
      ;(window as { __WB__?: unknown }).__WB__ = Object.freeze(b)
    }, boot)
    const scene = async () => {
      // Outside the app there is no shell: the console (the only desktop, ADR-0039) places
      // itself, its glance tiles above its strip.
      await page.goto(`${boot.coreUrl}/scene.html`)
      const slot = page.locator('[data-slot="1"]')
      await expect(slot).toBeVisible({ timeout: 15_000 })
      return slot
    }
    try {
      await page.goto(`${core.url}/hub.html#/desktop`)
      await atAGlance(page, name, 'Next chore')

      let first = await scene()
      await expect(first).toContainText('Polish the Zorbulon')
      // The console's rail lists every portal, never cut to the old belt's limit.
      if (synthetic > 0) {
        await page.getByRole('button', { name: 'Open the console' }).click()
        const rail = page.getByRole('navigation', { name: 'Portals' })
        await expect(rail.getByRole('button', { name: /^Example/ })).toHaveCount(synthetic + 1)
      }

      await core.stop()
      core = await ownCore(home, token, port, extra)
      first = await scene()
      await expect(first).toContainText('Polish the Zorbulon')
    } finally {
      await core.stop()
      // A temp folder: one left behind by a core that didn't stop is no reason to fail the test.
      await rm(home, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
    }
  })
}

// #464: a still in a slot is shown through an object URL, and the pages' policy must let it draw.
test('a still in a glance slot draws its image under the served policy', async ({ page }) => {
  // One core start (CORE_START_MS at worst) and the page.
  test.setTimeout(CORE_START_MS + 60_000)
  const home = join(tmpdir(), `silas-e2e-still-${String(process.pid)}`)
  await rm(home, { recursive: true, force: true })
  // The example portal's invented picture, stored as the portal would store it.
  const id = createHash('sha256').update(EXAMPLE_PICTURE).digest('hex')
  await mkdir(join(home, 'blobs', 'example'), { recursive: true })
  await writeFile(join(home, 'blobs', 'example', `${id}.png`), EXAMPLE_PICTURE)
  const token = process.env.SILAS_E2E_TOKEN ?? ''
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as AddressInfo
      probe.close(() => {
        resolve(free)
      })
    })
  })
  const core = await ownCore(home, token, port)
  try {
    await page.addInitScript(
      (b) => {
        ;(window as { __WB__?: unknown }).__WB__ = Object.freeze(b)
      },
      { coreUrl: core.url, token, apiVersion: 1 },
    )
    await page.goto(`${core.url}/hub.html#/desktop`)
    await atAGlance(page, 'Example', 'An invented picture')

    const res = await page.goto(`${core.url}/scene.html`)
    expect(res?.headers()['content-security-policy']).toContain('img-src')
    // With no shell the console places itself, its glance tiles above its strip.
    const slot = page.locator('[data-slot="1"]')
    await expect(slot).toBeVisible({ timeout: 15_000 })
    await expect(slot).toContainText('A Zorbulon, invented')
    // A refused or broken image has no natural size; a drawn one does.
    const img = slot.getByRole('img', { name: 'A Zorbulon, invented' })
    await expect
      .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 10_000 })
      .toBeGreaterThan(0)
    // The doorbell portal's event clip plays the same way, from an object URL on a <video>: the
    // policy lets it load (the fixture fails the test on any violation the page reports).
    const tried = await page.evaluate(async () => {
      const video = document.createElement('video')
      const url = URL.createObjectURL(new Blob([new Uint8Array(8)], { type: 'video/mp4' }))
      const refused = new Promise<boolean>((resolve) => {
        document.addEventListener('securitypolicyviolation', () => {
          resolve(true)
        })
        video.addEventListener('error', () => {
          setTimeout(() => {
            resolve(false)
          }, 200)
        })
      })
      video.src = url
      document.body.append(video)
      const out = await refused
      video.remove()
      URL.revokeObjectURL(url)
      return out
    })
    expect(tried).toBe(false)
  } finally {
    await core.stop()
    await rm(home, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
  }
})

test('the hub shows AI spend against the caps from core', async ({ page }) => {
  await page.goto('/hub.html#/usage')
  const caps = page.getByRole('region', { name: 'AI caps' })
  await expect(caps).toContainText('$0.00 of $1.00')
  await expect(caps.getByRole('meter', { name: 'Today' })).toHaveAttribute('aria-valuenow', '0')
  await expect(caps).toContainText('$0.00 of $15.00')
  await expect(caps).toContainText('no total cap')

  // A raise asks first; the page then shows the new cap.
  await page.getByLabel('Monthly cap ($)').fill('20')
  await page.getByRole('button', { name: 'Save' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Raise the AI caps?' })
  await expect(confirm).toContainText('Monthly cap: $15.00 → $20.00')
  await confirm.getByRole('button', { name: 'Raise the caps' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await expect(caps).toContainText('$0.00 of $20.00')
})

test('the hub lists what core loaded', async ({ page }) => {
  await page.goto('/hub.html#/system')
  // The Loaded card is gone (#1441): what core loaded shows as its jobs, a portal's beside core's.
  const jobs = page.getByRole('region', { name: 'Scheduled jobs' })
  await expect(jobs).toContainText('core.backup')
  await expect(jobs).toContainText('example.heartbeat')
  // Core runs from source here, so its build is "dev"; a staged build shows its commit.
  await expect(page.getByRole('banner')).toContainText('build dev')
  await page.goto('/hub.html#/desktop')
  await expect(page.getByRole('heading', { name: 'Screen' })).toBeVisible()
})

test('a portal switches off and back on in the hub', async ({ page }) => {
  await page.goto('/hub.html')
  const portals = page.getByRole('region', { name: 'Portals' })
  const example = portals.getByRole('switch', { name: 'Example' })
  await expect(example).toHaveAttribute('aria-checked', 'true')
  await example.click()
  await expect(example).toHaveAttribute('aria-checked', 'false')
  await expect(portals).toContainText('off after the restart')
  await expect(portals.getByRole('status')).toContainText('Core restarts in a few seconds')
  // Back on: nothing waits for a restart any more. (This core's settle is ten minutes, so it never
  // restarts under the tests: playwright.config.ts.)
  await example.click()
  await expect(example).toHaveAttribute('aria-checked', 'true')
  await expect(portals.getByRole('status')).toHaveCount(0)
})

test('settings save the owner profile in core', async ({ page }) => {
  await page.goto('/hub.html#/settings')
  await page.getByLabel('Time zone').fill('Asia/Tokyo')
  await page.getByLabel('Weight').selectOption('lb')
  await page.getByLabel(/Export folders/).fill('D:\\Exports\n\\\\nas\\share')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('Time zone')).toHaveValue('Asia/Tokyo')
  await expect(page.getByLabel('Weight')).toHaveValue('lb')
  await expect(page.getByLabel(/Export folders/)).toHaveValue('D:\\Exports\n\\\\nas\\share')

  // Empty means none again: the database is the only copy.
  await page.getByLabel(/Export folders/).fill('')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel(/Export folders/)).toHaveValue('')
  await expect(page.getByLabel(/Export folders/)).toHaveAttribute(
    'placeholder',
    'None: database only',
  )

  await page.getByLabel('Time zone').fill('Nowhere/Special')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('alert')).toContainText('Check: Time zone.')
})

test('a widget page runs its plugin’s UI: an action, then its live event', async ({ page }) => {
  await page.goto('/widget.html#/example')
  const widget = page.getByRole('region', { name: 'Example' })
  // A plain body (#727, ADR-0039): whole under one header, with no fold, pin or drag, and nothing
  // hovered.
  await expect(widget.getByLabel('Text to echo')).toBeVisible()
  await expect(widget.locator('header')).toHaveCount(1)
  await expect(widget.locator('header > div > h1')).toHaveText('Example')
  await expect(widget.locator('header > div > p')).toHaveText('Echoes text through core')
  await expect(page.locator('[data-wb-drag-handle]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Pinned|Unlocked/ })).toHaveCount(0)
  await widget.getByLabel('Text to echo').fill('smoke')
  await widget.getByRole('button', { name: 'Echo' }).click()
  await expect(widget).toContainText('smoke smoke')
  await expect(widget.getByRole('region', { name: 'Last echo' })).toContainText('11')
})

test('an unknown widget says so', async ({ page }) => {
  await page.goto('/widget.html#/nope')
  await expect(page.getByRole('alert')).toContainText('No portal called')
})

// The gallery is a developer's page (#587). scripts/dev.ts serves the e2e a production build
// (SILAS_DEV_UI=served), so this is the installed hub: no Design link, #/gallery opens Portals.
test('the built hub has no Design page', async ({ page }) => {
  await page.goto('/hub.html#/gallery')
  const nav = page.getByRole('navigation', { name: 'Hub pages' })
  await expect(nav.getByRole('link', { name: 'Portals' })).toHaveAttribute('aria-current', 'page')
  await expect(nav.getByRole('link', { name: 'Design' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Silas Portals design system' })).toHaveCount(0)
})

test('the Silas page shows the exact prompt, and “Try it” answers through core', async ({
  page,
}) => {
  // The Assistant tab's old address lands on the Silas page (#613), which opens on its band of
  // tiles and "Try it", a section at a time.
  await page.goto('/hub.html#/assistant')
  const band = page.getByRole('group', { name: 'Silas at a glance' })
  await band.getByRole('button', { name: 'Exact prompt' }).click()
  await expect(page.getByLabel('System prompt')).toContainText('You are Silas, ')
  expect(new URL(page.url()).hash).toBe('#/silas')
  await page.getByRole('button', { name: 'Telegram', exact: true }).click()
  await expect(page.getByLabel('System prompt')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Telegram' })).toContainText(
    'Switched with cli telegram enable and disable.',
  )
  // The dev core answers with the fake AI client, so nothing is spent.
  await page.getByLabel('Message to the assistant').fill('Hello?')
  await page.getByRole('button', { name: 'Ask' }).click()
  await expect(page.getByRole('region', { name: 'Answer' })).toContainText('This is a fake reply.')
  // A fresh home has no proposals, so the inbox at the top of Automations says so (#148).
  await page
    .getByRole('navigation', { name: 'Hub pages' })
    .getByRole('link', { name: /^Automations/ })
    .click()
  await expect(page.getByRole('region', { name: 'Waiting for your yes' })).toContainText(
    'No proposals waiting for your OK.',
  )
})

test('the Alerts page reads core’s delivery settings and lists the alerts by portal', async ({
  page,
}) => {
  await page.goto('/hub.html#/alerts')
  const nav = page.getByRole('navigation', { name: 'Hub pages' })
  await expect(nav.getByRole('link', { name: 'Alerts' })).toHaveAttribute('aria-current', 'page')
  // The page opens on the alerts, the limits in a closed fold below (#1441); the delivery strip
  // read core's settings (#209), so its fields are there once it opens.
  await expect(page.getByLabel('Most alerts an hour')).toBeHidden()
  await page.getByText('Limits', { exact: true }).click()
  await expect(page.getByLabel('Most alerts an hour')).toBeVisible()
  await expect(page.getByLabel(/^Retry a failed send for/)).toBeVisible()
  // Nothing holds an alert for the hour (ADR-0066): no quiet-hours switch. The one switch with
  // "quiet" in its name asks about a portal gone quiet, which lives here since #1440.
  const quiet = page.getByRole('switch', { name: /quiet/i })
  await expect(quiet).toHaveCount(1)
  await expect(quiet).toHaveAccessibleName(/when a portal goes quiet/i)
  await expect(page.getByRole('region', { name: 'From portals' })).toBeVisible()
  // The Silas page has no Alerts card any more (#937).
  await nav.getByRole('link', { name: 'Silas' }).click()
  await expect(page.getByRole('group', { name: 'Silas at a glance' })).toBeVisible()
  await expect(page.getByLabel('Most alerts an hour')).toHaveCount(0)
})

test('core serves the pages, never cached and under a strict policy', async ({ page }) => {
  const res = await page.goto('/widget.html#/example')
  expect(res?.status()).toBe(200)
  expect(res?.headers()['cache-control']).toBe('no-cache')
  // The widget runs under it: scripts and connections to this core only.
  expect(res?.headers()['content-security-policy']).toContain("script-src 'self'")
  await expect(page.getByRole('region', { name: 'Example' })).toBeVisible()
})
