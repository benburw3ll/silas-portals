// The console's pane (#699, docs/design/desktop-console.md section 8): a portal's body at
// widget.html#/<plugin>?view=focus&place=pane, as the shell opens it there (#695), in a window the
// pane's size. A rectangle on the console's surface: the console family, no plate and no disc, as
// wide as the pane, scrolling inside it and never sideways.
import { expect, test } from './fixtures.ts'

/** The console's pane at full width, as the shell places it inside the panel's 1 px border. */
const PANE = { width: 655, height: 588 }

for (const plugin of ['example', 'weight']) {
  test(`a body in the console's pane is a rectangle as wide as the pane: ${plugin}`, async ({
    page,
  }) => {
    await page.setViewportSize(PANE)
    await page.goto(`/widget.html#/${plugin}?view=focus&place=pane`)
    const pane = page.locator('[data-place="pane"]')
    await expect(pane).toBeVisible()
    await expect(page.getByRole('button', { name: /^Close / })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open the full page' })).toBeVisible()
    const look = await pane.evaluate((el) => {
      const box = el.firstElementChild
      const frame = el.querySelector('[data-wb-family]')
      const section = frame?.querySelector('section')
      if (!(box instanceof HTMLElement) || frame === null || !(section instanceof HTMLElement)) {
        return null
      }
      const s = getComputedStyle(section)
      return {
        place: getComputedStyle(el).backgroundColor,
        radius: getComputedStyle(el).borderRadius,
        family: frame.getAttribute('data-wb-family'),
        plate: [s.backgroundColor, s.borderTopColor, s.boxShadow, s.borderTopLeftRadius],
        sideways: box.scrollWidth - box.clientWidth,
        scrolls: getComputedStyle(box).overflowY,
        room: box.clientWidth - section.getBoundingClientRect().width,
      }
    })
    // The scene page's panel is the surface: the wrapper and the frame paint none of their own.
    expect(look?.place).toBe('rgba(0, 0, 0, 0)')
    expect(look?.radius).toBe('0px')
    expect(look?.family).toBe('console')
    expect(look?.plate).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'none', '0px'])
    // As wide as the pane less its padding, scrolling inside it, never sideways.
    expect(look?.sideways).toBeLessThanOrEqual(0)
    expect(look?.scrolls).toBe('auto')
    expect(look?.room).toBe(40)
    if (plugin === 'weight') {
      // #750: the chart follows the pane. The sparkline's box is the figure's less the axis
      // column (40 px), so its last point ends above its last date at the right edge.
      const spark = pane.locator('figure svg')
      await expect
        .poll(async () =>
          spark.evaluate((svg) => {
            const figure = svg.closest('figure')
            if (figure === null) return null
            const box = svg.getBoundingClientRect().width
            return figure.getBoundingClientRect().width - box
          }),
        )
        .toBeLessThanOrEqual(41)
      expect(await spark.evaluate((svg) => svg.getBoundingClientRect().width)).toBeGreaterThan(500)
    }
    // A long subtitle ends in an ellipsis: the body measures no wider than the pane, so the shell
    // keeps it there (the shell moves a body measured wider to the outside stage).
    const long = await pane.evaluate((el) => {
      const box = el.firstElementChild
      const subtitle = el.querySelector('header h1 + p')
      if (!(box instanceof HTMLElement) || subtitle === null) return null
      subtitle.textContent = 'Zorbulon '.repeat(60)
      const measure = box.firstElementChild?.getBoundingClientRect().width ?? Infinity
      return { over: measure - box.clientWidth, sideways: box.scrollWidth - box.clientWidth }
    })
    expect(long?.over).toBeLessThanOrEqual(0)
    expect(long?.sideways).toBeLessThanOrEqual(0)
  })
}

test("a body moves out of the console's pane to its page and back, keeping its state", async ({
  page,
}) => {
  await page.setViewportSize(PANE)
  await page.goto('/widget.html#/example?view=focus&place=pane')
  const pane = page.locator('[data-place="pane"]')
  await expect(pane).toBeVisible()
  await page.getByLabel('Text to echo').fill('zorbulon')
  await page.getByRole('button', { name: 'Echo' }).click()
  await expect(page.locator('p[aria-live]')).toContainText('zorbulon')
  // Outside the app the page moves itself, as the shell moves the window.
  await page.getByRole('button', { name: 'Open the full page' }).click()
  await expect(page.locator('[data-place="page"]')).toBeVisible()
  await page.getByRole('button', { name: 'Back to the console' }).click()
  await expect(pane).toBeVisible()
  await expect(page.locator('p[aria-live]')).toContainText('zorbulon')
})
