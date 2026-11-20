// Amazon's widget in the panel family: the imported orders at a glance (how many, the date range,
// when they were imported), the basket with its "Open on Amazon to confirm" button, the products
// the owner usually buys with an Add each, the recent orders, the import and the Gmail card
// (ADR-0047). With nothing
// imported it shows how to get the file. On the portal's page (#468) it uses the full width: the
// basket and the usual products on the left, the orders, the import and Gmail on the right.
import { useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  formatAge,
  Stat,
  StaleBadge,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import type { CSSProperties } from 'react'
import { overview, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { BasketCard } from './basket.tsx'
import { counted, monthOf } from './format.ts'
import { ImportButton, SetupCard } from './import.tsx'
import { MailCard } from './mail.tsx'
import { OrdersCard } from './orders.tsx'
import { muted, type Overview } from './shared.tsx'
import { UsualCard } from './usual.tsx'

/** The widget's content width: the column's, as most widgets. */
export const WIDTH = 340

const column: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }

/** The compact line (#295): the basket's items when it has some, else the orders imported. */
function compactLine(data: Overview | undefined, failed: boolean, offline: boolean): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  if (data.lines === 0) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  if (data.basket.units > 0) {
    return { value: String(data.basket.units), state: 'In the basket', tone: 'info' }
  }
  return { value: String(data.orders), state: 'Orders imported', tone: 'neutral' }
}

/** "Mar 2019 – Nov 2026", or one month when they match. */
function rangeText(data: Overview, timeZone: string | undefined): string | undefined {
  if (data.firstAt === null || data.lastAt === null) return undefined
  const first = monthOf(data.firstAt, timeZone)
  const last = monthOf(data.lastAt, timeZone)
  return first === last ? first : `${first} – ${last}`
}

/** "Updated just now", "Updated 3 d ago": an import, or a Gmail check that changed a line. */
function importedText(at: string): string {
  const age = Date.now() - new Date(at).getTime()
  return age < 60_000 ? 'Updated just now' : `Updated ${formatAge(age)} ago`
}

function Stats({ data }: { data: Overview }) {
  const timeZone = useOwner()?.timeZone
  return (
    <Card title="Imported">
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <Stat label="Orders" value={String(data.orders)} sub={rangeText(data, timeZone)} />
        <Stat label="Items" value={String(data.lines)} />
      </div>
      {data.importedAt !== null && (
        <p style={{ ...muted, margin: '6px 0 0' }}>{importedText(data.importedAt)}</p>
      )}
    </Card>
  )
}

function Body({ data, page }: { data: Overview; page: boolean }) {
  if (data.lines === 0) {
    return (
      <div style={column}>
        <SetupCard />
        <MailCard />
      </div>
    )
  }
  const more = <ImportButton label="Import a newer export" />
  if (!page) {
    return (
      <div style={column}>
        <Stats data={data} />
        <BasketCard basket={data.basket} />
        <UsualCard top={data.top} />
        <OrdersCard page={false} />
        <Card title="Import">{more}</Card>
        <MailCard />
      </div>
    )
  }
  return (
    <div style={column}>
      <div
        data-testid="amazon-columns"
        style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', alignItems: 'start', gap: 12 }}
      >
        <div style={column}>
          <Stats data={data} />
          <BasketCard basket={data.basket} />
          <UsualCard top={data.top} />
        </div>
        <div style={column}>
          <OrdersCard page />
          <Card title="Import">{more}</Card>
          <MailCard />
        </div>
      </div>
    </div>
  )
}

export default function Widget() {
  const query = useQuery(overview, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const { page } = useWidgetPage()
  const data = query.data
  return (
    <WidgetFrame
      family="panel"
      title={manifest.name}
      width={WIDTH}
      page={page ? 'wide' : undefined}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={
        data === undefined
          ? 'Loading…'
          : data.lines === 0
            ? 'No orders imported yet'
            : `${counted(data.orders, 'order', 'orders')} · ${counted(data.basket.units, 'item', 'items')} in the basket`
      }
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(query.dataUpdatedAt)}
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data !== undefined && <Body data={data} page={page} />}
    </WidgetFrame>
  )
}
