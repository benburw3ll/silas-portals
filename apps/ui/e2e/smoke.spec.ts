import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMPACT_STATE_TEXT } from '../../../packages/sdk/src/glance.ts'
import { EXAMPLE_PICTURE } from '../../../plugins/example/server/glance.ts'
import { expect, test } from './fixtures.ts'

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
  for (let i = 0; ; i++) {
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
    if (i > 300) {
      core.kill()
      throw new Error('the test core did not start within 30 s')
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// The dev home's ten portals, then twenty with ten synthetic stand-ins (#395): the belt stays
// bounded, the collection lists them all, and a chosen slot survives a restart.
for (const [synthetic, portal] of [
  [0, 'example'],
  [10, 'example-05'],
] as const) {
  test(`a glance slot picked in the hub shows on the scene page and survives a core restart (${String(synthetic)} stand-ins)`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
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
    const rects = [0, 1, 2].map((i) => ({ x: 24 + i * 380, y: 24, width: 356, height: 120 }))
    const scene = async () => {
      await page.goto(`${boot.coreUrl}/scene.html`)
      // The belt stays within its limit (six by default), with ten portals or twenty.
      await expect(page.locator('button[aria-pressed]')).toHaveCount(6)
      const slot = page.locator('[data-slot="1"]')
      // Outside the app there is no shell: the test hands the page its rects as the shell does,
      // again until the page is listening.
      await expect(async () => {
        await page.evaluate((detail) => {
          const gate = { x: 0, y: 200, width: 620, height: 620 }
          const all = {
            gate,
            entered: gate,
            orbs: Array.from({ length: 6 }, (_, i) => ({
              x: 20 + i * 80,
              y: 120,
              width: 72,
              height: 72,
            })),
            slots: detail,
            focusOpen: null,
            hubOpen: false,
          }
          window.dispatchEvent(new CustomEvent('wb:scene', { detail: all }))
        }, rects)
        await expect(slot).toBeVisible({ timeout: 500 })
      }).toPass({ timeout: 15_000 })
      return slot
    }
    try {
      await page.goto(`${core.url}/hub.html#/desktop`)
      const card = page.getByRole('region', { name: 'Glance slots' })
      const slot1 = card.getByRole('listitem', { name: 'Slot 1' })
      await slot1.getByRole('button', { name: 'Change' }).click()
      await card.getByRole('combobox', { name: 'Portal' }).selectOption(portal)
      await card.getByRole('combobox', { name: 'View' }).selectOption('next')
      await expect(card.getByRole('region', { name: /: Ready$/ })).toContainText(
        'Polish the Zorbulon',
      )
      await card.getByRole('button', { name: 'Apply' }).click()
      await expect(slot1).toContainText(/Example( 05)? · Next chore/)

      let first = await scene()
      await expect(first).toContainText('Polish the Zorbulon')
      await expect(page.locator('[data-slot="2"]')).toContainText('Choose in the hub')
      // The collection lists every portal.
      if (synthetic > 0) {
        await page.keyboard.press('/')
        const all = page.getByRole('region', { name: 'All portals' })
        await expect(all.getByRole('button', { name: /^Example/ })).toHaveCount(synthetic + 1)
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
  test.setTimeout(90_000)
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
    const card = page.getByRole('region', { name: 'Glance slots' })
    const slot1 = card.getByRole('listitem', { name: 'Slot 1' })
    await slot1.getByRole('button', { name: 'Change' }).click()
    await card.getByRole('combobox', { name: 'Portal' }).selectOption('example')
    await card.getByRole('combobox', { name: 'View' }).selectOption('picture')
    await card.getByRole('button', { name: 'Apply' }).click()
    await expect(slot1).toContainText('An invented picture')

    const res = await page.goto(`${core.url}/scene.html`)
    expect(res?.headers()['content-security-policy']).toContain('img-src')
    const slot = page.locator('[data-slot="1"]')
    const rects = [0, 1, 2].map((i) => ({ x: 24 + i * 380, y: 24, width: 356, height: 120 }))
    await expect(async () => {
      await page.evaluate((slots) => {
        const gate = { x: 0, y: 200, width: 620, height: 620 }
        const detail = { gate, entered: gate, orbs: [], slots, focusOpen: null, hubOpen: false }
        window.dispatchEvent(new CustomEvent('wb:scene', { detail }))
      }, rects)
      await expect(slot).toBeVisible({ timeout: 500 })
    }).toPass({ timeout: 15_000 })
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
  await expect(caps.getByRole('meter', { name: 'Today' })).toHaveAttribute('aria-valuenow', '100')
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
  await expect(page.getByRole('region', { name: 'Plugins' })).toContainText('example')
  await expect(page.getByRole('region', { name: 'Scheduled jobs' })).toContainText('core.backup')
  // Core runs from source here, so its build is "dev"; a staged build shows its commit.
  await expect(page.getByRole('banner')).toContainText('build dev')
  await page.goto('/hub.html#/desktop')
  await expect(page.getByRole('heading', { name: 'Dock' })).toBeVisible()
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
  await expect(page.getByRole('alert')).toContainText('timeZone')
})

test('a widget window runs its plugin’s UI: an action, then its live event', async ({ page }) => {
  await page.goto('/widget.html#/example')
  const widget = page.getByRole('region', { name: 'Example' })
  // The example is compact (#295), so its body shows while the mouse is over it.
  await widget.hover()
  await widget.getByLabel('Text to echo').fill('smoke')
  await widget.getByRole('button', { name: 'Echo' }).click()
  await expect(widget).toContainText('smoke smoke')
  await expect(widget.getByRole('region', { name: 'Last echo' })).toContainText('11')
})

test('a compact widget grows on hover under the same line and folds back on leave', async ({
  page,
}) => {
  await page.goto('/widget.html#/example')
  // The pointer starts away from the widget: on a Linux runner it can sit at the page's top left,
  // over the widget, and open it before the first look.
  await page.mouse.move(1000, 600)
  const widget = page.getByRole('region', { name: 'Example' })
  const line = widget.locator('[data-wb-compact]')
  const body = widget.getByLabel('Text to echo')
  await expect(line).toContainText('Example')
  await expect(body).toBeHidden()
  const shots = process.env.SILAS_E2E_SHOTS
  if (shots !== undefined) await page.screenshot({ path: `${shots}/295-a1-compact.png` })
  const before = await line.boundingBox()

  await widget.hover()
  await expect(body).toBeVisible({ timeout: 1000 })
  // The line is the same element, where it was: nothing under the mouse moves.
  expect(await line.boundingBox()).toEqual(before)
  if (shots !== undefined) await page.screenshot({ path: `${shots}/295-a1-expanded.png` })

  // Away from #root, which is only as big as the widget at the page's top left.
  await page.mouse.move(1000, 600)
  await expect(body).toBeHidden({ timeout: 1500 })
})

test('the scene page draws the gate and the orbs, and follows the belt the hub equips', async ({
  page,
  context,
}) => {
  await page.goto('/scene.html')
  await expect(page.getByRole('region', { name: 'The gate' })).toBeVisible()
  // Exactly the orb's name: once the collection is open, its tile is a button named
  // "Example, Equipped" that a /^Example/ pattern would match as well.
  const orb = page.getByRole('button', { name: 'Example', exact: true, pressed: false })
  await expect(orb).toBeVisible()
  // The entry control is the first stop for the keyboard.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Open the hub' })).toBeFocused()

  // The orbs, their state rings and their words draw above every art layer (#435): each orb
  // stacks over the gate, and at the middle of each word the topmost element is that word, in
  // the orb's label rect (#465).
  const stacking = await page.evaluate(() => {
    const z = (el: Element | null) => (el === null ? NaN : Number(getComputedStyle(el).zIndex) || 0)
    const gate = document.querySelector('section[aria-label="The gate"]')
    return [...document.querySelectorAll<HTMLElement>('button[aria-pressed]')].map((button) => {
      const wrap = button.parentElement
      const word = document.querySelector(`[data-label="${button.dataset.portal ?? ''}"]`)
      const r = word?.getBoundingClientRect()
      const top =
        r === undefined ? null : document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return {
        name: button.getAttribute('aria-label'),
        above: z(wrap) > z(gate) && z(word) > z(gate),
        wordOnTop: word !== null && top !== null && word.contains(top),
      }
    })
  })
  expect(stacking.length).toBeGreaterThan(0)
  for (const s of stacking)
    expect(s, String(s.name)).toMatchObject({ above: true, wordOnTop: true })

  // Unequipped in the hub: the scene follows on core.sceneChanged, and a reload keeps it.
  // A second window with the same boot the fixture gave this one.
  const boot = await page.evaluate(() => (window as { __WB__?: unknown }).__WB__)
  const hub = await context.newPage()
  await hub.addInitScript((b) => {
    ;(window as { __WB__?: unknown }).__WB__ = b
  }, boot)
  await hub.goto('/hub.html#/desktop')
  // The belt editor (#596): the orb is unequipped from the keyboard.
  await hub.getByRole('button', { name: /^Example, place \d+ of/ }).press('Delete')
  await expect(orb).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('region', { name: 'The gate' })).toBeVisible()
  await expect(orb).toHaveCount(0)
  await page.keyboard.press('/')
  const collection = page.getByRole('region', { name: 'All portals' })
  await expect(collection.getByRole('button', { name: /^Example/ })).toBeVisible()
  await expect(collection.getByRole('button', { name: /^Example/ })).not.toContainText('Equipped')

  // Equipped again: back on the belt.
  await hub.getByRole('button', { name: 'Equip Example' }).click()
  await expect(orb).toBeVisible()
  await expect(collection.getByRole('button', { name: /^Example/ })).toContainText('Equipped')

  // Rects sent as the shell sends them place the scene, in a browser too: two orb rects, two orbs.
  await page.evaluate(() => {
    const box = (x: number, y: number, size: number) => ({ x, y, width: size, height: size })
    const detail = {
      gate: box(100, 200, 400),
      entered: box(100, 200, 440),
      orbs: [box(20, 120, 72), box(120, 40, 72)],
      slots: [],
      focusOpen: null,
      hubOpen: false,
    }
    window.dispatchEvent(new CustomEvent('wb:scene', { detail }))
  })
  // The orbs are the buttons that say whether their focus view is open.
  await expect(page.locator('button[aria-pressed]')).toHaveCount(2)
})

// An orb's name plate (#586) at three device scale factors: each fixed state line shows whole in
// its plate, and a longer one ends in an ellipsis inside it, never past it. With no shell the page
// draws the tower door (#595), whose plates are 128 px; the classic gate's 104 px (LABEL_W) hold
// the same. The real plate and its CSS, with the state line written into it; each line is held
// to the drawn plate ([data-plate]), and the plate to its label's rect.
for (const scale of [1, 1.25, 1.5]) {
  test.describe(`at device scale ${String(scale)}`, () => {
    test.use({ deviceScaleFactor: scale })
    test('an orb name plate shows each state line whole, a longer one cut inside it', async ({
      page,
    }) => {
      // It measures text in the app's font (Segoe UI, tokens.css), which only Windows has; a
      // Linux runner falls back to a wider font, so the widths say nothing about the app there.
      test.skip(process.platform !== 'win32', 'measures Segoe UI, which only Windows has')
      await page.goto('/scene.html')
      const plate = page.locator('[data-label]').first()
      await expect(plate).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const lines = [...Object.values(COMPACT_STATE_TEXT), 'Zorbulon says something far too long']
      const fit = await plate.evaluate((el, texts) => {
        const name = el.querySelector('span')
        let line = el.querySelector('small')
        if (line === null) {
          line = document.createElement('small')
          line.className = name?.className ?? ''
          el.append(line)
        }
        const label = el.getBoundingClientRect()
        const drawn = el.querySelector('[data-plate]') ?? el
        return texts.map((t) => {
          line.textContent = t
          const r = line.getBoundingClientRect()
          const box = drawn.getBoundingClientRect()
          return {
            t,
            plate: label.width,
            within: box.left >= label.left && box.right <= label.right,
            whole: line.scrollWidth <= line.clientWidth,
            inside: r.left >= box.left && r.right <= box.right,
            ellipsis: getComputedStyle(line).textOverflow === 'ellipsis',
          }
        })
      }, lines)
      for (const f of fit.slice(0, -1))
        expect(f, f.t).toMatchObject({ plate: 128, within: true, whole: true, inside: true })
      expect(fit.at(-1)).toMatchObject({ within: true, whole: false, inside: true, ellipsis: true })
    })
  })
}

test('an orb opens its body inside the ring, whose body works and Escape closes (#392, #436)', async ({
  page,
  context,
}, testInfo) => {
  await page.goto('/scene.html')
  const gate = page.getByRole('region', { name: 'The gate' })
  await expect(gate).toBeVisible()
  // The focus view's window gets the same boot the fixture gave this one.
  const boot = await page.evaluate(() => (window as { __WB__?: unknown }).__WB__)
  await context.addInitScript((b) => {
    ;(window as { __WB__?: unknown }).__WB__ = b
  }, boot)
  // The shell's rects: idle, then the body inside the ring at its cap (1.11 times idle).
  const rects = (open: string | null) =>
    page.evaluate((focusOpen) => {
      const box = (x: number, y: number, size: number) => ({ x, y, width: size, height: size })
      const orbs = [...document.querySelectorAll('button[data-portal]')].map((_, i) =>
        box(20 + i * 80, 40, 72),
      )
      const [gate, entered] = [box(96, 200, 400), box(96, 156, 444)]
      const detail = { gate, entered, orbs, slots: [], focusOpen, focusInRing: focusOpen !== null }
      window.dispatchEvent(new CustomEvent('wb:scene', { detail: { ...detail, hubOpen: false } }))
    }, open)
  await rects(null)
  await expect(gate).toHaveAttribute('data-entered', 'false')
  // Outside the app the scene opens the focus page in a window of its own, the ring's inside.
  const [focus] = await Promise.all([
    context.waitForEvent('page'),
    page.locator('button[data-portal="example"]').click(),
  ])
  await focus.setViewportSize({ width: 495, height: 495 })
  await rects('example')
  await expect(gate).toHaveAttribute('data-entered', 'true')
  expect((await gate.boundingBox())?.width).toBe(444)
  expect(new URL(focus.url()).hash).toBe('#/example?view=focus&place=ring')
  await expect(focus.locator('[data-place="ring"]')).toBeVisible()
  const close = focus.getByRole('button', { name: 'Close Example' })
  await expect(close).toBeVisible()
  // The close control is inside the ring's circle, and nothing scrolls sideways.
  const c = (await close.boundingBox()) ?? { x: 0, y: 0, width: 0 }
  expect(Math.hypot(c.x + c.width - 247.5, c.y - 247.5)).toBeLessThan(247.5)
  const sideways = await focus
    .locator('[data-place="ring"] > div')
    .evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(sideways).toBe(0)
  // One solid sheet (#471): the disc is opaque, and the close control sits left of the bar's
  // gutter, so the scroll bar never covers it.
  const sheet = await focus.locator('[data-place="ring"]').evaluate((el) => {
    const box = el.firstElementChild
    if (!(box instanceof HTMLElement)) return null
    const gutter = (box.offsetWidth - box.clientWidth) / 2
    return {
      background: getComputedStyle(el).backgroundColor,
      gutter,
      barLeft: box.getBoundingClientRect().right - gutter,
    }
  })
  expect(sheet?.background).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
  expect(sheet?.gutter).toBeGreaterThan(0)
  expect(c.x + c.width).toBeLessThanOrEqual(sheet?.barLeft ?? 0)
  await focus.screenshot({ path: testInfo.outputPath('focus-in-ring.png') })
  await expect(focus.locator('[data-wb-compact]')).toHaveCount(0)
  await expect(focus.getByTitle(/^(Pinned|Unlocked) - /)).toHaveCount(0)
  // The body's own button, under the widget's own token, as in the widget.
  await focus.getByLabel('Text to echo').fill('zorbulon')
  await focus.getByRole('button', { name: 'Echo' }).click()
  await expect(focus.locator('p[aria-live]')).toContainText('zorbulon')
  // The portal's page (#468): the pop-out moves the body onto the hub screen's plate and back,
  // keeping it (outside the app the page moves itself, as the shell would move the window).
  await focus.getByRole('button', { name: 'Open the full page' }).click()
  const onPage = focus.locator('[data-place="page"]')
  await expect(onPage).toBeVisible()
  expect(await onPage.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(
    /^rgb\(\d+, \d+, \d+\)$/,
  )
  await expect(focus.locator('p[aria-live]')).toContainText('zorbulon')
  await focus.screenshot({ path: testInfo.outputPath('focus-on-page.png') })
  await focus.getByRole('button', { name: 'Back to the ring' }).click()
  await expect(focus.locator('[data-place="ring"]')).toBeVisible()
  await expect(focus.locator('p[aria-live]')).toContainText('zorbulon')
  // The window closes on the key going down, before the press finishes.
  const closed = focus.waitForEvent('close')
  await focus.keyboard.press('Escape').catch(() => undefined)
  await closed
  expect(focus.isClosed()).toBe(true)
  // The shell closes the view and the ring goes back to idle.
  await rects(null)
  await expect(gate).toHaveAttribute('data-entered', 'false')
  expect((await gate.boundingBox())?.width).toBe(400)
})

test('the gate opens the hub on its own screen, every page works, and Escape or the close control leaves (ADR-0031)', async ({
  page,
  context,
}) => {
  await page.goto('/scene.html')
  const orbs = page.locator('button[aria-pressed]')
  await expect(orbs.first()).toBeVisible()
  const before = await orbs.count()
  // The hub screen's window gets the same boot the fixture gave this one.
  const boot = await page.evaluate(() => (window as { __WB__?: unknown }).__WB__)
  await context.addInitScript((b) => {
    ;(window as { __WB__?: unknown }).__WB__ = b
  }, boot)
  // A slot chosen first, so leaving can show the same slots (#395).
  const setup = await context.newPage()
  await setup.goto('/hub.html#/desktop')
  const card = setup.getByRole('region', { name: 'Glance slots' })
  await card
    .getByRole('listitem', { name: 'Slot 1' })
    .getByRole('button', { name: 'Change' })
    .click()
  await card.getByRole('combobox', { name: 'Portal' }).selectOption('example')
  await card.getByRole('combobox', { name: 'View' }).selectOption('next')
  await card.getByRole('button', { name: 'Apply' }).click()
  await expect(card.getByRole('listitem', { name: 'Slot 1' })).toContainText('Example · Next chore')
  await setup.close()
  // Outside the app the slot rail draws once rects arrive as the shell sends them.
  const slots = async () => {
    await expect(async () => {
      await page.evaluate((n) => {
        const box = (x: number, y: number, width: number, height: number) => ({
          x,
          y,
          width,
          height,
        })
        const gate = box(0, 200, 620, 620)
        const slotRects = [0, 1, 2].map((i) => box(24 + i * 380, 24, 356, 120))
        // One rect per orb on the belt, so the belt stays as it was.
        const orbRects = Array.from({ length: n }, (_, i) => box(20 + i * 80, 120, 72, 72))
        const detail = { gate, entered: gate, orbs: orbRects, slots: slotRects }
        window.dispatchEvent(
          new CustomEvent('wb:scene', { detail: { ...detail, focusOpen: null, hubOpen: false } }),
        )
      }, before)
      await expect(page.locator('[data-slot="1"]')).toContainText('Polish the Zorbulon', {
        timeout: 500,
      })
    }).toPass({ timeout: 15_000 })
    await expect(page.locator('[data-slot="2"]')).toContainText('Choose in the hub')
  }
  await slots()
  // Outside the app the scene opens the hub screen's page in a window of its own.
  await page.keyboard.press('Tab')
  const [hub] = await Promise.all([context.waitForEvent('page'), page.keyboard.press('Enter')])
  expect(new URL(hub.url()).hash).toBe('#/portals?scene=1')
  await expect(hub.getByRole('heading', { name: 'Overlord Watchtower' })).toBeVisible()
  // A rectangular, opaque panel with the pages in the plain hub's layout, not a circle's column.
  const panel = await hub.locator('[data-scene]').evaluate((el) => {
    const s = getComputedStyle(el)
    return { radius: s.borderRadius, bg: s.backgroundColor, padding: s.paddingTop }
  })
  expect(panel.radius).not.toBe('50%')
  expect(panel.bg).toMatch(/^rgb\(/)
  expect(panel.padding).toBe('0px')
  const nav = hub.getByRole('navigation', { name: 'Hub pages' })
  // The keyboard lands on the hub's navigation.
  await expect(nav.getByRole('link', { name: 'Portals' })).toBeFocused()
  for (const label of [
    'Desktop',
    /^Automations/,
    'Silas',
    'Usage',
    'Settings',
    'System',
    'Portals',
  ]) {
    const link = nav.getByRole('link', { name: label })
    await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
    expect(new URL(hub.url()).hash).toMatch(/\?scene=1$/)
  }
  await nav.getByRole('link', { name: 'Settings' }).click()
  await hub.getByLabel('Time zone').fill('Etc/UTC')
  await hub.getByRole('button', { name: 'Save' }).click()
  await expect(hub.getByText('Saved.')).toBeVisible()
  // Escape leaves: the hub's window closes, and the scene's belt is as it was.
  await nav.getByRole('link', { name: 'Settings' }).focus()
  const closed = hub.waitForEvent('close')
  await hub.keyboard.press('Escape').catch(() => undefined)
  await closed
  await expect(orbs).toHaveCount(before)
  await expect(page.getByRole('region', { name: 'The gate' })).toBeVisible()
  await slots()
  // Opened again by its control, the close control leaves too.
  const [again] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button', { name: 'Open the hub' }).click(),
  ])
  const shut = again.waitForEvent('close')
  await again.getByRole('button', { name: 'Leave the hub' }).click()
  await shut
  await expect(orbs).toHaveCount(before)
})

test('an unknown widget says so', async ({ page }) => {
  await page.goto('/widget.html#/nope')
  await expect(page.getByRole('alert')).toContainText('No widget called')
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
  // The Assistant tab's old address lands on the Silas page (#613).
  await page.goto('/hub.html#/assistant')
  await expect(page.getByLabel('System prompt')).toContainText('You are Silas, ')
  expect(new URL(page.url()).hash).toBe('#/silas')
  await expect(page.getByRole('region', { name: 'Telegram' })).toContainText(
    'Switched with cli telegram enable and disable.',
  )
  // The Alerts card read core's delivery settings (#209), so its fields are there.
  await expect(page.getByRole('switch', { name: 'Quiet hours' })).toBeVisible()
  await expect(page.getByLabel('Most alerts an hour')).toBeVisible()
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
    'No experiments waiting for your yes.',
  )
})

test('core serves the pages, never cached and under a strict policy', async ({ page }) => {
  const res = await page.goto('/widget.html#/example')
  expect(res?.status()).toBe(200)
  expect(res?.headers()['cache-control']).toBe('no-cache')
  // The widget runs under it: scripts and connections to this core only.
  expect(res?.headers()['content-security-policy']).toContain("script-src 'self'")
  await expect(page.getByRole('region', { name: 'Example' })).toBeVisible()
})
