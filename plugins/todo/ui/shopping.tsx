// The Shopping section (#980): things to buy, kept apart from the tasks. One add field (Enter
// adds: "milk, eggs x2", quick.ts), a row per open line with its tick box, the name and how many,
// Remove under the row's "⋯", and the Bought fold with Put back. No red, and nothing counts what
// was missed (docs/design/todo.md, section 6).
// Prices (#983), read from Deals at the time (todo.shopPrices): each line's cheapest store and
// price with a quiet age, "Where to buy" with each store's subtotal, "Look up prices" within
// today's budget, and the Amazon basket. With Deals off, one quiet line says so.
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  isAmazonPrice,
  MAX_TITLE_CHARS,
  shopAdd,
  shopBought,
  shopLookUp,
  shopRemove,
  shopToAmazon,
  type ShopItem,
  type ShopPriceLine,
  type ShopPrices,
} from '../contract.ts'
import { formatMoney, seenAgo, times } from '../money.ts'
import { parseShopAdd } from '../quick.ts'
import { usePrices, useShopChange, useShopping } from './hooks.ts'
import { Fold } from './list.tsx'
import { useFocusRing } from './panel-shared.tsx'
import {
  alertLine,
  buttons,
  ellipsis,
  field,
  heading,
  iconButton,
  muted,
  number,
  plainList,
  quiet,
  stack,
} from './styles.ts'

const checkHit: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  width: 28,
  height: 28,
  padding: 0,
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--wb-text)',
  font: 'inherit',
  cursor: 'pointer',
}
const box: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  width: 16,
  height: 16,
  boxSizing: 'border-box',
  borderRadius: 4,
  border: '1.5px solid var(--wb-text-muted)',
}
const row: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '28px minmax(0, 1fr) auto',
  columnGap: 8,
  alignItems: 'center',
  minHeight: 32,
}
const line: CSSProperties = { borderBottom: '1px solid var(--wb-card-border)' }

/** "×2" beside a name, only when more than one. */
function Quantity({ n }: { n: number }) {
  if (n <= 1) return null
  return (
    <span data-quantity="" style={{ ...muted, ...number, flex: 'none' }}>
      ×{n}
    </span>
  )
}

/** The add field: Enter adds every thing on the line, and the field clears at once. */
function AddShop() {
  const [text, setText] = useState('')
  const adding = useShopChange(shopAdd)
  const add = () => {
    const lines = parseShopAdd(text)
    if (lines.length === 0) return
    const typed = text
    setText('')
    adding.mutateAsync({ items: lines, via: 'widget' }).catch(() => {
      setText((now) => (now === '' ? typed : now))
    })
  }
  return (
    <div style={stack(4)}>
      <input
        aria-label="Add to the shopping list"
        placeholder="Milk, eggs x2"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={MAX_TITLE_CHARS * 4}
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            add()
          } else if (e.key === 'Escape' && text !== '') {
            e.preventDefault()
            setText('')
          }
        }}
        style={field}
      />
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </div>
  )
}

const link: CSSProperties = { color: 'var(--wb-text-secondary)', textDecoration: 'underline' }

/** Under a line's name: its cheapest store and price, "Looking…" or "No price yet". */
function PriceLine({ price, now }: { price: ShopPriceLine | undefined; now: number }) {
  if (price === undefined) return null
  if (price.looking) {
    return (
      <span data-price="" style={muted}>
        Looking…
      </span>
    )
  }
  const c = price.cheapest
  if (c === null) {
    return (
      <span data-price="" style={muted}>
        No price yet
      </span>
    )
  }
  return (
    <span data-price="" style={{ ...muted, ...ellipsis }}>
      {c.url === null ? (
        <span style={{ color: 'var(--wb-text-secondary)' }}>{c.store}</span>
      ) : (
        <a href={c.url} target="_blank" rel="noopener noreferrer" style={link}>
          {c.store}
        </a>
      )}{' '}
      <span style={number}>{formatMoney(times(c.landed, price.quantity))}</span> ·{' '}
      {seenAgo(c.seenAt, now)}
    </span>
  )
}

/** One open line: its tick box, the name and how many, its price, and Remove under "⋯". */
function ShopRow({
  item,
  price,
  now,
}: {
  item: ShopItem
  price: ShopPriceLine | undefined
  now: number
}) {
  const ticking = useShopChange(shopBought)
  const removing = useShopChange(shopRemove)
  const [more, setMore] = useState(false)
  const ring = useFocusRing()
  const busy = ticking.isPending || removing.isPending
  const failed = ticking.error ?? removing.error
  return (
    <li data-shop={item.id} style={line}>
      <div style={row}>
        <button
          type="button"
          role="checkbox"
          aria-checked={false}
          aria-label={`Bought: ${item.name}`}
          disabled={busy}
          style={{ ...checkHit, ...ring.ring }}
          {...ring.focus}
          onClick={() => {
            ticking.mutate({ id: item.id, bought: true })
          }}
        >
          <span style={box} />
        </button>
        <span style={{ display: 'grid', minWidth: 0, padding: '5px 0' }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
            <span title={item.name} style={{ ...ellipsis, fontSize: 13, color: 'var(--wb-text)' }}>
              {item.name}
            </span>
            <Quantity n={item.quantity} />
          </span>
          <PriceLine price={price} now={now} />
          {failed !== null && (
            <span role="alert" style={{ ...alertLine, fontSize: 11 }}>
              {failed.message}
            </span>
          )}
        </span>
        <Button
          style={{ ...quiet, ...iconButton }}
          aria-label={`More for ${item.name}`}
          aria-expanded={more}
          title="More"
          onClick={() => {
            setMore(!more)
          }}
        >
          ⋯
        </Button>
      </div>
      {more && (
        <div style={{ ...buttons, padding: '0 0 8px 36px' }}>
          <Button
            style={quiet}
            disabled={busy}
            title="Takes it off the list without buying it."
            onClick={() => {
              removing.mutate({ id: item.id })
            }}
          >
            Remove
          </Button>
        </div>
      )}
    </li>
  )
}

/** One bought line in the fold, with Put back. */
function BoughtRow({ item }: { item: ShopItem }) {
  const putting = useShopChange(shopBought)
  return (
    <li
      data-bought={item.id}
      style={{ ...line, ...row, gridTemplateColumns: 'minmax(0, 1fr) auto', padding: '2px 0' }}
    >
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
        <span
          title={item.name}
          style={{ ...ellipsis, fontSize: 13, color: 'var(--wb-text-muted)' }}
        >
          {item.name}
        </span>
        <Quantity n={item.quantity} />
      </span>
      <Button
        style={quiet}
        aria-label={`Put back ${item.name}`}
        disabled={putting.isPending}
        onClick={() => {
          putting.mutate({ id: item.id, bought: false })
        }}
      >
        Put back
      </Button>
    </li>
  )
}

/** "Where to buy": each store cheapest for something, with how many and the subtotal. */
function WhereToBuy({ prices }: { prices: ShopPrices }) {
  if (prices.stores.length === 0) return null
  return (
    <section aria-label="Where to buy" style={stack(2)} data-stores="">
      <h3 style={heading}>Where to buy</h3>
      <ul style={plainList}>
        {prices.stores.map((s) => (
          <li
            key={s.store}
            data-store={s.store}
            style={{ display: 'flex', gap: 8, alignItems: 'baseline', minWidth: 0, fontSize: 12 }}
          >
            <span style={{ ...ellipsis, color: 'var(--wb-text)' }}>{s.store}</span>
            <span style={muted}>{s.count === 1 ? '1 thing' : `${String(s.count)} things`}</span>
            <span style={{ ...number, marginLeft: 'auto', color: 'var(--wb-text-secondary)' }}>
              {s.totals.map(formatMoney).join(' + ')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What "Look up prices" says: how many fit in today's budget, and how many wait. */
export function lookUpLabel(need: number, left: number): string {
  const fit = Math.min(need, left)
  if (fit === 0) return 'Look up prices · none fit today'
  if (fit === need) return `Look up ${String(need)} ${need === 1 ? 'price' : 'prices'}`
  return `Look up ${String(fit)} · ${String(need - fit)} wait for tomorrow`
}

/** "Look up prices" and the Amazon basket: each a press the owner makes, so the press is the OK. */
function PriceButtons({ prices }: { prices: ShopPrices }) {
  const looking = useShopChange(shopLookUp)
  const sending = useShopChange(shopToAmazon)
  const need = prices.lines.filter((l) => !l.fresh && !l.looking).length
  const onAmazon = prices.lines.filter((l) => isAmazonPrice(l.cheapest?.source)).length
  const sent = sending.data
  if (need === 0 && onAmazon === 0 && sent === undefined) return null
  return (
    <div style={stack(6)}>
      <div style={buttons}>
        {need > 0 && (
          <Button
            disabled={looking.isPending || Math.min(need, prices.lookUpsLeft) === 0}
            onClick={() => {
              looking.mutate({})
            }}
          >
            {looking.isPending ? 'Looking…' : lookUpLabel(need, prices.lookUpsLeft)}
          </Button>
        )}
        {onAmazon > 0 && (
          <Button
            disabled={sending.isPending}
            onClick={() => {
              sending.mutate({})
            }}
          >
            {`Add ${String(onAmazon)} to the Amazon basket`}
          </Button>
        )}
      </div>
      {looking.data !== undefined && <p style={muted}>{looking.data.note}</p>}
      {sent !== undefined && sent.added.length > 0 && (
        <p style={{ ...muted, margin: 0 }}>Confirm in the Amazon cart.</p>
      )}
      {sent !== undefined && sent.unmatched.length > 0 && (
        <p style={muted}>Not on Amazon before: {sent.unmatched.join(', ')}</p>
      )}
      {(looking.error ?? sending.error) !== null && (
        <p role="alert" style={alertLine}>
          {(looking.error ?? sending.error)?.message}
        </p>
      )}
    </div>
  )
}

/**
 * The Shopping section: its own reads, apart from the board's tasks. Inside the body's Shopping
 * fold it has no heading of its own (`titled` false): the fold's line is its heading.
 */
export function ShoppingSection({ titled = true }: { titled?: boolean }) {
  const q = useShopping()
  const p = usePrices()
  const list = q.data
  const prices = p.data
  const byId = new Map(prices?.lines.map((l) => [l.id, l]) ?? [])
  // A price's age is from when the prices were read, so a render never reads the clock.
  const now = p.dataUpdatedAt
  return (
    <section aria-label={titled ? 'Shopping' : undefined} style={stack(8)} data-shopping="">
      {titled && (
        <h2 style={heading}>
          <span>Shopping</span>
          {list !== undefined && <Num>{list.items.length}</Num>}
        </h2>
      )}
      <AddShop />
      {list === undefined ? (
        <p style={muted}>{q.isError ? "Couldn't read the shopping list." : 'Loading…'}</p>
      ) : (
        <>
          {list.items.length === 0 ? (
            <p style={muted}>Nothing to buy.</p>
          ) : (
            <ul style={plainList}>
              {list.items.map((i) => (
                <ShopRow
                  key={i.id}
                  item={i}
                  price={prices?.available === true ? byId.get(i.id) : undefined}
                  now={now}
                />
              ))}
            </ul>
          )}
          {list.items.length > 0 && prices?.available === false && (
            <p data-deals-off="" style={muted}>
              Turn on Deals to see prices
            </p>
          )}
          {prices?.available === true && list.items.length > 0 && (
            <>
              <WhereToBuy prices={prices} />
              <PriceButtons prices={prices} />
            </>
          )}
          {list.bought.length > 0 && (
            <Fold label="Bought" count={list.bought.length} level={3}>
              {() => (
                <ul style={plainList}>
                  {list.bought.map((i) => (
                    <BoughtRow key={i.id} item={i} />
                  ))}
                </ul>
              )}
            </Fold>
          )}
        </>
      )}
    </section>
  )
}
