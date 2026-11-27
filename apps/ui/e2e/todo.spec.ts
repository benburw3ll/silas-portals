// The To-do portal end to end (#1096, #1095): its body against the run's dev core, on the fresh
// e2e home. One line adds a task to today; its gold Start timer runs core's timer, shown in the
// strip; Done ticks it and it stays on today's list, ticked. The quick line sets a length and a
// category, and the same title again adds nothing; Stop here keeps a task; a task moved to the
// Backlog starts from there, by the timer in its moves; the arrows step to tomorrow and back. The tests run in order: each
// reads the one before's day, and a fresh home has no to-do yet.
import { expect, test } from './fixtures.ts'

/** The timer's end, "until 14:35" (some locales write 14.35). */
const UNTIL = /^until \d{1,2}[:.]\d{2}$/

test.describe.configure({ mode: 'serial' })

test('a task added on one line runs on the timer, and stays on today ticked once done', async ({
  page,
}) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  await expect(widget).toContainText('Nothing on the bench. Add one line to start.')

  // One line is enough: no category to pick first.
  const line = widget.getByRole('textbox', { name: 'Add a task' })
  await line.fill('water the plants')
  await line.press('Enter')
  await expect(line).toHaveValue('')

  // Today's first open row carries the gold start, with its length.
  const row = widget.locator('[data-task]', { hasText: 'water the plants' })
  await row.getByRole('button', { name: 'Start timer · 15 min' }).click()

  // Core's timer, in the strip: a countdown from 15:00, when it ends, and the moves.
  const timer = widget.getByRole('region', { name: 'Timer', exact: true })
  await expect(timer.getByRole('timer')).toHaveText(/^(15:00|14:[0-5]\d)$/)
  const until = timer.getByText(UNTIL)
  await expect(until).toBeVisible()
  await expect(timer.getByRole('button', { name: 'Stop here' })).toBeVisible()
  const before = (await until.textContent()) ?? ''
  await timer.getByRole('button', { name: '+5 min' }).click()
  await expect(until).not.toHaveText(before)

  await timer.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(widget.getByRole('timer')).toHaveCount(0)
  // Ticked, and still on today's list until the day ends.
  await expect(row.getByRole('checkbox', { name: 'Done: water the plants' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  // It counts in the numbers, and is kept under Done and dropped.
  await widget.getByRole('button', { name: 'Numbers' }).click()
  await expect(widget.getByRole('region', { name: 'Counts' })).toContainText('Done today1')
  await widget.getByRole('button', { name: 'Done and dropped' }).click()
  await expect(widget.getByRole('button', { name: 'Put back: water the plants' })).toBeVisible()
})

test('Stop here keeps the task; one moved to the Backlog starts from there', async ({ page }) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  const line = widget.getByRole('textbox', { name: 'Add a task' })
  // The quick line, as Telegram reads it: a 10-minute task in a category made on the spot.
  await line.fill('fold the laundry 10m #Home')
  await line.press('Enter')

  const row = widget.locator('[data-task]', { hasText: 'fold the laundry' })
  await row.getByRole('button', { name: 'Start timer · 10 min' }).click()
  const timer = widget.getByRole('region', { name: 'Timer', exact: true })
  await expect(timer.getByRole('timer')).toHaveText(/^(10:00|09:[0-5]\d)$/)
  await expect(timer).toContainText('Home')

  // Stopping is no failure: the strip says so, and the task keeps its gold start.
  await timer.getByRole('button', { name: 'Stop here' }).click()
  await expect(timer.getByRole('timer')).toHaveCount(0)
  await expect(timer.getByRole('status')).toHaveText('Timer stopped. It stays on the list.')
  await expect(row.getByRole('button', { name: 'Start timer · 10 min' })).toBeVisible()

  // The same title again adds nothing, and says so.
  await line.fill('fold the laundry')
  await line.press('Enter')
  await expect(
    widget.getByText('"fold the laundry" is already on the list, on today.'),
  ).toBeVisible()
  await expect(widget.locator('[data-task]', { hasText: 'fold the laundry' })).toHaveCount(1)

  // Into the Backlog from its row, and started from there by its moves' timer.
  await row.getByRole('button', { name: 'More for fold the laundry' }).click()
  await row.getByRole('button', { name: 'Backlog', exact: true }).click()
  const backlog = widget.getByRole('region', { name: 'Backlog', exact: true })
  const later = backlog.locator('[data-task]', { hasText: 'fold the laundry' })
  await later.getByRole('button', { name: 'More for fold the laundry' }).click()
  const wheel = later.getByRole('listbox', { name: 'Timer length, minutes' })
  await expect(wheel.getByRole('option', { selected: true })).toHaveText('10')
  await later.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(widget.getByRole('timer')).toHaveText(/^(10:00|09:[0-5]\d)$/)
  await widget.getByRole('button', { name: 'Stop here' }).click()
  await expect(widget.getByRole('timer')).toHaveCount(0)
})

test('the arrows step to tomorrow and back to today', async ({ page }) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  const title = widget.locator('[data-day-title]')
  await expect(title).toHaveText(/^Today/)
  await widget.getByRole('button', { name: 'Next day' }).click()
  await expect(title).toHaveText(/^Tomorrow/)
  await expect(widget).toContainText('Nothing planned.')
  await widget.getByRole('button', { name: 'Back to today' }).click()
  await expect(title).toHaveText(/^Today/)
  await expect(widget.locator('[data-task]', { hasText: 'water the plants' })).toBeVisible()
})
