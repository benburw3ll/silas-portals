// The body's Rules section (ADR-0037): a box to type a rule, which Red Light drafts into a
// proposal for the owner's OK; the lock rules that are on, each with Change time and Delete;
// the goals a rule can use today; and how to lock one light. Core's two owner actions are called
// only from click handlers here, never on mount or from an effect (condition 3). Every name is
// rendered as text.
import { CoreError, type CoreClient } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { useEffect, useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { draftRule } from '../contract.ts'

/** What the Rules section reads of core's nudge list. */
export interface RuleNudge {
  name: string
  title: string
  goal: string
  lock: boolean
  lockStep: boolean
  time: string | null
  room: string | null
}

const muted: CSSProperties = { color: 'var(--wb-text-muted)', margin: 0, fontSize: 12 }
const heading: CSSProperties = {
  color: 'var(--wb-text-secondary)',
  fontSize: 12,
  fontWeight: 600,
  margin: '0 0 4px',
}
const line: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }

const Rooms = z.object({
  output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
})
const Done = z.object({ output: z.unknown() })

/** POST /v1/actions/<name> for another's action Red Light `uses`, as its widget may. */
const callUsed = <S extends z.ZodType>(
  client: CoreClient,
  name: string,
  body: object,
  schema: S,
): Promise<z.output<S>> => client.request('POST', `/v1/actions/${name}`, schema, { body })

const plain = (err: unknown) =>
  err instanceof CoreError ? err.message : 'That didn’t work. Try again in a moment.'

/** The lights portal's room and zone names by id: a read, so it may load on mount. */
function useRoomNames(): ReadonlyMap<string, string> {
  const client = useCore()
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    let live = true
    callUsed(client, 'hue.rooms', {}, Rooms).then(
      (v) => {
        if (live) setNames(new Map(v.output.choices.map((c) => [c.id, c.label])))
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [client])
  return names
}

/** One rule: its goal, time and room, Change time, and Delete with a second ask in the row. */
function RuleRow({ n, room, changed }: { n: RuleNudge; room: string; changed: () => void }) {
  const client = useCore()
  const [mode, setMode] = useState<'view' | 'time' | 'delete'>('view')
  const [time, setTime] = useState(n.time ?? '')
  const [error, setError] = useState<string | null>(null)
  const run = (name: string, body: object) => {
    setError(null)
    callUsed(client, name, body, Done).then(
      () => {
        setMode('view')
        changed()
      },
      (err: unknown) => {
        setError(plain(err))
      },
    )
  }
  return (
    <li data-rule="" style={{ display: 'grid', gap: 4 }}>
      <span style={{ overflowWrap: 'anywhere' }}>
        {n.goal} by {n.time ?? '--'}, or the {room} turns red
      </span>
      {mode === 'view' && (
        <span style={line}>
          <button
            type="button"
            onClick={() => {
              setTime(n.time ?? '')
              setMode('time')
            }}
          >
            Change time
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('delete')
            }}
          >
            Delete
          </button>
        </span>
      )}
      {mode === 'time' && (
        <span style={line}>
          <input
            type="time"
            aria-label={`New time for ${n.goal}`}
            value={time}
            onChange={(e) => {
              setTime(e.target.value)
            }}
          />
          <button
            type="button"
            onClick={() => {
              run('nudges.setTime', { nudge: n.name, time })
            }}
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('view')
            }}
          >
            Cancel
          </button>
        </span>
      )}
      {mode === 'delete' && (
        <span style={line}>
          <span>Delete this rule?</span>
          <button
            type="button"
            onClick={() => {
              run('nudges.switchOff', { nudge: n.name })
            }}
          >
            Yes, delete
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('view')
            }}
          >
            Keep it
          </button>
        </span>
      )}
      {error !== null && (
        <span role="alert" style={muted}>
          {error}
        </span>
      )}
    </li>
  )
}

/** The box: the typed line goes to Red Light's own draft, on the owner's click only. */
function RuleBox({ goals }: { goals: readonly RuleNudge[] }) {
  const client = useCore()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ proposed: boolean; line: string } | null>(null)
  const submit = () => {
    if (busy || text.trim() === '') return
    setBusy(true)
    setSaid(null)
    // Within the draft's limits: at most 20 goals, each name at most 80 characters.
    const input = {
      text,
      goals: goals.slice(0, 20).map((g) => ({ nudge: g.name, goal: g.goal.slice(0, 80) })),
    }
    client
      .call(draftRule, input)
      .then(
        (out) => {
          setSaid(out)
          if (out.proposed) setText('')
        },
        (err: unknown) => {
          setSaid({ proposed: false, line: plain(err) })
        },
      )
      .finally(() => {
        setBusy(false)
      })
  }
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <span style={line}>
        <input
          type="text"
          aria-label="A new rule"
          placeholder="Example Goal by 10:00, or the Example Room turns red"
          maxLength={200}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
          }}
          style={{ flex: 1, minWidth: 0 }}
        />
        <button type="button" disabled={busy} onClick={submit}>
          {busy ? 'Drafting…' : 'Draft'}
        </button>
      </span>
      {said !== null && (
        <p style={muted} data-draft={said.proposed ? 'proposed' : 'none'}>
          {said.proposed
            ? `Waiting for your OK in the hub's inbox or on Telegram: ${said.line}`
            : said.line}
        </p>
      )}
    </div>
  )
}

export function Rules({
  nudges,
  changed,
}: {
  nudges: readonly RuleNudge[] | null
  changed: () => void
}) {
  const rooms = useRoomNames()
  const goals = (nudges ?? []).filter((n) => n.lockStep)
  const on = goals.filter((n) => n.lock)
  return (
    <section aria-label="Rules" data-rules="" style={{ display: 'grid', gap: 8 }}>
      <h3 style={heading}>Rules</h3>
      <RuleBox goals={goals} />
      {on.length === 0 ? (
        <p style={muted}>No rule is on.</p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 16, display: 'grid', gap: 6 }}>
          {on.map((n) => (
            <RuleRow
              key={n.name}
              n={n}
              room={n.room === null ? 'room' : (rooms.get(n.room) ?? 'room')}
              changed={changed}
            />
          ))}
        </ul>
      )}
      <p style={muted} data-goals="">
        Goals a rule can use today:{' '}
        {goals.length === 0 ? 'none yet' : goals.map((g) => `${g.title} · ${g.goal}`).join(', ')}
      </p>
      <p style={muted}>For one light, make a zone with just that light in the lights app.</p>
    </section>
  )
}
