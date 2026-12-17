// Deals's widget: ask for something cheaper, watch the hunts come back, keep an eye on what the
// owner buys, and see and change where they shop. Colour means state: a saving reads green,
// waiting or unsure amber, failed red;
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
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  find,
  items,
  overview,
  readReceipt,
  RECEIPT_TYPES,
  updated,
  watch as watchItem,
  type Budget,
  type Hunt,
  type Item,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { dayKey, money, parsePaid, pct, shortDay, usd, usdUp } from './format.ts'
import { HuntRow, leadHunt } from './hunt.tsx'
import { ShoppingCard } from './shopping.tsx'
import {
  between,
  chips,
  cutAfter,
  divider,
  field,
  list,
  muted,
  plain,
  root,
  saves,
  Switch,
  tone,
} from './shared.tsx'

/** How long the overview stays fresh: it reloads on deals.updated and every few minutes. */
const REFRESH_MS = 5 * 60_000
const STALE_MS = 15 * 60_000
/** The receipt action takes up to 14 MB of base64: about 10 MB of file. */
const RECEIPT_MAX_BYTES = 10_000_000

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
      <FindForm recent={recent} />
      {data !== undefined && <BudgetLine budget={data.budget} />}
    </Card>
  )
  // One primary button on screen: the newest answered hunt's act (#1170).
  const lead = leadHunt(recent)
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
            <HuntRow key={h.id} hunt={h} first={i === 0} lead={h.id === lead} />
          ))}
        </ul>
      )}
    </Card>
  )
  const itemsCard = <ItemsCard timeZone={timeZone} />
  const shopCard = <ShoppingCard />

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
            ...root,
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)',
            alignItems: 'start',
            gap: 8,
          }}
        >
          <div style={{ minWidth: 0 }}>
            {findCard}
            {itemsCard}
            {shopCard}
          </div>
          <div style={{ minWidth: 0 }}>{huntsCard}</div>
        </div>
      ) : (
        <div data-testid="deals-cards" style={root}>
          {findCard}
          {huntsCard}
          {itemsCard}
          {shopCard}
        </div>
      )}
    </WidgetFrame>
  )
}

/** A hunt still on its way: queued, running, or held for the AI budget. */
const ON_ITS_WAY: readonly Hunt['status'][] = ['queued', 'running', 'waiting']

/**
 * The ask: what, what the owner pays now, and how hard to look. Once asked, one fixed line says
 * the hunt is on its way, until Hunts lists it finished or newer hunts push it off Hunts. The
 * answer's `note` is Silas's words (an action's name, a budget figure frozen at the ask), so the
 * body never shows it.
 */
function FindForm({ recent }: { recent: readonly Hunt[] }) {
  const run = useAction(find, { invalidates: [overview] })
  const asked = run.data?.hunt.id
  const listed = asked === undefined ? undefined : recent.find((h) => h.id === asked)
  const onItsWay = listed !== undefined && ON_ITS_WAY.includes(listed.status)
  // The last ask Hunts has listed on its way: once it leaves Hunts, newer hunts pushed it off.
  // Hunts may lag the answer by a read, so an ask not listed yet is still on its way.
  const [seen, setSeen] = useState<string | null>(null)
  if (onItsWay && asked !== undefined && asked !== seen) setSeen(asked)
  const finished = asked !== undefined && (listed === undefined ? seen === asked : !onItsWay)
  // Once done, the ask is forgotten: the line never comes back when newer hunts push it off Hunts.
  const { reset } = run
  useEffect(() => {
    if (finished) reset()
  }, [finished, reset])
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
        // A new ask: the server may answer an open hunt Hunts listed once, then lost.
        setSeen(null)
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
      {/* What Search hard runs (#1431), only while it is on. */}
      {deep && (
        <p data-testid="search-hard" style={{ ...muted, margin: 0 }}>
          Searches everywhere: bigger packs, used, refurbished and open box, outlets and small
          shops. It takes a few minutes.
        </p>
      )}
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
      {asked !== undefined && !finished && (
        <p aria-live="polite" style={plain}>
          Queued: follow it under Hunts.
        </p>
      )}
    </form>
  )
}

/** What the hunts may still spend today, under the home's caps. */
function BudgetLine({ budget }: { budget: Budget }) {
  const none = budget.quickHuntsLeft === 0
  return (
    <>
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
      {/* What one hunt can cost at most, at core's price (#1167). */}
      <p data-testid="hunt-ceiling" style={{ ...muted, margin: '2px 0 0' }}>
        A quick hunt costs at most <Num>{usdUp(budget.quickUsd)}</Num>, a deep one{' '}
        <Num>{usdUp(budget.deepUsd)}</Num>
      </p>
    </>
  )
}

/** What the owner buys again and again, with a watch switch each and the best deal found. */
function ItemsCard({ timeZone }: { timeZone: string | undefined }) {
  const q = useQuery(items, {}, { refreshOn: [updated] })
  const setWatch = useAction(watchItem, { invalidates: [items, overview] })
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

function ItemRow(props: {
  item: Item
  first: boolean
  timeZone: string | undefined
  busy: boolean
  onWatch: (on: boolean) => void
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
        {/* The word shows what the switch does; its name says which item. */}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flex: 'none' }}>
          <span aria-hidden style={{ fontSize: 12, color: 'var(--wb-text-secondary)' }}>
            Watch
          </span>
          <Toggle
            label={`Watch ${item.name}`}
            checked={item.watch}
            disabled={props.busy}
            onChange={props.onWatch}
          />
        </span>
      </div>
      {facts.length > 0 && <div style={muted}>{facts.join(' · ')}</div>}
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
