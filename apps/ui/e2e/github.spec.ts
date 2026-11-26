// GitHub's body fits the console (#1271, ADR-0069 decision 6): with long made-up titles, branches,
// summaries, lane and repository names (one of 98 characters), both views, Pulls and Board, and
// the token's set-up steps lay out in the console's pane with nothing wider than it, at the
// declared compact width too; grown at the room it asks for, Pulls sets the repositories side by
// side and Board widens its rail, and both span the pane. The shell hears the body's narrowest
// width (its min-content), so that is what is measured. GitHub is off in the e2e home and needs a
// token, so the room check (wide.spec.ts) never opens it: its answers are routed in here,
// synthetic data only, and nothing reaches GitHub or the dev core's GitHub.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
/** 190 characters, with spaces. */
const LONG =
  'Zorbulon quillet varnish: the lintwhistle ostrander reads every gadget twice, keeps the frobnicator in step with the wibble, and never plinks the zorb before the owner says so in the console'
/** 41 characters with no space: a branch, or a word no line can break. */
const BARE = 'feat/zorbulon-familysize-refill-code-2026'
const ACCOUNT = 'zorbulon-example-account'
const REPO = `${ACCOUNT}/a-rather-long-repository-name-for-the-synthetic-pane`
const OTHER = 'quillet-varnish-lintwhistle-ostrander/frobnicator-wibble-gadget'
/** 98 characters, about all GitHub allows. */
const LONGEST = `${ACCOUNT}/zorbulon-quillet-varnish-lintwhistle-ostrander-frobnicator-wibble-gadget-plinks-the-zorb-every-day`

const pull = (repo: string, number: number, over: Record<string, unknown> = {}) => ({
  number,
  title: `${LONG} (${String(number)})`,
  url: `https://github.com/${repo}/pull/${String(number)}`,
  branch: number % 2 === 0 ? BARE : `feat/${'zorbulon-quillet-'.repeat(8)}varnish`,
  draft: number % 3 === 0,
  author: 'example-bot',
  summary: LONG,
  checks: number % 2 === 0 ? 'failing' : 'running',
  openedAt: ago(30),
  updatedAt: ago(2),
  mergedAt: null,
  ...over,
})

const repo = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  url: `https://github.com/${name}`,
  runners: null,
  open: [],
  merged: [],
  ...over,
})

const status = {
  account: ACCOUNT,
  repos: [
    repo(REPO, {
      runners: { total: 6, online: 6, busy: 2 },
      open: [pull(REPO, 1284), pull(REPO, 1283), pull(REPO, 1281)],
      merged: [pull(REPO, 1280, { mergedAt: ago(3) })],
    }),
    repo(OTHER, {
      runners: { total: 2, online: 0, busy: 0 },
      open: [pull(OTHER, 77), pull(OTHER, 76, { draft: true })],
    }),
    repo(LONGEST),
  ],
  totals: { open: 5, failing: 2, merged: 1, runnersOnline: 6, runnersTotal: 8, runnersBusy: 2 },
  checkedAt: ago(0.1),
  error: null,
  callsLeft: 4812,
  tokenKind: 'classic',
  scopes: ['project', 'repo'],
  settings: { repos: [], cardLabel: 'milestone card', laneField: 'Lane', waitingStatus: 'Needs' },
}

const LANES = [
  { id: 'L1', name: 'Everyday', done: false, folded: false },
  {
    id: 'L2',
    name: 'Waiting on a decision from the owner before anything here moves on',
    done: false,
    folded: false,
  },
  { id: 'L3', name: 'Later', done: false, folded: true },
  { id: 'L4', name: 'Done', done: true, folded: true },
]
const card = (number: number, lane: string, over: Record<string, unknown> = {}) => ({
  number,
  code: `O${String(number - 100)}`,
  title: LONG,
  milestone: number - 100,
  lane,
  closed: 7,
  total: 12,
  waitsOnOwner: false,
  dueOn: null,
  ...over,
})
const cards = [
  card(900, 'L1', { code: null, title: 'Findings', milestone: null, closed: 0, total: 4 }),
  card(140, 'L1', { waitsOnOwner: true }),
  card(141, 'L1', { title: BARE, dueOn: ago(48) }),
  card(142, 'L2'),
  card(150, 'L3'),
  card(101, 'L4', { closed: 12 }),
]
const boards = {
  boards: [REPO, OTHER, LONGEST].map((name) => ({
    repo: name,
    lanes: LANES,
    cards,
    waitsOnOwner: true,
    error: null,
  })),
  access: 'ready',
  checkedAt: ago(0.1),
  error: null,
}
const issues = [
  ...Array.from({ length: 6 }, (_, i) => ({
    number: 1300 + i,
    title: i === 2 ? BARE : `${LONG} ${String(i)}`,
    open: true,
    openedAt: ago(24 * (i + 1)),
    waitsOnOwner: i === 1,
  })),
  { number: 1200, title: LONG, open: false, openedAt: ago(400), waitsOnOwner: false },
]
const view = (input: { repo: string; card?: number }) => ({
  repo: input.repo,
  lanes: LANES,
  cards: cards.filter((c) => input.card === undefined || c.number === input.card),
  milestones: [40, 41, 42, 50].map((n) => ({ number: n, code: `O${String(n)}`, title: LONG })),
  issues: input.card === undefined ? [] : issues,
  openIssues: input.card === undefined ? 0 : 9,
  closedIssues: input.card === undefined ? 0 : 1,
})

/** GitHub's manifest: `sizes.compact.width` and `sizes.wide` (plugins/github/manifest.ts). */
const COMPACT = 600
const WIDE = { width: 1024, height: 1000 }
/** The console's pane, as the shell places it inside the panel's 1 px border. */
const PANE = { width: 655, height: 588 }

interface Fit {
  /** How far the page scrolls sideways. */
  page: number
  /** How far the body's box scrolls sideways. */
  sideways: number
  /** The body's narrowest width: its min-content, as the shell hears it. */
  narrowest: number
  /** The share of the window's width the view's content spans. */
  share: number
}

/** In the page: how the body in `place` fits its window. */
function fitOf(place: Element): Fit | null {
  const box = place.firstElementChild
  const body = box?.firstElementChild
  const frame = place.querySelector('[data-wb-family] > section > div')
  if (!(box instanceof HTMLElement) || !(body instanceof HTMLElement) || frame === null) return null
  const was = body.style.cssText
  body.style.width = 'min-content'
  body.style.minWidth = '0'
  const narrowest = body.getBoundingClientRect().width
  body.style.cssText = was
  let left = Infinity
  let right = -Infinity
  for (const el of frame.querySelectorAll('[role="tabpanel"] *')) {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) continue
    left = Math.min(left, r.left)
    right = Math.max(right, r.right)
  }
  const width = document.documentElement.clientWidth
  return {
    page: document.documentElement.scrollWidth - window.innerWidth,
    sideways: box.scrollWidth - box.clientWidth,
    narrowest: Math.round(narrowest),
    share: Math.round(((Math.min(right, width) - Math.max(left, 0)) / width) * 100) / 100,
  }
}

/** GitHub's answers, or core's "not set up" for every read while no token is stored. */
async function answer(page: Page, token: boolean) {
  await page.route('**/v1/actions/github.*', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? ''
    if (!token && (name === 'github.status' || name === 'github.boards')) {
      const message = 'Store a GitHub token to watch your pull requests.'
      await route.fulfill({ status: 503, json: { error: 'not_set_up', message } })
      return
    }
    const input = (route.request().postDataJSON() ?? {}) as { repo: string; card?: number }
    const output =
      name === 'github.status'
        ? status
        : name === 'github.boards'
          ? boards
          : name === 'github.board'
            ? view(input)
            : undefined
    await (output === undefined ? route.continue() : route.fulfill({ json: { output } }))
  })
}

/** Opens GitHub's body in `place` and measures both views, every fold open. */
async function measure(page: Page, place: 'pane' | 'grown') {
  await answer(page, true)
  // A new document each time: the page reads its hash once, as the shell loads it.
  await page.goto('about:blank')
  await page.goto(`/widget.html#/github?view=focus&place=${place}`)
  const where = page.locator(`[data-place="${place}"]`)
  await page.getByRole('tab', { name: 'Pulls' }).click()
  await expect(where.locator('[data-pull="1284"]')).toBeVisible()
  await where.getByRole('button', { name: /Merged today/ }).click()
  await where.getByRole('button', { name: /Repositories/ }).click()
  const pulls = await where.evaluate(fitOf)
  const columns = await where
    .locator('[data-gh-repos]')
    .evaluateAll((els) => els.map((el) => getComputedStyle(el).gridTemplateColumns.split(' ')))
  await page.getByRole('tab', { name: /^Board/ }).click()
  await expect(where.locator('[data-issue="1300"]')).toBeVisible()
  await where.locator('[data-issue="1301"] button').click()
  await where.getByRole('button', { name: /^Closed/ }).click()
  const board = await where.evaluate(fitOf)
  return { pulls, board, columns: columns[0]?.length ?? 1 }
}

for (const width of [PANE.width, COMPACT]) {
  test(`GitHub's body with long titles fits the pane at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: PANE.height })
    const { pulls, board, columns } = await measure(page, 'pane')
    console.log(`GitHub in the pane at ${String(width)} px: ${JSON.stringify({ pulls, board })}`)
    expect(columns).toBe(1)
    for (const [v, fit] of Object.entries({ pulls, board })) {
      expect(fit?.page, v).toBeLessThanOrEqual(0)
      expect(fit?.sideways, v).toBeLessThanOrEqual(0)
      // Its narrowest is inside the compact width it declares, so it never scrolls sideways.
      expect(fit?.narrowest, v).toBeLessThanOrEqual(COMPACT)
    }
  })
}

test("GitHub's set-up steps fit the pane at the compact width", async ({ page }) => {
  await page.setViewportSize({ width: COMPACT, height: PANE.height })
  await answer(page, false)
  await page.goto('about:blank')
  await page.goto('/widget.html#/github?view=focus&place=pane')
  const where = page.locator('[data-place="pane"]')
  await expect(where.getByRole('button', { name: /Copy the line/ })).toBeVisible()
  const fit = await where.evaluate(fitOf)
  console.log(`GitHub's set-up at ${String(COMPACT)} px: ${JSON.stringify(fit)}`)
  expect(fit?.sideways).toBeLessThanOrEqual(0)
  expect(fit?.narrowest).toBeLessThanOrEqual(COMPACT)
})

test("GitHub's body grown sets its repositories side by side and spans the pane", async ({
  page,
}) => {
  await page.setViewportSize(WIDE)
  const { pulls, board, columns } = await measure(page, 'grown')
  console.log(`GitHub grown at ${String(WIDE.width)} px: ${JSON.stringify({ pulls, board })}`)
  expect(columns).toBe(2)
  for (const [v, fit] of Object.entries({ pulls, board })) {
    expect(fit?.page, v).toBeLessThanOrEqual(0)
    expect(fit?.sideways, v).toBeLessThanOrEqual(0)
    // No more than a third of the room it asks for stays empty.
    expect(fit?.share, v).toBeGreaterThanOrEqual(2 / 3)
  }
})
