// One order opened: its lines with quantity and price, each name opening its product's page, its
// total, and Open on Amazon. Shared by Arriving and Orders. Every Amazon link opens in the
// browser, never inside the body.
import { Button } from '@silas/ui'
import type { Order } from '../contract.ts'
import { openOnAmazon, ProductLink } from './basket.tsx'
import { counted, money } from './format.ts'
import { grow, list, muted, name, numbers, row } from './shared.tsx'

export function OrderDetails({ order }: { order: Order }) {
  return (
    <div style={{ padding: '6px 0 4px 48px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <ul style={list} aria-label={`Order ${order.orderId}`}>
        {order.items.map((it) => (
          <li key={it.asin} style={row}>
            <ProductLink url={it.url} name={it.name}>
              <span style={{ ...grow, ...name }} title={it.name}>
                {it.name}
              </span>
            </ProductLink>
            <span style={{ ...numbers, whiteSpace: 'nowrap' }}>
              {it.unitPrice === null
                ? counted(it.quantity, 'item', 'items')
                : `${String(it.quantity)} × ${money(it.unitPrice)}`}
            </span>
          </li>
        ))}
      </ul>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <span style={muted}>
          {order.total === null ? 'Total not known' : `Total ${money(order.total)}`}
        </span>
        {order.url !== null && (
          <Button
            onClick={() => {
              if (order.url !== null) openOnAmazon(order.url)
            }}
          >
            Open on Amazon
          </Button>
        )}
      </div>
    </div>
  )
}
