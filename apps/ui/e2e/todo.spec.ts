// The To-do portal end to end (#943): its body against the run's dev core, on the fresh e2e home.
// A task is added with a category made on the spot; Start timer runs core's timer on it; Task done
// marks it done and it shows in the numbers. The tests run in order: the second reads the first's
// day, and a fresh home has no to-do yet.
import { expect, test } from './fixtures.ts'

/** The timer's end, "until 14:35" (some locales write 14.35). */
const UNTIL = /^until \d{1,2}[:.]\d{2}$/

test.describe.configure({ mode: 'serial' })

test('a task added with a new category runs on the timer and is done', async ({ page }) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  const timer = widget.getByRole('region', { name: 'Timer', exact: true })
  await expect(timer).toContainText(/Nothing here yet\.\s*Add your first task above\./)

  // No category yet: the form asks for the first one's name, and Add waits for it.
  const add = widget.getByRole('button', { name: 'Add', exact: true })
  await widget.getByRole('textbox', { name: 'Task', exact: true }).fill('water the plants')
  await expect(add).toBeDisabled()
  await widget.getByRole('textbox', { name: 'New category name' }).fill('Home')
  await add.click()

  // Up next: the one task, with one way to start and one way past it.
  await expect(timer.getByRole('heading', { name: 'water the plants' })).toBeVisible()
  await expect(timer.getByRole('button', { name: 'Skip' })).toBeVisible()
  await timer.getByRole('button', { name: 'Start timer · 15 min' }).click()

  // Core's timer: a countdown from 15:00, when it ends, and the moves while it runs.
  await expect(timer.getByRole('timer')).toHaveText(/^(15:00|14:[0-5]\d)$/)
  const until = timer.getByText(UNTIL)
  await expect(until).toBeVisible()
  await expect(timer.getByRole('button', { name: 'Stop timer' })).toBeVisible()
  const before = (await until.textContent()) ?? ''
  await timer.getByRole('button', { name: '+5 min' }).click()
  await expect(until).not.toHaveText(before)

  await timer.getByRole('button', { name: 'Task done' }).click()
  await expect(timer.getByRole('timer')).toHaveCount(0)
  await expect(timer.getByRole('heading', { name: 'water the plants' })).toHaveCount(0)
  // It counts in the numbers, and is kept under Done and dropped.
  await expect(widget.getByRole('region', { name: 'Numbers' })).toContainText('1 done today')
  await widget.getByRole('button', { name: 'Done and dropped' }).click()
  await expect(widget.getByRole('button', { name: 'Put back: water the plants' })).toBeVisible()
})

test('the category made before is in the dropdown, and Stop timer keeps the task', async ({
  page,
}) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  const timer = widget.getByRole('region', { name: 'Timer', exact: true })
  await widget.getByRole('textbox', { name: 'Task', exact: true }).fill('fold the laundry')
  await widget.getByRole('combobox', { name: 'Category', exact: true }).selectOption({
    label: 'Home',
  })
  await widget.getByRole('button', { name: 'Add', exact: true }).click()

  await expect(timer.getByRole('heading', { name: 'fold the laundry' })).toBeVisible()
  await timer.getByRole('button', { name: 'Start timer · 15 min' }).click()
  await expect(timer.getByRole('timer')).toHaveText(/^(15:00|14:[0-5]\d)$/)

  // Stopping is no failure: the card says so, and the task stays open and comes round again.
  await timer.getByRole('button', { name: 'Stop timer' }).click()
  await expect(timer.getByRole('timer')).toHaveCount(0)
  await expect(timer.getByRole('status')).toHaveText('Timer stopped. The task stays on your list.')
  await expect(timer.getByRole('heading', { name: 'fold the laundry' })).toBeVisible()
  await expect(timer.getByRole('button', { name: 'Start timer · 15 min' })).toBeVisible()
})
