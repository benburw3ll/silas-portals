// The basket: what will go into Amazon's cart, each line with a stepper, and the one button that
// opens Amazon's add-to-cart page. Amazon shows its own page to confirm; nothing is bought here.
import { useAction } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import type { CSSProperties } from 'react'
import {
  basket as basketAction,
  basketClear,
  basketSet,
  overview,
  type Basket,
  type BasketLine,
} from '../contract.ts'
import { counted, money } from './format.ts'
import { grow, list, muted, name, numbers, row } from './shared.tsx'

const MAX = 99

const step: CSSProperties = { minWidth: 28, padding: '2px 0' }

/** Opens Amazon's add-to-cart page in the browser, without giving it this window. */
export function openCart(url: string): void {
  window.open(url, '_blank', 'noopener')
}

export function BasketCard({ basket }: { basket: Basket }) {
  const invalidates = [overview, basketAction]
  const set = useAction(basketSet, { invalidates })
  const clear = useAction(basketClear, { invalidates })
  const error = set.error ?? clear.error
  const empty = basket.lines.length === 0
  return (
    <Card
      title="Basket"
      aside={
        empty ? undefined : <span style={muted}>{counted(basket.units, 'item', 'items')}</span>
      }
    >
      {empty ? (
        <p style={{ ...muted, margin: 0 }}>The basket is empty. Ask Silas: I need 5 broccoli.</p>
      ) : (
        <>
          <ul style={list} aria-label="Basket">
            {basket.lines.map((line) => (
              <BasketRow
                key={line.asin}
                line={line}
                busy={set.isPending || clear.isPending}
                onSet={(quantity) => {
                  set.mutate({ asin: line.asin, quantity })
                }}
              />
            ))}
          </ul>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <Button
              variant="primary"
              disabled={basket.cartUrl === null}
              onClick={() => {
                if (basket.cartUrl !== null) openCart(basket.cartUrl)
              }}
            >
              Open on Amazon to confirm
            </Button>
            <Button
              disabled={clear.isPending}
              onClick={() => {
                clear.mutate({})
              }}
            >
              Empty the basket
            </Button>
          </div>
          <p style={{ ...muted, margin: '6px 0 0' }}>
            Amazon shows its own page to confirm; nothing is bought here.
          </p>
        </>
      )}
      {error !== null && <p role="alert">{error.message}</p>}
    </Card>
  )
}

function BasketRow({
  line,
  busy,
  onSet,
}: {
  line: BasketLine
  busy: boolean
  onSet: (quantity: number) => void
}) {
  const bought = `Bought ${counted(line.times, 'time', 'times')}`
  const price = line.lastPrice === null ? '' : ` · ${money(line.lastPrice)} last`
  return (
    <li style={row}>
      <div style={grow}>
        <div style={name} title={line.name}>
          {line.name}
        </div>
        <div style={muted}>
          {bought}
          {price}
        </div>
      </div>
      <Button
        style={step}
        aria-label={line.quantity === 1 ? `Remove ${line.name}` : `One fewer ${line.name}`}
        disabled={busy}
        onClick={() => {
          onSet(line.quantity - 1)
        }}
      >
        −
      </Button>
      <span
        style={{ ...numbers, minWidth: 18, textAlign: 'center' }}
        aria-label={`${line.name}: ${String(line.quantity)}`}
      >
        {line.quantity}
      </span>
      <Button
        style={step}
        aria-label={`One more ${line.name}`}
        disabled={busy || line.quantity >= MAX}
        onClick={() => {
          onSet(line.quantity + 1)
        }}
      >
        +
      </Button>
    </li>
  )
}
