// The cart: what will go into Amazon's cart, each line with its picture, the price of one and a
// stepper, an estimated total marked "about", and the body's one primary button, which opens
// Amazon's add-to-cart page. Amazon shows its own page to confirm; nothing is bought here. A
// press shows its result at once and goes back, with one quiet line, if core refuses.
import { useAction } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  basket as basketAction,
  basketClear,
  basketSet,
  overview,
  type Basket,
  type BasketLine,
} from '../contract.ts'
import { estimateOf, money } from './format.ts'
import { Picture } from './picture.tsx'
import { grow, list, muted, name, numbers, row } from './shared.tsx'

const MAX = 99

const step: CSSProperties = { minWidth: 28, padding: '2px 0' }

/** Opens an Amazon page in the browser, without giving it this window. */
export function openOnAmazon(url: string): void {
  window.open(url, '_blank', 'noopener')
}

export function BasketCard({ basket }: { basket: Basket }) {
  const invalidates = [overview, basketAction]
  const set = useAction(basketSet, { invalidates })
  const clear = useAction(basketClear, { invalidates })
  const [pending, setPending] = useState<Record<string, number>>({})
  const [refused, setRefused] = useState<string | null>(null)
  const shown = basket.lines.map((l) => ({ ...l, quantity: pending[l.asin] ?? l.quantity }))
  const estimate = estimateOf(shown)
  const empty = basket.lines.length === 0
  const quiet = refused ?? clear.error?.message ?? null
  const onSet = (line: BasketLine, quantity: number) => {
    setRefused(null)
    setPending((p) => ({ ...p, [line.asin]: quantity }))
    set.mutate(
      { asin: line.asin, quantity },
      {
        onError: (err) => {
          setRefused(`Couldn't change ${line.name}: ${err.message}`)
        },
        onSettled: () => {
          setPending((p) => Object.fromEntries(Object.entries(p).filter(([a]) => a !== line.asin)))
        },
      },
    )
  }
  return (
    <Card
      title="Cart"
      aside={
        estimate === null ? undefined : (
          <span style={muted} data-testid="amazon-estimate">
            about {money(estimate)}
          </span>
        )
      }
    >
      {empty ? (
        <p style={{ ...muted, margin: 0 }}>Your cart is empty. Add from Buy again, or ask Silas.</p>
      ) : (
        <>
          <ul style={list} aria-label="Cart">
            {shown
              .filter((l) => l.quantity > 0)
              .map((line) => (
                <BasketRow
                  key={line.asin}
                  line={line}
                  busy={clear.isPending}
                  onSet={(quantity) => {
                    onSet(line, quantity)
                  }}
                />
              ))}
          </ul>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <Button
              variant="primary"
              disabled={basket.cartUrl === null}
              onClick={() => {
                if (basket.cartUrl !== null) openOnAmazon(basket.cartUrl)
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
              Empty the cart
            </Button>
          </div>
          <p style={{ ...muted, margin: '6px 0 0' }}>
            Amazon shows its own page to confirm; nothing is bought here.
          </p>
        </>
      )}
      {quiet !== null && (
        <p style={{ ...muted, margin: '6px 0 0' }} role="status">
          {quiet}
        </p>
      )}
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
  return (
    <li style={row}>
      <Picture id={line.image} />
      <div style={grow}>
        <div style={name} title={line.name}>
          {line.name}
        </div>
        <div style={muted}>
          {line.price === null ? 'Price not known' : `${money(line.price)} each`}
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
