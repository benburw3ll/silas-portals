// Physique's widget (N6, docs/design/v1-screens.md section 2): the shown check-in (the latest
// by default) as its first three photos, the Overall score big and the other scores as chips,
// then the buttons to add a check-in, judge it and add inspiration, and the Compare switch. Under
// the photos, their day and the weight on it from the Weight portal; no weight chart, as Weight
// has its own. The appearance check is its own fold, its score in the title. Everything else (the
// focus, the advice, the history, the inspiration board, the judge prompt) waits under "More". Judge me sends the photos to Claude at once: the
// owner is the portal's only user, so there is no consent step (#756).
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  dayLabel,
  Num,
  StaleBadge,
  Toggle,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useState, type ClipboardEvent, type CSSProperties } from 'react'
import type { z } from 'zod'
import {
  addCheckin,
  addInspiration,
  archiveInspiration,
  beforeAfter,
  CATEGORIES,
  dashboard,
  judge,
  judgeAppearance,
  MAX_JUDGE_PHOTOS,
  MAX_JUDGE_REFERENCES,
  PHOTO_SIDES,
  PhotoSide,
  setCompare,
  setPhotoSide,
  setPrompt,
  updated,
  type Dashboard,
  type PhotoSideT,
} from '../contract.ts'
import { apartWords } from '../format.ts'
import { imagesOf, prepare } from './images.ts'
import { count, Enlarged, Fold, inZone, muted, row, Thumb, useBox, type Photo } from './pieces.tsx'
import { ProgressSection } from './progress.tsx'

type Data = z.output<typeof Dashboard>
type Checkin = Data['checkins'][number]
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

const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)`, fontSize: 11 })
/** A plain line in the body's small secondary text: the empty body's next step (#1496). */
const plain: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-secondary)' }
/** A failed read in Money's style (plugins/money/ui): one red line. */
const failed: CSSProperties = { margin: 0, fontSize: 13, color: 'var(--wb-tone-bad)' }
const unitWord = (u: Data['unit']) => (u === 'lb' ? 'lb' : 'kg')
/** A score as the mockup writes it: one decimal, "8.0" rather than "8". */
const score = (v: number) => v.toFixed(1)
/** The widget's width: the dock column's (docs/design/v1-screens.md section 2). */
const WIDTH = 340
/** From this wide (the body's own box, on the portal's page) the body takes two columns (#1075). */
export const WIDE_FROM = 640

/** A check-in's day of the week, from its local date ("2026-03-01" is a Sunday). */
export function weekday(date: string): string {
  const d = new Date(`${date}T12:00:00Z`)
  return Number.isNaN(d.getTime())
    ? date
    : d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
}

/** What an entry is, as the body writes it (#682). An entry with no kind is a check-in. */
export const kindLabel = (kind: Checkin['kind'] | undefined) =>
  kind === 'candid' ? 'Candid' : 'Check-in'

/** Today's day key on the owner's clock, as the check-ins' dates are the owner's. */
export function todayIn(timeZone: string | undefined, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(now)
}

/**
 * How old a check-in is, in words (#1442): its weekday within the last 6 days ("Sunday"); past
 * that its age, "8 days ago" under two weeks, then whole weeks ("5 weeks ago"), so an old one
 * never reads as last Sunday's. With no today, the weekday. Words only: no tone, nothing sent.
 */
export function checkinAge(date: string, today?: string): string {
  const days =
    today === undefined
      ? Number.NaN
      : Math.round(
          (Date.parse(`${today}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000,
        )
  if (!(days >= 7)) return weekday(date)
  if (days < 14) return `${String(days)} days ago`
  return `${String(Math.floor(days / 7))} weeks ago`
}

/**
 * "Check-in #14 · Sunday" (or "Candid #15 · Tuesday", "Check-in #9 · 5 weeks ago"): the entry's
 * number from one and how old it is.
 */
const checkinName = (c: Checkin, today?: string) =>
  `${kindLabel(c.kind)} #${String(c.index + 1)} · ${checkinAge(c.date, today)}`

/** The status line under the title: the shown check-in, and whether it waits for scores. */
export function statusLine(c: Checkin | undefined, today?: string): string {
  if (c === undefined) return 'No check-ins yet'
  return `${checkinName(c, today)}${c.scores === null ? ' · scores pending' : ''}`
}

/** The compact line (#295): the latest Overall score and the latest check-in's name. */
export function compactLine(
  data: Data | undefined,
  failed: boolean,
  offline: boolean,
  today?: string,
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
    ? { value: '--', state: `${checkinName(latest, today)} · scores pending`, tone: 'neutral' }
    : { value: score(overall), state: checkinName(latest, today), tone: scoreTone(overall) }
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
  // On the portal's page the body takes the page's width, and lays out wide when it has the room.
  const { page } = useWidgetPage()
  const [box, watch] = useBox(WIDE_FROM)
  // The owner's day, so an old check-in says how old it is (#1442).
  const today = todayIn(useOwner()?.timeZone)
  return (
    <WidgetFrame
      family="glass"
      title="Physique"
      width={WIDTH}
      page={page ? 'wide' : undefined}
      compact={compactLine(data, query.error !== null, offline, today)}
      // Loading… only while the first read is on its way: a failed one says so in the body.
      subtitle={
        data !== undefined
          ? statusLine(current, today)
          : query.error === null
            ? 'Loading…'
            : undefined
      }
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(query.dataUpdatedAt)}
          // Check-ins only change when the owner adds one: the badge is for being offline.
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      <div ref={watch}>
        {query.error !== null && (
          <p role="alert" style={failed}>
            {query.error.message}
          </p>
        )}
        {data !== undefined && adding !== null && (
          // On the page the add card keeps the narrow body's width, centred, as before the wide frame.
          <div style={page ? { maxWidth: WIDTH, margin: '0 auto' } : undefined}>
            <AddCard
              kind={adding}
              unit={data.unit}
              todayKind={data.todayKind}
              onDone={(text) => {
                setAdding(null)
                if (text !== null) setNote({ text, tone: 'good' })
                if (adding === 'checkin') setSelected(null)
              }}
            />
          </div>
        )}
        {data !== undefined && adding === null && (
          <Main
            data={data}
            current={current}
            index={index}
            note={note}
            wide={page && box.wide}
            setNote={setNote}
            onAdd={setAdding}
            onSelect={setSelected}
          />
        )}
      </div>
    </WidgetFrame>
  )
}

function Main(props: {
  data: Data
  current: Checkin | undefined
  index: number
  note: Note
  /** On the portal's page with the room (#1075): the check-in on the left, Progress on the right. */
  wide: boolean
  setNote: (n: Note) => void
  onAdd: (k: 'checkin' | 'inspo') => void
  onSelect: (i: number) => void
}) {
  const { data, current, index, note, setNote, wide } = props
  const { page } = useWidgetPage()
  // Times on the owner's clock, as the check-ins' days are the owner's, not this screen's.
  const timeZone = useOwner()?.timeZone
  const run = useAction(judge, { invalidates: [dashboard] })
  const compare = useAction(setCompare, { invalidates: [dashboard] })

  const start = (c: Checkin) => {
    const refs = data.compare ? Math.min(MAX_JUDGE_REFERENCES, data.inspiration.length) : 0
    const photos = Math.min(MAX_JUDGE_PHOTOS, c.photos.length)
    setNote({
      text: `Sending ${count(photos, 'photo')}${refs > 0 ? ` + ${count(refs, 'inspiration reference')}` : ''} to Claude for judging…`,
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
                  text: `Judged by ${r.model}${r.refsUsed > 0 ? ` vs ${count(r.refsUsed, 'inspiration photo')}.` : '.'}`,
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
    start(current)
  }

  // The weekly appearance check (#688): open on the portal's page, a closed fold on the desktop
  // whose title carries the newest score, so the small body shows it without opening anything.
  const looks = (
    <Fold title={appearanceTitle(data.appearance)} open={page}>
      <AppearanceSection data={data} />
    </Fold>
  )
  const checkin = (
    <>
      {current === undefined ? (
        // Before the first check-in: the one next step, not an empty tile and pending chips (#842).
        <Card>
          <p style={plain}>
            Add a check-in: a few photos. Your weight comes from the Weight portal by itself.
          </p>
        </Card>
      ) : (
        <>
          <Photos key={current.index} checkin={current} unit={data.unit} />
          {current.photos.length > 0 && (
            <BeforeAfter key={`ba-${String(current.index)}`} checkin={current} />
          )}
          {current.note !== '' && (
            <p style={{ ...muted, fontStyle: 'italic' }}>{`“${current.note}”`}</p>
          )}
          <Scores checkin={current} />
        </>
      )}
      <div style={row}>
        <Button
          {...(current === undefined ? { variant: 'primary' as const } : {})}
          onClick={() => {
            props.onAdd('checkin')
          }}
        >
          + Add check-in
        </Button>
        {current !== undefined && (
          <Button variant="primary" disabled={run.isPending} onClick={judgeClicked}>
            {run.isPending ? 'Judging…' : 'Judge me'}
          </Button>
        )}
        <Button
          onClick={() => {
            props.onAdd('inspo')
          }}
        >
          + Add inspiration
        </Button>
        {/* With no inspiration saved the switch changes nothing, so it waits for one (#906). */}
        {data.inspiration.length > 0 && (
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
        )}
      </div>
      {note !== null && (
        <p style={{ ...tone(note.tone), margin: '8px 2px 0' }} role="status">
          {note.text}
        </p>
      )}
    </>
  )
  // Body change week by week (#942): open on the portal's page, one closed line on the desktop.
  const progressFold = (
    <Fold title="Progress" open={page}>
      <ProgressSection checkins={data.checkins} />
    </Fold>
  )
  // The check-ins, newest first: under More, or open under the check-in when the body is wide.
  const history = data.checkins.length > 1 && (
    <Fold title={historyTitle(data.checkins)} open={wide}>
      {[...data.checkins].reverse().map((c) => (
        <Button
          key={c.index}
          aria-pressed={c.index === index}
          data-kind={c.kind}
          onClick={() => {
            props.onSelect(c.index)
          }}
        >
          {`${kindLabel(c.kind)} · ${dayLabel(c.date)} · ${c.weighIn === null ? '' : `${c.weighIn.weight.toFixed(1)} ${unitWord(data.unit)} · `}${count(c.photos.length, 'photo')} · ${c.scores?.Overall === undefined ? 'pending review' : `overall ${String(c.scores.Overall)}/10`}`}
        </Button>
      ))}
    </Fold>
  )
  const more = (
    <Fold title="More">
      {current !== undefined && (
        <p style={muted}>{`${photoDayLine(current, data.unit)} · ${current.status}`}</p>
      )}
      <Card title="Top 3 focus">
        <ol style={{ margin: 0, paddingLeft: 18 }}>
          {focusFor(data, index).map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ol>
      </Card>
      {current !== undefined && current.photos.length > SHOWN_PHOTOS && (
        <Fold title={`More photos  (${String(Math.min(6, current.photos.length) - SHOWN_PHOTOS)})`}>
          <Thumbs photos={current.photos.slice(SHOWN_PHOTOS, 6)} />
        </Fold>
      )}
      {current?.advice !== null && current?.advice !== undefined && (
        <Fold
          title={`Advice${current.judgedAt === null ? '' : `  (${new Date(current.judgedAt).toLocaleString(undefined, inZone(timeZone))})`}`}
          open
        >
          <AdviceCards advice={current.advice} />
        </Fold>
      )}
      {!wide && history}
      <Fold title={`Inspiration  (${String(data.inspiration.length)})`}>
        <InspirationBoard data={data} />
      </Fold>
      <Fold title="Judge prompt">
        <PromptEditor key={data.prompt} data={data} />
      </Fold>
    </Fold>
  )
  if (wide) {
    // Two columns (#1075): the check-in, its history and the rest on the left, Progress beside it.
    return (
      <div data-layout="wide" style={columns}>
        <div data-column="check-in" style={{ minWidth: 0 }}>
          {checkin}
          {history}
          {looks}
          {more}
        </div>
        <div data-column="progress" style={{ minWidth: 0 }}>
          {progressFold}
        </div>
      </div>
    )
  }
  return (
    <>
      {checkin}
      {looks}
      {progressFold}
      {more}
    </>
  )
}

/**
 * The History fold's title, counting each kind (#1108): "History  (4 check-ins · 1 candid)", or
 * the check-ins alone when there is no candid entry.
 */
export function historyTitle(checkins: readonly Checkin[]): string {
  const candid = checkins.filter((c) => c.kind === 'candid').length
  const checks = count(checkins.length - candid, 'check-in')
  return `History  (${candid === 0 ? checks : `${checks} · ${String(candid)} candid`})`
}

/** The appearance fold's title: the newest judged week's score and day, when there is one. */
export function appearanceTitle(a: Data['appearance']): string {
  const latest = a.latest
  const overall = latest?.scores?.overall
  if (latest === null || overall === undefined) return 'Appearance check'
  return `Appearance check  (${String(overall)}/10 · week of ${dayLabel(latest.weekOf)})`
}

/** The wide body's two columns, even, with the page's gap between them. */
const columns: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 20,
  alignItems: 'start',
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

/**
 * A check-in's day and the weight for its photos: "Mon 3/2 · 182.4 lb", with the weigh-in's day
 * when it came from a day before; the day alone with no weight.
 */
export function photoDayLine(c: Checkin, unit: Data['unit']): string {
  const day = c.date.slice(0, 10)
  const w = c.weighIn
  if (w === null) return dayLabel(day)
  const at = w.date === day ? '' : ` (weighed ${dayLabel(w.date)})`
  return `${dayLabel(day)} · ${w.weight.toFixed(1)} ${unitWord(unit)}${at}`
}

/** A photo's side as the body writes it. */
export const SIDE_LABELS: Readonly<Record<PhotoSideT, string>> = {
  front: 'Front',
  back: 'Back',
  side: 'Side',
  other: 'Other',
}

/** The pick under a tile: its word and arrow on one centred line, as quiet as the day's caption. */
const sidePick: CSSProperties = {
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  gap: 2,
  width: '100%',
  minHeight: 0,
  marginTop: 2,
  padding: '1px 0',
  border: 'none',
  background: 'transparent',
  color: 'var(--wb-text-muted)',
  font: 'inherit',
  fontSize: 11,
  cursor: 'pointer',
}

/**
 * Under a check-in photo: which way it faces, as it was labelled when it came in, and the owner's
 * way to put a wrong label right. The photos are shown front, back, side, then the rest, so a
 * changed label moves the tile.
 */
function SidePicker({ photo, place }: { photo: Photo; place: number }) {
  const set = useAction(setPhotoSide, { invalidates: [dashboard] })
  return (
    <select
      aria-label={`View of photo ${String(place)}`}
      value={photo.side ?? ''}
      disabled={set.isPending}
      style={sidePick}
      onChange={(e) => {
        const side = PhotoSide.safeParse(e.currentTarget.value)
        if (side.success) set.mutate({ name: photo.name, side: side.data })
      }}
    >
      {photo.side === null && <option value="">No label yet</option>}
      {PHOTO_SIDES.map((s) => (
        <option key={s} value={s}>
          {SIDE_LABELS[s]}
        </option>
      ))}
    </select>
  )
}

/**
 * The shown check-in's first three photos as tall tiles, a click enlarges one, and under them its
 * day and weight. A check-in's photos each carry their view (front, back or side) under the tile;
 * a candid photo has none unless it was given one. A check-in without photos says so in a line,
 * not an empty tile.
 */
function Photos({ checkin, unit }: { checkin: Checkin | undefined; unit: Data['unit'] }) {
  const [big, setBig] = useState<Photo | null>(null)
  const photos = checkin?.photos.slice(0, SHOWN_PHOTOS) ?? []
  if (checkin === undefined) return null
  if (photos.length === 0) {
    return <p style={muted}>{`${photoDayLine(checkin, unit)} · no photos`}</p>
  }
  return (
    <>
      <div role="group" aria-label="Photos" style={tiles}>
        {photos.map((p, i) => (
          <figure key={p.name} style={{ margin: 0, minWidth: 0 }}>
            <Thumb
              photo={p}
              size="tall"
              onClick={() => {
                setBig(p)
              }}
            />
            {(checkin.kind === 'checkin' || p.side !== null) && (
              <SidePicker photo={p} place={i + 1} />
            )}
          </figure>
        ))}
      </div>
      <p style={caption}>{photoDayLine(checkin, unit)}</p>
      {big !== null && <Enlarged photo={big} onClose={setBig} />}
    </>
  )
}

/**
 * The shown check-in beside the one from about four weeks earlier: the picture core stitched (the
 * same one Telegram gets), before on the left, with its days under it and a step through the
 * photos when both check-ins have several. Nothing while it loads or when it can't be made; one
 * line when there is no check-in that far back yet.
 */
function BeforeAfter({ checkin }: { checkin: Checkin }) {
  const [place, setPlace] = useState(1)
  const made = useQuery(
    beforeAfter,
    { index: checkin.index, photo: place },
    { refreshOn: [updated] },
  )
  const d = made.data
  if (d === undefined) return null
  // A changed label can leave fewer pictures than the step shown: back to the first.
  if (!d.found && d.reason === 'unreadable' && place > 1) {
    setPlace(1)
    return null
  }
  if (!d.found || d.before === null || d.after === null || d.days === null) {
    return d.reason === 'no-earlier' && checkin.kind === 'checkin' ? (
      <p style={muted}>Before and after: comes with a check-in from about 4 weeks before.</p>
    ) : null
  }
  const picture = d.chatPhotos?.[0]
  if (picture === undefined) return null
  // The shown picture's view, when its photo is labelled: "Front 1 of 2 · next".
  const shownView = d.views[0] ?? null
  const days = `${dayLabel(d.before.date)} → ${dayLabel(d.after.date)} · ${apartWords(d.days)} apart`
  return (
    <Fold title={`Before and after  (${apartWords(d.days)})`} open>
      <img
        src={`data:${picture.type};base64,${picture.data}`}
        alt={`Before and after: ${days}`}
        style={{ display: 'block', width: '100%', borderRadius: 8 }}
      />
      <div style={{ ...row, alignItems: 'center', marginTop: 4 }}>
        <span style={caption}>{days}</span>
        {d.places > 1 && (
          <Button
            onClick={() => {
              setPlace(place >= d.places ? 1 : place + 1)
            }}
          >
            {`${shownView === null ? 'Photo' : SIDE_LABELS[shownView]} ${String(place)} of ${String(d.places)} · next`}
          </Button>
        )}
      </div>
    </Fold>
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
                  {cat} {v === undefined ? 'pending' : <Num>{score(v)}</Num>}
                </Chip>
              </li>
            )
          })}
        </ul>
      </div>
    </Card>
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
        <p style={muted}>{`Compared against ${count(advice.refs_used, 'inspiration photo')}.`}</p>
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
        <Card
          title={`Week of ${dayLabel(latest.weekOf)} · ${STATE_WORDS[latest.state] ?? latest.state}`}
        >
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
                          {label} <Num>{v ?? '--'}</Num>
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
                {again.isPending ? 'Judging…' : 'Judge again'}
              </Button>
            </div>
          )}
          {error !== null && (
            <p style={tone('bad')} role="alert">
              {error}
            </p>
          )}
          {latest.doNext.length > 0 && (
            <Card title="Do next">
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {latest.doNext.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            </Card>
          )}
          {latest.previous.length > 0 && (
            <Card title="Last time">
              <ul aria-label="Last time" style={{ margin: 0, paddingLeft: 16 }}>
                {latest.previous.map((p, i) => {
                  const [words, t] = LAST_TIME[p.state] ?? ['❔', 'neutral']
                  return (
                    <li key={i}>
                      {`${p.item} `}
                      <span style={tone(t)}>{words}</span>
                      {p.remark !== undefined && <span style={muted}>{` · ${p.remark}`}</span>}
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
        </Card>
      )}
      {/* Outside the week's card: a missed week since doesn't hide it. */}
      {a.learned.length > 0 && (
        <Card title="Your look so far">
          <ul aria-label="Your look so far" style={{ margin: 0, paddingLeft: 16 }}>
            {a.learned.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </Card>
      )}
      {/* The earlier weeks only: the newest is the card above. */}
      {a.history.some((h) => h.id !== latest?.id) && (
        <AppearanceHistory history={a.history.filter((h) => h.id !== latest?.id)} />
      )}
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
          {`Week of ${dayLabel(h.weekOf)} · ${h.overall === null ? (STATE_WORDS[h.state] ?? h.state) : `${String(h.overall)}/10`}`}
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
/** Adding a check-in or inspiration: choose or paste images, an inspiration's label, and a note. */
function AddCard(props: {
  kind: 'checkin' | 'inspo'
  unit: Data['unit']
  /** The kind the check-in saves with unless the owner switches it (#682). */
  todayKind: Checkin['kind']
  onDone: (note: string | null) => void
}) {
  const isInspo = props.kind === 'inspo'
  const [entryKind, setEntryKind] = useState<Checkin['kind']>(props.todayKind)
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
    // A check-in's weight is the Weight portal's weigh-in on its day, read by the server.
    if (queue.length === 0) {
      setError(isInspo ? 'Add at least one image.' : 'Add at least one photo.')
      return
    }
    setBusy(true)
    try {
      const uploads = await Promise.all(queue.map(prepare))
      if (isInspo) {
        const r = await addI.mutateAsync({ label: first, note: second, images: uploads })
        props.onDone(`Added ${count(r.added, 'inspiration photo')}.`)
      } else {
        const r = await addC.mutateAsync({
          note: second,
          photos: uploads,
          kind: entryKind,
        })
        const what = r.kind === 'candid' ? 'Candid photo' : 'Check-in'
        props.onDone(
          r.photos > 0 ? `${what} saved with ${count(r.photos, 'photo')}.` : `${what} saved.`,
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
        {!isInspo && (
          // The kind it saves with (#682): the check-in day's pick, which the owner can switch.
          <div role="group" aria-label="Save as" style={row}>
            {(['checkin', 'candid'] as const).map((k) => (
              <Button
                key={k}
                aria-pressed={entryKind === k}
                {...(entryKind === k ? { variant: 'primary' as const } : {})}
                onClick={() => {
                  setEntryKind(k)
                }}
              >
                {kindLabel(k)}
              </Button>
            ))}
          </div>
        )}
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
        {isInspo && (
          <label style={muted}>
            Name / label (optional)
            <input
              value={first}
              onChange={(e) => {
                setFirst(e.target.value)
              }}
              style={{ display: 'block', width: '100%' }}
            />
          </label>
        )}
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
            {busy
              ? 'Saving…'
              : isInspo
                ? 'Save'
                : entryKind === 'candid'
                  ? 'Save candid photo'
                  : 'Save check-in'}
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
