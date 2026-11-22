// The checkout in the body (ADR-0054, #1048, #1049). In the Cart: what Silas reached at Amazon's
// checkout after the confirm, the checkout check line by line, and the owner's three buttons:
// Buy now (only when the check passed and the ceilings allow it; it is the owner's press that
// places the order, never Silas), Edit (the checkout's tab comes to the front on Amazon) and
// Cancel. The first checkout offers "These are my usual ones". In Connection: the third switch
// ("Let Silas click and type on Amazon") with the way to the extension's page, the usual address
// and card (the label and the last four digits only, changeable, or forgotten), and Buy now's
// ceilings per order and per day.
import { useAction, useCore, useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { z } from 'zod'
import {
  basket as basketAction,
  checkoutBuy,
  checkoutCancel,
  checkoutEdit,
  checkoutUsual,
  checkoutUsualView,
  overview,
  type Checkout,
} from '../contract.ts'
import { money } from './format.ts'
import { muted } from './shared.tsx'

/** The third switch's name, as the extension's page says it. */
export const ACT_SWITCH = 'Let Silas click and type on this site'

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }
const quiet: CSSProperties = { ...muted, margin: '6px 0 0' }
const input: CSSProperties = { font: 'inherit', width: 90, padding: '2px 6px' }

/** An amount in the store's currency, as the browser writes it. */
const major = (value: number, currency: string): string => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value)
  } catch {
    return `${String(value)} ${currency}`
  }
}

/** Opens a page of the store in the browser, without giving it this window. */
const openOnAmazon = (url: string) => {
  window.open(url, '_blank', 'noopener')
}

/** The checkout Silas reached, with Buy now, Edit and Cancel while it is ready. */
export function CheckoutPanel({ checkout }: { checkout: Checkout }) {
  const invalidates = [overview, basketAction]
  const buy = useAction(checkoutBuy, { invalidates })
  const edit = useAction(checkoutEdit, { invalidates })
  const cancel = useAction(checkoutCancel, { invalidates })
  const learn = useAction(checkoutUsual, { invalidates: [...invalidates, checkoutUsualView] })
  const busy = buy.isPending || edit.isPending || cancel.isPending || learn.isPending
  const problem = (buy.error ?? edit.error ?? cancel.error ?? learn.error)?.message ?? null
  const { id } = checkout
  return (
    <section aria-label="Checkout" data-testid="amazon-checkout" style={{ marginTop: 10 }}>
      <p style={{ margin: 0, fontWeight: 600 }}>{checkout.line}</p>
      {checkout.checks.length > 0 && (
        <ul aria-label="Checkout check" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
          {checkout.checks.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {checkout.whyNot !== null && <p style={quiet}>{checkout.whyNot}</p>}
      {checkout.state === 'ready' && (
        <div style={row}>
          {checkout.learn && (
            <Button
              disabled={busy}
              onClick={() => {
                learn.mutate({ learn: id })
              }}
            >
              These are my usual ones
            </Button>
          )}
          <Button
            variant="primary"
            disabled={busy || !checkout.canBuy}
            onClick={() => {
              buy.mutate({ id })
            }}
          >
            {checkout.total === null ? 'Buy now' : `Buy now · ${money(checkout.total)}`}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              edit.mutate(
                { id },
                {
                  onSuccess: (done) => {
                    // Nothing held any more: the store's cart is an ordinary page to open.
                    if (done.state !== 'edited') openOnAmazon(done.cartUrl)
                  },
                },
              )
            }}
          >
            Edit
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              cancel.mutate({ id })
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      {(checkout.state === 'stopped' || checkout.state === 'expired') && (
        <div style={row}>
          <Button
            onClick={() => {
              openOnAmazon(checkout.cartUrl)
            }}
          >
            Open your Amazon cart
          </Button>
        </div>
      )}
      {checkout.state === 'ready' && (
        <p style={quiet}>Only your Buy now places the order; Silas never does.</p>
      )}
      {problem !== null && (
        <p style={quiet} role="status">
          {problem}
        </p>
      )}
    </section>
  )
}

/** Connection's line for the third switch: on, or off with the way to the extension's page. */
export function ActingLine({
  acting,
  drawn,
  button,
}: {
  acting: boolean
  drawn: boolean
  button: ReactNode
}) {
  if (acting) {
    return (
      <p style={{ ...muted, margin: 0 }}>
        On: after your confirm Silas fills the cart and takes it to checkout, checks the address and
        card, then waits for your Buy now, Edit or Cancel.
      </p>
    )
  }
  return (
    <>
      <p style={{ ...muted, margin: 0 }}>
        Off is fine: a confirmed cart is then a link you open on Amazon.{' '}
        {drawn
          ? `To have Silas take it to checkout, turn on “${ACT_SWITCH}” for your store on the extension's page.`
          : 'Turn on order reading first: clicking and typing sits under it on the extension’s page.'}
      </p>
      {drawn && button}
    </>
  )
}

/** Connection's usual address and card, and Buy now's ceilings. */
export function UsualSettings() {
  const client = useCore()
  const usual = useQuery(checkoutUsualView, {})
  const set = useAction(checkoutUsual, { invalidates: [checkoutUsualView, overview, basketAction] })
  const [card, setCard] = useState('')
  const [label, setLabel] = useState('')
  const [order, setOrder] = useState('')
  const [day, setDay] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const u = usual.data
  if (u === undefined) return null
  const saveCeilings = async () => {
    const wants: Record<string, number> = {}
    if (Number(order) > 0) wants.buyCeiling = Number(order)
    if (Number(day) > 0) wants.buyDayCeiling = Number(day)
    await client.request('PATCH', '/v1/masters/amazon', z.unknown(), { body: { wants } })
    setSaved('Saved.')
    setOrder('')
    setDay('')
    void usual.refetch()
  }
  const c = u.ceilings
  return (
    <div data-testid="amazon-usual" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <p style={{ margin: 0, fontWeight: 600 }}>
        {u.card === null && u.address === null
          ? 'Not learned yet'
          : `Card ending in ${u.card ?? '(none)'} · ${u.address ?? 'no address'}`}
      </p>
      <p style={{ ...muted, margin: 0 }}>
        {u.card === null && u.address === null
          ? 'At your first checkout, press These are my usual ones: Silas then checks every checkout against them.'
          : 'Kept encrypted: the card’s last four digits and the address’s label, never more.'}
      </p>
      <div style={row}>
        <input
          aria-label="Usual card’s last four digits"
          inputMode="numeric"
          maxLength={4}
          placeholder="1234"
          style={input}
          value={card}
          onChange={(e) => {
            setCard(e.target.value.replace(/\D/g, '').slice(0, 4))
          }}
        />
        <Button
          disabled={set.isPending || card.length !== 4}
          onClick={() => {
            set.mutate(
              { card },
              {
                onSuccess: () => {
                  setCard('')
                },
              },
            )
          }}
        >
          Change the card
        </Button>
        {u.address !== null && (
          <>
            <input
              aria-label="Usual address’s label"
              maxLength={40}
              placeholder={u.address}
              style={{ ...input, width: 160 }}
              value={label}
              onChange={(e) => {
                setLabel(e.target.value)
              }}
            />
            <Button
              disabled={set.isPending || label.trim() === ''}
              onClick={() => {
                set.mutate(
                  { label: label.trim() },
                  {
                    onSuccess: () => {
                      setLabel('')
                    },
                  },
                )
              }}
            >
              Rename
            </Button>
          </>
        )}
        {(u.card !== null || u.address !== null) && (
          <Button
            disabled={set.isPending}
            onClick={() => {
              set.mutate({ forget: true })
            }}
          >
            Forget them
          </Button>
        )}
      </div>
      <p style={{ margin: '8px 0 0', fontWeight: 600 }}>
        {`Buy now up to ${major(c.order, c.currency)} an order, ${major(c.day, c.currency)} a day`}
      </p>
      <div style={row}>
        <input
          aria-label="Most one order may cost"
          inputMode="decimal"
          placeholder={String(c.order)}
          style={input}
          value={order}
          onChange={(e) => {
            setOrder(e.target.value)
          }}
        />
        <input
          aria-label="Most a day may spend"
          inputMode="decimal"
          placeholder={String(c.day)}
          style={input}
          value={day}
          onChange={(e) => {
            setDay(e.target.value)
          }}
        />
        <Button
          disabled={!(Number(order) > 0 || Number(day) > 0)}
          onClick={() => {
            void saveCeilings()
          }}
        >
          Save the ceilings
        </Button>
      </div>
      {(saved ?? set.error?.message ?? null) !== null && (
        <p style={quiet} role="status">
          {saved ?? set.error?.message}
        </p>
      )}
    </div>
  )
}
