// Physique's widget (N6, docs/design/v1-screens.md section 2): the shown check-in (the latest
// by default) as its first three photos, the Overall score big and the other scores as chips,
// then the buttons to add a check-in, judge it and add inspiration, and the Compare switch.
// Everything else (the focus, the weights, the advice, the history, the inspiration board, the
// judge prompt and the consent footer) waits under one "More" fold. Before photos first go to
// Claude, a consent screen says what is sent and where.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Sparkline,
  StaleBadge,
  Toggle,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useState, type ClipboardEvent, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import {
  addCheckin,
  addInspiration,
  archiveInspiration,
  AI_IMAGE_EDGE,
  CATEGORIES,
  consent,
  dashboard,
  judge,
  judgeAppearance,
  MAX_JUDGE_PHOTOS,
  MAX_JUDGE_REFERENCES,
  photo,
  setCompare,
  setPrompt,
  updated,
  type Dashboard,
} from '../contract.ts'
import { imagesOf, prepare } from './images.ts'

type Data = z.output<typeof Dashboard>
type Checkin = Data['checkins'][number]
type Photo = Checkin['photos'][number]
type Note = { text: string; tone: Tone } | null

/** v0.1's score colours: green from 8, blue from 6, orange from 5, red below. */
export function scoreTone(v: number): Tone {
  if (v >= 8) return 'good'
  if (v >= 6) return 'info'
  if (v >= 5) return 'warn'
  return 'bad'
}

/** v0.1's focus: the newest judged focus up to the selected check-in, else the default list. */
export function focusFor(data: Data, index: number): string[] {
  const judged = data.checkins.slice(0, index + 1).filter((c) => c.focus !== null)
  return (judged.at(-1)?.focus ?? data.defaultFocus).slice(0, 3)
}

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }
const muted: CSSProperties = { fontSize: 11, color: 'var(--wb-text-muted)', margin: '4px 2px' }
const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)`, fontSize: 11 })
const unitWord = (u: Data['unit']) => (u === 'lb' ? 'lb' : 'kg')
/** A score as the mockup writes it: one decimal, "8.0" rather than "8". */
const score = (v: number) => v.toFixed(1)
/** The widget's width: the dock column's (docs/design/v1-screens.md section 2). */
const WIDTH = 340

/** A check-in's day of the week, from its local date ("2026-03-01" is a Sunday). */
export function weekday(date: string): string {
  const d = new Date(`${date}T12:00:00Z`)
  return Number.isNaN(d.getTime())
    ? date
    : d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
}

/** "Check-in #14 · Sunday": the check-in's number from one and its day. */
const checkinName = (c: Checkin) => `Check-in #${String(c.index + 1)} · ${weekday(c.date)}`

/** The status line under the title: the shown check-in, and whether it waits for scores. */
export function statusLine(c: Checkin | undefined): string {
  if (c === undefined) return 'No check-ins yet'
  return `${checkinName(c)}${c.scores === null ? ' · scores pending' : ''}`
}

/** The compact line (#295): the latest Overall score and the latest check-in's name. */
export function compactLine(
  data: Data | undefined,
  failed: boolean,
  offline: boolean,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  const latest = data.checkins.at(-1)
  if (latest === undefined) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  const overall = latest.scores?.Overall
  return overall === undefined
    ? { value: '--', state: `${checkinName(latest)} · scores pending`, tone: 'neutral' }
    : { value: score(overall), state: checkinName(latest), tone: scoreTone(overall) }
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const data = query.data
  const [selected, setSelected] = useState<number | null>(null)
  const [adding, setAdding] = useState<'checkin' | 'inspo' | null>(null)
  const [note, setNote] = useState<Note>(null)
  const count = data?.checkins.length ?? 0
  const index = selected === null || selected >= count ? count - 1 : selected
  const current = data?.checkins[index]
  return (
    <WidgetFrame
      family="glass"
      title="Physique"
      width={WIDTH}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={data === undefined ? 'Loading…' : statusLine(current)}
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(query.dataUpdatedAt)}
          // Check-ins only change when the owner adds one: the badge is for being offline.
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data !== undefined && adding !== null && (
        <AddCard
          kind={adding}
          unit={data.unit}
          onDone={(text) => {
            setAdding(null)
            if (text !== null) setNote({ text, tone: 'good' })
            if (adding === 'checkin') setSelected(null)
          }}
        />
      )}
      {data !== undefined && adding === null && (
        <Main
          data={data}
          current={current}
          index={index}
          note={note}
          setNote={setNote}
          onAdd={setAdding}
          onSelect={setSelected}
        />
      )}
    </WidgetFrame>
  )
}

function Main(props: {
  data: Data
  current: Checkin | undefined
  index: number
  note: Note
  setNote: (n: Note) => void
  onAdd: (k: 'checkin' | 'inspo') => void
  onSelect: (i: number) => void
}) {
  const { data, current, index, note, setNote } = props
  const [asking, setAsking] = useState(false)
  const { page } = useWidgetPage()
  const run = useAction(judge, { invalidates: [dashboard] })
  const agree = useAction(consent, { invalidates: [dashboard] })
  const compare = useAction(setCompare, { invalidates: [dashboard] })

  const start = (c: Checkin) => {
    const refs = data.compare ? Math.min(MAX_JUDGE_REFERENCES, data.inspiration.length) : 0
    const photos = Math.min(MAX_JUDGE_PHOTOS, c.photos.length)
    setNote({
      text: `Sending ${String(photos)} photo(s)${refs > 0 ? ` + ${String(refs)} inspiration reference(s)` : ''} to Claude for judging...`,
      tone: 'neutral',
    })
    run.mutate(
      { index: c.index },
      {
        onSuccess: (r) => {
          setNote(
            r.refNote !== null
              ? {
                  text: `Judged by ${r.model} WITHOUT inspiration: the AI declined the reference images; try different ones.`,
                  tone: 'warn',
                }
              : {
                  text: `Judged by ${r.model}${r.refsUsed > 0 ? ` vs ${String(r.refsUsed)} inspiration photo(s).` : '.'}`,
                  tone: 'good',
                },
          )
        },
        onError: (err: CoreError) => {
          setNote({ text: `AI couldn't judge this check-in: ${err.message}`, tone: 'bad' })
        },
      },
    )
  }

  const judgeClicked = () => {
    if (current === undefined) return
    if (current.photos.length === 0) {
      setNote({
        text: 'This check-in has no photos to judge. Add a check-in with photos first.',
        tone: 'warn',
      })
      return
    }
    if (!data.consent.given) {
      setAsking(true)
      return
    }
    start(current)
  }

  if (asking && current !== undefined) {
    return (
      <ConsentCard
        data={data}
        current={current}
        pending={agree.isPending}
        onAnswer={(yes) => {
          setAsking(false)
          if (!yes) return
          agree.mutate(
            { given: true },
            {
              onSuccess: () => {
                start(current)
              },
            },
          )
        }}
      />
    )
  }

  const weights = data.checkins.filter((c) => c.weight !== null).slice(-5)
  // The weekly appearance check (#688): open on the portal's page, waiting in More on the desktop.
  const looks = (
    <Fold title="Appearance check" open={page}>
      <AppearanceSection data={data} />
    </Fold>
  )
  return (
    <>
      <Photos key={current?.index ?? -1} checkin={current} />
      {current !== undefined && current.note !== '' && (
        <p style={{ ...muted, fontStyle: 'italic' }}>{`“${current.note}”`}</p>
      )}
      <Scores checkin={current} />
      <div style={row}>
        <Button
          onClick={() => {
            props.onAdd('checkin')
          }}
        >
          + Add check-in
        </Button>
        <Button
          variant="primary"
          disabled={run.isPending || current === undefined}
          onClick={judgeClicked}
        >
          {run.isPending ? 'Judging...' : 'Judge me'}
        </Button>
        <Button
          onClick={() => {
            props.onAdd('inspo')
          }}
        >
          + Add inspiration
        </Button>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Toggle
            label="Compare to inspiration"
            checked={data.compare}
            disabled={compare.isPending}
            onChange={(on) => {
              compare.mutate({ on })
            }}
          />
          <span style={muted} aria-hidden>
            Compare to inspiration
          </span>
        </span>
      </div>
      {note !== null && (
        <p style={{ ...tone(note.tone), margin: '8px 2px 0' }} role="status">
          {note.text}
        </p>
      )}
      {page && looks}
      <Fold title="More">
        {!page && looks}
        {current !== undefined && (
          <p style={muted}>
            {`${current.date}${current.weight === null ? '' : `  •  ${String(current.weight)} ${unitWord(data.unit)}`}  •  ${current.status}`}
          </p>
        )}
        <Card title="Top 3 focus">
          <ol style={{ margin: 0, paddingLeft: 18 }}>
            {focusFor(data, index).map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ol>
        </Card>
        {weights.length > 1 && (
          <Card title="Weight trend (last 5)">
            <Sparkline
              values={weights.map((w) => w.weight ?? 0)}
              label={`The last ${String(weights.length)} check-in weights`}
              width={WIDTH - 40}
              height={40}
            />
            <WeightDelta first={weights[0]} last={weights.at(-1)} unit={data.unit} />
          </Card>
        )}
        {weights.length === 1 && (
          <Card title="Weight">
            <p style={muted}>
              {`${String(weights[0]?.weight)} ${unitWord(data.unit)} on ${weights[0]?.date ?? ''}`}
            </p>
          </Card>
        )}
        {current !== undefined && current.photos.length > SHOWN_PHOTOS && (
          <Fold
            title={`More photos  (${String(Math.min(6, current.photos.length) - SHOWN_PHOTOS)})`}
          >
            <Thumbs photos={current.photos.slice(SHOWN_PHOTOS, 6)} />
          </Fold>
        )}
        {current?.advice !== null && current?.advice !== undefined && (
          <Fold
            title={`Advice${current.judgedAt === null ? '' : `  (${new Date(current.judgedAt).toLocaleString()})`}`}
            open
          >
            <AdviceCards advice={current.advice} />
          </Fold>
        )}
        {data.checkins.length > 1 && (
          <Fold title={`History  (${String(data.checkins.length)} check-ins)`}>
            {[...data.checkins].reverse().map((c) => (
              <Button
                key={c.index}
                aria-pressed={c.index === index}
                onClick={() => {
                  props.onSelect(c.index)
                }}
              >
                {`${c.date}   ${c.weight === null ? '' : `${String(c.weight)} ${unitWord(data.unit)}   `}${String(c.photos.length)} photo(s)   ${c.scores?.Overall === undefined ? 'pending review' : `overall ${String(c.scores.Overall)}/10`}`}
              </Button>
            ))}
          </Fold>
        )}
        <Fold title={`Inspiration  (${String(data.inspiration.length)})`}>
          <InspirationBoard data={data} />
        </Fold>
        <Fold title="Judge prompt">
          <PromptEditor key={data.prompt} data={data} />
        </Fold>
        <ConsentFooter data={data} />
      </Fold>
    </>
  )
}

/** How many photos the body shows; the rest wait under More. */
const SHOWN_PHOTOS = 3

const tiles: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: `repeat(${String(SHOWN_PHOTOS)}, minmax(0, 1fr))`,
  gap: 6,
}
const caption: CSSProperties = {
  ...muted,
  margin: '2px 2px 0',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/** The shown check-in's first three photos as tall tiles, each named; a click enlarges one. */
function Photos({ checkin }: { checkin: Checkin | undefined }) {
  const [big, setBig] = useState<Photo | null>(null)
  const photos = checkin?.photos.slice(0, SHOWN_PHOTOS) ?? []
  if (photos.length === 0) {
    return (
      <div role="group" aria-label="Photos" style={tiles}>
        <div style={{ ...TALL, display: 'grid', placeItems: 'center' }}>
          <span style={muted}>No photos</span>
        </div>
      </div>
    )
  }
  return (
    <>
      <div role="group" aria-label="Photos" style={tiles}>
        {photos.map((p) => (
          <figure key={p.name} style={{ margin: 0, minWidth: 0 }}>
            <Thumb
              photo={p}
              size="tall"
              onClick={() => {
                setBig(p)
              }}
            />
            <figcaption style={caption}>{p.name}</figcaption>
          </figure>
        ))}
      </div>
      {big !== null && <Enlarged photo={big} onClose={setBig} />}
    </>
  )
}

/** The Overall score big in its tone, and the other categories as chips in theirs. */
function Scores({ checkin }: { checkin: Checkin | undefined }) {
  const scores = checkin?.scores ?? null
  const overall = scores?.Overall
  const t = overall === undefined ? undefined : scoreTone(overall)
  return (
    <Card>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <div
          aria-label={`Overall ${overall === undefined ? 'pending' : `${score(overall)} out of 10`}`}
          style={{ display: 'flex', alignItems: 'baseline', gap: 2, flex: 'none' }}
        >
          <span
            data-tone={t ?? 'neutral'}
            style={{
              fontFamily: 'var(--wb-font-number)',
              fontSize: 32,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
              lineHeight: 1,
              color: t === undefined ? 'var(--wb-text-muted)' : `var(--wb-tone-${t}-to)`,
            }}
          >
            {overall === undefined ? '--' : score(overall)}
          </span>
          <span style={{ fontSize: 11, color: 'var(--wb-text-muted)' }}>/10</span>
        </div>
        <ul
          aria-label="Part scores"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            margin: 0,
            padding: 0,
            listStyle: 'none',
            minWidth: 0,
          }}
        >
          {CATEGORIES.filter((c) => c !== 'Overall').map((cat) => {
            const v = scores?.[cat]
            return (
              <li key={cat} data-tone={v === undefined ? 'neutral' : scoreTone(v)}>
                <Chip tone={v === undefined ? 'neutral' : scoreTone(v)}>
                  {`${cat} ${v === undefined ? 'pending' : score(v)}`}
                </Chip>
              </li>
            )
          })}
        </ul>
      </div>
    </Card>
  )
}

function WeightDelta(props: {
  first: Checkin | undefined
  last: Checkin | undefined
  unit: Data['unit']
}) {
  const { first, last } = props
  if (first?.weight == null || last?.weight == null) return null
  const d = last.weight - first.weight
  const text = `${d > 0 ? '+' : d < 0 ? '-' : ''}${Math.abs(d).toFixed(1)} ${unitWord(props.unit)} since ${first.date}`
  return <p style={tone(d <= 0 ? 'good' : 'warn')}>{text}</p>
}

function Fold(props: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={props.open} style={{ marginTop: 8 }}>
      <summary
        style={{ cursor: 'pointer', fontSize: 11, fontWeight: 700, color: 'var(--wb-text-muted)' }}
      >
        {props.title}
      </summary>
      <div style={{ marginTop: 6 }}>{props.children}</div>
    </details>
  )
}

const ADVICE: [keyof NonNullable<Checkin['advice']>, string, Tone][] = [
  ['physique_notes', 'Physique', 'warn'],
  ['priorities', 'Priorities', 'good'],
  ['vs_inspiration', 'Vs. inspiration', 'bad'],
  ['grooming', 'Grooming', 'info'],
  ['fashion', 'Fashion', 'neutral'],
]

function AdviceCards({ advice }: { advice: NonNullable<Checkin['advice']> }) {
  return (
    <>
      {advice.ref_note !== null ? (
        <p style={tone('warn')}>{advice.ref_note}</p>
      ) : advice.refs_used > 0 ? (
        <p style={muted}>{`Compared against ${String(advice.refs_used)} inspiration photo(s).`}</p>
      ) : null}
      {ADVICE.map(([key, title, t]) => {
        const items = advice[key]
        if (!Array.isArray(items) || items.length === 0) return null
        return (
          <Card key={key} title={title} accent={t}>
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              {items.map((it, i) => (
                <li key={i}>{it}</li>
              ))}
            </ul>
          </Card>
        )
      })}
    </>
  )
}

/** A tall tile in the body's row of three: the column's third, at 4:5. */
const TALL: CSSProperties = {
  width: '100%',
  aspectRatio: '4 / 5',
  objectFit: 'cover',
  borderRadius: 8,
  background: 'var(--wb-control-bg)',
}

/** One photo, loaded through physique.photo: the thumbnail if there is one, else the larger copy. */
function Thumb(props: {
  photo: Photo
  size?: 'thumb' | 'tall' | 'view'
  title?: string
  onClick?: () => void
}) {
  const p = props.photo
  const id = props.size === 'view' ? (p.view ?? p.original) : (p.thumb ?? p.view ?? p.original)
  const img = useQuery(photo, { id })
  const style: CSSProperties =
    props.size === 'view'
      ? { maxWidth: '100%', maxHeight: 420, borderRadius: 8 }
      : props.size === 'tall'
        ? { ...TALL, display: 'block', cursor: 'pointer' }
        : { width: 56, height: 70, objectFit: 'cover', borderRadius: 8, cursor: 'pointer' }
  if (img.data === undefined)
    return <div style={{ ...style, background: 'var(--wb-control-bg)' }} />
  return (
    <img
      src={`data:${img.data.type};base64,${img.data.data}`}
      alt={props.title ?? p.name}
      title={props.title ?? p.name}
      style={style}
      onClick={props.onClick}
    />
  )
}

/** One photo enlarged in place, with a Close button. */
function Enlarged(props: { photo: Photo; onClose: (p: null) => void }) {
  return (
    <div role="dialog" aria-label={props.photo.name} style={{ marginTop: 8 }}>
      <Thumb photo={props.photo} size="view" />
      <Button
        onClick={() => {
          props.onClose(null)
        }}
      >
        Close
      </Button>
    </div>
  )
}

function Thumbs({ photos }: { photos: readonly Photo[] }) {
  const [big, setBig] = useState<Photo | null>(null)
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {photos.map((p) => (
          <Thumb
            key={p.name}
            photo={p}
            onClick={() => {
              setBig(p)
            }}
          />
        ))}
      </div>
      {big !== null && <Enlarged photo={big} onClose={setBig} />}
    </>
  )
}

/** The appearance check's categories, in the reply's order (#687). */
const LOOKS: [string, string][] = [
  ['hair', 'Hair'],
  ['facial_hair', 'Facial hair'],
  ['skin', 'Skin'],
  ['clothes_fit', 'Clothes fit'],
  ['posture', 'Posture'],
]
const LAST_TIME: Record<string, [string, Tone]> = {
  done: ['✅ done', 'good'],
  not_done: ['❌ not done', 'bad'],
  cant_tell: ['❔ can’t tell', 'neutral'],
}
const STATE_WORDS: Record<string, string> = {
  asked: 'asked, waiting',
  answered: 'answered',
  missed: 'missed',
  not_asked: 'not asked',
}
export const APPEARANCE_OFF_LINE =
  'Switch it on and set its hours in the hub: Portals, Physique, Goals.'

/**
 * The weekly appearance check (#688): the latest check's photo, overall, categories, "Do next"
 * and last time's items, then a row per week. Off, or with no hours: one line pointing to the
 * hub's Goals, never a second settings form. A drawn check never reaches here (#686).
 */
export function AppearanceSection({ data }: { data: Data }) {
  const [big, setBig] = useState<Photo | null>(null)
  const again = useAction(judgeAppearance, { invalidates: [dashboard] })
  const [error, setError] = useState<string | null>(null)
  const a = data.appearance
  const latest = a.latest
  if (!a.on || !a.windowSet) {
    return (
      <>
        <p style={muted}>{APPEARANCE_OFF_LINE}</p>
        {a.history.length > 0 && <AppearanceHistory history={a.history} />}
      </>
    )
  }
  const overall = latest?.scores?.overall
  return (
    <>
      {latest === null ? (
        <p style={muted}>No check yet: the first ask comes at a random moment this week.</p>
      ) : (
        <Card title={`Week of ${latest.weekOf}  •  ${STATE_WORDS[latest.state] ?? latest.state}`}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', minWidth: 0 }}>
            {latest.photo !== null && (
              <div style={{ width: 96, flex: 'none' }}>
                <Thumb
                  photo={latest.photo}
                  size="tall"
                  title="Appearance check photo"
                  onClick={() => {
                    setBig(latest.photo)
                  }}
                />
              </div>
            )}
            <div style={{ minWidth: 0 }}>
              <div
                aria-label={`Appearance ${overall === undefined ? 'not judged' : `${String(overall)} out of 10`}`}
                style={{
                  fontFamily: 'var(--wb-font-number)',
                  fontSize: 28,
                  fontWeight: 700,
                  lineHeight: 1,
                  color:
                    overall === undefined
                      ? 'var(--wb-text-muted)'
                      : `var(--wb-tone-${scoreTone(overall)}-to)`,
                }}
              >
                {overall === undefined ? '--' : String(overall)}
                <span style={{ fontSize: 11, color: 'var(--wb-text-muted)' }}>/10</span>
              </div>
              {latest.scores !== null && (
                <ul
                  aria-label="Appearance scores"
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    margin: '6px 0 0',
                    padding: 0,
                    listStyle: 'none',
                  }}
                >
                  {LOOKS.map(([key, label]) => {
                    const v = latest.scores?.[key]
                    return (
                      <li key={key}>
                        <Chip tone={v === undefined ? 'neutral' : scoreTone(v)}>
                          {`${label} ${v === undefined ? '--' : String(v)}`}
                        </Chip>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
          {big !== null && <Enlarged photo={big} onClose={setBig} />}
          {latest.state === 'answered' && latest.scores === null && (
            <div style={row}>
              <span style={muted}>Not judged yet</span>
              <Button
                disabled={again.isPending}
                onClick={() => {
                  setError(null)
                  again.mutate(
                    { id: latest.id },
                    {
                      onError: (err: CoreError) => {
                        setError(err.message)
                      },
                    },
                  )
                }}
              >
                {again.isPending ? 'Judging...' : 'Judge again'}
              </Button>
            </div>
          )}
          {error !== null && (
            <p style={tone('bad')} role="alert">
              {error}
            </p>
          )}
          {latest.doNext.length > 0 && (
            <Card title="Do next" accent="good">
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {latest.doNext.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            </Card>
          )}
          {latest.previous.length > 0 && (
            <Card title="Last time" accent="info">
              <ul aria-label="Last time" style={{ margin: 0, paddingLeft: 16 }}>
                {latest.previous.map((p, i) => {
                  const [words, t] = LAST_TIME[p.state] ?? ['❔', 'neutral']
                  return (
                    <li key={i}>
                      {`${p.item} `}
                      <span style={tone(t)}>{words}</span>
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
        </Card>
      )}
      {a.history.length > 0 && <AppearanceHistory history={a.history} />}
    </>
  )
}

function AppearanceHistory({ history }: { history: Data['appearance']['history'] }) {
  return (
    <ul
      aria-label="Appearance history"
      style={{ margin: '6px 0 0', paddingLeft: 0, listStyle: 'none' }}
    >
      {history.map((h) => (
        <li key={h.id} style={muted}>
          {`${h.weekOf}   ${h.overall === null ? '--' : `${String(h.overall)}/10`}   ${STATE_WORDS[h.state] ?? h.state}`}
        </li>
      ))}
    </ul>
  )
}

function InspirationBoard({ data }: { data: Data }) {
  const archive = useAction(archiveInspiration, { invalidates: [dashboard] })
  if (data.inspiration.length === 0) {
    return <p style={muted}>No inspiration yet. Use + Add inspiration.</p>
  }
  const newest = [...data.inspiration].sort((a, b) =>
    (b.addedAt ?? '').localeCompare(a.addedAt ?? ''),
  )
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {newest.map((e) => (
          <div key={e.id} style={{ display: 'grid', gap: 2 }}>
            <Thumb
              photo={e.photo}
              title={[e.label, e.note].filter((x) => x !== '').join(' - ') || e.photo.name}
            />
            <Button
              aria-label={`Archive ${e.label === '' ? e.photo.name : e.label}`}
              disabled={archive.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Remove inspiration ${e.label === '' ? e.photo.name : `'${e.label}'`}?\nThe photo will be moved to the archive, not deleted.`,
                  )
                ) {
                  archive.mutate({ id: e.id })
                }
              }}
            >
              ✕
            </Button>
          </div>
        ))}
      </div>
      <p style={muted}>
        {`Judge me sends the newest ${String(MAX_JUDGE_REFERENCES)} when Compare is on.`}
      </p>
    </>
  )
}

function PromptEditor({ data }: { data: Data }) {
  // Keyed by the saved prompt, so a newly saved one starts a fresh draft.
  const [text, setText] = useState(data.prompt)
  const save = useAction(setPrompt, { invalidates: [dashboard] })
  return (
    <>
      <textarea
        aria-label="Judge prompt"
        value={text}
        rows={6}
        style={{ width: '100%', fontSize: 11 }}
        onChange={(e) => {
          setText(e.target.value)
        }}
      />
      <div style={row}>
        <Button
          disabled={save.isPending || text.trim() === ''}
          onClick={() => {
            save.mutate({ prompt: text })
          }}
        >
          Save prompt
        </Button>
        <Button
          onClick={() => {
            setText(data.defaultPrompt)
          }}
        >
          Reset to default
        </Button>
      </div>
    </>
  )
}

/** The screen before photos first go to Claude: what is sent, where, and what it costs. */
function ConsentCard(props: {
  data: Data
  current: Checkin
  pending: boolean
  onAnswer: (yes: boolean) => void
}) {
  const refs = props.data.compare
    ? Math.min(MAX_JUDGE_REFERENCES, props.data.inspiration.length)
    : 0
  return (
    <Card title="Send photos to Claude?" accent="warn">
      <p>“Judge me” sends photos to Claude, Anthropic’s AI, for scores and advice:</p>
      <ul style={{ paddingLeft: 18 }}>
        <li>
          {`up to ${String(MAX_JUDGE_PHOTOS)} photos of the check-in you’re judging (this one has ${String(props.current.photos.length)}), shrunk to ${String(AI_IMAGE_EDGE)} px;`}
        </li>
        <li>
          {props.data.compare
            ? `with Compare on, the newest ${String(MAX_JUDGE_REFERENCES)} inspiration images, which may show other people (now ${String(refs)});`
            : 'no inspiration images while Compare is off;'}
        </li>
        <li>your judge prompt.</li>
      </ul>
      <p>
        With the weekly appearance check on, the photo you send it is sent to Claude too, to judge
        your grooming and appearance. It may show your surroundings and other people.
      </p>
      <p>
        They go to Anthropic’s API under its data policy, only when you press Judge me. A judgement
        costs about 3–6¢ and counts toward the AI caps. Nothing else is sent, and you can withdraw
        this at the bottom of this widget.
      </p>
      <div style={row}>
        <Button
          variant="primary"
          disabled={props.pending}
          onClick={() => {
            props.onAnswer(true)
          }}
        >
          I agree, judge me
        </Button>
        <Button
          onClick={() => {
            props.onAnswer(false)
          }}
        >
          Not now
        </Button>
      </div>
    </Card>
  )
}

function ConsentFooter({ data }: { data: Data }) {
  const withdraw = useAction(consent, { invalidates: [dashboard] })
  if (!data.consent.given) return null
  return (
    <p style={muted}>
      {`You agreed to send photos to Claude${data.consent.at === null ? '' : ` on ${new Date(data.consent.at).toLocaleDateString()}`}. `}
      <Button
        disabled={withdraw.isPending}
        onClick={() => {
          withdraw.mutate({ given: false })
        }}
      >
        Withdraw
      </Button>
    </p>
  )
}

/** Adding a check-in or inspiration: choose or paste images, then a weight or a label, and a note. */
function AddCard(props: {
  kind: 'checkin' | 'inspo'
  unit: Data['unit']
  onDone: (note: string | null) => void
}) {
  const isInspo = props.kind === 'inspo'
  const [queue, setQueue] = useState<File[]>([])
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const addC = useAction(addCheckin, { invalidates: [dashboard] })
  const addI = useAction(addInspiration, { invalidates: [dashboard] })

  const add = (files: File[]) => {
    if (files.length === 0) {
      setError('Nothing pasteable on the clipboard. Copy an image or image files first.')
      return
    }
    setError(null)
    setQueue((q) => [...q, ...files.filter((f) => !q.includes(f))])
  }
  const onPaste = (e: ClipboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      if (e.clipboardData.files.length === 0) return
    }
    e.preventDefault()
    add(imagesOf(e.clipboardData.files))
  }

  const save = async () => {
    setError(null)
    let weight: number | undefined
    if (!isInspo && first.trim() !== '') {
      weight = Number(first.trim())
      if (!Number.isFinite(weight)) {
        setError(
          props.unit === 'lb'
            ? 'Enter a weight in lb (e.g. 192.4)'
            : 'Enter a weight in kg (e.g. 87.3)',
        )
        return
      }
    }
    if (isInspo && queue.length === 0) {
      setError('Add at least one image.')
      return
    }
    if (!isInspo && weight === undefined && queue.length === 0) {
      setError('Add photos or a weight')
      return
    }
    setBusy(true)
    try {
      const uploads = await Promise.all(queue.map(prepare))
      if (isInspo) {
        const r = await addI.mutateAsync({ label: first, note: second, images: uploads })
        props.onDone(`Added ${String(r.added)} inspiration photo(s).`)
      } else {
        const r = await addC.mutateAsync({
          ...(weight === undefined ? {} : { weight }),
          note: second,
          photos: uploads,
        })
        props.onDone(
          r.photos > 0 ? `Check-in saved with ${String(r.photos)} photo(s).` : 'Check-in saved.',
        )
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div onPaste={onPaste}>
      <Card title={isInspo ? 'Add inspiration' : 'Add check-in'}>
        <p style={muted}>
          Choose photos, or paste (Ctrl+V) an image or copied image files. Paste again to add more.
        </p>
        <input
          type="file"
          accept="image/*"
          multiple
          aria-label="Choose photos"
          onChange={(e) => {
            add(imagesOf(e.target.files))
          }}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {queue.map((f, i) => (
            <Button
              key={i}
              aria-label={`Remove ${f.name}`}
              onClick={() => {
                setQueue((q) => q.filter((x) => x !== f))
              }}
            >
              {`${f.name} ✕`}
            </Button>
          ))}
        </div>
        <p style={muted}>
          {queue.length > 0 ? `${String(queue.length)} image(s) queued` : 'No images queued'}
        </p>
        <label style={muted}>
          {isInspo ? 'Name / label (optional)' : `Weight (${unitWord(props.unit)})`}
          <input
            value={first}
            onChange={(e) => {
              setFirst(e.target.value)
            }}
            style={{ display: 'block', width: '100%' }}
          />
        </label>
        <label style={muted}>
          {isInspo ? 'What you like about the look (optional)' : 'Note (optional)'}
          <textarea
            value={second}
            rows={3}
            onChange={(e) => {
              setSecond(e.target.value)
            }}
            style={{ display: 'block', width: '100%' }}
          />
        </label>
        {error !== null && (
          <p style={tone('bad')} role="alert">
            {error}
          </p>
        )}
        <div style={row}>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void save()
            }}
          >
            {busy ? 'Saving…' : isInspo ? 'Save' : 'Save check-in'}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              props.onDone(null)
            }}
          >
            Cancel
          </Button>
        </div>
      </Card>
    </div>
  )
}
