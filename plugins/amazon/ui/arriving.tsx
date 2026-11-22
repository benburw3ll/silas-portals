// Arriving: one row per order not yet delivered, soonest first, with up to three pictures, the
// first product's name on one line, and when it comes ("Today", "Tomorrow", a weekday, or
// Amazon's status). Out for delivery is green, a day that has passed amber, the rest plain; an
// order delivered today stays with a tick until the day ends. A row opens the order.
import { useOwner, useQuery } from '@silas/sdk/react'
import { Card } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { arriving, updated, type Order } from '../contract.ts'
import { todayIn, whenOf } from './format.ts'
import { OrderDetails } from './order.tsx'
import { Pictures } from './picture.tsx'
import { grow, list, muted, name, useKept } from './shared.tsx'

const toneColor = { good: 'var(--wb-tone-good)', warn: 'var(--wb-tone-warn)' } as const

export const rowButton: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  minWidth: 0,
  cursor: 'pointer',
}

export function ArrivingSection() {
  const query = useQuery(arriving, { today: true }, { refreshOn: [updated] })
  const data = useKept(query.data)
  const today = todayIn(useOwner()?.timeZone)
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Card title="Arriving">
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data === undefined ? (
        query.error === null && <p style={muted}>Loading…</p>
      ) : data.orders.length === 0 ? (
        <p style={{ ...muted, margin: 0 }}>Nothing on the way</p>
      ) : (
        <ul style={list} aria-label="Arriving">
          {data.orders.map((o) => (
            <ArrivingRow
              key={o.orderId}
              order={o}
              today={today}
              open={open === o.orderId}
              onToggle={() => {
                setOpen((at) => (at === o.orderId ? null : o.orderId))
              }}
            />
          ))}
        </ul>
      )}
    </Card>
  )
}

function ArrivingRow({
  order,
  today,
  open,
  onToggle,
}: {
  order: Order
  today: string
  open: boolean
  onToggle: () => void
}) {
  const when = whenOf(order, today)
  const first = order.items[0]?.name ?? 'An order'
  return (
    <li>
      <button type="button" style={rowButton} aria-expanded={open} onClick={onToggle}>
        <Pictures items={order.items} />
        <span style={{ ...grow, ...name }} title={first}>
          {first}
        </span>
        <span
          style={{
            whiteSpace: 'nowrap',
            fontSize: 12,
            color: when.tone === null ? 'var(--wb-text-muted)' : toneColor[when.tone],
          }}
        >
          {when.done ? `✓ ${when.text}` : when.text}
        </span>
      </button>
      {open && <OrderDetails order={order} />}
    </li>
  )
}
