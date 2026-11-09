import { expect, test } from './fixtures.ts'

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
  await page.goto('/hub.html')
  await expect(page.getByRole('region', { name: 'Plugins' })).toContainText('example')
  await expect(page.getByRole('region', { name: 'Scheduled jobs' })).toContainText('core.backup')
  await expect(page.getByRole('heading', { name: 'Dock' })).toBeVisible()
  // Core runs from source here, so its build is "dev"; a staged build shows its commit.
  await expect(page.getByRole('banner')).toContainText('build dev')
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
  const orb = page.getByRole('button', { name: /^Example\b/, pressed: false })
  await expect(orb).toBeVisible()
  // The entry control is the first stop for the keyboard.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Open the hub' })).toBeFocused()

  // Unequipped in the hub: the scene follows on core.sceneChanged, and a reload keeps it.
  // A second window with the same boot the fixture gave this one.
  const boot = await page.evaluate(() => (window as { __WB__?: unknown }).__WB__)
  const hub = await context.newPage()
  await hub.addInitScript((b) => {
    ;(window as { __WB__?: unknown }).__WB__ = b
  }, boot)
  await hub.goto('/hub.html#/widgets')
  await hub.getByRole('button', { name: 'Unequip Example' }).click()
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
      inGate: false,
    }
    window.dispatchEvent(new CustomEvent('wb:scene', { detail }))
  })
  // The orbs are the buttons that say whether their focus view is open.
  await expect(page.locator('button[aria-pressed]')).toHaveCount(2)
})

test('an unknown widget says so', async ({ page }) => {
  await page.goto('/widget.html#/nope')
  await expect(page.getByRole('alert')).toContainText('No widget called')
})

test('the design gallery is in the hub', async ({ page }) => {
  await page.goto('/hub.html#/gallery')
  await expect(page.getByRole('heading', { name: 'Silas Portals design system' })).toBeVisible()
})

test('the Assistant tab shows the exact prompt, and “Try it” answers through core', async ({
  page,
}) => {
  await page.goto('/hub.html#/assistant')
  await expect(page.getByLabel('System prompt')).toContainText('You are Silas, ')
  // A fresh home has no proposals, so the inbox says so (#148).
  await expect(page.getByRole('region', { name: 'Inbox' })).toContainText(
    'No experiments waiting for your yes.',
  )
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
})

test('core serves the pages, never cached and under a strict policy', async ({ page }) => {
  const res = await page.goto('/widget.html#/example')
  expect(res?.status()).toBe(200)
  expect(res?.headers()['cache-control']).toBe('no-cache')
  // The widget runs under it: scripts and connections to this core only.
  expect(res?.headers()['content-security-policy']).toContain("script-src 'self'")
  await expect(page.getByRole('region', { name: 'Example' })).toBeVisible()
})
