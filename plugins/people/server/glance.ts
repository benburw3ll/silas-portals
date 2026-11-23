// People's glance hook (#1007): the `line` and `due` views, from the stored people only (archived
// people left out) and the owner's day, built by ../glance.ts as the body builds its own. The
// `card` view asks no hook (core answers its state, ADR-0032): the widget's `cards.coming` draws it.
import type { GlancePayload, PluginContext } from '@silas/sdk'
import { upcomingBirthdays } from '../dates.ts'
import { nextDue, nextLine, PEOPLE_LINE_VIEW, PEOPLE_NEXT_VIEW, YEAR_DAYS } from '../glance.ts'
import { loadPeople } from './store.ts'

export async function glance(viewId: string, ctx: PluginContext): Promise<GlancePayload | null> {
  if (viewId !== PEOPLE_LINE_VIEW && viewId !== PEOPLE_NEXT_VIEW) return null
  const people = await loadPeople(ctx)
  const coming = upcomingBirthdays(people, ctx.dayOf(), YEAR_DAYS)
  return viewId === PEOPLE_LINE_VIEW ? nextLine(people.length, coming) : nextDue(coming)
}
