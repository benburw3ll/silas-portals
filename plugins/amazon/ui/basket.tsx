// The cart: what waits for Amazon's cart, each line with its picture and name (which open its
// page), the price of one and a stepper, an estimated total marked "about", and the body's one
// primary button, the confirm, which opens Amazon's add page for the main store's lines: the
// owner presses Add to cart there. A local-market store's lines (Amazon Fresh) get that store's
// own cart and product pages instead (#1135); with acting on, Silas fills that cart itself and
// the confirm's answer says what it holds now, one line per cart (#1136). Nothing is bought here.
// A press shows its result at once and goes back, with one quiet line, if core refuses.
// Once confirmed, a line whose links were handed over says so with Send again, which runs the
// confirm once more; a line a cart on Amazon holds says which cart, with its Open (#1331, #1333).
// Which it is comes from the basket as it reloads, never from the confirm's answer: a fill can
// end after the answer, and its end changes the basket.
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

/**
 * Where the basket stands, as one string: what a fill's end changes (a line's state or amount,
 * when it was sent). Equal bodies give equal strings, so a reload that changed nothing keeps it.
 */
const placeOf = (basket: Basket): string =>
  [
    basket.sentAt ?? '',
    ...basket.lines.map((l) => `${l.asin}:${l.state}:${String(l.quantity)}`),
  ].join(' ')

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
  const kept = shown.filter((l) => l.quantity > 0)
  // The confirm takes every line no cart holds: the new ones, and those whose links it handed
  // over before (#1331). A line a cart on Amazon holds waits for nothing.
  const waiting = kept.filter((l) => l.state !== 'sent')
  const fresh = waiting.filter((l) => l.state !== 'linked')
  const linkedLines = waiting.filter((l) => l.state === 'linked')
  const held = kept.filter((l) => l.state === 'sent')
  const handed = linkedLines.length > 0 || held.length > 0
  const estimate = estimateOf(waiting)
  const empty = basket.lines.length === 0
  const quiet = refused ?? (clear.error ?? confirm.error)?.message ?? null
  // The confirm's own words ("Filling your Amazon Fresh cart…") stand until the basket changes:
  // the fill's end writes it, and the lines then say what each cart holds (#1332).
  const answer = confirm.data
  const place = placeOf(basket)
  const [answered, setAnswered] = useState<{ answer: typeof answer; place: string } | null>(null)
  if (answer !== undefined && answered?.answer !== answer) setAnswered({ answer, place })
  const note =
    answer?.note !== undefined && answered?.answer === answer && answered.place === place
      ? answer.note
      : null
  const send = () => {
    confirm.mutate(
      { via: 'widget' },
      {
        onSuccess: (sent) => {
          // With a checkout reached, its buttons are here; else, with acting off, Amazon's add
          // page opens for the main store's lines. With acting on Silas fills the cart, perhaps
          // still after this answer: never the add page too. A local store's links wait below.
          if (!sent.acting && sent.checkout === undefined && sent.cartUrl !== null) {
            openOnAmazon(sent.cartUrl)
          }
        },
      },
    )
  }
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
            {kept.map((line) => (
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
          {fresh.length > 0 && (
            <Button
              variant="primary"
              style={{ marginTop: 10 }}
              disabled={confirm.isPending}
              onClick={send}
            >
              {`${acting ? 'Confirm and get it ready' : 'Confirm and open on Amazon'} · ${counted(units(waiting), 'item', 'items')}${estimate === null ? '' : ` · about ${money(estimate)}`}`}
            </Button>
          )}
          {confirm.isPending && acting && (
            <p style={{ ...muted, margin: '6px 0 0' }} role="status">
              Getting your order ready at Amazon’s checkout…
            </p>
          )}
          {note !== null && (
            <p style={{ margin: '6px 0 0' }} role="status" data-testid="amazon-confirm-note">
              {note}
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
          {handed && basket.checkout === undefined && (
            <HandedOver
              basket={basket}
              linked={linkedLines}
              held={held}
              // With new lines too, the confirm above sends these again with them.
              sendAgain={fresh.length === 0}
              sending={confirm.isPending}
              clearing={clear.isPending}
              onSend={send}
              onClear={() => {
                clear.mutate({})
              }}
            />
          )}
          {confirm.data?.howToAct !== undefined && (
            <p style={{ ...muted, margin: '6px 0 0' }} data-testid="amazon-how-to-act">
              {confirm.data.howToAct}
            </p>
          )}
          {!handed && (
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
 * What the confirms handed over, under the cart's lines (#1331, #1333). Lines whose links were
 * sent: "Links sent 2 h ago", their links, and Send again, which runs the confirm once more (with
 * new lines in the cart too, the confirm above takes them, and Send again stays away). Lines a
 * cart on Amazon holds: "In your Amazon Fresh cart: 2 items", with that cart's Open.
 */
function HandedOver({
  basket,
  linked,
  held,
  sendAgain,
  sending,
  clearing,
  onSend,
  onClear,
}: {
  basket: Basket
  linked: readonly BasketLine[]
  held: readonly BasketLine[]
  sendAgain: boolean
  sending: boolean
  clearing: boolean
  onSend: () => void
  onClear: () => void
}) {
  const inCart = new Set(held.map((l) => l.asin))
  // A store's product pages are for the lines still to press; a cart that holds one has its Open.
  const toPress = (basket.localLinks ?? []).flatMap((g) => {
    const products = g.products.filter((p) => !inCart.has(p.asin))
    return products.length === 0 ? [] : [{ ...g, products }]
  })
  // The add page fills the main cart: only for main-store lines no cart is known to hold.
  const addPage = linked.some((l) => l.store === null) ? basket.cartUrl : null
  const ago = basket.sentAt === null ? '' : ` ${sentAgo(basket.sentAt)}`
  return (
    <div style={{ marginTop: 10 }} data-testid="amazon-sent">
      {linked.length > 0 && (
        <p style={{ margin: 0 }}>
          {addPage === null
            ? `Links sent${ago}.`
            : `Links sent${ago}: press Add to cart on Amazon’s page, then finish the order there.`}
        </p>
      )}
      {toPress.map((g) => (
        <LocalCart key={g.store.brand} links={g} />
      ))}
      {held.length > 0 && <InYourCarts basket={basket} held={held} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
        {linked.length > 0 && sendAgain && (
          <Button variant="primary" disabled={sending} aria-busy={sending} onClick={onSend}>
            Send again
          </Button>
        )}
        {addPage !== null && (
          <Button
            onClick={() => {
              openOnAmazon(addPage)
            }}
          >
            Open again
          </Button>
        )}
        <Button disabled={clearing} onClick={onClear}>
          Clear
        </Button>
      </div>
    </div>
  )
}

/**
 * Each cart on Amazon that holds lines of the basket, with how many and its Open: a local-market
 * store's own cart (its `localLinks` entry), or the main cart, on the host of the server's own
 * links. A store whose cart link the basket doesn't give says so without an Open.
 */
function InYourCarts({ basket, held }: { basket: Basket; held: readonly BasketLine[] }) {
  const carts = new Map<string, { name: string; units: number; link: string | null }>()
  for (const line of held) {
    const key = line.store?.brand ?? ''
    const link =
      line.store === null
        ? mainCartOf(basket.cartUrl ?? line.url)
        : ((basket.localLinks ?? []).find((g) => g.store.brand === line.store?.brand)?.cartUrl ??
          null)
    const was = carts.get(key)
    carts.set(key, {
      name: line.store?.name ?? 'Amazon',
      units: (was?.units ?? 0) + line.quantity,
      link: was?.link ?? link,
    })
  }
  return (
    <>
      {[...carts].map(([key, c]) => (
        <div key={key} style={{ ...row, marginTop: 6 }}>
          <p style={{ margin: 0, flex: 1, minWidth: 0 }}>
            {`In your ${c.name} cart: ${counted(c.units, 'item', 'items')}`}
          </p>
          {c.link !== null && (
            <Button
              aria-label={`Open your ${c.name} cart`}
              onClick={() => {
                if (c.link !== null) openOnAmazon(c.link)
              }}
            >
              Open
            </Button>
          )}
        </div>
      ))}
    </>
  )
}

/**
 * A local-market store's lines whose links were handed over (#1135): Amazon's add page can't
 * reach that store's cart, so each product's page there (where the owner presses Add to cart in
 * the store's box) and the store's own cart.
 */
function LocalCart({ links }: { links: LocalLink }) {
  const store = links.store.name
  return (
    <div style={{ marginTop: 8 }} data-testid="amazon-local-links">
      <p style={{ ...muted, margin: 0 }}>
        {`${store}: on each product’s page, press Add to cart in its ${store} box.`}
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
              // Where it stands once confirmed (#1331): its links went out, or a cart holds it.
              line.state === 'sent' ? 'in your cart' : line.state === 'linked' ? 'link sent' : null,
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
