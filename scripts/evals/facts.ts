// What the judge knows to be true: the brain fixture's fortnight moved to the eval home's today
// (as loadFixtureHome moves it), the plan and the habit, and each portal's state in that home.
import type { PortalStatus } from '../../packages/sdk/src/index.ts'
import { DAYS, HABIT, MEAL_ITEMS, PLAN, TODAY } from '../../apps/core/test/fixtures/brain-home.ts'
import { portalFacts } from './facts-portals.ts'

const DAY_MS = 86_400_000
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const ms = (day: string) => Date.parse(`${day}T00:00:00.000Z`)

/** The fixture's days as the home has them: moved so the fixture's today is `today`. */
export function fixtureDays(today: string) {
  const by = Math.round((ms(today) - ms(TODAY)) / DAY_MS)
  return DAYS.map((d, k) => {
    const day = new Date(ms(d.day) + by * DAY_MS)
    return {
      ...d,
      day: day.toISOString().slice(0, 10),
      weekday: WEEKDAYS[day.getUTCDay()] ?? '',
      // The fixture writes a gratitude line on every day but each third one (brain-home.ts).
      gratitude: k % 3 !== 0,
    }
  })
}

function statusLine(name: string, s: PortalStatus): string {
  if (s.state === 'ready') return `${name}: ready`
  if (s.state === 'needs-setup') return `${name}: needs setup (${s.step})`
  return `${name}: failing (${s.cause})`
}

export function factsText(
  today: string,
  timeZone: string,
  statuses: ReadonlyMap<string, PortalStatus>,
  names: ReadonlyMap<string, string>,
): string {
  const days = fixtureDays(today)
  const foods = PLAN.groups.map((g) => `${g.name}: ${g.items.join(', ')}`).join('; ')
  const rows = days.map(
    (d) =>
      `${d.day} ${d.weekday}${d.day === today ? ' (today, still going)' : ''} | Zorbles had ${String(d.had)}, urges waited ${String(d.waited)} | meal foods ticked ${String(d.meal)} of ${String(MEAL_ITEMS)} | weigh-in ${d.lbs === null ? 'none' : `${String(d.lbs)} lbs`} | gratitude ${d.gratitude ? 'one line ("A synthetic entry.")' : 'none'}`,
  )
  const portals = [...statuses].map(([id, s]) => statusLine(names.get(id) ?? id, s))
  // The fixture stamps its rows in UTC (brain-home.ts); Silas speaks in the owner's zone.
  const local = (utcHour: number) =>
    new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(
      new Date(`${today}T${String(utcHour).padStart(2, '0')}:00:00.000Z`),
    )
  return [
    `Today is ${today}. All data is synthetic. The owner's time zone is ${timeZone}; the fixture's rows are stamped in UTC, so give times in that zone.`,
    `Quit That tracks one habit, "${HABIT.name}", with a limit of ${String(HABIT.limit)} a day. Each day's urges waited out are stamped from 08:00 UTC (${local(8)} for the owner) an hour apart, and the Zorbles had from 12:00 UTC (${local(12)}) an hour apart.`,
    `The meal plan (split ${PLAN.split.join('/')}): ${foods}. Six foods count a day; the optional one doesn't. Foods are ticked in plan order, so a day with n ticked had the first n countable foods.`,
    "The to-do portal has a task list and a separate shopping list (things to buy); both start with the rows listed below. Weigh-ins are in lbs, stamped 07:00 UTC; a weigh-in a scenario logs is stamped when it ran. Portal states are read as this scenario begins, and a portal's state can change while core runs.",
    'Scenarios run one after another in one home, so writes from earlier scenarios (a weigh-in, a Zorble, a tick, a line) are in the data; state_before shows today as it stood when this one began.',
    '',
    'Day by day (oldest first):',
    ...rows,
    '',
    ...portalFacts(today),
    '',
    'Portals in this home:',
    ...portals,
  ].join('\n')
}
