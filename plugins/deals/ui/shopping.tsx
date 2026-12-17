// The owner's shopping profile (#1161, ADR-0089 decision 6): where they shop, what they are a
// member of, and what every hunt should follow, seen and changed in one card through
// deals.shopping. Only what the owner adds is kept: nothing here is filled in by itself, and a
// store's free-delivery minimum is theirs to correct. One thing a row, one add field per list.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Card, LineText, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import {
  MAX_SHOP_LIST,
  MAX_WISHES,
  shopping,
  updated,
  type SaleWeek,
  type Shopping,
  type ShopStore,
} from '../contract.ts'
import { calendarDay, mainUnit, money, parsePaid } from './format.ts'
import {
  anywhere,
  between,
  chips,
  Failed,
  field,
  label,
  list,
  muted,
  plain,
  Switch,
  tone,
} from './shared.tsx'

type Change = z.input<typeof shopping.input>
/** Sends one change; `done` runs once it is saved. */
type Send = (change: Change, done?: () => void) => void
type ListName = 'memberships' | 'cards' | 'cashback'

/** A profile entry with its remove: a small tag that wraps rather than widen the body. */
const tag: CSSProperties = {
  ...anywhere,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  maxWidth: '100%',
  padding: '1px 2px 1px 8px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 4,
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text-secondary)',
  fontSize: 12,
}
const removeButton: CSSProperties = {
  flex: 'none',
  padding: '0 5px',
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: 'var(--wb-text-muted)',
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1.2,
  cursor: 'pointer',
}
/** A field and its button on one row. */
const addRow: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: 6,
  marginTop: 4,
}

export function ShoppingCard() {
  const q = useQuery(shopping, {}, { refreshOn: [updated] })
  const change = useAction(shopping, { invalidates: [shopping] })
  const profile = q.data?.shopping
  const send: Send = (input, done) => {
    change.mutate(input, { onSuccess: () => done?.() })
  }
  const note = change.data?.note ?? ''
  return (
    <Card title="Where I shop">
      {q.isError ? (
        <Failed message={q.error.message} />
      ) : profile === undefined ? (
        <p style={plain}>Loading…</p>
      ) : (
        <Profile profile={profile} busy={change.isPending} send={send} />
      )}
      {note !== '' && (
        <p role="status" style={{ ...plain, fontSize: 12 }}>
          {note}
        </p>
      )}
      {change.error !== null && <Failed message={change.error.message} />}
    </Card>
  )
}

function Profile({ profile, busy, send }: { profile: Shopping; busy: boolean; send: Send }) {
  const tags = (title: string, name: ListName, add: string) => (
    <Tags title={title} name={name} values={profile[name]} add={add} busy={busy} send={send} />
  )
  return (
    <>
      <p style={{ ...muted, margin: 0 }}>Every hunt reads this. Only what you add is kept.</p>
      <Stores stores={profile.stores} busy={busy} send={send} />
      {tags('Memberships', 'memberships', 'Add a membership')}
      {tags('Store cards', 'cards', 'Add a store card')}
      {tags('Cashback and rebate apps', 'cashback', 'Add a cashback site or app')}
      <div>
        <p style={label}>Pickup and area</p>
        <Switch
          label="Pickup is fine"
          checked={profile.pickup}
          disabled={busy}
          onChange={(v) => {
            send({ pickup: v })
          }}
        />
        <AreaForm key={profile.area ?? ''} area={profile.area} busy={busy} send={send} />
      </div>
      <Sales sales={profile.saleWeeks} busy={busy} send={send} />
      <Wishes wishes={profile.wishes} busy={busy} send={send} />
    </>
  )
}

/** A small × that takes one entry out. */
function Remove({
  what,
  disabled,
  onRemove,
}: {
  what: string
  disabled: boolean
  onRemove: () => void
}) {
  return (
    <button
      type="button"
      aria-label={`Remove ${what}`}
      title={`Remove ${what}`}
      disabled={disabled}
      style={removeButton}
      onClick={onRemove}
    >
      ×
    </button>
  )
}

/** One text field and Add: what is typed goes in, and the field empties once it is saved. */
function AddField(props: {
  label: string
  min?: number
  max: number
  busy: boolean
  onAdd: (text: string, done: () => void) => void
}) {
  const [text, setText] = useState('')
  const t = text.trim()
  const short = t.length < (props.min ?? 1)
  return (
    <form
      aria-label={props.label}
      style={addRow}
      onSubmit={(e) => {
        e.preventDefault()
        if (short) return
        props.onAdd(t, () => {
          setText('')
        })
      }}
    >
      <input
        aria-label={props.label}
        placeholder={props.label}
        value={text}
        maxLength={props.max}
        style={field}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
      />
      <Button type="submit" disabled={props.busy || short}>
        Add
      </Button>
    </form>
  )
}

/** The stores, the ones the owner uses first, each with its delivery rules and its record. */
function Stores({
  stores,
  busy,
  send,
}: {
  stores: readonly ShopStore[]
  busy: boolean
  send: Send
}) {
  return (
    <div>
      <p style={label}>Stores</p>
      {stores.length > 0 && (
        <ul aria-label="Stores" style={list}>
          {stores.map((s) => (
            <StoreRow key={s.name} store={s} busy={busy} send={send} />
          ))}
        </ul>
      )}
      {stores.length < MAX_SHOP_LIST && (
        <AddField
          label="Add a store you shop at"
          max={80}
          busy={busy}
          onAdd={(name, done) => {
            send({ add: { stores: [name] } }, done)
          }}
        />
      )}
    </div>
  )
}

function StoreRow({ store, busy, send }: { store: ShopStore; busy: boolean; send: Send }) {
  const [changing, setChanging] = useState(false)
  const facts = [
    store.shops ? null : 'you don’t shop here',
    // Only what the owner said: nothing when they didn't say.
    store.ordered === true ? 'ordered before' : null,
    store.ordered === false ? 'never ordered there' : null,
    store.freeDeliveryMin === null ? null : `free delivery from ${money(store.freeDeliveryMin)}`,
    store.delivery === null ? null : `${money(store.delivery)} delivery under it`,
    store.pickup ? 'free pickup' : null,
  ].filter((s) => s !== null)
  // How its finds held up for the owner, quiet, and only what isn't zero.
  const record = [
    store.right > 0 ? `${String(store.right)} right` : null,
    store.wrong > 0 ? `${String(store.wrong)} wrong` : null,
    store.beaten > 0 ? `${String(store.beaten)} beaten by your finds` : null,
  ].filter((s) => s !== null)
  return (
    <li data-store={store.name} style={{ padding: '3px 0' }}>
      <div style={{ ...between, alignItems: 'center' }}>
        <span style={{ ...anywhere, flex: '1 1 auto', fontWeight: 600, color: 'var(--wb-text)' }}>
          {store.name}
        </span>
        <span style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 2 }}>
          <Button
            aria-expanded={changing}
            aria-label={`Change ${store.name}`}
            onClick={() => {
              setChanging(!changing)
            }}
          >
            {changing ? 'Done' : 'Change'}
          </Button>
          <Remove
            what={store.name}
            disabled={busy}
            onRemove={() => {
              send({ remove: { stores: [store.name] } })
            }}
          />
        </span>
      </div>
      {facts.length > 0 && (
        <div style={muted}>
          <LineText text={facts.join(' · ')} />
        </div>
      )}
      {record.length > 0 && (
        <div data-record="" style={muted}>
          <LineText text={record.join(' · ')} />
        </div>
      )}
      {changing && <StoreForm store={store} busy={busy} send={send} />}
    </li>
  )
}

/** The two things the owner can say about ordering at a store; saying neither is not said. */
const ORDERED: readonly (readonly [boolean, string])[] = [
  [true, 'Ordered there before'],
  [false, 'Never ordered there'],
]

/** The main-unit text of an amount, for a field: "35" or "5.99". */
const amountText = (m: ShopStore['delivery']): string => (m === null ? '' : String(mainUnit(m)))

/** A store's switches and its delivery rules, as the owner gives them. */
function StoreForm({ store, busy, send }: { store: ShopStore; busy: boolean; send: Send }) {
  const [min, setMin] = useState(amountText(store.freeDeliveryMin))
  const [fee, setFee] = useState(amountText(store.delivery))
  const [problem, setProblem] = useState<string | null>(null)
  const currency = store.freeDeliveryMin?.currency ?? store.delivery?.currency
  const name = store.name
  const amountField = (text: string, set: (v: string) => void, words: string) => (
    <label style={{ ...muted, display: 'grid', gap: 2 }}>
      {words}
      <input
        inputMode="decimal"
        value={text}
        maxLength={12}
        style={field}
        onChange={(e) => {
          set(e.currentTarget.value)
          setProblem(null)
        }}
      />
    </label>
  )
  return (
    <div style={{ display: 'grid', gap: 6, margin: '4px 0 2px' }}>
      {/* Not said is neither chosen: a first-order discount then doesn't count there. */}
      <div
        role="group"
        aria-label={`Ordered at ${name}`}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
      >
        {ORDERED.map(([value, words]) => {
          const chosen = store.ordered === value
          return (
            <Button
              key={words}
              aria-pressed={chosen}
              disabled={busy}
              style={chosen ? { borderColor: 'var(--wb-tone-info)' } : undefined}
              onClick={() => {
                if (chosen) return
                send(value ? { add: { ordered: [name] } } : { remove: { ordered: [name] } })
              }}
            >
              {words}
            </Button>
          )
        })}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px' }}>
        <Switch
          label="I shop here"
          checked={store.shops}
          disabled={busy}
          onChange={(v) => {
            send({ store: { name, shops: v } })
          }}
        />
        <Switch
          label="Free pickup"
          checked={store.pickup}
          disabled={busy}
          onChange={(v) => {
            send({ store: { name, pickup: v } })
          }}
        />
      </div>
      <form
        aria-label={`Delivery at ${name}`}
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto',
          alignItems: 'end',
          gap: 6,
        }}
        onSubmit={(e) => {
          e.preventDefault()
          const from = parsePaid(min)
          const under = parsePaid(fee)
          if (from === null || under === null) {
            setProblem('Type an amount, such as 35 or 5.99.')
            return
          }
          // An empty field clears what was there.
          send({
            store: {
              name,
              freeDeliveryMin: from ?? 0,
              delivery: under ?? 0,
              ...(currency === undefined ? {} : { currency }),
            },
          })
        }}
      >
        {amountField(min, setMin, 'Free delivery from')}
        {amountField(fee, setFee, 'Delivery under it')}
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </form>
      {problem !== null && (
        <p role="alert" style={{ ...plain, ...tone('warn') }}>
          {problem}
        </p>
      )}
    </div>
  )
}

/** A list of short names, each a tag with its remove, and one field to add another. */
function Tags(props: {
  title: string
  name: ListName
  values: readonly string[]
  add: string
  busy: boolean
  send: Send
}) {
  const { name, send } = props
  const patch = (value: string): Partial<Record<ListName, string[]>> => ({ [name]: [value] })
  return (
    <div>
      <p style={label}>{props.title}</p>
      {props.values.length > 0 && (
        <ul aria-label={props.title} style={{ ...list, ...chips }}>
          {props.values.map((v) => (
            <li key={v} style={tag}>
              <span style={anywhere}>{v}</span>
              <Remove
                what={v}
                disabled={props.busy}
                onRemove={() => {
                  send({ remove: patch(v) })
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {props.values.length < MAX_SHOP_LIST && (
        <AddField
          label={props.add}
          max={80}
          busy={props.busy}
          onAdd={(value, done) => {
            send({ add: patch(value) }, done)
          }}
        />
      )}
    </div>
  )
}

/** Where local stores are: the owner's words, kept in the home only. An empty field clears it. */
function AreaForm({ area, busy, send }: { area: string | null; busy: boolean; send: Send }) {
  const [text, setText] = useState(area ?? '')
  const same = text.trim() === (area ?? '')
  return (
    <form
      aria-label="Area"
      style={{ ...addRow, marginTop: 6 }}
      onSubmit={(e) => {
        e.preventDefault()
        send({ area: text.trim() })
      }}
    >
      <input
        aria-label="Area for local stores"
        placeholder="Area for local stores, such as a postal code"
        value={text}
        maxLength={80}
        style={field}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
      />
      <Button type="submit" disabled={busy || same}>
        Save
      </Button>
    </form>
  )
}

/** The sales the owner named: a hunt may say to wait for one that starts soon. */
function Sales({ sales, busy, send }: { sales: readonly SaleWeek[]; busy: boolean; send: Send }) {
  const [name, setName] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const n = name.trim()
  return (
    <div>
      <p style={label}>Sales you wait for</p>
      {sales.length > 0 && (
        <ul aria-label="Sales" style={list}>
          {sales.map((s) => (
            <li key={s.name} style={{ ...between, alignItems: 'center' }}>
              <span style={{ ...anywhere, flex: '1 1 auto', color: 'var(--wb-text-secondary)' }}>
                {s.name}{' '}
                <span style={{ color: 'var(--wb-text-muted)', fontSize: 12 }}>
                  <Num>{calendarDay(s.from)}</Num> to <Num>{calendarDay(s.to)}</Num>
                </span>
              </span>
              <Remove
                what={s.name}
                disabled={busy}
                onRemove={() => {
                  send({ endSaleWeek: s.name })
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <form
        style={{ display: 'grid', gap: 6, marginTop: 4 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (from === '' || to === '') {
            setProblem('Pick its first and last day.')
            return
          }
          if (to < from) {
            setProblem('Its last day comes before its first.')
            return
          }
          send({ saleWeek: { name: n, from, to } }, () => {
            setName('')
            setFrom('')
            setTo('')
          })
        }}
      >
        <input
          aria-label="Add a sale"
          placeholder="Add a sale, such as a store's summer sale"
          value={name}
          maxLength={80}
          style={field}
          onChange={(e) => {
            setName(e.currentTarget.value)
            setProblem(null)
          }}
        />
        {/* Each date under its own words, so the two boxes never read the same. */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto',
            alignItems: 'end',
            gap: 6,
          }}
        >
          <label style={{ ...muted, display: 'grid', gap: 2 }}>
            First day
            <input
              type="date"
              value={from}
              style={field}
              onChange={(e) => {
                setFrom(e.currentTarget.value)
                setProblem(null)
              }}
            />
          </label>
          <label style={{ ...muted, display: 'grid', gap: 2 }}>
            Last day
            <input
              type="date"
              value={to}
              style={field}
              onChange={(e) => {
                setTo(e.currentTarget.value)
                setProblem(null)
              }}
            />
          </label>
          <Button type="submit" disabled={busy || n.length < 2}>
            Add
          </Button>
        </div>
      </form>
      {problem !== null && (
        <p role="alert" style={{ ...plain, ...tone('warn') }}>
          {problem}
        </p>
      )}
    </div>
  )
}

/** The owner's standing wishes for every hunt, one a row. */
function Wishes({ wishes, busy, send }: { wishes: readonly string[]; busy: boolean; send: Send }) {
  return (
    <div>
      <p style={label}>Wishes for every hunt</p>
      {wishes.length > 0 && (
        <ul aria-label="Wishes" style={list}>
          {wishes.map((w) => (
            <li key={w} style={{ ...between, alignItems: 'center' }}>
              <span style={{ ...anywhere, flex: '1 1 auto', color: 'var(--wb-text-secondary)' }}>
                {w}
              </span>
              <Remove
                what={w}
                disabled={busy}
                onRemove={() => {
                  send({ remove: { wishes: [w] } })
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {wishes.length < MAX_WISHES && (
        <AddField
          label="Add a wish, such as always check coupons"
          min={3}
          max={160}
          busy={busy}
          onAdd={(wish, done) => {
            send({ add: { wishes: [wish] } }, done)
          }}
        />
      )}
    </div>
  )
}
