// Deals's widget: ask for something cheaper, watch the hunts come back, and keep an eye on what
// the owner buys. Colour means state: a saving reads green, waiting or unsure amber, failed red;
// the rest stays plain. A hunt runs in core's job, so Find only queues it: the hunt list fills in
// as deals.updated arrives. In the grown console (#468, ADR-0069) the cards sit side by side; in
// the pane, one under another, and no long name makes the body wider than the pane (#1270).
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Num,
  StaleBadge,
  Toggle,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  cancel,
  find,
  items,
  overview,
  rate,
  readReceipt,
  RECEIPT_TYPES,
  results,
  updated,
  watch as watchItem,
  type Hunt,
  type HuntStatus,
  type Item,
  type Offer,
  type OfferKind,
  type Quality,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { ago, dayKey, money, parsePaid, pct, shortDay, unitPrice, usd } from './format.ts'

const KIND_WORD: Record<OfferKind, string> = {
  same: 'Same item',
  coupon: 'Coupon',
  bulk: 'Bigger pack',
  generic: 'Generic',
  similar: 'Similar',
}
const QUALITY_WORD: Record<Quality, string> = {
  same: 'Same product',
  equal: 'Same ingredients',
  comparable: 'Rated as good',
  unsure: 'Unsure',
}
const QUALITY_TONE: Record<Quality, Tone> = {
  same: 'good',
  equal: 'good',
  comparable: 'neutral',
  unsure: 'warn',
}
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

/** How long the overview stays fresh: it reloads on deals.updated and every few minutes. */
const REFRESH_MS = 5 * 60_000
const STALE_MS = 15 * 60_000
/** The receipt action takes up to 14 MB of base64: about 10 MB of file. */
const RECEIPT_MAX_BYTES = 10_000_000

// The body's words wrap at spaces, and a word longer than the line (a pasted link, a coupon code)
// breaks anywhere, so no line sets the body's narrowest width, which the console's pane hears
// (#1270). Buttons and chips keep their words whole.
const anywhere: CSSProperties = { minWidth: 0, overflowWrap: 'anywhere' }
const muted: CSSProperties = { ...anywhere, color: 'var(--wb-text-muted)', fontSize: 11 }
const plain: CSSProperties = {
  ...anywhere,
  margin: '4px 0',
  color: 'var(--wb-text-secondary)',
  fontSize: 12,
}
const list: CSSProperties = { listStyle: 'none', margin: 0, padding: 0 }
const between: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 8,
  minWidth: 0,
}
const chips: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 4, margin: '4px 0' }
/** The prefixed box a line clamp needs: still the one Chromium clamps lines in. */
const clampBox = { display: '-webkit-box', WebkitBoxOrient: 'vertical' } as const
/** A name that can be long (a product title, a store, a link): at most `lines` lines, then cut;
 * the whole text is its `title`, shown on hover. */
const cutAfter = (lines: number): CSSProperties => ({
  ...anywhere,
  ...clampBox,
  WebkitLineClamp: lines,
  overflow: 'hidden',
})
/** A field fills its row and adds nothing to the body's narrowest width. */
const field: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  minWidth: 0,
  padding: '5px 8px',
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text)',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  font: 'inherit',
  fontSize: 12,
}
const divider: CSSProperties = { padding: '8px 0', borderTop: '1px solid var(--wb-card-border)' }
const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)` })
const link: CSSProperties = { color: 'var(--wb-fill)', fontSize: 12, fontWeight: 600 }

/** Whether an offer beats what the owner pays. */
const saves = (o: Offer | null): o is Offer & { savings: { minor: number } } =>
  o !== null && o.savings !== null && o.savings.minor > 0

/** "Saves $3.20 (14%)". */
function savingsText(o: Offer): string {
  const amount = money(o.savings)
  return o.savingsPct === null ? `Saves ${amount}` : `Saves ${amount} (${pct(o.savingsPct)})`
}

/** The one line (#295): the best saving a hunt found today, else what the hunts are doing. */
function compactLine(s: {
  offline: boolean
  failing: boolean
  loaded: boolean
  bestToday: number | null
  recent: readonly Hunt[]
}): CompactLine {
  const none = (state: string, t: Tone): CompactLine => ({ value: '--', state, tone: t })
  if (s.offline) return none(COMPACT_STATE_TEXT.offline, COMPACT_STATE_TONE.offline)
  if (s.failing) return none(COMPACT_STATE_TEXT.failing, COMPACT_STATE_TONE.failing)
  if (!s.loaded) return none('Loading', 'neutral')
  if (s.bestToday !== null) {
    return { value: pct(s.bestToday), state: 'Best saving today', tone: 'good' }
  }
  if (s.recent.some((h) => h.status === 'queued' || h.status === 'running')) {
    return none('Hunting', 'info')
  }
  if (s.recent.some((h) => h.status === 'waiting')) return none('Waiting for budget', 'warn')
  if (s.recent.length === 0) return none(COMPACT_STATE_TEXT.empty, COMPACT_STATE_TONE.empty)
  return none('No saving today', 'neutral')
}

export default function DealsWidget() {
  const offline = useConnection() === 'offline'
  const { page } = useWidgetPage()
  const timeZone = useOwner()?.timeZone
  const ov = useQuery(overview, {}, { refreshOn: [updated], refetchIntervalMs: REFRESH_MS })
  const data = ov.data

  const today = dayKey(new Date(), timeZone)
  const recent = data?.recent ?? []
  const bestToday = recent.reduce<number | null>((best, h) => {
    const found = h.best
    if (h.status !== 'done' || h.finishedAt === null || !saves(found)) return best
    if (found.savingsPct === null || dayKey(h.finishedAt, timeZone) !== today) return best
    return best === null ? found.savingsPct : Math.max(best, found.savingsPct)
  }, null)
  const compact = compactLine({
    offline,
    failing: ov.isError,
    loaded: data !== undefined,
    bestToday,
    recent,
  })

  const subtitle =
    data === undefined
      ? undefined
      : `${String(data.watching)} watched · ${String(data.queued)} in line`

  const findCard = (
    <Card title="Find it cheaper">
      <FindForm />
      {data !== undefined && <BudgetLine budget={data.budget} />}
    </Card>
  )
  const huntsCard = (
    <Card title="Hunts">
      {ov.isError ? (
        <p role="alert" style={{ ...plain, ...tone('bad') }}>
          {ov.error.message}
        </p>
      ) : data === undefined ? (
        <p style={plain}>Loading…</p>
      ) : recent.length === 0 ? (
        <p style={plain}>No hunts yet. Name something above and press Find.</p>
      ) : (
        <ul aria-label="Hunts" style={list}>
          {recent.map((h, i) => (
            <HuntRow key={h.id} hunt={h} first={i === 0} />
          ))}
        </ul>
      )}
    </Card>
  )
  const itemsCard = <ItemsCard timeZone={timeZone} />

  return (
    <WidgetFrame
      family="panel"
      title={manifest.name}
      subtitle={subtitle}
      compact={compact}
      width={320}
      page={page ? 'wide' : undefined}
      actions={
        <StaleBadge
          updatedAt={ov.dataUpdatedAt > 0 ? new Date(ov.dataUpdatedAt) : null}
          staleAfterMs={STALE_MS}
          offline={offline}
        />
      }
    >
      {page ? (
        <div
          data-testid="deals-cards"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
            alignItems: 'start',
            gap: 8,
          }}
        >
          <div style={{ minWidth: 0 }}>
            {findCard}
            {itemsCard}
          </div>
          <div style={{ minWidth: 0 }}>{huntsCard}</div>
        </div>
      ) : (
        <div data-testid="deals-cards">
          {findCard}
          {huntsCard}
          {itemsCard}
        </div>
      )}
    </WidgetFrame>
  )
}

/** The ask: what, what the owner pays now, and how hard to look. */
function FindForm() {
  const run = useAction(find, { invalidates: [overview] })
  const [query, setQuery] = useState('')
  const [paid, setPaid] = useState('')
  const [size, setSize] = useState('')
  const [deep, setDeep] = useState(false)
  const [generics, setGenerics] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)
  const q = query.trim()
  return (
    <form
      aria-label="Find it cheaper"
      style={{ display: 'grid', gap: 6 }}
      onSubmit={(e) => {
        e.preventDefault()
        const amount = parsePaid(paid)
        if (amount === null) {
          setProblem('Type what you pay as an amount, such as 12.99.')
          return
        }
        setProblem(null)
        run.mutate(
          {
            query: q,
            ...(amount === undefined ? {} : { paid: amount }),
            ...(size.trim() === '' ? {} : { size: size.trim() }),
            depth: deep ? 'deep' : 'quick',
            generics,
          },
          {
            onSuccess: () => {
              setQuery('')
              setPaid('')
              setSize('')
            },
          },
        )
      }}
    >
      <input
        aria-label="Product, or a product link"
        placeholder="Product, or a product link"
        value={query}
        maxLength={300}
        style={field}
        onChange={(e) => {
          setQuery(e.currentTarget.value)
        }}
      />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <input
          aria-label="I pay"
          placeholder="I pay"
          inputMode="decimal"
          value={paid}
          maxLength={12}
          style={field}
          onChange={(e) => {
            setPaid(e.currentTarget.value)
            setProblem(null)
          }}
        />
        <input
          aria-label="Pack size"
          placeholder="Pack size"
          value={size}
          maxLength={60}
          style={field}
          onChange={(e) => {
            setSize(e.currentTarget.value)
          }}
        />
      </div>
      <div style={{ ...between, alignItems: 'center', flexWrap: 'wrap', rowGap: 6 }}>
        <Switch label="Search hard" checked={deep} onChange={setDeep} />
        <Switch label="Generics OK" checked={generics} onChange={setGenerics} />
        <Button type="submit" variant="primary" disabled={q.length < 2 || run.isPending}>
          {run.isPending ? 'Asking…' : 'Find'}
        </Button>
      </div>
      {problem !== null && (
        <p role="alert" style={{ ...plain, ...tone('warn') }}>
          {problem}
        </p>
      )}
      {run.error !== null && (
        <p role="alert" style={{ ...plain, ...tone('bad') }}>
          {run.error.message}
        </p>
      )}
      {run.data !== undefined && (
        <p aria-live="polite" style={plain}>
          {run.data.note}
        </p>
      )}
    </form>
  )
}

/** A Toggle with its words beside it. */
function Switch(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
      <Toggle label={props.label} checked={props.checked} onChange={props.onChange} />
      <span style={{ color: 'var(--wb-text-secondary)' }}>{props.label}</span>
    </span>
  )
}

/** What the hunts may still spend today, under the home's caps. */
function BudgetLine({ budget }: { budget: { todayUsd: number; quickHuntsLeft: number } }) {
  const none = budget.quickHuntsLeft === 0
  return (
    <p style={{ ...muted, margin: '6px 0 0' }}>
      AI today <Num>{usd(budget.todayUsd)}</Num> ·{' '}
      {none ? (
        <span style={tone('warn')}>no quick hunts left; new ones wait for budget</span>
      ) : (
        <>
          about <Num>{String(budget.quickHuntsLeft)}</Num> quick{' '}
          {budget.quickHuntsLeft === 1 ? 'hunt' : 'hunts'} left
        </>
      )}
    </p>
  )
}

/** A hunt's state, in a calm line, for the ones without a find to show. */
function stateLine(h: Hunt): { text: string; tone: Tone } | null {
  switch (h.status) {
    case 'queued':
      return { text: 'In line; it starts in a moment.', tone: 'neutral' }
    case 'running':
      return { text: 'Looking at stores, coupons and packs now.', tone: 'info' }
    case 'waiting':
      return { text: h.error ?? 'Waiting for AI budget; it runs when there is room.', tone: 'warn' }
    case 'failed':
      return { text: h.error ?? 'The hunt failed.', tone: 'bad' }
    case 'cancelled':
      return { text: 'Cancelled.', tone: 'neutral' }
    case 'done':
      return h.best === null
        ? { text: h.summary ?? 'Nothing beat what you pay.', tone: 'neutral' }
        : null
  }
}

function HuntRow({ hunt, first }: { hunt: Hunt; first: boolean }) {
  const stop = useAction(cancel, { invalidates: [overview] })
  const [open, setOpen] = useState(false)
  const state = stateLine(hunt)
  const found = hunt.status === 'done' && hunt.best !== null
  // A done hunt reads green only when it found a saving; with none it is plain.
  const chipTone =
    hunt.status === 'done' && !saves(hunt.best) ? 'neutral' : STATUS_TONE[hunt.status]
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
          style={{
            ...cutAfter(2),
            flex: '1 1 auto',
            fontSize: 13,
            fontWeight: 600,
            color: 'var(--wb-text)',
          }}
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
      {found && hunt.summary !== null && <p style={plain}>{hunt.summary}</p>}
      {found && hunt.best !== null && <OfferCard offer={hunt.best} />}
      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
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
        {hunt.status === 'done' && (hunt.offers.length > 0 || hunt.best !== null) && (
          <Button
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
            }}
          >
            {open
              ? 'Hide offers'
              : `All offers${hunt.offers.length > 0 ? ` (${String(hunt.offers.length)})` : ''}`}
          </Button>
        )}
      </div>
      {stop.error !== null && (
        <p role="alert" style={{ ...plain, ...tone('bad') }}>
          {stop.error.message}
        </p>
      )}
      {open && <AllOffers huntId={hunt.id} />}
    </li>
  )
}

/** Everything a hunt found, best first, each with Good / Wrong so later hunts learn. */
function AllOffers({ huntId }: { huntId: string }) {
  const r = useQuery(results, { huntId }, { refreshOn: [updated] })
  const judge = useAction(rate)
  const [verdicts, setVerdicts] = useState<Record<string, 'good' | 'wrong'>>({})
  if (r.isError) {
    return (
      <p role="alert" style={{ ...plain, ...tone('bad') }}>
        {r.error.message}
      </p>
    )
  }
  if (r.data === undefined) return <p style={plain}>Loading the offers…</p>
  const offers = r.data.hunt?.offers ?? []
  if (offers.length === 0) return <p style={plain}>No offers to show.</p>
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
    <ul aria-label="All offers" style={{ ...list, marginTop: 6 }}>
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

/** One find: where, what it costs in the end, what it saves, and why it holds up. */
function OfferCard({ offer, children }: { offer: Offer; children?: ReactNode }) {
  const unit = unitPrice(offer.unitPrice)
  const detail = [unit, offer.size].filter((s) => s !== null).join(' · ')
  return (
    <div
      data-testid="offer"
      style={{
        marginTop: 6,
        padding: '6px 8px',
        background: 'var(--wb-control-bg)',
        border: '1px solid var(--wb-control-border)',
        borderRadius: 'var(--wb-control-radius)',
      }}
    >
      <div style={between}>
        <span
          title={offer.store}
          style={{ ...cutAfter(1), flex: '1 1 auto', fontWeight: 600, color: 'var(--wb-text)' }}
        >
          {offer.store}
        </span>
        <span style={{ flex: 'none', fontSize: 15, color: 'var(--wb-text)' }}>
          <Num>{money(offer.landed)}</Num>
        </span>
      </div>
      <div style={{ ...muted, ...cutAfter(2) }} title={offer.title}>
        {offer.title}
      </div>
      <div style={chips}>
        {saves(offer) && <Chip tone="good">{savingsText(offer)}</Chip>}
        <Chip>{KIND_WORD[offer.kind]}</Chip>
        <Chip tone={QUALITY_TONE[offer.quality]}>{QUALITY_WORD[offer.quality]}</Chip>
      </div>
      {detail !== '' && <div style={muted}>{detail}</div>}
      {offer.coupon !== null && <Coupon code={offer.coupon} />}
      <p style={{ ...plain, fontSize: 11 }}>{offer.why}</p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {offer.url !== null && (
          <a href={offer.url} target="_blank" rel="noopener noreferrer" style={link}>
            Open
          </a>
        )}
        {children}
      </div>
    </div>
  )
}

/** A coupon, with a button that copies it. */
function Coupon({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '4px 0' }}>
      <span style={{ ...muted, flex: 'none' }}>Coupon</span>
      {/* The whole code, wrapped when it is longer than the line: it is typed at a checkout. */}
      <code
        style={{
          ...anywhere,
          padding: '1px 6px',
          border: '1px dashed var(--wb-tone-good)',
          borderRadius: 'var(--wb-control-radius)',
          fontFamily: 'var(--wb-font-number)',
          fontSize: 11,
          ...tone('good'),
        }}
      >
        {code}
      </code>
      <Button
        onClick={() => {
          const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard
          if (clip === undefined) return
          clip.writeText(code).then(
            () => {
              setCopied(true)
            },
            () => {
              setCopied(false)
            },
          )
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

/** What the owner buys again and again, with a watch switch each and the best deal found. */
function ItemsCard({ timeZone }: { timeZone: string | undefined }) {
  const q = useQuery(items, {}, { refreshOn: [updated] })
  const setWatch = useAction(watchItem, { invalidates: [items, overview] })
  const hunt = useAction(find, { invalidates: [items, overview] })
  const receipt = useReceipt()
  const rows = q.data?.items
  return (
    <Card title="What I buy" aside={receipt.button}>
      {q.isError ? (
        <p role="alert" style={{ ...plain, ...tone('bad') }}>
          {q.error.message}
        </p>
      ) : rows === undefined ? (
        <p style={plain}>Loading…</p>
      ) : rows.length === 0 ? (
        <p style={plain}>
          Nothing yet. Read a receipt, or find something, and it learns what you buy.
        </p>
      ) : (
        <ul aria-label="What I buy" style={list}>
          {rows.map((item, i) => (
            <ItemRow
              key={item.id}
              item={item}
              first={i === 0}
              timeZone={timeZone}
              busy={setWatch.isPending}
              onWatch={(on) => {
                setWatch.mutate({ name: item.name, watch: on })
              }}
              onFind={() => {
                hunt.mutate({ query: item.name, ...paidNow(item), generics: true })
              }}
            />
          ))}
        </ul>
      )}
      {receipt.line}
      {setWatch.error !== null && (
        <p role="alert" style={{ ...plain, ...tone('bad') }}>
          {setWatch.error.message}
        </p>
      )}
    </Card>
  )
}

/** What the owner pays now for an item, for a hunt: Amazon's price now when it is known. */
function paidNow(item: Item): { paid?: number; currency?: string; store?: string } {
  const p = item.amazonNow?.price ?? item.lastPrice
  if (p === null) return {}
  return {
    paid:
      p.minor /
      10 **
        (new Intl.NumberFormat('en', { style: 'currency', currency: p.currency }).resolvedOptions()
          .maximumFractionDigits ?? 2),
    currency: p.currency,
    ...(item.amazonNow !== null ? { store: 'Amazon' } : {}),
  }
}

/**
 * Amazon's price now (#1020): "On Amazon now 8.49, 15% under what you paid" in green, or "On
 * Amazon now 11.20, 18% more" plain with Look elsewhere, a hunt on the owner's press.
 */
function AmazonNow({ item, busy, onFind }: { item: Item; busy: boolean; onFind: () => void }) {
  const now = item.amazonNow
  if (now === null) return null
  if (now.pct < 0) {
    return (
      <div style={{ ...muted, ...tone('good') }}>
        On Amazon now {money(now.price)}, {String(-now.pct)}% under what you paid
      </div>
    )
  }
  return (
    <div style={{ ...between, alignItems: 'center' }}>
      <span style={muted}>
        On Amazon now {money(now.price)}
        {now.pct > 0 ? `, ${String(now.pct)}% more` : ''}
      </span>
      {now.pct > 0 && (
        <Button disabled={busy} onClick={onFind}>
          Look elsewhere
        </Button>
      )}
    </div>
  )
}

function ItemRow(props: {
  item: Item
  first: boolean
  timeZone: string | undefined
  busy: boolean
  onWatch: (on: boolean) => void
  onFind: () => void
}) {
  const { item, timeZone } = props
  const facts = [
    item.lastPrice === null ? null : money(item.lastPrice),
    item.everyDays === null ? null : `every ${String(Math.round(item.everyDays))} days`,
    item.nextAt === null ? null : `next ${shortDay(item.nextAt, timeZone)}`,
  ].filter((s) => s !== null)
  const best = item.best
  return (
    <li style={props.first ? { padding: '2px 0 6px' } : { ...divider, padding: '6px 0' }}>
      <div style={{ ...between, alignItems: 'center' }}>
        <span
          title={item.size === null ? item.name : `${item.name} · ${item.size}`}
          style={{
            ...cutAfter(2),
            flex: '1 1 auto',
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--wb-text)',
          }}
        >
          {item.name}
          {item.size !== null && <span style={{ ...muted, fontWeight: 400 }}> · {item.size}</span>}
        </span>
        <Toggle
          label={`Watch ${item.name}`}
          checked={item.watch}
          disabled={props.busy}
          onChange={props.onWatch}
        />
      </div>
      {facts.length > 0 && <div style={muted}>{facts.join(' · ')}</div>}
      <AmazonNow item={item} busy={props.busy} onFind={props.onFind} />
      {saves(best) && (
        // The chip never wraps, so the store, which can be long, sits beside it and is cut.
        <div style={{ ...chips, alignItems: 'center' }}>
          <Chip tone="good">
            {money(best.landed)}
            {best.savingsPct === null ? '' : ` · ${pct(best.savingsPct)} less`}
          </Chip>
          <span title={best.store} style={{ ...muted, ...cutAfter(1), flex: '1 1 0' }}>
            at {best.store}
          </span>
        </div>
      )}
    </li>
  )
}

/**
 * Reads a receipt photo or PDF into purchases: the button for the card's title row, and the
 * line it leaves under the list ("Read 12 lines from <store>").
 */
function useReceipt(): { button: ReactNode; line: ReactNode } {
  const read = useAction(readReceipt, { invalidates: [items, overview] })
  const file = useRef<HTMLInputElement>(null)
  const [line, setLine] = useState<{ text: string; tone: Tone } | null>(null)
  const pick = (f: File) => {
    const mediaType = RECEIPT_TYPES.find((t) => t === f.type)
    if (mediaType === undefined) {
      setLine({ text: 'Pick a photo (JPEG, PNG or WebP) or a PDF.', tone: 'warn' })
      return
    }
    if (f.size > RECEIPT_MAX_BYTES) {
      setLine({ text: 'That file is too big; try a smaller photo.', tone: 'warn' })
      return
    }
    setLine({ text: 'Reading the receipt…', tone: 'neutral' })
    const reader = new FileReader()
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      read.mutate(
        { data: url.slice(url.indexOf(',') + 1), mediaType },
        {
          onSuccess: (out) => {
            const n = `${String(out.lines)} ${out.lines === 1 ? 'line' : 'lines'}`
            setLine({
              text: out.store === null ? `Read ${n}` : `Read ${n} from ${out.store}`,
              tone: out.lines > 0 ? 'good' : 'neutral',
            })
          },
          onError: (e) => {
            setLine({ text: e.message, tone: 'bad' })
          },
        },
      )
    }
    reader.onerror = () => {
      setLine({ text: 'Could not open that file.', tone: 'bad' })
    }
    reader.readAsDataURL(f)
  }
  const button = (
    <>
      <Button disabled={read.isPending} onClick={() => file.current?.click()}>
        {read.isPending ? 'Reading…' : 'Read a receipt'}
      </Button>
      <input
        ref={file}
        type="file"
        accept={RECEIPT_TYPES.join(',')}
        aria-label="Receipt file"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0]
          if (f !== undefined) pick(f)
          e.currentTarget.value = ''
        }}
      />
    </>
  )
  return {
    button,
    line:
      line === null ? null : (
        <p role={line.tone === 'bad' ? 'alert' : 'status'} style={{ ...plain, ...tone(line.tone) }}>
          {line.text}
        </p>
      ),
  }
}
