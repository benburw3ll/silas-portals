// One hunt in the Hunts card. A hunt answered by code (#1171) leads with its answer, one fact a
// line, as the message gives it, with the verdict once (#1168) and the owner's own find that beat
// it (#1169); then its one primary button (#1170), and everything it found folds under "All
// finds". A hunt from before the answer shows its summary and best find, as it did. Watch it
// lives here, not in the message.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Chip, LineText, type Tone } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  basket,
  cancel,
  items,
  overview,
  rate,
  results,
  updated,
  watch as watchItem,
  type AnswerLine,
  type Beaten,
  type Hunt,
  type HuntAct,
  type HuntStatus,
  type Offer,
  type Timing,
} from '../contract.ts'
import { ago, mainUnit, money } from './format.ts'
import { OfferCard } from './offer.tsx'
import {
  actions,
  anywhere,
  between,
  cutAfter,
  divider,
  Failed,
  list,
  muted,
  plain,
  primaryLink,
  quietLink,
  saves,
  tone,
} from './shared.tsx'

const STATUS_WORD: Record<HuntStatus, string> = {
  queued: 'Queued',
  running: 'Hunting',
  done: 'Done',
  failed: 'Failed',
  waiting: 'Waiting',
  cancelled: 'Cancelled',
}
const STATUS_TONE: Record<HuntStatus, Tone> = {
  queued: 'neutral',
  running: 'info',
  done: 'good',
  failed: 'bad',
  waiting: 'warn',
  cancelled: 'neutral',
}

/** A hunt's state, in a calm line, for the ones without a find or an answer to show. */
function stateLine(h: Hunt): { text: string; tone: Tone } | null {
  switch (h.status) {
    case 'queued':
      return { text: 'In line; it starts in a moment.', tone: 'neutral' }
    case 'running':
      return h.depth === 'deep'
        ? {
            text: 'Looking everywhere now: used, refurbished, open box and odd shops too. It takes a few minutes.',
            tone: 'info',
          }
        : { text: 'Looking at stores, coupons and packs now.', tone: 'info' }
    case 'waiting':
      return { text: h.error ?? 'Waiting for AI budget; it runs when there is room.', tone: 'warn' }
    case 'failed':
      return { text: h.error ?? 'The hunt failed.', tone: 'bad' }
    case 'cancelled':
      return { text: 'Cancelled.', tone: 'neutral' }
    case 'done':
      return h.best === null && h.answer.length === 0
        ? { text: h.summary ?? 'Nothing beat what you pay.', tone: 'neutral' }
        : null
  }
}

/** What the owner pays now, for watching what a hunt was for: the hunt's baseline, and the hunt. */
function watchInput(h: Hunt) {
  const { price, store, size } = h.baseline
  return {
    name: h.query.slice(0, 200),
    ...(price === null ? {} : { paid: mainUnit(price), currency: price.currency }),
    ...(store === null ? {} : { store: store.slice(0, 80) }),
    ...(size === null ? {} : { size: size.slice(0, 60) }),
    watch: true,
    huntId: h.id,
  }
}

/**
 * The button a hunt shows to act on its best find (#1170), or null: only a done hunt's, only
 * one with a page to open or a basket to fill, and none once the owner's own find beat it.
 */
export function shownAct(h: Hunt): HuntAct | null {
  const act = h.status === 'done' && h.beatenBy === null ? h.act : null
  return act?.kind === 'open' && act.url === null ? null : act
}

/**
 * The hunt whose act is the screen's one primary action: the newest answered hunt with one (the
 * list is newest first). Every older hunt's act is a quiet button.
 */
export function leadHunt(hunts: readonly Hunt[]): string | null {
  return hunts.find((h) => h.answer.length > 0 && shownAct(h) !== null)?.id ?? null
}

export function HuntRow(props: { hunt: Hunt; first: boolean; lead: boolean }) {
  const { hunt, first } = props
  const stop = useAction(cancel, { invalidates: [overview] })
  const watching = useAction(watchItem, { invalidates: [items, overview] })
  const basketing = useAction(basket)
  const [open, setOpen] = useState(false)
  const done = hunt.status === 'done'
  const answered = done && hunt.answer.length > 0
  const lines = done ? linesOf(hunt) : []
  const act = shownAct(hunt)
  const state = stateLine(hunt)
  // A hunt from before the answer shows its summary and best find as it did.
  const found = done && !answered && hunt.best !== null
  // A done hunt reads green only when it found a saving; with none it is plain.
  const chipTone = done && !saves(hunt.best) ? 'neutral' : STATUS_TONE[hunt.status]
  const meta = [
    ago(hunt.createdAt),
    hunt.depth === 'deep' ? 'searched hard' : null,
    hunt.searches > 0 ? `${String(hunt.searches)} searches` : null,
  ].filter((s) => s !== null)
  return (
    <li style={first ? { padding: '2px 0 8px' } : divider}>
      <div style={between}>
        <span
          title={hunt.query}
          style={{ ...cutAfter(2), flex: '1 1 auto', fontWeight: 600, color: 'var(--wb-text)' }}
        >
          {hunt.query}
        </span>
        <Chip tone={chipTone}>{STATUS_WORD[hunt.status]}</Chip>
      </div>
      <div style={muted}>{meta.join(' · ')}</div>
      {state !== null && (
        <p
          role={hunt.status === 'failed' ? 'alert' : undefined}
          style={{ ...plain, ...tone(state.tone) }}
        >
          {state.text}
        </p>
      )}
      {lines.length > 0 && <Answer lines={lines} best={hunt.best} />}
      {found && hunt.summary !== null && <p style={plain}>{hunt.summary}</p>}
      {found && hunt.best !== null && <OfferCard offer={hunt.best} />}
      <div style={actions}>
        {act !== null && (
          <Act
            act={act}
            primary={props.lead}
            busy={basketing.isPending}
            onBasket={() => {
              basketing.mutate({ huntId: hunt.id })
            }}
          />
        )}
        {(hunt.status === 'queued' || hunt.status === 'waiting') && (
          <Button
            disabled={stop.isPending}
            onClick={() => {
              stop.mutate({ huntId: hunt.id })
            }}
          >
            Cancel
          </Button>
        )}
        {done && hunt.itemId === null && !watching.isSuccess && (
          <Button
            disabled={watching.isPending}
            onClick={() => {
              watching.mutate(watchInput(hunt))
            }}
          >
            Watch it
          </Button>
        )}
        {done && (hunt.offers.length > 0 || hunt.best !== null) && (
          <Button
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
            }}
          >
            {open
              ? 'Hide finds'
              : `All finds${hunt.offers.length > 0 ? ` (${String(hunt.offers.length)})` : ''}`}
          </Button>
        )}
      </div>
      {basketing.data !== undefined && (
        <p
          role="status"
          style={{ ...plain, fontSize: 12, ...(basketing.data.added ? {} : tone('warn')) }}
        >
          {basketing.data.note}
        </p>
      )}
      {watching.isSuccess && (
        <p role="status" style={{ ...plain, fontSize: 12 }}>
          Watching it: Deals hunts for it again by itself and says when it is cheaper.
        </p>
      )}
      {basketing.error !== null && <Failed message={basketing.error.message} />}
      {stop.error !== null && <Failed message={stop.error.message} />}
      {watching.error !== null && <Failed message={watching.error.message} />}
      {open && <AllFinds huntId={hunt.id} />}
    </li>
  )
}

/**
 * The hunt's button (#1170): "Open <store>", the find's checked page, or "Add to Amazon basket",
 * which puts the Amazon find in the owner's basket on this press and buys nothing. Primary only on
 * the newest answered hunt; quiet on the rest.
 */
function Act(props: { act: HuntAct; primary: boolean; busy: boolean; onBasket: () => void }) {
  const { act, primary } = props
  if (act.kind === 'open') {
    if (act.url === null) return null
    return (
      <a
        href={act.url}
        target="_blank"
        rel="noopener noreferrer"
        data-primary={primary}
        style={primary ? primaryLink : quietLink}
      >
        {act.label}
      </a>
    )
  }
  return (
    <Button
      variant={primary ? 'primary' : 'default'}
      data-primary={primary}
      disabled={props.busy}
      onClick={props.onBasket}
    >
      {act.label}
    </Button>
  )
}

/** How a line of the answer reads: amber for a reason to wait or an unknown fee, green for a saving. */
function lineStyle(line: AnswerLine): CSSProperties {
  if (line.tone !== 'plain') return tone(line.tone)
  return line.kind === 'winner'
    ? { color: 'var(--wb-text)', fontWeight: 600 }
    : { color: 'var(--wb-text-secondary)' }
}

/** The best find's store and its page, when the page was checked: only a checked page is a link. */
function checkedLink(best: Offer | null): { name: string; url: string } | null {
  if (best === null) return null
  const { url, checkedAt } = best
  return url === null || checkedAt === null ? null : { name: best.store, url }
}

/** How each verdict reads (#1168): buy now in the saving's green, wait in amber. */
const VERDICT: Record<Timing['verdict'], { word: string; tone: AnswerLine['tone'] }> = {
  buy_now: { word: 'Buy now', tone: 'good' },
  fine: { word: 'A usual price', tone: 'plain' },
  wait: { word: 'Wait', tone: 'warn' },
}
/** The lines about the price, which the verdict follows when the answer has no line of its own. */
const PRICE_LINES: readonly AnswerLine['kind'][] = [
  'winner',
  'total',
  'stack',
  'compare',
  'bestNew',
]

/**
 * The lines the card shows: the answer's, with the verdict once. An answer worked out with its
 * timing carries it as a line; a hunt that has a verdict and no such line (one from before the
 * answer) gets it from `timing`, after the lines about the price. The owner's own find that beat
 * the hunt (#1169) comes later than the answer, so its line is the card's, last.
 */
function linesOf(hunt: Hunt): AnswerLine[] {
  const { timing, beatenBy } = hunt
  let lines = beatenBy === null ? hunt.answer : hunt.answer.filter((l) => l.kind !== 'beaten')
  if (timing !== null && !lines.some((l) => l.kind === 'timing')) {
    const { word, tone: verdictTone } = VERDICT[timing.verdict]
    const verdict: AnswerLine = {
      kind: 'timing',
      text: `${word}: ${timing.fact}`,
      tone: verdictTone,
    }
    const at = lines.findLastIndex((l) => PRICE_LINES.includes(l.kind)) + 1
    lines = [...lines.slice(0, at), verdict, ...lines.slice(at)]
  }
  if (beatenBy !== null)
    lines = [...lines, { kind: 'beaten', text: beatenText(beatenBy), tone: 'plain' }]
  return lines
}

/** "Beaten by your find: $27.00 at Store A with a clip coupon". */
function beatenText(b: Beaten): string {
  const said = [
    b.price === null ? null : money(b.price),
    b.store === null ? null : `at ${b.store}`,
    b.coupon === null ? null : `with ${b.coupon}`,
  ].filter((s) => s !== null)
  return said.length === 0 ? 'Beaten by your find' : `Beaten by your find: ${said.join(' ')}`
}

/** The answer's lines, in order, as code worked them out: the same the message gives. */
function Answer({ lines, best }: { lines: readonly AnswerLine[]; best: Offer | null }) {
  const store = checkedLink(best)
  return (
    <ul aria-label="Answer" style={{ ...list, margin: '4px 0' }}>
      {lines.map((line, i) => (
        <li
          key={i}
          data-kind={line.kind}
          style={{ ...anywhere, margin: '2px 0', ...lineStyle(line) }}
        >
          {line.kind === 'winner' && store !== null ? (
            <StoreLinked text={line.text} store={store} />
          ) : (
            <LineText text={line.text} />
          )}
        </li>
      ))}
    </ul>
  )
}

/**
 * The winner's line with its store as the link to the find's checked page: the store's first
 * occurrence, found as plain text (never a pattern, so a name with brackets or a plus is just
 * text); a line that doesn't hold it is plain.
 */
function StoreLinked({ text, store }: { text: string; store: { name: string; url: string } }) {
  const at = store.name === '' ? -1 : text.indexOf(store.name)
  if (at < 0) return <LineText text={text} />
  const parts: ReactNode[] = [
    <LineText key="before" text={text.slice(0, at)} />,
    <a
      key="store"
      href={store.url}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: 'inherit', textDecorationColor: 'var(--wb-text-muted)' }}
    >
      {store.name}
    </a>,
    <LineText key="after" text={text.slice(at + store.name.length)} />,
  ]
  return <>{parts}</>
}

/** Everything a hunt found, best first, each with Good / Wrong so later hunts learn. */
function AllFinds({ huntId }: { huntId: string }) {
  const r = useQuery(results, { huntId }, { refreshOn: [updated] })
  const judge = useAction(rate)
  const [verdicts, setVerdicts] = useState<Record<string, 'good' | 'wrong'>>({})
  if (r.isError) return <Failed message={r.error.message} />
  if (r.data === undefined) return <p style={plain}>Loading the finds…</p>
  const offers = r.data.hunt?.offers ?? []
  if (offers.length === 0) return <p style={plain}>No finds to show.</p>
  const say = (offerId: string, verdict: 'good' | 'wrong') => {
    judge.mutate(
      { offerId, verdict },
      {
        onSuccess: () => {
          setVerdicts((v) => ({ ...v, [offerId]: verdict }))
        },
      },
    )
  }
  return (
    <ul aria-label="All finds" style={{ ...list, marginTop: 6 }}>
      {offers.map((o) => (
        <li key={o.id} style={{ marginTop: 6 }}>
          <OfferCard offer={o}>
            <Button
              aria-pressed={verdicts[o.id] === 'good'}
              disabled={judge.isPending}
              onClick={() => {
                say(o.id, 'good')
              }}
            >
              Good
            </Button>
            <Button
              aria-pressed={verdicts[o.id] === 'wrong'}
              disabled={judge.isPending}
              onClick={() => {
                say(o.id, 'wrong')
              }}
            >
              Wrong
            </Button>
            {verdicts[o.id] !== undefined && <span style={muted}>Noted</span>}
          </OfferCard>
        </li>
      ))}
      {judge.error !== null && (
        <li role="alert" style={{ ...plain, ...tone('bad') }}>
          {judge.error.message}
        </li>
      )}
    </ul>
  )
}
