// The console's pane (#699, docs/design/desktop-console.md section 8): a portal's body at
// widget.html#/<plugin>?view=focus&place=pane, as the shell opens it there (#695), in a window the
// pane's size. A rectangle on the console's surface: the console family, no plate and no disc, as
// wide as the pane, scrolling inside it and never sideways.
import { expect, test } from './fixtures.ts'

/** The console's pane at full width, as the shell places it inside the panel's 1 px border. */
const PANE = { width: 655, height: 588 }

for (const plugin of ['example', 'weight', 'todo']) {
  test(`a body in the console's pane is a rectangle as wide as the pane: ${plugin}`, async ({
    page,
  }) => {
    await page.setViewportSize(PANE)
    await page.goto(`/widget.html#/${plugin}?view=focus&place=pane`)
    const pane = page.locator('[data-place="pane"]')
    await expect(pane).toBeVisible()
    await expect(page.getByRole('button', { name: /^Close / })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Expand' })).toBeVisible()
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
    // A long subtitle ends in an ellipsis: the body measures no wider than the pane, so it never
    // scrolls sideways for a title (ADR-0069: a wider body scrolls inside the pane).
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

// Weight's chart (#750): drawn at its box's width, so its line spans its first and last days in
// the pane and in a kept window alike, each filling its window's width (ADR-0069).
for (const [place, where, size] of [
  ['pane', 'the pane', PANE],
  ['kept', 'a kept window', { width: 656, height: 632 }],
] as const) {
  test(`Weight's chart spans its days in ${where}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto(`/widget.html#/weight?view=focus&place=${place}`)
    const chart = page.getByRole('img', { name: /^Weight, last 30 days/ })
    await expect(chart).toBeVisible()
    const edges = await chart.evaluate((svg) => {
      const days = svg.closest('figure')?.querySelector('figcaption')?.getBoundingClientRect()
      const line = svg.getBoundingClientRect()
      return days === undefined
        ? null
        : { left: line.left - days.left, right: days.right - line.right, width: line.width }
    })
    expect(Math.abs(edges?.left ?? Infinity)).toBeLessThanOrEqual(1)
    expect(Math.abs(edges?.right ?? Infinity)).toBeLessThanOrEqual(1)
    expect(edges?.width).toBeGreaterThan(500)
  })
}

test("Weight's chart follows the pane narrowing, and never holds the body wider", async ({
  page,
}) => {
  await page.setViewportSize(PANE)
  await page.goto('/widget.html#/weight?view=focus&place=pane')
  const chart = page.getByRole('img', { name: /^Weight, last 30 days/ })
  await expect(chart).toBeVisible()
  const wide = (await chart.boundingBox())?.width ?? 0
  await page.setViewportSize({ width: 520, height: PANE.height })
  await expect.poll(async () => (await chart.boundingBox())?.width ?? 0).toBeLessThan(wide - 100)
  // The drawn chart is no part of the body's narrowest width, which the shell hears.
  const fit = await page.locator('[data-place="pane"]').evaluate((el) => {
    const box = el.firstElementChild
    const measure = box?.firstElementChild?.getBoundingClientRect().width ?? Infinity
    return box instanceof HTMLElement ? measure - box.clientWidth : Infinity
  })
  expect(fit).toBeLessThanOrEqual(0)
})

test("a body expands and shrinks in the console's pane, keeping its state (ADR-0069)", async ({
  page,
}) => {
  await page.setViewportSize(PANE)
  await page.goto('/widget.html#/example?view=focus&place=pane')
  const pane = page.locator('[data-place="pane"]')
  await expect(pane).toBeVisible()
  await page.getByLabel('Text to echo').fill('zorbulon')
  await page.getByRole('button', { name: 'Echo' }).click()
  await expect(page.locator('p[aria-live]')).toContainText('zorbulon')
  // Outside the app the page moves itself, as the shell grows the console round the window.
  await page.getByRole('button', { name: 'Expand' }).click()
  await expect(page.locator('[data-place="grown"]')).toBeVisible()
  const shrink = page.getByRole('button', { name: 'Shrink' })
  await expect(shrink).toHaveAttribute('aria-pressed', 'true')
  await shrink.click()
  await expect(pane).toBeVisible()
  await expect(page.locator('p[aria-live]')).toContainText('zorbulon')
})
