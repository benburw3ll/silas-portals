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
  await widget.getByLabel('Text to echo').fill('smoke')
  await widget.getByRole('button', { name: 'Echo' }).click()
  await expect(widget).toContainText('smoke smoke')
  await expect(widget.getByRole('region', { name: 'Last echo' })).toContainText('11')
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
