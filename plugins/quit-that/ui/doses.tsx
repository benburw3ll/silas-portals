// Quit That's doses in the widget (#1365):
// - SomethingElse: the check-in's "Something else…": a product's name (the catalog's matches
//   listed as the owner types, case and spacing ignored), a size and how many, sent to
//   quit-that.logDose. A known product and size logs at once; a new size of a known one shows its
//   scaled figure and logs only after ✅; a product not yet known is looked up by the server and
//   waits on the card. The widget never looks anything up itself.
// - WaitingList: what waits for the owner's OK on a habit's card (the dashboard's `waiting`): the
//   figure found with its source's link, or a lookup still running, or one that found nothing;
//   ✅, ✏ and ✖ each answer quit-that.settleDose once. ✏'s figure is the owner's own.
// Nothing is logged or added to the catalog before ✅. A source is a link only when it is https.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useOwner, useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import {
  catalog,
  dashboard,
  logDose,
  MAX_USES,
  settleDose,
  type DashboardWaiting,
  type DoseConfirm,
  type DoseLooking,
  type Verdict,
} from '../contract.ts'
import { clockWithDay } from '../shared.ts'
import { num } from './products.tsx'

type WaitingItem = z.output<typeof DashboardWaiting>
type Settled = z.output<(typeof settleDose)['output']>

/** What a log leaves the day at, from quit-that.log, logDose or settleDose. */
export interface DayLogged {
  alreadyLogged?: boolean
  kind?: 'had' | 'waited'
  waited?: number
  count: number
  total: number
  limit: number | null
  verdict: z.output<typeof Verdict> | null
  amount: number | null
}

/** A log the check-in shows: the day after it, what was had, and its entries for ↩ Undo. */
export type OnLogged = (day: DayLogged, what: string, entryIds: number[]) => void

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: '4px 0' }
const alert: CSSProperties = { ...muted, color: 'var(--wb-tone-warn-to)' }
const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
const field: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  minWidth: 0,
}
const numberFace: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}

/** "12 oz", "1 session" for a size with a name; '' with no size. */
export const sizeWords = (size: number | null, name: string | null, sizeUnit: string | null) =>
  name !== null
    ? `1 ${name}`
    : size === null
      ? ''
      : `${num(size)}${sizeUnit === null ? '' : ` ${sizeUnit}`}`

/** "Product A 12 oz: 120 mg", "2 × Product A 12 oz: 120 mg": what a log had. */
export function doseWhat(d: {
  product: string
  size: number | null
  sizeUnit: string | null
  sizeName?: string | null
  dose: number | null
  uses?: number
  unit: string | null
}): string {
  const size = sizeWords(d.size, d.sizeName ?? null, d.sizeUnit)
  const many = (d.uses ?? 1) > 1 ? `${String(d.uses)} × ` : ''
  const figure = d.dose === null ? '' : `: ${num(d.dose)}${d.unit === null ? '' : ` ${d.unit}`}`
  return `${many}${d.product}${size === '' ? '' : ` ${size}`}${figure}`
}

/** The doses on a card that wait on the owner's answer: a figure found, or none found. */
export const toConfirm = (items: readonly WaitingItem[]) =>
  items.filter((w) => w.status === 'found' || w.status === 'failed').length

/** Case and spacing ignored. */
const norm = (text: string) => text.toLowerCase().replace(/\s+/g, '')

/** A size as typed: "20 oz" is 20 in oz, "20" is 20 in the product's own unit, "session" a name. */
function readSize(text: string): { size?: number | string; sizeUnit?: string } | null {
  const t = text.trim()
  if (t === '') return {}
  const m = /^(\d*\.?\d+)\s*(\S.*)?$/.exec(t)
  if (m === null) return { size: t }
  const size = Number(m[1])
  if (!(size > 0)) return null
  return m[2] === undefined ? { size } : { size, sizeUnit: m[2] }
}

/** A figure the owner typed, or null when it isn't one above 0. */
const figureOf = (text: string): number | null => {
  const n = Number(text)
  return text.trim() !== '' && n > 0 ? n : null
}

/** ✏'s figure: the owner's own dose of one, sent with ✅ Log it. */
function FigureField({
  label,
  unit,
  needsSize,
  busy,
  onLog,
}: {
  label: string
  unit: string | null
  needsSize: boolean
  busy: boolean
  onLog: (dose: number, size: number | null) => void
}) {
  const [figure, setFigure] = useState('')
  const [size, setSize] = useState('')
  const dose = figureOf(figure)
  const sized = size.trim() === '' ? null : figureOf(size)
  return (
    <div style={row}>
      {needsSize && (
        <input
          aria-label={`Size of ${label}`}
          type="number"
          min={0}
          step="any"
          placeholder="size"
          value={size}
          style={{ ...field, ...numberFace, width: 56 }}
          onChange={(e) => {
            setSize(e.currentTarget.value)
          }}
        />
      )}
      <input
        aria-label={`Figure for ${label}`}
        type="number"
        min={0}
        step="any"
        value={figure}
        style={{ ...field, ...numberFace, width: 64 }}
        onChange={(e) => {
          setFigure(e.currentTarget.value)
        }}
      />
      {unit !== null && <span style={{ ...muted, margin: 0 }}>{unit}</span>}
      {/* A size typed must be one; a new product is saved at a size, so it needs one. */}
      <Button
        disabled={busy || dose === null || (sized === null && (needsSize || size.trim() !== ''))}
        onClick={() => {
          if (dose !== null) onLog(dose, sized)
        }}
      >
        ✅ Log it
      </Button>
    </div>
  )
}

/** ✅ Log it (or Look again), ✏ Change and ✖ Cancel for one waiting dose; ✏ opens its figure. */
function Answers({
  label,
  unit,
  found,
  needsSize,
  busy,
  onAnswer,
  onAgain,
}: {
  label: string
  unit: string | null
  /** A figure to log as it is; without one, only ✏ and ✖. */
  found: boolean
  needsSize: boolean
  busy: boolean
  onAnswer: (answer: 'log' | 'cancel', own?: { dose: number; size: number | null }) => void
  /** Looks a failed one up again; left out for any other. */
  onAgain?: () => void
}) {
  const [changing, setChanging] = useState(false)
  return (
    <>
      <div style={row}>
        {onAgain !== undefined && (
          <Button disabled={busy} onClick={onAgain}>
            Look again
          </Button>
        )}
        {found && (
          <Button
            disabled={busy}
            onClick={() => {
              onAnswer('log')
            }}
          >
            ✅ Log it
          </Button>
        )}
        <Button
          disabled={busy}
          aria-expanded={changing}
          onClick={() => {
            setChanging((c) => !c)
          }}
        >
          ✏ Change
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            onAnswer('cancel')
          }}
        >
          ✖ Cancel
        </Button>
      </div>
      {changing && (
        <FigureField
          label={label}
          unit={unit}
          needsSize={needsSize}
          busy={busy}
          onLog={(dose, size) => {
            onAnswer('log', { dose, size })
          }}
        />
      )}
    </>
  )
}

/** The words a settled answer leaves: the log, or the server's one sentence. */
const settledWhat = (r: Settled, unit: string | null) =>
  doseWhat({ product: r.product, size: r.size, sizeUnit: r.sizeUnit, dose: r.dose, unit })

/**
 * The check-in's "Something else…": a product by name, a size and how many. `onLogged` takes a
 * log; a confirm waits here for ✅, and a lookup waits on the card.
 */
export function SomethingElse({
  habit,
  unit,
  onLogged,
}: {
  habit: { id: string }
  unit: string | null
  onLogged: OnLogged
}) {
  const list = useQuery(catalog, { habit: habit.id })
  const ask = useAction(logDose, { invalidates: [dashboard] })
  const settle = useAction(settleDose, { invalidates: [dashboard] })
  const [name, setName] = useState('')
  const [size, setSize] = useState('')
  const [uses, setUses] = useState('1')
  const [answer, setAnswer] = useState<
    z.output<typeof DoseConfirm> | z.output<typeof DoseLooking> | null
  >(null)
  const [note, setNote] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const busy = ask.isPending || settle.isPending
  const active = (list.data?.products ?? []).filter((p) => p.archivedAt === null)
  const typed = norm(name)
  const picked = active.find((p) => norm(p.name) === typed)
  const matches =
    typed === '' || picked !== undefined
      ? []
      : active
          .filter((p) => [p.name, ...p.aliases].some((n) => norm(n).includes(typed)))
          .slice(0, 5)
  const count = Number(uses)
  const usesOk = Number.isInteger(count) && count >= 1 && count <= MAX_USES
  const failed = (err: CoreError) => {
    setProblem(err.message)
  }

  const send = () => {
    setProblem(null)
    setNote(null)
    const read = readSize(size)
    if (read === null) {
      setProblem('Give the size as a number and its unit, such as 20 oz, or a size’s name.')
      return
    }
    ask.mutate(
      { product: name.trim(), habit: habit.id, ...read, uses: count },
      {
        onSuccess: (r) => {
          if (r.status === 'logged') {
            onLogged(r, doseWhat({ ...r, unit }), r.entryIds)
            return
          }
          setAnswer(r)
        },
        onError: failed,
      },
    )
  }
  const answerConfirm = (
    lookup: number,
    choice: 'log' | 'cancel',
    own?: { dose: number; size: number | null },
  ) => {
    settle.mutate(
      {
        lookup,
        answer: choice,
        ...(own === undefined ? {} : { dose: own.dose }),
        ...(own?.size == null ? {} : { size: own.size }),
      },
      {
        onSuccess: (r) => {
          setAnswer(null)
          if (r.outcome === 'logged') onLogged(r, settledWhat(r, unit), r.entryIds)
          else setNote(r.message)
        },
        onError: failed,
      },
    )
  }

  let shown
  if (answer?.status === 'confirm') {
    const what = doseWhat({ ...answer, unit })
    // A figure copied from a lookup still waiting has no size it was scaled from.
    const from =
      answer.scaledFrom === null ? '' : `, scaled from ${num(answer.scaledFrom)} ${answer.sizeUnit}`
    shown = (
      <>
        <p role="status" style={{ margin: '6px 0 2px' }}>
          {what}
          {from}. Log it?
        </p>
        <Answers
          label={answer.product}
          unit={unit}
          found
          needsSize={false}
          busy={busy}
          onAnswer={(choice, own) => {
            answerConfirm(answer.lookupId, choice, own)
          }}
        />
      </>
    )
  } else if (answer?.status === 'looking') {
    shown = (
      <p role="status" style={{ margin: '6px 0 2px' }}>
        Looking it up. It waits on the card for your OK.
      </p>
    )
  } else {
    shown = (
      <>
        <div style={row}>
          <label style={row}>
            Name
            <input
              aria-label="Product"
              maxLength={64}
              value={name}
              style={{ ...field, width: 120 }}
              onChange={(e) => {
                setName(e.currentTarget.value)
              }}
            />
          </label>
          <label style={row}>
            Size
            <input
              aria-label="Size"
              maxLength={30}
              placeholder="20 oz"
              value={size}
              style={{ ...field, ...numberFace, width: 64 }}
              onChange={(e) => {
                setSize(e.currentTarget.value)
              }}
            />
          </label>
          <label style={row}>
            Uses
            <input
              aria-label="Uses"
              type="number"
              min={1}
              max={MAX_USES}
              value={uses}
              style={{ ...field, ...numberFace, width: 44 }}
              onChange={(e) => {
                setUses(e.currentTarget.value)
              }}
            />
          </label>
        </div>
        {matches.length > 0 && (
          <div role="group" aria-label="Matching products" style={{ ...row, marginTop: 4 }}>
            {matches.map((p) => (
              <Button
                key={p.id}
                onClick={() => {
                  setName(p.name)
                }}
              >
                {p.name}
              </Button>
            ))}
          </div>
        )}
        {picked !== undefined && (
          <div role="group" aria-label={`Sizes of ${picked.name}`} style={{ ...row, marginTop: 4 }}>
            {picked.sizes.map((s) => {
              const words = sizeWords(s.size, s.name, picked.sizeUnit)
              return (
                <Button
                  key={words}
                  onClick={() => {
                    setSize(s.name ?? `${num(s.size)} ${picked.sizeUnit}`)
                  }}
                >
                  {words}
                </Button>
              )
            })}
          </div>
        )}
        <div style={{ ...row, marginTop: 4 }}>
          <Button disabled={busy || name.trim() === '' || !usesOk} onClick={send}>
            Log it
          </Button>
        </div>
      </>
    )
  }
  return (
    <div role="group" aria-label="Something else" style={{ marginTop: 6 }}>
      {shown}
      {note !== null && <p style={muted}>{note}</p>}
      {problem !== null && (
        <p role="alert" style={alert}>
          {problem}
        </p>
      )}
    </div>
  )
}

/** Why a lookup found nothing, in words, from its reason code. */
function failedWords(w: WaitingItem): string {
  if (w.reason === 'caps') return `${w.product} wasn’t looked up: an AI cap is reached.`
  if (w.reason === 'blocked' || w.reason === 'stopped' || w.reason === 'bad_reply') {
    return `The lookup for ${w.product} stopped.`
  }
  return `No figure found for ${w.product}.`
}

/** One dose waiting on the card: its words, its source, and its answers. */
function WaitingBlock({ item, unit }: { item: WaitingItem; unit: string | null }) {
  const timeZone = useOwner()?.timeZone ?? 'UTC'
  const settle = useAction(settleDose, { invalidates: [dashboard] })
  const label = item.product
  if (item.status === 'queued' || item.status === 'running') {
    return <p style={muted}>Looking up {item.product}…</p>
  }
  if (item.status !== 'found' && item.status !== 'failed') return null
  // Answered once: the block goes when the dashboard reads again. One looked up again comes back
  // with its new answer, so it asks again.
  if (settle.isSuccess && settle.variables.answer !== 'again') {
    return <p style={muted}>{settle.data.message}</p>
  }
  // With no size said, one is queued as "1 piece": the name alone says it.
  const plain = item.size === 1 && item.sizeUnit === 'piece' && item.sizeName === null
  const size = plain ? '' : sizeWords(item.size, item.sizeName, item.sizeUnit)
  const many = item.uses > 1 ? `${String(item.uses)} × ` : ''
  const figure =
    item.dose !== null
      ? `${num(item.dose)}${unit === null ? '' : ` ${unit}`}`
      : item.potencyPercent !== null
        ? `potency ${num(item.potencyPercent)}%`
        : null
  const from =
    item.scaledFrom === null || item.sizeUnit === null
      ? ''
      : `, scaled from ${num(item.scaledFrom)} ${item.sizeUnit}`
  const url = item.source?.url.startsWith('https://') === true ? item.source.url : null
  const at = clockWithDay(item.at, timeZone, new Date())
  return (
    <div role="group" aria-label={`Waiting: ${label}`} style={{ margin: '6px 0', fontSize: 13 }}>
      {item.status === 'found' ? (
        <p style={{ ...row, margin: '2px 0' }}>
          <span>
            {many}
            {item.product}
            {size === '' ? '' : ` ${size}`}, at {at}
            {figure === null ? '' : `: ${figure}`}
            {from}
          </span>
          {url !== null && (
            <a
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              title={item.source?.site}
              style={{ fontSize: 11 }}
            >
              source ↗
            </a>
          )}
        </p>
      ) : (
        <p style={{ margin: '2px 0' }}>{failedWords(item)}</p>
      )}
      <Answers
        label={label}
        unit={unit}
        // A new product with no size known (a size name it doesn't use yet) logs only with one.
        found={item.status === 'found' && figure !== null && item.size !== null}
        needsSize={item.size === null}
        busy={settle.isPending}
        {...(item.status === 'failed'
          ? {
              onAgain: () => {
                settle.mutate({ lookup: item.id, answer: 'again' })
              },
            }
          : {})}
        onAnswer={(answer, own) => {
          settle.mutate({
            lookup: item.id,
            answer,
            ...(own === undefined ? {} : { dose: own.dose }),
            ...(own?.size == null ? {} : { size: own.size }),
          })
        }}
      />
      {settle.error !== null && (
        <p role="alert" style={alert}>
          {settle.error.message}
        </p>
      )}
    </div>
  )
}

/** What waits for the owner's OK on a habit's card, oldest first. */
export function WaitingList({
  items,
  unit,
}: {
  items: readonly WaitingItem[]
  unit: string | null
}) {
  if (items.length === 0) return null
  return (
    <div data-testid="waiting">
      {items.map((w) => (
        <WaitingBlock key={w.id} item={w} unit={unit} />
      ))}
    </div>
  )
}
