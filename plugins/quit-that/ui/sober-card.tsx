// The console tile (the `sober` card view, ADR-0032): the sober counter and nothing else, drawn
// in a 288 by 80 slot under the portal's name, 258 by 40 for this. The clock ticking by the
// second with the next milestone and the time to it beside it, a thin line filled toward that
// milestone, and under it the numbers that add up over the resets: the longest streak, the
// average and how many resets. The day after a reset it is the question instead, "Still not
// sober?", with its two answers; the rest of that day it says the question comes tomorrow. A press
// anywhere else opens the body under the slot. With several counters it shows the one that is
// asking, else the first, by name. The owner picks the card in the hub.
import { useAction, useConnection } from '@silas/sdk/react'
import { Button, COMPACT_STATE_TEXT, useFocusRing, useNow, useSlotCard } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'
import { answerSober, soberBoard } from '../contract.ts'
import {
  minutesBetween,
  nextMilestone,
  spanShort,
  spanWords,
  statsLine,
  STILL_NO,
  STILL_QUESTION,
  STILL_YES,
} from '../sober.ts'
import { Clock, useSoberBoard, type CounterData } from './sober.tsx'

/** What the card says with no counter yet. */
export const NO_COUNTER = 'No sober counter yet'
export const NO_COUNTER_HINT = 'Open Quit That to set your sober date'

const press: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  display: 'grid',
  gap: 3,
  width: '100%',
  minWidth: 0,
  borderRadius: 6,
}
const ellipsis: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
const small: CSSProperties = {
  ...ellipsis,
  fontSize: 11,
  lineHeight: '12px',
  color: 'var(--wb-text-muted)',
}
const top: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 10,
  minWidth: 0,
}
const track: CSSProperties = {
  display: 'block',
  height: 2,
  borderRadius: 1,
  background: 'var(--wb-track)',
  overflow: 'hidden',
}
/** An answer's button at the tile's size. */
const answerButton: CSSProperties = {
  padding: '1px 10px',
  fontSize: 12,
  lineHeight: '15px',
  whiteSpace: 'nowrap',
}

/** The counter the tile shows: the one that is asking, else the first. */
export const cardCounter = (counters: readonly CounterData[]): CounterData | undefined =>
  counters.find((c) => c.state === 'asking') ?? counters[0]

/** The whole tile as one press that opens the body under the slot. */
function Open({ children, label }: { children: ReactNode; label: string }) {
  const { expand } = useSlotCard()
  const ring = useFocusRing()
  return (
    <button
      type="button"
      title="Open Quit That"
      aria-label={label}
      data-sober-open=""
      style={{ ...press, ...ring.ring }}
      {...ring.focus}
      onClick={() => {
        expand()
      }}
    >
      {children}
    </button>
  )
}

export function SoberCard() {
  const q = useSoberBoard()
  const offline = useConnection() === 'offline'
  const now = useNow()
  const answer = useAction(answerSober, { invalidates: [soberBoard] })
  const data = q.data
  if (data === undefined || offline) {
    const words = offline
      ? COMPACT_STATE_TEXT.offline
      : q.isError
        ? COMPACT_STATE_TEXT.failing
        : 'Connecting…'
    return <p style={{ ...small, margin: 0 }}>{words}</p>
  }
  const c = cardCounter(data.counters)
  if (c === undefined) {
    return (
      <div data-sober-card="" data-sober-state="none">
        <Open label={`${NO_COUNTER}. ${NO_COUNTER_HINT}`}>
          <span style={{ ...ellipsis, fontSize: 13, lineHeight: '18px', color: 'var(--wb-text)' }}>
            {NO_COUNTER}
          </span>
          <span style={small}>{NO_COUNTER_HINT}</span>
        </Open>
      </div>
    )
  }
  const named = data.counters.length > 1 ? `${c.name} · ` : ''
  const minutes = minutesBetween(c.since, now)

  if (c.state === 'asking') {
    return (
      <div
        data-sober-card=""
        data-sober-state="asking"
        role="group"
        aria-label={STILL_QUESTION}
        style={{ display: 'grid', gap: 3, minWidth: 0 }}
      >
        {answer.error !== null ? (
          // In the question's place: the slot has no room for a third line.
          <span
            role="alert"
            style={{ ...small, lineHeight: '16px', color: 'var(--wb-tone-warn-to)' }}
          >
            {answer.error.message}
          </span>
        ) : (
          <Open label={`${named}${STILL_QUESTION} Open Quit That`}>
            <span style={top}>
              <span
                style={{
                  ...ellipsis,
                  fontSize: 13,
                  lineHeight: '16px',
                  fontWeight: 600,
                  color: 'var(--wb-tone-warn)',
                }}
              >
                {named}
                {STILL_QUESTION}
              </span>
              <span style={small}>{spanShort(minutes)} since</span>
            </span>
          </Open>
        )}
        <span style={{ display: 'flex', gap: 6, minWidth: 0 }}>
          <Button
            style={answerButton}
            disabled={answer.isPending}
            title="The count starts again from now, and it asks again tomorrow"
            onClick={() => {
              answer.mutate({ counter: c.id, sober: false })
            }}
          >
            {STILL_YES}
          </Button>
          <Button
            variant="primary"
            style={answerButton}
            disabled={answer.isPending}
            title="The count keeps running from the reset"
            onClick={() => {
              answer.mutate({ counter: c.id, sober: true })
            }}
          >
            {STILL_NO}
          </Button>
        </span>
      </div>
    )
  }

  const next = nextMilestone(minutes)
  const waiting = c.state === 'waiting'
  const under = waiting
    ? `${named}Reset · tomorrow it asks if you are still not sober`
    : `${named}${statsLine(c.stats)}`
  return (
    <div data-sober-card="" data-sober-state={c.state} style={{ minWidth: 0 }}>
      <Open
        label={
          waiting
            ? `${named}${spanWords(minutes)} since the reset`
            : `${named}Sober ${spanWords(minutes)}. ${next.label} in ${spanWords(next.minutesLeft)}`
        }
      >
        <span style={top}>
          <Clock since={c.since} size={18} line={20} />
          <span data-sober-next="" style={{ ...small, textAlign: 'right' }}>
            {next.label} in {spanWords(next.minutesLeft)}
          </span>
        </span>
        <span aria-hidden style={track}>
          <span
            data-share=""
            style={{
              display: 'block',
              height: '100%',
              width: `${String(Math.round(next.fraction * 100))}%`,
              background: waiting ? 'var(--wb-text-muted)' : 'var(--wb-tone-good)',
            }}
          />
        </span>
        <span data-sober-under="" style={small} title={under}>
          {under}
        </span>
      </Open>
    </div>
  )
}
