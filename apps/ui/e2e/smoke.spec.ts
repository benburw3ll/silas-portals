import { expect, test } from '@playwright/test'

test('the hub shows AI spend against the caps from core', async ({ page }) => {
  await page.goto('/hub.html#/usage')
  const caps = page.getByRole('region', { name: 'AI caps' })
  await expect(caps).toContainText('$0.00 of $1.00')
  await expect(caps.getByRole('meter', { name: 'Today' })).toHaveAttribute('aria-valuenow', '100')
})

test('the hub lists what core loaded', async ({ page }) => {
  await page.goto('/hub.html')
  await expect(page.getByRole('region', { name: 'Plugins' })).toContainText('example')
  await expect(page.getByRole('region', { name: 'Scheduled jobs' })).toContainText('core.backup')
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

  // Empty means the default again, which the field then shows as its placeholder: a dev home's
  // own exports folder, never Documents.
  await page.getByLabel(/Export folders/).fill('')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel(/Export folders/)).toHaveValue('')
  await expect(page.getByLabel(/Export folders/)).toHaveAttribute(
    'placeholder',
    /\.e2e-home[\\/]exports$/,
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
  await expect(page.getByRole('heading', { name: 'WidgetButler design system' })).toBeVisible()
})

test('the Assistant tab shows the exact prompt, and “Try it” answers through core', async ({
  page,
}) => {
  await page.goto('/hub.html#/assistant')
  await expect(page.getByLabel('System prompt')).toContainText('personal assistant in WidgetButler')
  await expect(page.getByRole('region', { name: 'Telegram' })).toContainText(
    'Off: v0.1 runs the bot',
  )
  // The dev core answers with the fake AI client, so nothing is spent.
  await page.getByLabel('Message to the assistant').fill('Hello?')
  await page.getByRole('button', { name: 'Ask' }).click()
  await expect(page.getByRole('region', { name: 'Answer' })).toContainText('This is a fake reply.')
})
