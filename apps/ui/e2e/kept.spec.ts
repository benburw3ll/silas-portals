// A body kept open beside the console (#700, docs/design/desktop-console.md section 9): the
// place `kept` as the shell opens it (widget.html#/<plugin>?view=focus&place=kept), the "Keep
// open" control in the pane, and the hub's "Keep open on the desktop" on a portal's page. With
// SILAS_E2E_SHOTS set, each is captured for the lead's look.
import { expect, test } from './fixtures.ts'

const shots = process.env.SILAS_E2E_SHOTS

test('a kept body is a console plate with "Let go" pressed and no close', async ({ page }) => {
  await page.setViewportSize({ width: 656, height: 632 })
  await page.goto('/widget.html#/weight?view=focus&place=kept')
  const kept = page.locator('[data-place="kept"]')
  await expect(kept).toBeVisible()
  const go = page.getByRole('button', { name: 'Let go' })
  await expect(go).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /^Close / })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open the full page' })).toHaveCount(0)
  await expect(kept.locator('[data-wb-family]').first()).toHaveAttribute(
    'data-wb-family',
    'console',
  )
  if (shots !== undefined) await page.screenshot({ path: `${shots}/700-kept-weight.png` })
})

test('a body in the pane offers "Keep open", not pressed', async ({ page }) => {
  await page.setViewportSize({ width: 655, height: 588 })
  await page.goto('/widget.html#/weight?view=focus&place=pane')
  await expect(page.locator('[data-place="pane"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Keep open' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  if (shots !== undefined) await page.screenshot({ path: `${shots}/700-pane-keep.png` })
})

test('the hub keeps a portal open on the desktop and lets it go', async ({ page }) => {
  await page.goto('/hub.html#/portals/weight')
  const desk = page.getByRole('region', { name: 'On the desktop' })
  const keep = desk.getByRole('switch', { name: 'Keep open on the desktop' })
  await expect(keep).toHaveAttribute('aria-checked', 'false')
  await expect(desk.getByText(/Applies in the console/)).toBeVisible()
  await keep.click()
  await expect(keep).toHaveAttribute('aria-checked', 'true')
  if (shots !== undefined) await desk.screenshot({ path: `${shots}/700-hub-toggle.png` })
  await keep.click()
  await expect(keep).toHaveAttribute('aria-checked', 'false')
})
