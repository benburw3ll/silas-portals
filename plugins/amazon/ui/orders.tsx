// Orders, by order and not by line: the day, the total, a status chip and the pictures; a row
// opens its lines. An order Silas could not read from Amazon's page shows its day and "Not read",
// and opens on Amazon. Chips filter All, Arriving, Delivered and Cancelled; a search finds orders
// by a product's words; "Show more" reads the next 20, older than the last one shown. Once Silas
// reads back through older orders (#1038), one line says how far back they go.
import { useOwner, useQuery } from '@silas/sdk/react'
import { Button, Card, Chip } from '@silas/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import {
  ORDER_FILTERS,
  orderList,
  overview,
  updated,
  type Order,
  type Source,
} from '../contract.ts'
import { rowButton } from './arriving.tsx'
import { openOnAmazon } from './basket.tsx'
import { dateText, dayOf, money, statusChip, todayIn } from './format.ts'
import { OrderDetails } from './order.tsx'
import { Picture, Pictures } from './picture.tsx'
import { anywhere, grow, input, list, muted, numbers, useKept } from './shared.tsx'

/** Orders per page. */
export const PAGE = 20

/** Where the next page starts: the last order shown, by its time and id. */
interface Cursor {
  at: string
  id: string
}

type Filter = (typeof ORDER_FILTERS)[number]
const FILTER_WORDS: Record<Filter, string> = {
  all: 'All',
  arriving: 'Arriving',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
}

const pressed = (on: boolean): CSSProperties =>
  on ? { borderColor: 'var(--wb-text)', fontWeight: 600 } : {}

/**
 * How far back the orders go: "Orders back to March 2025, still reading older ones", or without
 * the reading once it ended; null before Silas began reading older orders.
 */
export function historyLine(
  history: Source['history'],
  timeZone: string | undefined,
): string | null {
  if (history === undefined) return null
  if (history.backTo === null) return history.reading ? 'Reading your older orders…' : null
  const month = dateText(history.backTo, timeZone, { month: 'long', year: 'numeric' })
  return `Orders back to ${month}${history.reading ? ', still reading older ones' : ''}`
}

export function OrdersCard() {
  const timeZone = useOwner()?.timeZone
  const view = useQuery(overview, {}, { refreshOn: [updated] })
  const back = historyLine(view.data?.source.history, timeZone)
  const [filter, setFilter] = useState<Filter>('all')
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  // One cursor per page shown: the first page has none, the next the last order's time and id.
  const [pages, setPages] = useState<(Cursor | undefined)[]>([undefined])
  const [next, setNext] = useState<Cursor | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const restart = () => {
    setPages([undefined])
    setNext(null)
  }
  return (
    <Card title="Orders">
      {back !== null && (
        <p style={{ ...muted, margin: '0 0 8px' }} data-testid="amazon-history">
          {back}
        </p>
      )}
      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}
        role="group"
        aria-label="Show"
      >
        {ORDER_FILTERS.map((f) => (
          <Button
            key={f}
            aria-pressed={filter === f}
            style={pressed(filter === f)}
            onClick={() => {
              setFilter(f)
              restart()
            }}
          >
            {FILTER_WORDS[f]}
          </Button>
        ))}
      </div>
      <form
        style={{ display: 'flex', gap: 6, marginBottom: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          setQuery(text.trim())
          restart()
        }}
      >
        <input
          aria-label="Search orders by product"
          placeholder="Search by product"
          value={text}
          maxLength={200}
          style={input}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
        />
        <Button type="submit">Search</Button>
      </form>
      <ul style={list} aria-label="Orders">
        {pages.map((before, i) => (
          <OrdersPage
            key={`${filter}:${query}:${before === undefined ? 'first' : `${before.at}:${before.id}`}`}
            filter={filter}
            query={query}
            before={before}
            last={i === pages.length - 1}
            open={open}
            onOpen={(id) => {
              setOpen((at) => (at === id ? null : id))
            }}
            onNext={setNext}
          />
        ))}
      </ul>
      {next !== null && (
        <Button
          style={{ marginTop: 10 }}
          onClick={() => {
            setPages((p) => [...p, next])
            setNext(null)
          }}
        >
          Show more
        </Button>
      )}
    </Card>
  )
}

function OrdersPage({
  filter,
  query,
  before,
  last,
  open,
  onOpen,
  onNext,
}: {
  filter: Filter
  query: string
  before: Cursor | undefined
  last: boolean
  open: string | null
  onOpen: (id: string) => void
  onNext: (cursor: Cursor | null) => void
}) {
  const result = useQuery(
    orderList,
    {
      status: filter,
      limit: PAGE,
      ...(query === '' ? {} : { query }),
      ...(before === undefined ? {} : { before: before.at, beforeId: before.id }),
    },
    { refreshOn: [updated] },
  )
  const data = useKept(result.data)
  const timeZone = useOwner()?.timeZone
  const tail = data?.more === true ? data.orders.at(-1) : undefined
  const at = tail?.orderedAt
  const id = tail?.orderId
  useEffect(() => {
    if (last && data !== undefined) onNext(at === undefined || id === undefined ? null : { at, id })
  }, [last, data, at, id, onNext])
  if (result.error !== null) {
    return (
      <li role="alert" style={muted}>
        {result.error.message}
      </li>
    )
  }
  if (data === undefined) return <li style={muted}>Loading…</li>
  if (data.orders.length === 0 && before === undefined) {
    return (
      <li style={{ ...muted, ...anywhere }}>
        {query === '' ? 'No orders here.' : `No order holds “${query}”.`}
      </li>
    )
  }
  return (
    <>
      {data.orders.map((o) => (
        <OrderRow
          key={o.orderId}
          order={o}
          timeZone={timeZone}
          open={open === o.orderId}
          onToggle={() => {
            onOpen(o.orderId)
          }}
        />
      ))}
    </>
  )
}

/**
 * An order Amazon's list showed that Silas could not read (#1034): its day and "Not read"; the
 * row opens it on Amazon, since there are no lines to open here.
 */
function UnreadRow({ order, timeZone }: { order: Order; timeZone: string | undefined }) {
  const url = order.url
  const day = dayOf(order.orderedAt, timeZone)
  return (
    <li>
      <button
        type="button"
        style={rowButton}
        disabled={url === null}
        aria-label={`Order of ${day}, not read: open on Amazon`}
        onClick={() => {
          if (url !== null) openOnAmazon(url)
        }}
      >
        <Picture id={null} />
        <span style={{ ...grow, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <time dateTime={order.orderedAt}>{day}</time>
          <span style={muted}>Silas could not read it · open on Amazon</span>
        </span>
        <Chip tone="warn">Not read</Chip>
      </button>
    </li>
  )
}

function OrderRow({
  order,
  timeZone,
  open,
  onToggle,
}: {
  order: Order
  timeZone: string | undefined
  open: boolean
  onToggle: () => void
}) {
  if (order.read === false) return <UnreadRow order={order} timeZone={timeZone} />
  const chip = statusChip(order, todayIn(timeZone))
  return (
    <li>
      <button type="button" style={rowButton} aria-expanded={open} onClick={onToggle}>
        <Pictures items={order.items} />
        <span style={{ ...grow, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <time dateTime={order.orderedAt}>{dayOf(order.orderedAt, timeZone)}</time>
          <span style={{ ...numbers, ...muted }}>
            {order.total === null ? '--' : money(order.total)}
          </span>
        </span>
        <Chip tone={chip.tone}>{chip.text}</Chip>
      </button>
      {open && <OrderDetails order={order} />}
    </li>
  )
}
