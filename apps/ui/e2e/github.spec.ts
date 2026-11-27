// GitHub's body fits the console (#1271, ADR-0069 decision 6): with long made-up titles, branches,
// summaries, lane and repository names (one of 98 characters), both views, Pulls and Board, and
// the token's set-up steps lay out in the console's pane with nothing wider than it, at the
// declared compact width too; grown at the room it asks for, Pulls sets the repositories side by
// side, and both span the pane. Board is a column per lane (#1305): in the grown console on a
// portrait screen (951 px) every lane shows with no sideways scroll, and in the 655 px pane the
// board scrolls sideways by column; a card's panel lies over the board's right side, the board
// area's full height (#1307), the board's cards in each state's colour. The shell
// hears the body's narrowest width (its min-content), so that is what is measured. GitHub is off
// in the e2e home and needs a token, so the room check (wide.spec.ts) never opens it: its answers
// are routed in here, synthetic data only, and nothing reaches GitHub or the dev core's GitHub.
// The two deletes (#1309) ask in place and send nothing without Yes. With SILAS_E2E_SHOTS set,
// the board is saved there at both widths, with its panel open, and with each delete's question.
import type { Locator, Page } from '@playwright/test'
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
// A card in each state (#1307): started, past due, untouched and complete.
const cards = [
  card(900, 'L1', { code: null, title: 'Findings', milestone: null, closed: 0, total: 4 }),
  card(140, 'L1', { waitsOnOwner: true }),
  card(141, 'L1', { title: BARE, dueOn: ago(48) }),
  card(142, 'L2'),
  card(143, 'L2', { title: 'Quillet varnish for the zorb', closed: 0, total: 5 }),
  card(144, 'L2', { title: 'Lintwhistle gadget', closed: 9, total: 9 }),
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
// One waits on the owner, one is a bug, and one is 45 days old; each last changed 12 hours ago.
const issues = [
  ...Array.from({ length: 6 }, (_, i) => ({
    number: 1300 + i,
    title: i === 2 ? BARE : `${LONG} ${String(i)}`,
    open: true,
    openedAt: ago(24 * (i === 4 ? 45 : i + 1)),
    waitsOnOwner: i === 1,
    bug: i === 3,
    updatedAt: ago(12),
  })),
  { number: 1200, title: LONG, open: false, openedAt: ago(400), waitsOnOwner: false, bug: true },
]
// Three kept summaries (#1308): #1301's written before its issue's last change.
const summaries = [
  {
    number: 1300,
    summary:
      'The gadget reads each zorb twice and keeps the frobnicator in step; what is left is the wibble check before the owner says so.',
    issueUpdatedAt: ago(12),
  },
  {
    number: 1301,
    summary: 'Waits on the owner to pick how the quillet varnish dries.',
    issueUpdatedAt: ago(48),
  },
  {
    number: 1302,
    summary: 'The refill code branch lands the family size; nothing is left.',
    issueUpdatedAt: ago(12),
  },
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
    const input = (route.request().postDataJSON() ?? {}) as {
      repo: string
      card?: number
      numbers?: number[]
    }
    // The summaries' read answers from the kept ones; a press writes nothing here.
    const output =
      name === 'github.status'
        ? status
        : name === 'github.boards'
          ? boards
          : name === 'github.board'
            ? view(input)
            : name === 'github.issueSummaries'
              ? { summaries: summaries.filter((s) => input.numbers?.includes(s.number) === true) }
              : name === 'github.summarizeIssues'
                ? { asked: 0, summaries: [] }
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
  // A card's issues are in its panel: a press on the card opens it.
  await where.locator('[data-card="140"]').click()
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

/** The grown console on the owner's portrait screen, and the board's columns there and in the pane. */
const GROWN = { width: 951, height: 799 }
const LANE_COUNT = LANES.length
const shots = process.env.SILAS_E2E_SHOTS

interface Lanes {
  /** How far the board's columns scroll sideways inside it. */
  sideways: number
  /** How far the body's box scrolls sideways. */
  box: number
  /** How far the board is scrolled now. */
  at: number
  snap: string
  columns: { left: number; width: number; inside: boolean; snap: string; folded: boolean }[]
}

/** In the page: how the board's columns sit in its row. */
function lanesOf(place: Element): Lanes | null {
  const row = place.querySelector('[data-gh-lanes]')
  const box = place.firstElementChild
  if (!(row instanceof HTMLElement) || !(box instanceof HTMLElement)) return null
  const r = row.getBoundingClientRect()
  return {
    sideways: row.scrollWidth - row.clientWidth,
    box: box.scrollWidth - box.clientWidth,
    at: Math.round(row.scrollLeft),
    snap: getComputedStyle(row).scrollSnapType,
    columns: [...row.querySelectorAll<HTMLElement>('section[data-lane]')].map((c) => {
      const b = c.getBoundingClientRect()
      return {
        left: Math.round(b.left - r.left + row.scrollLeft),
        width: Math.round(b.width),
        inside: b.left >= r.left - 0.5 && b.right <= r.right + 0.5,
        snap: getComputedStyle(c).scrollSnapAlign,
        folded: c.hasAttribute('data-folded'),
      }
    }),
  }
}

/** Opens the Board view in `place`, its cards drawn. */
async function openBoard(page: Page, place: 'pane' | 'grown') {
  await answer(page, true)
  await page.goto('about:blank')
  await page.goto(`/widget.html#/github?view=focus&place=${place}`)
  const where = page.locator(`[data-place="${place}"]`)
  await page.getByRole('tab', { name: /^Board/ }).click()
  await expect(where.locator('[data-card="140"]')).toBeVisible()
  return where
}

/** Opens every folded lane, one press each. */
async function unfoldAll(where: Locator) {
  for (let i = 0; i < LANE_COUNT; i++) {
    const thin = where.locator('section[data-folded] > button')
    if ((await thin.count()) === 0) return
    await thin.first().click()
  }
}

async function shoot(page: Page, name: string) {
  if (shots === undefined) return
  // The page paints no surface of its own (the console's panel is under it in the shell).
  await page.evaluate(() => {
    document.documentElement.style.background = '#111214'
  })
  await page.screenshot({ path: `${shots}/${name}.png`, caret: 'initial' })
}

test("GitHub's board shows every lane side by side in the grown console at 951 px", async ({
  page,
}) => {
  await page.setViewportSize(GROWN)
  const where = await openBoard(page, 'grown')
  const folded = await where.evaluate(lanesOf)
  // Every lane opened too: four whole columns, still with no sideways scroll.
  await unfoldAll(where)
  await expect(where.locator('[data-card="150"]')).toBeVisible()
  await shoot(page, 'github-colour-board')
  const open = await where.evaluate(lanesOf)
  console.log(`GitHub's board at ${String(GROWN.width)} px: ${JSON.stringify({ folded, open })}`)
  for (const [v, fit] of Object.entries({ folded, open })) {
    expect(fit?.columns, v).toHaveLength(LANE_COUNT)
    expect(fit?.sideways, v).toBeLessThanOrEqual(0)
    expect(fit?.box, v).toBeLessThanOrEqual(0)
    expect(
      fit?.columns.every((c) => c.inside),
      v,
    ).toBe(true)
  }
  expect(open?.columns.every((c) => !c.folded && c.width >= 200)).toBe(true)
})

test("GitHub's board scrolls sideways by column in the 655 px pane", async ({ page }) => {
  await page.setViewportSize({ width: PANE.width, height: PANE.height })
  const where = await openBoard(page, 'pane')
  await shoot(page, 'github-board-655')
  await unfoldAll(where)
  await expect(where.locator('[data-card="101"]')).toBeVisible()
  const before = await where.evaluate(lanesOf)
  console.log(`GitHub's board at ${String(PANE.width)} px: ${JSON.stringify(before)}`)
  // The columns keep about 220 px and the board scrolls inside itself, never the body.
  expect(before?.columns).toHaveLength(LANE_COUNT)
  for (const c of before?.columns ?? []) {
    expect(c.width).toBeGreaterThanOrEqual(219)
    expect(c.width).toBeLessThanOrEqual(240)
    expect(c.snap).toContain('start')
  }
  expect(before?.sideways).toBeGreaterThan(0)
  expect(before?.box).toBeLessThanOrEqual(0)
  expect(before?.snap).toBe('x mandatory')
  // From its start, a short scroll stops at the next column's edge.
  const row = where.locator('[data-gh-lanes]')
  await row.evaluate((el) => {
    el.scrollTo({ left: 0 })
  })
  await expect.poll(async () => (await where.evaluate(lanesOf))?.at).toBe(0)
  await row.evaluate((el) => {
    el.scrollBy({ left: 150 })
  })
  const second = before?.columns[1]?.left ?? -1
  await expect.poll(async () => (await where.evaluate(lanesOf))?.at).toBe(second)
})

for (const [place, size] of [
  ['grown', GROWN],
  ['pane', PANE],
] as const) {
  test(`GitHub's card panel lies over the board's right side at ${String(size.width)} px, its full height, a column left to drop on`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    const where = await openBoard(page, place)
    await where.locator('[data-card="140"]').click()
    const panel = where.getByRole('region', { name: 'Picked milestone' })
    await expect(panel.locator('[data-issue="1300"]')).toBeVisible()
    // A picked row with its tools, and a title pointed at, its ↗ showing.
    await panel.locator('[data-issue="1301"] button').first().click()
    await expect(panel.getByRole('group', { name: 'Move the issue' })).toBeVisible()
    await panel.locator('[data-issue="1300"] [data-issue-title]').hover()
    await expect(panel.locator('[data-issue="1300"] [data-out]')).toBeVisible()
    // Its slide in is over in well under a second; the body back at its top for the picture.
    await page.waitForTimeout(400)
    await where.evaluate((at) => {
      at.firstElementChild?.scrollTo({ top: 0 })
    })
    await shoot(page, place === 'grown' ? 'github-colour-panel' : 'github-colour-panel-655')
    const sits = await where.evaluate((at) => {
      const stage = at.querySelector('[data-gh-stage]')?.getBoundingClientRect()
      const row = at.querySelector('[data-gh-lanes]')?.getBoundingClientRect()
      const pane = at.querySelector('[data-pane]')?.getBoundingClientRect()
      const first = at.querySelector('section[data-lane]')?.getBoundingClientRect()
      if (stage === undefined || row === undefined || pane === undefined || first === undefined) {
        return null
      }
      return {
        width: Math.round(pane.width),
        right: Math.round(row.right - pane.right),
        clear: Math.round(pane.left - first.right),
        top: Math.round(pane.top - stage.top),
        bottom: Math.round(stage.bottom - pane.bottom),
        taller: Math.round(pane.height - row.height),
      }
    })
    console.log(`GitHub's panel at ${String(size.width)} px: ${JSON.stringify(sits)}`)
    expect(sits?.width).toBeGreaterThanOrEqual(300)
    expect(sits?.width).toBeLessThanOrEqual(421)
    expect(Math.abs(sits?.right ?? 99)).toBeLessThanOrEqual(1)
    // The board area's full height: from its top to its foot, never shorter than the board.
    expect(Math.abs(sits?.top ?? 99)).toBeLessThanOrEqual(1)
    expect(Math.abs(sits?.bottom ?? 99)).toBeLessThanOrEqual(1)
    expect(sits?.taller).toBeGreaterThanOrEqual(-1)
    // The first column is left whole beside it, to drop on.
    expect(sits?.clear).toBeGreaterThanOrEqual(0)
    // A click on the board outside a card shuts it.
    await where.locator('[data-gh-lanes]').click({ position: { x: 4, y: 4 } })
    await expect(panel).toHaveCount(0)
  })
}

test("GitHub's panel shows each open issue's kept summary under its title, and no AI without the button", async ({
  page,
}) => {
  await page.setViewportSize(GROWN)
  const presses: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/github.summarizeIssues')) presses.push(r.url())
  })
  const where = await openBoard(page, 'grown')
  await where.locator('[data-card="140"]').click()
  const panel = where.getByRole('region', { name: 'Picked milestone' })
  await expect(panel.locator('[data-issue="1300"] [data-summary]')).toBeVisible()
  await expect(panel.locator('[data-issue="1301"] [data-stale]')).toHaveText(
    'written before its last change',
  )
  await expect(panel.locator('[data-issue="1303"] [data-summary]')).toHaveCount(0)
  // One stale and three missing.
  await expect(panel.locator('[data-summarize]')).toHaveText('Summarize 4 new')
  await page.waitForTimeout(400)
  await shoot(page, 'github-summaries-panel')
  expect(presses).toEqual([])
})

test("GitHub's deletes ask in place, a double click lands on No, and nothing goes without Yes", async ({
  page,
}) => {
  await page.setViewportSize(GROWN)
  const deletes: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/github.delete')) deletes.push(r.url())
  })
  const where = await openBoard(page, 'grown')
  await where.locator('[data-card="140"]').click()
  const panel = where.getByRole('region', { name: 'Picked milestone' })
  await panel.locator('[data-issue="1301"] button').first().click()
  const issue = panel.locator('[data-confirm="issue"] button')
  // A double click in the real layout: its second press lands on No, in the button's own spot.
  await panel.getByRole('button', { name: 'Delete issue' }).dblclick()
  await expect(panel.getByRole('button', { name: 'Delete issue' })).toBeVisible()
  await expect(issue).toHaveCount(1)
  await panel.getByRole('button', { name: 'Delete issue' }).click()
  await expect(panel.getByRole('group', { name: 'Are you sure?' })).toBeVisible()
  await expect(page.locator(':focus')).toHaveText('No')
  await page.waitForTimeout(400)
  await shoot(page, 'github-delete-issue-confirm')
  // Escape closes the question, not the panel nor the body.
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('button', { name: 'Delete issue' })).toBeVisible()
  await panel.getByRole('button', { name: 'Delete milestone' }).dblclick()
  await expect(panel.getByRole('button', { name: 'Delete milestone' })).toBeVisible()
  await panel.getByRole('button', { name: 'Delete milestone' }).click()
  await expect(
    panel.getByRole('group', {
      name: 'Are you sure? This closes its 9 open issues and removes the milestone from GitHub for good.',
    }),
  ).toBeVisible()
  await shoot(page, 'github-delete-milestone-confirm')
  await panel.getByRole('button', { name: 'No' }).click()
  await expect(panel.getByRole('button', { name: 'Delete milestone' })).toBeVisible()
  expect(deletes).toEqual([])
})
