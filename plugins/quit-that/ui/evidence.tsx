// Quit That's research in the widget (#444):
// - EvidenceLine: the check-in's "If you wait" when an approved finding fits the time since the
//   last use: the claim, when it applies, how strong the evidence is, and the source with its link;
// - Research: the review in a habit's settings. Proposals first, each with Approve and Reject;
//   approved and rejected ones folded below, each with the opposite button. Nothing is approved
//   until the owner says so, and only approved findings are ever shown in a check-in.
// - ImportFile (#459): a research file picked in the widget, read here, and only its items sent to
//   quit-that.importEvidence; what was added, skipped and refused is said in plain words.
// Text from a research file is shown as React text, and a link only when it is https.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import {
  dashboard,
  evidence,
  importEvidence,
  MAX_EVIDENCE_ITEMS,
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
  return (
    <li style={card} aria-label={item.claim}>
      <p style={{ margin: '2px 0' }}>{item.claim}</p>
      <p style={muted}>
        {span} · {item.kind} {item.topic} · {strengthText(item.strength).toLowerCase()}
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

/** The largest research file the widget reads. */
export const MAX_FILE_BYTES = 512 * 1024

/** A research file's items (`{ "items": [ … ] }` or a bare array), or why it can't be imported. */
export function itemsOfFile(text: string): { items: unknown[] } | { error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { error: "That file isn't JSON." }
  }
  const items: unknown =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as { items?: unknown }).items
      : raw
  if (!Array.isArray(items) || items.length === 0) return { error: 'That file has no items.' }
  if (items.length > MAX_EVIDENCE_ITEMS) {
    return {
      error: `That file has ${String(items.length)} items: import at most ${String(MAX_EVIDENCE_ITEMS)} at a time.`,
    }
  }
  return { items }
}

/** A file's text, through FileReader (what every webview has). */
const readText = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '')
    }
    reader.onerror = () => {
      reject(new Error("That file couldn't be read."))
    }
    reader.readAsText(file)
  })

/** "Import a research file": picks a .json file, sends its items, and says what happened. */
function ImportFile({ habitId }: { habitId: string }) {
  const run = useAction(importEvidence, { invalidates: [evidence, dashboard] })
  const [note, setNote] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [refused, setRefused] = useState<{ index: number; reason: string }[]>([])
  const onFile = async (file: File) => {
    setNote(null)
    setProblem(null)
    setRefused([])
    if (file.size > MAX_FILE_BYTES) {
      setProblem('That file is over 512 KB.')
      return
    }
    let text: string
    try {
      text = await readText(file)
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That file couldn't be read.")
      return
    }
    const parsed = itemsOfFile(text)
    if ('error' in parsed) {
      setProblem(parsed.error)
      return
    }
    try {
      const out = await run.mutateAsync({ habit: habitId, items: parsed.items })
      const parts = [`Added ${String(out.added)}`, `skipped ${String(out.skipped)} (already there)`]
      if (out.refused.length > 0) parts.push(`refused ${String(out.refused.length)}`)
      setNote(`${parts.join(', ')}.`)
      setRefused(out.refused)
    } catch {
      // The action's error shows below, from run.error.
    }
  }
  return (
    <div style={{ margin: '4px 0' }}>
      <label style={{ ...muted, display: 'block' }}>
        Import a research file (.json){' '}
        <input
          type="file"
          accept=".json,application/json"
          disabled={run.isPending}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file !== undefined) void onFile(file)
          }}
        />
      </label>
      {note !== null && (
        <p role="status" style={muted}>
          {note}
        </p>
      )}
      {refused.length > 0 && (
        <ul style={{ ...list, ...muted }} aria-label="Refused items">
          {refused.map((r) => (
            <li key={r.index}>
              Item {String(r.index + 1)}: {r.reason}
            </li>
          ))}
        </ul>
      )}
      {problem !== null && <p role="alert">{problem}</p>}
      {run.error !== null && <p role="alert">{run.error.message}</p>}
    </div>
  )
}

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
      <ImportFile habitId={habit.id} />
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
