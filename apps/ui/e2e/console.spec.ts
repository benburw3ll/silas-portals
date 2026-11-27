// The console (#697) on the scene page, with no shell: the only desktop (ADR-0039), whatever the
// home saved, so the page places the console by the shell's rule and keeps its own open state.
import { expect, test } from './fixtures.ts'

test('the scene page draws the console: strip, rail and summary, and Escape closes it', async ({
  page,
}) => {
  await page.goto('/scene.html')
  const strip = page.getByRole('region', { name: 'The console' })
  await expect(strip).toBeVisible()
  await expect(page.getByRole('region', { name: 'The gate' })).toHaveCount(0)
  await expect(strip.getByRole('status')).toHaveText(/^(\d+ RED|\d+ WAITING|ALL CLEAR)$/)
  await expect(page.locator('[data-wb-family="console"]')).toHaveCount(1)
  // Closed, the strip alone; the hub's control is a labelled button in it.
  const rail = page.getByRole('navigation', { name: 'Portals' })
  await expect(rail).toHaveCount(0)
  await expect(strip.getByRole('button', { name: 'Open the hub' })).toBeVisible()

  await strip.getByRole('button', { name: 'Open the console' }).click()
  await expect(rail.getByRole('button', { name: /^Example/ })).toBeVisible()
  // The rows scroll; the foot (Overview) stays whole inside the rail.
  const rows = rail.locator('[data-rows]')
  expect(await rows.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
  const foot = await rail.evaluate((nav) => {
    const r = nav.getBoundingClientRect()
    const f = nav.querySelector(':scope > button')?.getBoundingClientRect()
    return f !== undefined && f.top >= r.top && f.bottom <= r.bottom && f.right <= r.right
  })
  expect(foot).toBe(true)
  // #749: no row and none of its parts scrolls sideways: the name is whole, the value fits.
  const cut = await rail.evaluate((nav) =>
    [...nav.querySelectorAll<HTMLElement>('button')]
      .filter(
        (row) =>
          row.scrollWidth > row.clientWidth ||
          [...row.querySelectorAll<HTMLElement>(':scope > span')].some(
            (part) => part.scrollWidth > part.clientWidth,
          ),
      )
      .map((row) => row.textContent),
  )
  expect(cut).toEqual([])
  await expect(page.getByRole('region', { name: 'Overview' })).toContainText('Wants something')
  // Up and Down move between the rows.
  await rail.getByRole('button').first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(rail.getByRole('button').nth(1)).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(rail).toHaveCount(0)
})

test('the console opens the hub on its own screen, every page works, and Escape or the close control leaves (ADR-0031)', async ({
  page,
  context,
}) => {
  await page.goto('/scene.html')
  const strip = page.getByRole('region', { name: 'The console' })
  await expect(strip).toBeVisible()
  // The hub screen's window gets the same boot the fixture gave this one.
  const boot = await page.evaluate(() => (window as { __WB__?: unknown }).__WB__)
  await context.addInitScript((b) => {
    ;(window as { __WB__?: unknown }).__WB__ = b
  }, boot)
  // Outside the app the scene opens the hub screen's page in a window of its own.
  const open = strip.getByRole('button', { name: 'Open the hub' })
  const [hub] = await Promise.all([context.waitForEvent('page'), open.click()])
  expect(new URL(hub.url()).hash).toBe('#/portals?scene=1')
  const nav = hub.getByRole('navigation', { name: 'Hub pages' })
  const pages = [
    'Desktop',
    /^Automations/,
    'Silas',
    'Memory',
    'Usage',
    'Settings',
    'System',
    'Portals',
  ]
  for (const label of pages) {
    const link = nav.getByRole('link', { name: label })
    await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
    expect(new URL(hub.url()).hash).toMatch(/\?scene=1$/)
  }
  // Escape leaves: the hub's window closes, and the console is as it was.
  await nav.getByRole('link', { name: 'Settings' }).focus()
  const closed = hub.waitForEvent('close')
  await hub.keyboard.press('Escape').catch(() => undefined)
  await closed
  await expect(strip).toBeVisible()
  // Opened again by its control, the close control leaves too.
  const [again] = await Promise.all([context.waitForEvent('page'), open.click()])
  // The click closes the page it is made on, so its own after-click wait may see the page gone
  // (#996): let that pass, and wait on the close itself, which still must happen.
  const shut = again.waitForEvent('close')
  const leave = again.getByRole('button', { name: 'Leave the hub' })
  await Promise.all([shut, leave.click().catch(() => undefined)])
  await expect(strip).toBeVisible()
})
