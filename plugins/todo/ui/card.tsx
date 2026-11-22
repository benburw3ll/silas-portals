// The console card (ADR-0032): the `card` glance view, drawn in a 288 by 80 slot under the
// portal's name, about 258 by 43 for this. It shows the area's bar, the title and the countdown;
// idle, the next pick and its block; and one tick button (Done) while a block runs.
import { useConnection, useOwner } from '@silas/sdk/react'
import { Button, COMPACT_STATE_TEXT, Num } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'
import { stop } from '../contract.ts'
import { CheckGlyph } from './glyphs.tsx'
import { useBoard, useChange, useClock } from './hooks.ts'
import { areaColor } from './palette.ts'
import { bar, ellipsis, iconButton, muted, number, warnText } from './styles.ts'
import {
  blockMinutes,
  blocksWord,
  blockTime,
  clockFace,
  picksOf,
  timeOfDay,
  workBlocks,
} from './time.ts'

const line: CSSProperties = { ...ellipsis, margin: 0, fontSize: 13, lineHeight: '17px' }
const face: CSSProperties = { ...number, margin: 0, fontSize: 20, lineHeight: '24px' }

export function TimerCard() {
  const q = useBoard()
  const offline = useConnection() === 'offline'
  const owner = useOwner()
  const now = useClock()
  const stopping = useChange(stop)
  const b = q.data
  if (b === undefined || offline) {
    const words = offline
      ? COMPACT_STATE_TEXT.offline
      : q.isError
        ? COMPACT_STATE_TEXT.failing
        : 'Connecting…'
    return <p style={{ ...muted, margin: 0 }}>{words}</p>
  }
  const s = b.running
  const pick = picksOf(b)[0]
  let color = 'var(--wb-track)'
  let top: ReactNode
  let bottom: ReactNode
  let tick = false
  if (s !== null) {
    const t = blockTime(s, now)
    const over = !s.untimed && t.left === 0
    const elapsed = Math.max(0, Math.floor((now - Date.parse(s.startedAt)) / 1000))
    color = s.kind === 'break' ? 'var(--wb-text-muted)' : areaColor(b.areas, s.areaId)
    tick = s.kind === 'work'
    top = (
      <p style={line} title={s.title}>
        {s.kind === 'break' ? 'Break' : s.title}
      </p>
    )
    bottom = over ? (
      <p style={{ ...line, ...warnText }} data-card-over="">
        Time&rsquo;s up <Num>+{Math.max(1, Math.floor(t.over / 60))}</Num>
      </p>
    ) : (
      <p style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: 0, minWidth: 0 }}>
        <span role="timer" style={face} data-card-countdown="">
          {clockFace(s.untimed ? elapsed : t.left)}
        </span>
        <span style={{ ...muted, ...ellipsis }}>
          {s.untimed ? 'since' : 'until'}{' '}
          <Num>{timeOfDay(s.untimed ? s.startedAt : s.endsAt, owner?.timeZone)}</Num>
        </span>
      </p>
    )
  } else if (b.today.closed) {
    const n = workBlocks(b.today.blocks).length
    top = <p style={line}>Done for today · {blocksWord(n)}</p>
  } else if (pick !== undefined) {
    color = areaColor(b.areas, pick.areaId)
    top = (
      <p style={line} title={pick.title}>
        {pick.title}
      </p>
    )
    bottom = (
      <p style={{ ...muted, ...ellipsis }}>
        Next · <Num>{blockMinutes(pick, b.areas, b.settings)}</Num> min
      </p>
    )
  } else {
    top = <p style={line}>Nothing queued</p>
  }
  return (
    <div
      data-todo-card=""
      style={{
        display: 'grid',
        gridTemplateColumns: '3px minmax(0, 1fr) auto',
        columnGap: 10,
        alignItems: 'center',
        minWidth: 0,
        height: '100%',
        overflow: 'hidden',
      }}
    >
      <span aria-hidden style={{ ...bar(color), minHeight: 28 }} />
      <div style={{ display: 'grid', gap: 2, minWidth: 0 }}>
        {top}
        {bottom}
      </div>
      {tick ? (
        <Button
          aria-label="Done"
          title="Done"
          disabled={stopping.isPending}
          style={iconButton}
          onClick={() => {
            stopping.mutate({ outcome: 'done' })
          }}
        >
          <CheckGlyph />
        </Button>
      ) : (
        <span />
      )}
    </div>
  )
}
