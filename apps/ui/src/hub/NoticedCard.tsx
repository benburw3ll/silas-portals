// What Silas noticed by himself (#1482, ADR-0095), beside the weekly report's settings: each thing
// that holds now, the most useful first, with its evidence behind a fold, when it was found and
// whether the report told it. Not useful keeps one out of the report and the chat for good; Undo
// takes that back. Two of one kind rest the kind, which the foot names.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore, useOwner } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { z } from 'zod'
import { coreKey, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'
import css from './NoticedCard.module.css'

const NOTICES = '/v1/coach/notices'
const Notice = z.object({
  id: z.number(),
  text: z.string(),
  evidence: z.string(),
  first: z.string(),
  toldAt: z.string().nullable(),
  answer: z.literal('not-useful').nullable(),
})
type Notice = z.output<typeof Notice>
const NoticesView = z.object({
  notices: z.array(Notice),
  resting: z.array(z.object({ name: z.string(), until: z.string() })),
})
type NoticesView = z.output<typeof NoticesView>

/** An owner day ("2030-01-06") as a short date; its clock and zone don't matter. */
const dateOf = (day: string): string =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], { dateStyle: 'medium' })

/**
 * The owner's day of an instant ("2030-01-06"), in their time zone once it is read (#1497): core
 * stamps a report in UTC, so its own first ten characters are tomorrow for an evening one.
 */
const ownerDay = (iso: string, timeZone: string | undefined): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso))

export function NoticedCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const view = useCoreGet(NOTICES, NoticesView)
  const zone = useOwner()?.timeZone
  const save = useMutation<NoticesView, CoreError, { id: number; answer: Notice['answer'] }>({
    mutationFn: ({ id, answer }) =>
      client.request('POST', `${NOTICES}/${String(id)}`, NoticesView, { body: { answer } }),
    // Core's answer is the list as it now is.
    onSuccess: (next) => {
      queryClient.setQueryData(coreKey(NOTICES), next)
    },
  })
  const data = view.data
  return (
    <Card title="What Silas noticed">
      <p className={styles.muted}>
        Silas looks through your portals once a night, with no AI, and keeps only what passes his
        checks. Many nights that is nothing.
      </p>
      <LoadLine read={view} />
      {data?.notices.length === 0 && <p className={styles.muted}>Nothing stands out right now.</p>}
      {data !== undefined && data.notices.length > 0 && (
        <ul className={css.list}>
          {data.notices.map((n) => {
            const off = n.answer !== null
            return (
              <li key={n.id} className={css.row} data-off={off || undefined}>
                <p className={css.text}>{n.text}</p>
                <div className={css.foot}>
                  <details className={css.why}>
                    <summary>Why he says so</summary>
                    <p className={styles.hint}>{n.evidence}</p>
                  </details>
                  <span className={styles.hint}>
                    {off ? 'Not useful. ' : ''}Found {dateOf(n.first)}
                    {n.toldAt === null ? '' : `, told ${dateOf(ownerDay(n.toldAt, zone))}`}
                  </span>
                  <Button
                    disabled={save.isPending}
                    aria-label={`${off ? 'Undo not useful' : 'Not useful'}: ${n.text}`}
                    onClick={() => {
                      save.mutate({ id: n.id, answer: off ? null : 'not-useful' })
                    }}
                  >
                    {off ? 'Undo' : 'Not useful'}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {data?.resting.map((r) => (
        <p key={r.name} className={styles.muted}>
          Resting until {dateOf(r.until)}, since two weren’t useful: {r.name}
        </p>
      ))}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </Card>
  )
}
