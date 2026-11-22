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
import { grow, input, list, muted, name, row } from './shared.tsx'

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
            <p style={muted}>Nothing you have bought matches “{searched}”.</p>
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
      {unmatched.length > 0 && <p role="alert">Not in your orders: {unmatched.join(', ')}</p>}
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

/**
 * Today's price against the last one paid: green with "12% less than last time" when lower,
 * nothing when it is the same or higher (the price itself is on the line above).
 */
export function lessText(p: Usual): string | null {
  const was = p.lastPrice
  const now = p.priceNow
  if (was === null || now?.currency !== was.currency || was.minor <= 0) return null
  const pct = Math.round(((was.minor - now.minor) / was.minor) * 100)
  return pct > 0 ? `${String(pct)}% less than last time` : null
}

function PriceNow({ product }: { product: Usual }) {
  const less = lessText(product)
  if (less === null) return null
  return <div style={{ fontSize: 11, color: 'var(--wb-tone-good)' }}>{less}</div>
}
