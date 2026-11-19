// The console gate style (#697) on the scene page, with no shell: core's setting says `console`,
// so the page places the console by the shell's rule and keeps its own open state. The style goes
// back to what it was afterwards, for the other specs on this core.
import { expect, test } from './fixtures.ts'

test('the scene page draws the console in its style: strip, rail and summary, and Escape closes it', async ({
  page,
  baseURL,
}) => {
  const headers = {
    authorization: `Bearer ${process.env.SILAS_E2E_TOKEN ?? ''}`,
    'content-type': 'application/json',
  }
  const scene = await fetch(`${baseURL ?? ''}/v1/layout/scene`, { headers })
  const was = ((await scene.json()) as { scene: { gate: { style: string } } }).scene.gate.style
  const gate = (style: string) =>
    fetch(`${baseURL ?? ''}/v1/layout/scene/gate`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ style }),
    })
  expect((await gate('console')).ok).toBe(true)
  try {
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
    await expect(page.getByRole('region', { name: 'Overview' })).toContainText('Wants something')
    // Up and Down move between the rows.
    await rail.getByRole('button').first().focus()
    await page.keyboard.press('ArrowDown')
    await expect(rail.getByRole('button').nth(1)).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(rail).toHaveCount(0)
  } finally {
    await gate(was)
  }
})
