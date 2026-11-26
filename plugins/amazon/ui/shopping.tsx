// Shopping for you (#1019): an add field ("Ask Silas to shop for…", a comma between things) and
// one row per open wish: "Looking…" and why it waits, its candidates (picture, name, price and
// stars) each with Pick, or "Nothing under 20 found" with Drop. Candidate names are text from
// Amazon's search page, shown as plain text; a candidate's picture and name open its page.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useState } from 'react'
import {
  basket,
  overview,
  shop,
  updated,
  wishDrop,
  wishes,
  wishPick,
  type Wish,
} from '../contract.ts'
import { ProductLink } from './basket.tsx'
import { counted, money } from './format.ts'
import { Picture } from './picture.tsx'
import { anywhere, grow, input, list, muted, name, row, useKept } from './shared.tsx'

/** "oat drink, phone stand" as one thing each, at most 20. */
export const thingsOf = (text: string): string[] =>
  text
    .split(',')
    .map((t) => t.trim().slice(0, 200))
    .filter((t) => t !== '')
    .slice(0, 20)

export function ShoppingSection() {
  const query = useQuery(wishes, { via: 'widget' }, { refreshOn: [updated] })
  const data = useKept(query.data)
  const invalidates = [overview, wishes, basket]
  const ask = useAction(shop, { invalidates })
  const pick = useAction(wishPick, { invalidates })
  const drop = useAction(wishDrop, { invalidates })
  const [text, setText] = useState('')
  const busy = ask.isPending || pick.isPending || drop.isPending
  const refused = ask.error ?? pick.error ?? drop.error
  return (
    <Card title="Shopping for you">
      <form
        style={{ display: 'flex', gap: 6, marginBottom: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          const things = thingsOf(text)
          if (things.length === 0) return
          ask.mutate(
            { items: things.map((q) => ({ query: q })), via: 'widget' },
            {
              onSuccess: () => {
                setText('')
              },
            },
          )
        }}
      >
        <input
          aria-label="Ask Silas to shop for"
          placeholder="Ask Silas to shop for…"
          value={text}
          maxLength={2000}
          style={input}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
        />
        <Button type="submit" disabled={busy}>
          Shop
        </Button>
      </form>
      {ask.isPending && <p style={muted}>Looking…</p>}
      {data !== undefined && data.wishes.length > 0 && (
        <ul style={{ ...list, gap: 10 }} aria-label="Shopping for you">
          {data.wishes.map((w) => (
            <WishRow
              key={w.id}
              wish={w}
              busy={busy}
              onPick={(asin) => {
                pick.mutate({ id: w.id, asin })
              }}
              onDrop={() => {
                drop.mutate({ id: w.id })
              }}
            />
          ))}
        </ul>
      )}
      {refused !== null && (
        <p style={muted} role="status">
          Couldn't do it: {refused.message}
        </p>
      )}
    </Card>
  )
}

function WishRow({
  wish,
  busy,
  onPick,
  onDrop,
}: {
  wish: Wish
  busy: boolean
  onPick: (asin: string) => void
  onDrop: () => void
}) {
  const title = wish.quantity > 1 ? `${String(wish.quantity)} × ${wish.words}` : wish.words
  const dropButton = (
    <Button aria-label={`Drop ${wish.words}`} disabled={busy} onClick={onDrop}>
      Drop
    </Button>
  )
  return (
    <li>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <strong style={{ ...name, flex: '1 1 auto' }} title={title}>
          {title}
        </strong>
        {wish.state !== 'pick' && dropButton}
      </div>
      {wish.state === 'looking' && (
        <p style={{ ...muted, ...anywhere, margin: '2px 0 0' }}>
          Looking…{wish.waiting === null ? '' : ` ${wish.waiting}`}
        </p>
      )}
      {wish.state === 'none' && (
        <p style={{ ...muted, margin: '2px 0 0' }}>
          {wish.maxPrice === null ? 'Nothing found' : `Nothing under ${money(wish.maxPrice)} found`}
        </p>
      )}
      {wish.state === 'pick' && (
        <ul style={{ ...list, marginTop: 4 }} aria-label={`Found for ${wish.words}`}>
          {wish.candidates.map((c) => (
            <li key={c.asin} style={row}>
              <ProductLink url={c.url} name={c.name}>
                <Picture id={c.image} />
                <div style={grow}>
                  <div style={name} title={c.name}>
                    {c.name}
                  </div>
                  <div style={muted}>
                    {[
                      c.price === null ? 'No price shown' : money(c.price),
                      c.rating === null ? null : `★ ${String(c.rating)}`,
                      c.ratings === null ? null : counted(c.ratings, 'rating', 'ratings'),
                    ]
                      .filter((p) => p !== null)
                      .join(' · ')}
                  </div>
                </div>
              </ProductLink>
              <Button
                aria-label={`Pick ${c.name}`}
                disabled={busy}
                onClick={() => {
                  onPick(c.asin)
                }}
              >
                Pick
              </Button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
