// Orders, by order and not by line: the day, the total, a status chip and the pictures; a row
// opens its lines. Chips filter All, Arriving, Delivered and Cancelled; a search finds orders by
// a product's words; "Show more" reads the next 20, older than the last one shown.
import { useOwner, useQuery } from '@silas/sdk/react'
import { Button, Card, Chip } from '@silas/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import { ORDER_FILTERS, orderList, updated, type Order } from '../contract.ts'
import { rowButton } from './arriving.tsx'
import { dayOf, money, STATUS_WORDS } from './format.ts'
import { OrderDetails } from './order.tsx'
import { Pictures } from './picture.tsx'
import { grow, input, list, muted, numbers, useKept } from './shared.tsx'

/** Orders per page. */
export const PAGE = 20

type Filter = (typeof ORDER_FILTERS)[number]
const FILTER_WORDS: Record<Filter, string> = {
  all: 'All',
  arriving: 'Arriving',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
}

const TONE: Record<string, 'good' | 'warn' | 'bad' | 'info' | 'neutral'> = {
  delivered: 'good',
  'out-for-delivery': 'good',
  shipped: 'info',
  ordered: 'info',
  unknown: 'info',
  cancelled: 'neutral',
  returned: 'neutral',
}

const pressed = (on: boolean): CSSProperties =>
  on ? { borderColor: 'var(--wb-text)', fontWeight: 600 } : {}

export function OrdersCard() {
  const [filter, setFilter] = useState<Filter>('all')
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  // One cursor per page shown: the first page has none, the next the last order's time.
  const [pages, setPages] = useState<(string | undefined)[]>([undefined])
  const [next, setNext] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const restart = () => {
    setPages([undefined])
    setNext(null)
  }
  return (
    <Card title="Orders">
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
            key={`${filter}:${query}:${before ?? 'first'}`}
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
  before: string | undefined
  last: boolean
  open: string | null
  onOpen: (id: string) => void
  onNext: (cursor: string | null) => void
}) {
  const result = useQuery(
    orderList,
    {
      status: filter,
      limit: PAGE,
      ...(query === '' ? {} : { query }),
      ...(before === undefined ? {} : { before }),
    },
    { refreshOn: [updated] },
  )
  const data = useKept(result.data)
  const timeZone = useOwner()?.timeZone
  const cursor = data?.more === true ? (data.orders.at(-1)?.orderedAt ?? null) : null
  useEffect(() => {
    if (last && data !== undefined) onNext(cursor)
  }, [last, data, cursor, onNext])
  if (result.error !== null) {
    return (
      <li role="alert" style={muted}>
        {result.error.message}
      </li>
    )
  }
  if (data === undefined) return <li style={muted}>Loading…</li>
  if (data.orders.length === 0 && before === undefined) {
    return <li style={muted}>{query === '' ? 'No orders here.' : `No order holds “${query}”.`}</li>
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
        <Chip tone={TONE[order.status] ?? 'neutral'}>
          {STATUS_WORDS[order.status] ?? order.status}
        </Chip>
      </button>
      {open && <OrderDetails order={order} />}
    </li>
  )
}
