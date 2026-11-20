// The To-do portal end to end (#943): its body against the run's dev core, on the fresh e2e home.
// One line of quick add puts a task on the Now card; Start runs core's timer on it; Done marks it
// done and leaves a block on today's trail. The tests run in order: the second reads the first's
// day, and a fresh home has no to-do yet.
import { expect, test } from './fixtures.ts'

/** The quick add input, by its example line. */
const QUICK_ADD = 'sort the mail 15m #home'

/** The timer's end, "until 14:35" (some locales write 14.35). */
const UNTIL = /^until \d{1,2}[:.]\d{2}$/

test.describe.configure({ mode: 'serial' })

test('a task added in one line runs on the timer and is done', async ({ page }) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  const now = widget.getByRole('region', { name: 'Now', exact: true })
  await expect(now).toContainText(/Nothing on the bench\.\s*Add one line to start\./)

  const quick = widget.getByPlaceholder(QUICK_ADD)
  await quick.fill('water the plants 10m #home')
  await quick.press('Enter')

  // The rotation's pick: the one task, with its 10-minute block, a 5-minute start and a way out.
  await expect(now.getByRole('heading', { name: 'water the plants' })).toBeVisible()
  await expect(now.getByRole('button', { name: 'Just 5 min' })).toBeVisible()
  await expect(now.getByRole('button', { name: 'Not now' })).toBeVisible()
  await now.getByRole('button', { name: 'Start 10 min' }).click()

  // Core's timer: a countdown from 10:00, when it ends, and the moves while it runs.
  await expect(now.getByRole('timer')).toHaveText(/^(10:00|09:[0-5]\d)$/)
  const until = now.getByText(UNTIL)
  await expect(until).toBeVisible()
  await expect(now.getByRole('button', { name: 'Stop here' })).toBeVisible()
  const before = (await until.textContent()) ?? ''
  await now.getByRole('button', { name: '+5 min' }).click()
  await expect(until).not.toHaveText(before)

  await now.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(now.getByRole('timer')).toHaveCount(0)
  await expect(now.getByRole('heading', { name: 'water the plants' })).toHaveCount(0)
  // The block is on today's trail, done.
  const trail = widget
    .getByRole('list', { name: "Today's blocks" })
    .getByRole('img', { name: /\bdone$/ })
  await expect(trail.or(widget.getByText(/\b1 done\b/)).first()).toBeVisible()
})

test('a task with no minutes takes the default block, and Stop here keeps it', async ({ page }) => {
  await page.goto('/widget.html#/todo')
  const widget = page.getByRole('region', { name: 'To-do' })
  const now = widget.getByRole('region', { name: 'Now', exact: true })
  const quick = widget.getByPlaceholder(QUICK_ADD)
  await quick.fill('fold the laundry #home')
  await quick.press('Enter')

  // No minutes and an area with none: the owner's default block, 15 minutes on a fresh home.
  await expect(now.getByRole('heading', { name: 'fold the laundry' })).toBeVisible()
  await now.getByRole('button', { name: 'Start 15 min' }).click()
  await expect(now.getByRole('timer')).toHaveText(/^(15:00|14:[0-5]\d)$/)

  // Stopping is no failure: the task stays open and comes round again.
  await now.getByRole('button', { name: 'Stop here' }).click()
  await expect(now.getByRole('timer')).toHaveCount(0)
  await expect(now.getByRole('heading', { name: 'fold the laundry' })).toBeVisible()
  await expect(now.getByRole('button', { name: 'Start 15 min' })).toBeVisible()
  await expect(
    widget.getByRole('list', { name: "Today's blocks" }).getByRole('img', { name: /\bstopped$/ }),
  ).toBeVisible()
})
