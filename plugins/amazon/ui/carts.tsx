// In your Amazon carts (#1133): one line in the Shop tab, read only on the owner's Look, never by
// itself. Look reads their carts' pages on Amazon through their browser (amazon.cart) and the line
// says each cart's count and subtotal ("Amazon Fresh 3 items, $12.34 · Amazon 0"), with an Open
// button each. Nothing is added to or taken from a cart here.
import { useAction } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { cart, type AmazonCart } from '../contract.ts'
import { openOnAmazon } from './basket.tsx'
import { counted, money } from './format.ts'
import { muted, row } from './shared.tsx'

/** A cart's name: its local-market store's, or "Amazon" for the main one. */
export const cartName = (c: AmazonCart): string => c.store?.name ?? 'Amazon'

/** "Amazon Fresh 3 items, $12.34", "Amazon 0", "Whole Foods not read". */
export function cartWords(c: AmazonCart): string {
  if (c.state === 'unknown') return `${cartName(c)} not read`
  const units = c.lines.reduce((n, l) => n + l.quantity, 0)
  if (units === 0) return `${cartName(c)} 0`
  const subtotal = c.subtotal === null ? '' : `, ${money(c.subtotal)}`
  return `${cartName(c)} ${counted(units, 'item', 'items')}${subtotal}`
}

export function CartsLine() {
  const look = useAction(cart)
  const read = look.data
  const said = look.isPending
    ? 'looking…'
    : read === undefined
      ? null
      : read.carts.length === 0
        ? 'not read'
        : read.carts.map(cartWords).join(' · ')
  const quiet = look.error?.message ?? read?.note ?? null
  return (
    <Card>
      <div style={row} data-testid="amazon-carts">
        <p style={{ margin: 0, flex: 1, minWidth: 0 }}>
          In your Amazon carts:{' '}
          {said ?? <span style={muted}>Look reads them on Amazon.</span>}
        </p>
        <Button
          disabled={look.isPending}
          onClick={() => {
            look.mutate({})
          }}
        >
          Look
        </Button>
      </div>
      {read !== undefined && read.carts.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {read.carts.map((c) => (
            <Button
              key={c.link}
              aria-label={`Open your ${cartName(c)} cart on Amazon`}
              onClick={() => {
                openOnAmazon(c.link)
              }}
            >
              {`Open ${cartName(c)}`}
            </Button>
          ))}
        </div>
      )}
      {quiet !== null && (
        <p style={{ ...muted, margin: '6px 0 0' }} role="status">
          {quiet}
        </p>
      )}
    </Card>
  )
}
