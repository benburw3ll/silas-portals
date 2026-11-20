// The recent orders, newest first: the date in the owner's time zone, the product, how many, the
// price and the status. On the portal's page "Show more" asks for more lines, up to the
// contract's 200.
import { useOwner, useQuery } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useState } from 'react'
import { orders, updated, type OrderLine } from '../contract.ts'
import { counted, dayOf, money } from './format.ts'
import { grow, list, muted, name, numbers, row } from './shared.tsx'

/** Lines per load: the column shows these; the page adds this many per "Show more". */
export const PAGE = 30
/** The most amazon.orders returns. */
const MOST = 200

/** The value, or the last one it had while a new one loads, so the list doesn't blink. */
function useKept<T>(value: T | undefined): T | undefined {
  const [kept, setKept] = useState(value)
  if (value !== undefined && value !== kept) setKept(value)
  return value ?? kept
}

export function OrdersCard({ page }: { page: boolean }) {
  const [limit, setLimit] = useState(PAGE)
  const shown = page ? limit : PAGE
  const query = useQuery(orders, { limit: shown }, { refreshOn: [updated] })
  const data = useKept(query.data)
  const timeZone = useOwner()?.timeZone
  const more = data !== undefined && data.total > data.lines.length && shown < MOST
  return (
    <Card
      title="Orders"
      aside={
        data === undefined ? undefined : (
          <span style={muted}>
            {data.total > data.lines.length
              ? `${String(data.lines.length)} of ${String(data.total)}`
              : counted(data.total, 'line', 'lines')}
          </span>
        )
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data === undefined ? (
        query.error === null && <p style={muted}>Loading…</p>
      ) : data.lines.length === 0 ? (
        <p style={muted}>No orders yet.</p>
      ) : (
        <ul style={list} aria-label="Orders">
          {data.lines.map((line, i) => (
            <OrderRow
              key={`${line.orderId}:${line.asin}:${String(i)}`}
              line={line}
              timeZone={timeZone}
            />
          ))}
        </ul>
      )}
      {page && more && (
        <Button
          style={{ marginTop: 10 }}
          disabled={query.isFetching}
          onClick={() => {
            setLimit((n) => Math.min(n + PAGE, MOST))
          }}
        >
          Show more
        </Button>
      )}
    </Card>
  )
}

function OrderRow({ line, timeZone }: { line: OrderLine; timeZone: string | undefined }) {
  const price =
    line.unitPrice === null
      ? null
      : line.quantity === 1
        ? money(line.unitPrice)
        : `${String(line.quantity)} × ${money(line.unitPrice)}`
  return (
    <li style={row}>
      <div style={grow}>
        <div style={name} title={line.name}>
          {line.name}
        </div>
        <div style={muted}>
          <time dateTime={line.orderedAt}>{dayOf(line.orderedAt, timeZone)}</time>
          {line.status === null ? '' : ` · ${line.status}`}
        </div>
      </div>
      <span style={{ ...numbers, whiteSpace: 'nowrap' }}>
        {price ?? (line.quantity === 1 ? '--' : `${String(line.quantity)} ×`)}
      </span>
    </li>
  )
}
