// One find, as a card: where, what checkout charges today and whether that is a total (#1165),
// its discounts layer by layer with what each takes off or why it doesn't count, and the price
// once what comes back later has come back (#1187). Nothing here is worked out: the stack and the
// prices are the server's (server/stack.ts), shown as they are.
import { useOwner } from '@silas/sdk/react'
import { Button, Chip, Num, type Tone } from '@silas/ui'
import { useEffect, useState, type ReactNode } from 'react'
import type { Condition, Discount, Offer, OfferKind, Quality } from '../contract.ts'
import { checkedWhen, money, pct, unitPrice } from './format.ts'
import {
  anywhere,
  between,
  chips,
  cutAfter,
  link,
  list,
  muted,
  plain,
  saves,
  tone,
} from './shared.tsx'

const KIND_WORD: Record<OfferKind, string> = {
  same: 'Same item',
  coupon: 'Coupon',
  bulk: 'Bigger pack',
  generic: 'Generic',
  similar: 'Similar',
}
const QUALITY_WORD: Record<Quality, string> = {
  same: 'Same product',
  equal: 'Same ingredients',
  comparable: 'Rated as good',
  unsure: 'Unsure',
}
/** A second-hand find's condition (#1431); a new one shows no chip. */
const CONDITION_WORD: Partial<Record<Condition, string>> = {
  open_box: 'Open box',
  refurbished: 'Refurbished',
  used: 'Used',
}
const QUALITY_TONE: Record<Quality, Tone> = {
  same: 'good',
  equal: 'good',
  comparable: 'neutral',
  unsure: 'warn',
}
/** When a discount's money arrives, after the checkout: nothing for the checkout itself. */
const LATER: Record<Discount['when'], string | null> = {
  checkout: null,
  mailed: 'mailed',
  after_purchase: 'back later',
}

/** "Saves $3.20 (14%), $38.40 a year". */
function savingsText(o: Offer & { savings: { minor: number } }): string {
  const amount = money(o.savings)
  const share = o.savingsPct === null ? '' : ` (${pct(o.savingsPct)})`
  const year = o.yearly === null || o.yearly.minor <= 0 ? '' : `, ${money(o.yearly)} a year`
  return `Saves ${amount}${share}${year}`
}

/** What delivery adds, when it is known: "free delivery" or "$4.99 delivery". */
function deliveryWord(o: Offer): string | null {
  if (!o.landedKnown || o.shipping === null) return null
  return o.shipping.minor === 0 ? 'free delivery' : `${money(o.shipping)} delivery`
}

/** One find: where, what it costs today, what it saves, its stack, and why it holds up. */
export function OfferCard({ offer, children }: { offer: Offer; children?: ReactNode }) {
  const timeZone = useOwner()?.timeZone
  // An offer from an older core has no condition: it reads as new.
  const condition = CONDITION_WORD[offer.condition]
  const detail = [unitPrice(offer.unitPrice), offer.size, deliveryWord(offer)]
    .filter((s) => s !== null)
    .join(' · ')
  const source =
    offer.checkedAt === null ? [] : [`checked ${checkedWhen(offer.checkedAt, timeZone)}`]
  return (
    <div
      data-testid="offer"
      style={{
        marginTop: 6,
        padding: '6px 8px',
        background: 'var(--wb-control-bg)',
        border: '1px solid var(--wb-control-border)',
        borderRadius: 'var(--wb-control-radius)',
      }}
    >
      <div style={between}>
        <span
          title={offer.store}
          style={{ ...cutAfter(1), flex: '1 1 auto', fontWeight: 600, color: 'var(--wb-text)' }}
        >
          {offer.store}
        </span>
        <span
          style={{
            flex: 'none',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
          }}
        >
          <span style={{ fontSize: 15, color: 'var(--wb-text)' }}>
            <Num>{money(offer.landed)}</Num>
          </span>
          {/* Delivery or fees unknown: the price is no total, and says so (ADR-0089). */}
          {!offer.landedKnown && (
            <span style={{ fontSize: 12, ...tone('warn') }}>fees unknown</span>
          )}
        </span>
      </div>
      <div style={{ ...muted, ...cutAfter(2) }} title={offer.title}>
        {offer.title}
      </div>
      <div style={chips}>
        {saves(offer) && <Chip tone="good">{savingsText(offer)}</Chip>}
        {condition !== undefined && <Chip tone="info">{condition}</Chip>}
        <Chip>{KIND_WORD[offer.kind]}</Chip>
        <Chip tone={QUALITY_TONE[offer.quality]}>{QUALITY_WORD[offer.quality]}</Chip>
      </div>
      {detail !== '' && <div style={muted}>{detail}</div>}
      {offer.shortOfFree !== null && (
        <div style={muted}>
          Under the free-delivery minimum by <Num>{money(offer.shortOfFree)}</Num>
        </div>
      )}
      {offer.discounts.length > 0 ? (
        <Stack discounts={offer.discounts} />
      ) : (
        offer.coupon !== null && <Coupon code={offer.coupon} />
      )}
      <Prices offer={offer} />
      <p style={{ ...plain, fontSize: 12 }}>{offer.why}</p>
      {source.length > 0 && <div style={muted}>{source.join(' · ')}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
        {offer.url !== null && (
          <a href={offer.url} target="_blank" rel="noopener noreferrer" style={link}>
            Open
          </a>
        )}
        {children}
      </div>
    </div>
  )
}

/**
 * The discounts, layer by layer: the ones that count with what each takes off (and when it comes
 * back, for a mailed coupon, a rebate or cashback), the others muted with why not.
 */
function Stack({ discounts }: { discounts: readonly Discount[] }) {
  return (
    <ul aria-label="Discounts" style={{ ...list, margin: '4px 0' }}>
      {discounts.map((d, i) => {
        const later = LATER[d.when]
        return (
          <li key={i} data-applies={d.applies} style={{ ...between, fontSize: 12 }}>
            <span
              style={{
                ...anywhere,
                flex: '1 1 auto',
                color: d.applies ? 'var(--wb-text-secondary)' : 'var(--wb-text-muted)',
              }}
            >
              {d.label}
              {!d.applies && d.why !== null && <> · {d.why}</>}
            </span>
            {d.applies && d.off !== null && (
              <span style={{ flex: 'none', ...tone('good') }}>
                <Num>−{money(d.off)}</Num>
                {later !== null && <span style={{ color: 'var(--wb-text-muted)' }}> {later}</span>}
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Today's price and, when something comes back later or the next order differs, those too. */
function Prices({ offer }: { offer: Offer }) {
  const { landed, after, repeat } = offer
  if (after === null && repeat === null) return null
  const back =
    after !== null && after.currency === landed.currency && landed.minor > after.minor
      ? { minor: landed.minor - after.minor, currency: landed.currency }
      : null
  const term = { ...muted, margin: 0 }
  const value = { ...anywhere, margin: 0 }
  return (
    <dl
      aria-label="Prices"
      style={{
        display: 'grid',
        gridTemplateColumns: 'auto minmax(0, 1fr)',
        columnGap: 8,
        rowGap: 2,
        margin: '4px 0',
        fontSize: 12,
      }}
    >
      <dt style={term}>Today</dt>
      <dd style={value}>
        <Num>{money(landed)}</Num>
        {!offer.landedKnown && <span style={tone('warn')}> before fees</span>}
      </dd>
      {after !== null && (
        <>
          <dt style={term}>After</dt>
          <dd style={value}>
            <Num>{money(after)}</Num>
            {back !== null && (
              <span style={{ color: 'var(--wb-text-muted)' }}>
                {' '}
                once <Num>{money(back)}</Num> comes back
              </span>
            )}
          </dd>
        </>
      )}
      {repeat !== null && (
        <>
          <dt style={term}>Next order</dt>
          <dd style={value}>
            <Num>{money(repeat)}</Num>
          </dd>
        </>
      )}
    </dl>
  )
}

/** How long the coupon's button says how the copy went before it reads "Copy" again. */
const COPY_SAID_MS = 2_000

/** A coupon, with a button that copies it and says for a moment whether it could. */
function Coupon({ code }: { code: string }) {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (copied === null) return
    const t = setTimeout(() => {
      setCopied(null)
    }, COPY_SAID_MS)
    return () => {
      clearTimeout(t)
    }
  }, [copied])
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '4px 0' }}>
      <span style={{ ...muted, flex: 'none' }}>Coupon</span>
      {/* The whole code, wrapped when it is longer than the line: it is typed at a checkout. */}
      <code
        style={{
          ...anywhere,
          padding: '1px 6px',
          border: '1px dashed var(--wb-tone-good)',
          borderRadius: 'var(--wb-control-radius)',
          fontFamily: 'var(--wb-font-number)',
          fontSize: 12,
          ...tone('good'),
        }}
      >
        {code}
      </code>
      <Button
        onClick={() => {
          const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard
          if (clip === undefined) {
            setCopied('failed')
            return
          }
          clip.writeText(code).then(
            () => {
              setCopied('copied')
            },
            () => {
              setCopied('failed')
            },
          )
        }}
      >
        {copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Couldn’t copy' : 'Copy'}
      </Button>
    </div>
  )
}
