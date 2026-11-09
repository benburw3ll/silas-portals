// Quit That's research in the widget (#444):
// - EvidenceLine: the check-in's "If you wait" when an approved finding fits the time since the
//   last use: the claim, when it applies, how strong the evidence is, and the source with its link;
// - Research: the review in a habit's settings. Proposals first, each with Approve and Reject;
//   approved and rejected ones folded below, each with the opposite button. Nothing is approved
//   until the owner says so, and only approved findings are ever shown in a check-in.
// Text from a research file is shown as React text, and a link only when it is https.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import type { CSSProperties } from 'react'
import type { z } from 'zod'
import {
  dashboard,
  evidence,
  reviewEvidence,
  updated,
  type EvidenceItem,
  type EvidencePick,
} from '../contract.ts'
import { duration } from '../shared.ts'

type Item = z.output<typeof EvidenceItem>
type Source = Item['source']

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: '2px 0' }
const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
const card: CSSProperties = {
  borderTop: '1px solid var(--wb-card-border)',
  padding: '6px 0',
}

/** "Strong evidence". */
const strengthText = (s: Item['strength']) => `${s.charAt(0).toUpperCase()}${s.slice(1)} evidence`

/** The source's title and year, linked when its link is https (it always is once imported). */
function SourceLink({ source }: { source: Source }) {
  const text = `${source.title} (${String(source.year)})`
  if (!source.url.startsWith('https://')) return <>{text}</>
  return (
    <a href={source.url} target="_blank" rel="noreferrer noopener">
      {text}
    </a>
  )
}

/** The check-in's "If you wait" from one approved finding, instead of the benefits list. */
export function EvidenceLine({ evidence: e }: { evidence: z.output<typeof EvidencePick> }) {
  return (
    <div data-testid="check-in-evidence">
      <p style={{ margin: '6px 0 2px', fontWeight: 600 }}>If you wait</p>
      <p style={{ margin: '2px 0' }}>
        {e.inMinutes === 0 ? '✓ Now' : `In ${duration(e.inMinutes)}`}: {e.claim}
      </p>
      <p style={muted}>
        {strengthText(e.strength)}: <SourceLink source={e.source} />
      </p>
    </div>
  )
}

interface FindingProps {
  item: Item
  busy: boolean
  onReview: (id: number, status: 'approved' | 'rejected') => void
}

/** One finding with its window, kind, topic, strength and source, and its review buttons. */
function Finding({ item, busy, onReview }: FindingProps) {
  const span = `${duration(item.fromMinutes)} to ${duration(item.toMinutes)} after the last one`
  const topic = item.topic === 'benefit' ? 'benefit' : 'recovery'
  return (
    <li style={card} aria-label={item.claim}>
      <p style={{ margin: '2px 0' }}>{item.claim}</p>
      <p style={muted}>
        {span} · {item.kind} {topic} · {strengthText(item.strength).toLowerCase()}
      </p>
      <p style={muted}>
        <SourceLink source={item.source} />
      </p>
      <div style={row}>
        {item.status !== 'approved' && (
          <Button
            variant={item.status === 'proposed' ? 'primary' : 'default'}
            disabled={busy}
            onClick={() => {
              onReview(item.id, 'approved')
            }}
          >
            Approve
          </Button>
        )}
        {item.status !== 'rejected' && (
          <Button
            disabled={busy}
            onClick={() => {
              onReview(item.id, 'rejected')
            }}
          >
            Reject
          </Button>
        )}
      </div>
    </li>
  )
}

const list: CSSProperties = { listStyle: 'none', margin: 0, padding: 0 }

/** The habit's research, for review: proposals first, then the approved and rejected ones folded. */
export function Research({ habit }: { habit: { id: string } }) {
  const q = useQuery(evidence, { habit: habit.id }, { refreshOn: [updated] })
  const review = useAction(reviewEvidence, { invalidates: [evidence, dashboard] })
  const items = q.data?.items ?? []
  const onReview = (id: number, status: 'approved' | 'rejected') => {
    review.mutate({ id, status })
  }
  const show = (status: Item['status']) => (
    <ul style={list}>
      {items
        .filter((i) => i.status === status)
        .map((i) => (
          <Finding key={i.id} item={i} busy={review.isPending} onReview={onReview} />
        ))}
    </ul>
  )
  const count = (status: Item['status']) => items.filter((i) => i.status === status).length
  return (
    <section aria-label="Research">
      <p style={{ margin: '8px 0 4px', fontWeight: 600 }}>Research</p>
      {q.error !== null && <p role="alert">{q.error.message}</p>}
      {review.error !== null && <p role="alert">{review.error.message}</p>}
      {q.data !== undefined && items.length === 0 && <p style={muted}>No research imported yet.</p>}
      {count('proposed') > 0 && (
        <>
          <p style={muted}>To review: only what you approve is shown in a check-in.</p>
          {show('proposed')}
        </>
      )}
      {(['approved', 'rejected'] as const).map(
        (status) =>
          count(status) > 0 && (
            <details key={status}>
              <summary style={muted}>
                {status === 'approved' ? 'Approved' : 'Rejected'} ({count(status)})
              </summary>
              {show(status)}
            </details>
          ),
      )}
    </section>
  )
}
