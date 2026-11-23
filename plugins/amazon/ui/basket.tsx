// The cart: what waits for Amazon's cart, each line with its picture and name (which open its
// page), the price of one and a stepper, an estimated total marked "about", and the body's one
// primary button, the confirm, which opens Amazon's add page for the main store's lines: the
// owner presses Add to cart there. A local-market store's lines (Amazon Fresh) get that store's
// own cart and product pages instead (#1135); with acting on, Silas fills that cart itself and
// the confirm's answer says what it holds now, one line per cart (#1136). Nothing is bought here.
// A press shows its result at once and goes back, with one quiet line, if core refuses.
import { useAction } from '@silas/sdk/react'
import { Button, Card, formatAge } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  basket as basketAction,
  basketClear,
  basketConfirm,
  basketSet,
  overview,
  type Basket,
  type BasketLine,
  type InCart,
  type LocalLink,
  type Missing,
} from '../contract.ts'
import { CheckoutPanel } from './checkout.tsx'
import { counted, estimateOf, money } from './format.ts'
import { Picture } from './picture.tsx'
import { grow, list, muted, name, numbers, row } from './shared.tsx'

const MAX = 99

const step: CSSProperties = { minWidth: 28, padding: '2px 0' }

const units = (lines: readonly { quantity: number }[]) => lines.reduce((n, l) => n + l.quantity, 0)

/** "2 min ago", "just now": when the cart was sent. */
function sentAgo(at: string, now = Date.now()): string {
  const age = now - new Date(at).getTime()
  return age < 60_000 ? 'just now' : `${formatAge(age)} ago`
}

/** Why Silas put a line in the cart. */
export function whyText(line: BasketLine): string | null {
  if (line.why === 'usual') return 'your usual'
  if (line.why === 'picked')
    return line.from === null ? 'picked' : `picked from ${String(line.from)}`
  return null
}

/** The store's main cart page, on the add link's own host (the server's, from an allow-list). */
export const mainCartOf = (addUrl: string): string => `${new URL(addUrl).origin}/gp/cart/view.html`

/** Opens an Amazon page in the browser, without giving it this window. */
export function openOnAmazon(url: string): void {
  window.open(url, '_blank', 'noopener')
}

/** A product's picture and words as one block, the row's controls beside it. */
const productBlock: CSSProperties = { ...row, flex: 1, color: 'inherit', textDecoration: 'none' }

/**
 * A product's picture and name as one link to its page on Amazon (#1036): one stop for the
 * keyboard, named "Open … on Amazon", opened in the browser by openOnAmazon. The link is always
 * the server's, built from the product id; opening it changes nothing in the cart. With no link
 * (no store known yet) the same block, not a link.
 */
export function ProductLink({
  url,
  name: product,
  children,
}: {
  url: string | null
  name: string
  children: ReactNode
}) {
  // An inline style can't say :focus-visible: the ring is state, on for keyboard focus only.
  const [ring, setRing] = useState(false)
  if (url === null) return <div style={productBlock}>{children}</div>
  return (
    <a
      href={url}
      aria-label={`Open ${product} on Amazon`}
      title="Open on Amazon"
      style={{
        ...productBlock,
        cursor: 'pointer',
        borderRadius: 'var(--wb-control-radius)',
        outline: 'none',
        ...(ring ? { boxShadow: 'var(--wb-focus)' } : {}),
      }}
      onClick={(e) => {
        e.preventDefault()
        openOnAmazon(url)
      }}
      onFocus={(e) => {
        let keyboard = true
        try {
          keyboard = e.currentTarget.matches(':focus-visible')
        } catch {
          // A DOM that doesn't know :focus-visible: show the ring.
        }
        setRing(keyboard)
      }}
      onBlur={() => {
        setRing(false)
      }}
    >
      {children}
    </a>
  )
}

export function BasketCard({ basket, acting = false }: { basket: Basket; acting?: boolean }) {
  const invalidates = [overview, basketAction]
  const set = useAction(basketSet, { invalidates })
  const clear = useAction(basketClear, { invalidates })
  const confirm = useAction(basketConfirm, { invalidates })
  const [pending, setPending] = useState<Record<string, number>>({})
  const [refused, setRefused] = useState<string | null>(null)
  const shown = basket.lines.map((l) => ({ ...l, quantity: pending[l.asin] ?? l.quantity }))
  const waiting = shown.filter((l) => l.state !== 'sent' && l.quantity > 0)
  const estimate = estimateOf(waiting)
  const empty = basket.lines.length === 0
  const local = basket.localLinks ?? []
  const sentLinks = basket.cartUrl !== null || local.length > 0
  const quiet = refused ?? (clear.error ?? confirm.error)?.message ?? null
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
          {waiting.length > 0 && (
            <Button
              variant="primary"
              style={{ marginTop: 10 }}
              disabled={confirm.isPending}
              onClick={() => {
                confirm.mutate(
                  { via: 'widget' },
                  {
                    onSuccess: (sent) => {
                      // With a checkout reached, its buttons are here; else Amazon's add page
                      // opens for the main store's lines. A local store's links wait below.
                      if (sent.checkout === undefined && sent.cartUrl !== null) {
                        openOnAmazon(sent.cartUrl)
                      }
                    },
                  },
                )
              }}
            >
              {`${acting ? 'Confirm and get it ready' : 'Confirm and open on Amazon'} · ${counted(units(waiting), 'item', 'items')}${estimate === null ? '' : ` · about ${money(estimate)}`}`}
            </Button>
          )}
          {confirm.isPending && acting && (
            <p style={{ ...muted, margin: '6px 0 0' }} role="status">
              Getting your order ready at Amazon’s checkout…
            </p>
          )}
          {confirm.data?.inCart !== undefined && (
            <FilledCarts
              inCart={confirm.data.inCart}
              missing={confirm.data.missing ?? []}
              lines={confirm.data.lines}
              localLinks={confirm.data.localLinks}
            />
          )}
          {basket.checkout !== undefined && <CheckoutPanel checkout={basket.checkout} />}
          {basket.sentAt !== null && sentLinks && basket.checkout === undefined && (
            <div style={{ marginTop: 10 }} data-testid="amazon-sent">
              <p style={{ margin: 0 }}>
                {basket.cartUrl === null
                  ? `Sent ${sentAgo(basket.sentAt)}.`
                  : acting
                    ? `Sent ${sentAgo(basket.sentAt)}: in your Amazon cart.`
                    : `Sent ${sentAgo(basket.sentAt)}: press Add to cart on Amazon’s page, then finish the order there.`}
              </p>
              {local.map((g) => (
                <LocalCart key={g.store.brand} links={g} acting={acting} />
              ))}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                {basket.cartUrl !== null && (
                  <Button
                    onClick={() => {
                      // With acting on, Silas pressed Add to cart: the cart, never the add page again.
                      if (basket.cartUrl !== null) {
                        openOnAmazon(acting ? mainCartOf(basket.cartUrl) : basket.cartUrl)
                      }
                    }}
                  >
                    {acting ? 'Open your Amazon cart' : 'Open again'}
                  </Button>
                )}
                <Button
                  disabled={clear.isPending}
                  onClick={() => {
                    clear.mutate({})
                  }}
                >
                  Clear
                </Button>
              </div>
            </div>
          )}
          {confirm.data?.howToAct !== undefined && (
            <p style={{ ...muted, margin: '6px 0 0' }} data-testid="amazon-how-to-act">
              {confirm.data.howToAct}
            </p>
          )}
          {basket.sentAt === null && (
            <Button
              style={{ marginTop: 8 }}
              disabled={clear.isPending}
              onClick={() => {
                clear.mutate({})
              }}
            >
              Empty the cart
            </Button>
          )}
          {basket.checkout === undefined && (
            <p style={{ ...muted, margin: '6px 0 0' }}>
              {acting
                ? 'Silas takes the cart to Amazon’s checkout; only your Buy now places the order.'
                : 'Amazon’s own page opens: you press Add to cart there. Nothing is bought here.'}
            </p>
          )}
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

/**
 * "In your Amazon Fresh cart: 3 items, $12.34 · 1 not added: Example Peas" (#1136): a cart as the
 * confirm read it back, with what of the store's confirmed lines it doesn't hold in full.
 */
export function inCartWords(
  cart: InCart,
  missing: readonly Missing[],
  lines: readonly BasketLine[],
): string {
  const n = units(cart.lines)
  const subtotal = cart.subtotal === null ? '' : `, ${money(cart.subtotal)}`
  const gone = missing.flatMap((m) => {
    const line = lines.find((l) => l.asin === m.asin)
    if (line?.store?.brand !== cart.store.brand) return []
    return m.why === 'fewer'
      ? [`${m.name} (${String(m.inCart ?? 0)} of ${String(line.quantity)})`]
      : [m.name]
  })
  const tail = gone.length === 0 ? '' : ` · ${String(gone.length)} not added: ${gone.join(', ')}`
  return `In your ${cart.store.name} cart: ${counted(n, 'item', 'items')}${subtotal}${tail}`
}

/**
 * After a confirm that filled local-market carts (#1136): one line per cart, as read back at
 * Amazon's prices, with its Open; a cart that couldn't be read says so. Nothing was ordered.
 */
function FilledCarts({
  inCart,
  missing,
  lines,
  localLinks,
}: {
  inCart: readonly InCart[]
  missing: readonly Missing[]
  lines: readonly BasketLine[]
  localLinks: readonly LocalLink[]
}) {
  return (
    <div style={{ marginTop: 10 }} data-testid="amazon-in-cart">
      {localLinks.map((g) => {
        const read = inCart.find((c) => c.store.brand === g.store.brand)
        const link = read?.link ?? g.cartUrl
        return (
          <div key={g.store.brand} style={{ ...row, marginTop: 4 }}>
            <p style={{ margin: 0, flex: 1, minWidth: 0 }}>
              {read === undefined
                ? `Your ${g.store.name} cart wasn’t read: open it to see what went in.`
                : inCartWords(read, missing, lines)}
            </p>
            <Button
              aria-label={`Open your ${g.store.name} cart on Amazon`}
              onClick={() => {
                openOnAmazon(link)
              }}
            >
              Open
            </Button>
          </div>
        )
      })}
      <p style={{ ...muted, margin: '4px 0 0' }}>Nothing was ordered: it waits in your cart.</p>
    </div>
  )
}

/**
 * A local-market store's sent lines (#1135): Amazon's add page can't reach that store's cart, so
 * each product's page there (where the owner presses Add to cart in the store's box) and the
 * store's own cart. With acting on, Silas pressed it already (#1134): they are in that cart.
 */
function LocalCart({ links, acting }: { links: LocalLink; acting: boolean }) {
  const store = links.store.name
  return (
    <div style={{ marginTop: 8 }} data-testid="amazon-local-links">
      <p style={{ ...muted, margin: 0 }}>
        {acting
          ? `${store}: in your ${store} cart.`
          : `${store}: on each product’s page, press Add to cart in its ${store} box.`}
      </p>
      <ul style={{ ...list, marginTop: 4 }} aria-label={`${store} products`}>
        {links.products.map((p) => (
          <li key={p.asin} style={row}>
            <ProductLink url={p.url} name={p.name}>
              <div style={{ ...name, ...grow }} title={p.name}>
                {`${String(p.quantity)} × ${p.name}`}
              </div>
            </ProductLink>
          </li>
        ))}
      </ul>
      <Button
        style={{ marginTop: 6 }}
        onClick={() => {
          openOnAmazon(links.cartUrl)
        }}
      >
        {`Open the ${store} cart`}
      </Button>
    </div>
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
      <ProductLink url={line.url} name={line.name}>
        <Picture id={line.image} />
        <div style={grow}>
          <div style={name} title={line.name}>
            {line.name}
          </div>
          <div style={muted}>
            {[
              // The local-market store whose own cart it goes in (#1131).
              line.store?.name ?? null,
              line.price === null ? 'Price not known' : `${money(line.price)} each`,
              whyText(line),
              line.state === 'sent' ? 'sent' : null,
            ]
              .filter((p) => p !== null)
              .join(' · ')}
          </div>
        </div>
      </ProductLink>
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
