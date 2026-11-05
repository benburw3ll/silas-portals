// Physique's widget, laid out as v0.1's: the selected check-in (the latest by default) with its
// six scores, the top 3 focus, the last 5 weights, its photos and note; buttons to add a
// check-in, judge it and add inspiration, and the Compare switch; then folds for the advice,
// the history, the inspiration board and the judge prompt. Before photos first go to Claude, a
// consent screen says what is sent and where. In shadow mode everything that changes data is
// off, and the footer shows the parity with v0.1's files.
import type { CoreError } from '@widgetbutler/sdk/client'
import { useAction, useConnection, useQuery } from '@widgetbutler/sdk/react'
import {
  Button,
  Card,
  Sparkline,
  StaleBadge,
  Stat,
  Toggle,
  WidgetFrame,
  type Tone,
} from '@widgetbutler/ui'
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

const grid3: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }
const muted: CSSProperties = { fontSize: 11, color: 'var(--wb-text-muted)', margin: '4px 2px' }
const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)`, fontSize: 11 })
const unitWord = (u: Data['unit']) => (u === 'lb' ? 'lb' : 'kg')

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
      title="Physique & Grooming"
      width={400}
      subtitle={data === undefined ? 'Loading…' : subtitle(data, current, index)}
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

function subtitle(data: Data, c: Checkin | undefined, index: number): string {
  if (c === undefined) return 'No check-ins yet'
  const latest = index === data.checkins.length - 1
  let s = `${latest ? 'Latest check-in' : `Check-in ${String(index + 1)} of ${String(data.checkins.length)}`} ${c.date}`
  if (c.weight !== null) s += `  •  ${String(c.weight)} ${unitWord(data.unit)}`
  if (c.status === 'pending review') s += '  •  scores pending review'
  return s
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
  const shadow = data.mode === 'shadow'
  const [asking, setAsking] = useState(false)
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

  const scores = current?.scores ?? null
  const weights = data.checkins.filter((c) => c.weight !== null).slice(-5)
  return (
    <>
      <Card
        title={`Scores /10${scores !== null && current !== undefined ? `  (${current.date})` : ''}`}
      >
        <div style={grid3}>
          {CATEGORIES.map((cat) => {
            const v = scores?.[cat]
            return v === undefined ? (
              <Stat key={cat} label={cat} value="pending" />
            ) : (
              <Stat key={cat} label={cat} value={String(v)} unit="/10" tone={scoreTone(v)} />
            )
          })}
        </div>
      </Card>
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
            width={340}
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
      <Card title="Photos">
        {current === undefined || current.photos.length === 0 ? (
          <p style={muted}>No photos yet</p>
        ) : (
          <Thumbs photos={current.photos.slice(0, 6)} />
        )}
        {current !== undefined && current.note !== '' && (
          <p style={{ ...muted, fontStyle: 'italic' }}>{`“${current.note}”`}</p>
        )}
      </Card>
      <div style={row}>
        <Button
          disabled={shadow}
          onClick={() => {
            props.onAdd('checkin')
          }}
        >
          + Add check-in
        </Button>
        <Button
          variant="primary"
          disabled={shadow || run.isPending || current === undefined}
          onClick={judgeClicked}
        >
          {run.isPending ? 'Judging...' : 'Judge me'}
        </Button>
        <Button
          disabled={shadow}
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
            disabled={shadow || compare.isPending}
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
      {shadow && <ShadowFooter data={data} />}
      <ConsentFooter data={data} />
    </>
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

/** One photo, loaded through physique.photo: the thumbnail if there is one, else the larger copy. */
function Thumb(props: {
  photo: Photo
  size?: 'thumb' | 'view'
  title?: string
  onClick?: () => void
}) {
  const p = props.photo
  const id = props.size === 'view' ? (p.view ?? p.original) : (p.thumb ?? p.view ?? p.original)
  const img = useQuery(photo, { id })
  const style: CSSProperties =
    props.size === 'view'
      ? { maxWidth: '100%', maxHeight: 420, borderRadius: 8 }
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
      {big !== null && (
        <div role="dialog" aria-label={big.name} style={{ marginTop: 8 }}>
          <Thumb photo={big} size="view" />
          <Button
            onClick={() => {
              setBig(null)
            }}
          >
            Close
          </Button>
        </div>
      )}
    </>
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
            {data.mode === 'write' && (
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
            )}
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
        disabled={data.mode === 'shadow'}
        onChange={(e) => {
          setText(e.target.value)
        }}
      />
      <div style={row}>
        <Button
          disabled={data.mode === 'shadow' || save.isPending || text.trim() === ''}
          onClick={() => {
            save.mutate({ prompt: text })
          }}
        >
          Save prompt
        </Button>
        <Button
          disabled={data.mode === 'shadow'}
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

function ShadowFooter({ data }: { data: Data }) {
  const p = data.parity
  const text =
    p === null
      ? "Shadow mode: showing v0.1's data."
      : p.state === 'match'
        ? "Shadow mode: matches v0.1's files."
        : p.state === 'missing'
          ? "Shadow mode: v0.1's check-ins file isn't there."
          : `Shadow mode: ${String(p.differs.length)} file(s) differ from v0.1: ${p.differs.join(', ')}`
  return <p style={tone(p?.state === 'differs' ? 'warn' : 'neutral')}>{text}</p>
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
