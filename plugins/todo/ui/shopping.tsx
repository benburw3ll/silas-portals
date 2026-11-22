// The Shopping section (#980): things to buy, kept apart from the tasks. One add field (Enter
// adds: "milk, eggs x2", quick.ts), a row per open line with its tick box, the name and how many,
// Remove under the row's "⋯", and the Bought fold with Put back. No red, and nothing counts what
// was missed (docs/design/todo.md, section 6).
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { MAX_TITLE_CHARS, shopAdd, shopBought, shopRemove, type ShopItem } from '../contract.ts'
import { parseShopAdd } from '../quick.ts'
import { useShopChange, useShopping } from './hooks.ts'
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

/** One open line: its tick box, the name and how many, and Remove under "⋯". */
function ShopRow({ item }: { item: ShopItem }) {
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

/** The Shopping section: its own read, apart from the board's tasks. */
export function ShoppingSection() {
  const q = useShopping()
  const list = q.data
  return (
    <section aria-label="Shopping" style={stack(8)} data-shopping="">
      <h2 style={heading}>
        <span>Shopping</span>
        {list !== undefined && <Num>{list.items.length}</Num>}
      </h2>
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
                <ShopRow key={i.id} item={i} />
              ))}
            </ul>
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
