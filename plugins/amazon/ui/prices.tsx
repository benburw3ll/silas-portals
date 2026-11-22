// Prices (#1039): what the owner buys whose price on their Buy Again page differs from the last
// price paid, rises first, from amazon.prices: "paid $4.99 on Mar 2, today $5.89, +18%". Each
// row's picture and name open the product on Amazon, by the server's link from its ASIN only.
// Nothing shows while nothing moved, or while the list can't be read.
import { useQuery } from '@silas/sdk/react'
import { prices, updated, type PriceMove } from '../contract.ts'
import { ProductLink } from './basket.tsx'
import { money } from './format.ts'
import { Picture } from './picture.tsx'
import { grow, list, muted, name, row } from './shared.tsx'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Mar 2" from "2026-03-02": the owner's day as it is, with no time zone to cross. */
export function shortDay(day: string): string {
  const [, m = 0, d = 0] = day.split('-').map(Number)
  return `${MONTHS[m - 1] ?? ''} ${String(d)}`.trim()
}

/** "paid $4.99 on Mar 2, today $5.89, +18%"; a price seen before today says its day. */
export function moveText(m: PriceMove, today: string): string {
  const now =
    m.nowDay === today ? `today ${money(m.now)}` : `${money(m.now)} on ${shortDay(m.nowDay)}`
  const change = m.direction === 'up' ? `+${String(m.pct)}%` : `−${String(Math.abs(m.pct))}%`
  return `paid ${money(m.paid)} on ${shortDay(m.paidDay)}, ${now}, ${change}`
}

export function PricesList() {
  const query = useQuery(prices, { limit: 20 }, { refreshOn: [updated] })
  const data = query.data
  if (data === undefined || data.moves.length === 0) return null
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ ...muted, marginBottom: 4 }}>Prices</div>
      <ul style={list} aria-label="Prices">
        {data.moves.map((m) => (
          <li key={m.asin} style={row}>
            <ProductLink url={m.url} name={m.name}>
              <Picture id={m.image} />
              <div style={grow}>
                <div style={name} title={m.name}>
                  {m.name}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: m.direction === 'up' ? 'var(--wb-tone-warn)' : 'var(--wb-tone-good)',
                  }}
                >
                  {moveText(m, data.today)}
                </div>
              </div>
            </ProductLink>
          </li>
        ))}
      </ul>
    </div>
  )
}
