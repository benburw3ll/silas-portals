// Buy again: the products the owner bought most, each with its picture, "bought 6 times", the
// last price and Add, and a search over everything ever bought (amazon.usual). Add puts one of
// that product in the cart by its ASIN; its picture and name open its page on Amazon.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useState } from 'react'
import { basket, basketAdd, overview, usual, type Usual } from '../contract.ts'
import { ProductLink } from './basket.tsx'
import { counted, money } from './format.ts'
import { Picture } from './picture.tsx'
import { PricesList } from './prices.tsx'
import { anywhere, grow, input, list, muted, name, row } from './shared.tsx'

export function UsualCard({ top }: { top: Usual[] }) {
  const add = useAction(basketAdd, { invalidates: [overview, basket] })
  const [text, setText] = useState('')
  const [searched, setSearched] = useState('')
  const found = useQuery(usual, { query: searched, limit: 5 }, { enabled: searched !== '' })
  const onAdd = (asin: string) => {
    add.mutate({ items: [{ query: asin, quantity: 1 }] })
  }
  const unmatched = add.data?.unmatched ?? []
  return (
    <Card title="Buy again">
      <form
        style={{ display: 'flex', gap: 6, marginBottom: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          setSearched(text.trim())
        }}
      >
        <input
          aria-label="Search what you have bought"
          placeholder="Search everything you bought"
          value={text}
          maxLength={200}
          style={input}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
        />
        <Button type="submit">Search</Button>
      </form>
      {searched !== '' && (
        <div style={{ marginBottom: 8 }}>
          {found.error !== null ? (
            <p role="alert">{found.error.message}</p>
          ) : found.data === undefined ? (
            <p style={muted}>Searching…</p>
          ) : found.data.products.length === 0 ? (
            <p style={{ ...muted, ...anywhere }}>Nothing you have bought matches “{searched}”.</p>
          ) : (
            <Products
              label={`Matches for ${searched}`}
              products={found.data.products}
              busy={add.isPending}
              onAdd={onAdd}
            />
          )}
        </div>
      )}
      {top.length === 0 ? (
        <p style={muted}>Nothing to show yet.</p>
      ) : (
        <Products label="Bought most" products={top} busy={add.isPending} onAdd={onAdd} />
      )}
      <PricesList />
      {unmatched.length > 0 && (
        <p role="alert" style={anywhere}>
          Not in your orders: {unmatched.join(', ')}
        </p>
      )}
      {add.error !== null && (
        <p style={muted} role="status">
          Couldn't add it: {add.error.message}
        </p>
      )}
    </Card>
  )
}

function Products({
  label,
  products,
  busy,
  onAdd,
}: {
  label: string
  products: Usual[]
  busy: boolean
  onAdd: (asin: string) => void
}) {
  return (
    <ul style={list} aria-label={label}>
      {products.map((p) => (
        <li key={p.asin} style={row}>
          <ProductLink url={p.url} name={p.name}>
            <Picture id={p.image} />
            <div style={grow}>
              <div style={name} title={p.name}>
                {p.name}
              </div>
              <div style={muted}>
                {`bought ${counted(p.times, 'time', 'times')}`}
                {p.lastPrice === null ? '' : ` · ${money(p.lastPrice)}`}
                {p.priceNow === null ? '' : ` · ${money(p.priceNow)} now`}
              </div>
              <PriceNow product={p} />
            </div>
          </ProductLink>
          <Button
            aria-label={`Add ${p.name}`}
            disabled={busy}
            onClick={() => {
              onAdd(p.asin)
            }}
          >
            Add
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** How far over the last price paid today's price shows its line under a Buy again row (#1138). */
export const RISE_LINE_PCT = 5

/**
 * Today's price against the last one paid (#1138): "12% less than last time" in the good tone
 * when lower, "18% more than last time" in the warn tone from RISE_LINE_PCT over; nothing for a
 * smaller rise, the same price or another currency (the price itself is on the line above).
 * The owner reads it; nothing is sent.
 */
export function changeText(p: Usual): { text: string; tone: 'good' | 'warn' } | null {
  const was = p.lastPrice
  const now = p.priceNow
  if (was === null || now?.currency !== was.currency || was.minor <= 0) return null
  const up = now.minor - was.minor
  // In whole minor units, so exactly 5% is 5% and 4.9% is never rounded up to it.
  if (up * 100 >= RISE_LINE_PCT * was.minor) {
    return {
      text: `${String(Math.round((up * 100) / was.minor))}% more than last time`,
      tone: 'warn',
    }
  }
  const pct = Math.round((-up * 100) / was.minor)
  return pct > 0 ? { text: `${String(pct)}% less than last time`, tone: 'good' } : null
}

const TONE_COLOR = { good: 'var(--wb-tone-good)', warn: 'var(--wb-tone-warn)' } as const

function PriceNow({ product }: { product: Usual }) {
  const change = changeText(product)
  if (change === null) return null
  return <div style={{ fontSize: 11, color: TONE_COLOR[change.tone] }}>{change.text}</div>
}
