// Amazon's widget in the panel family (#1018, docs/design/amazon.md), top to bottom: the paused
// note while the owner paused the extension (#1031), the state line, the orders switch's note,
// Arriving, Shopping for you, the cart, Buy again, Orders, and the Set-up fold at the foot. With nothing
// imported or read, only Set-up shows, open: no empty lists. On the portal's full page (#468) it
// uses two columns: Arriving, Shopping for you, the cart and Set-up on the left; Buy again and
// Orders on the right.
import { useConnection, useQuery } from '@silas/sdk/react'
import {
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  formatAge,
  StaleBadge,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import { overview, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { ArrivingSection } from './arriving.tsx'
import { BasketCard } from './basket.tsx'
import { counted } from './format.ts'
import { OrdersCard } from './orders.tsx'
import {
  needsSetup,
  OrdersSwitchNote,
  PausedNote,
  SetupFold,
  stepLine,
  WAIT_POLL_MS,
  waitsOnBrowser,
} from './setup.tsx'
import type { Overview } from './shared.tsx'
import { ShoppingSection } from './shopping.tsx'
import { StateLine } from './state.tsx'
import { UsualCard } from './usual.tsx'

/** The widget's content width: the column's, as most widgets. */
export const WIDTH = 340

const column: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }

/**
 * The console tile's line (#295): the most useful single thing, in this order: what Amazon
 * wants from the owner, what arrives today, what is in the cart, when the last order was.
 */
export function compactLine(
  data: Overview | undefined,
  failed: boolean,
  offline: boolean,
  now = Date.now(),
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  if (data.source.attention !== null) return { state: data.source.attention, tone: 'warn' }
  if (data.arrivingToday > 0) {
    return { state: `${String(data.arrivingToday)} arriving today`, tone: 'good' }
  }
  if (data.basket.lines.length > 0) {
    return {
      state: `Cart: ${counted(data.basket.lines.length, 'thing', 'things')}`,
      tone: 'info',
    }
  }
  if (data.lastAt !== null) {
    const age = now - new Date(data.lastAt).getTime()
    return { state: `Last order ${formatAge(Math.max(age, 60_000))} ago`, tone: 'neutral' }
  }
  return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
}

function Body({ data, page, reload }: { data: Overview; page: boolean; reload: () => void }) {
  const setup = <SetupFold data={data} reload={reload} />
  if (needsSetup(data)) return <div style={column}>{setup}</div>
  const left = (
    <>
      <ArrivingSection />
      <ShoppingSection />
      <BasketCard basket={data.basket} />
    </>
  )
  const right = (
    <>
      <UsualCard top={data.top} />
      <OrdersCard />
    </>
  )
  if (!page) {
    return (
      <div style={column}>
        <PausedNote data={data} />
        <StateLine source={data.source} store={data.store} />
        <OrdersSwitchNote data={data} />
        {left}
        {right}
        {setup}
      </div>
    )
  }
  return (
    <div style={column}>
      <PausedNote data={data} />
      <StateLine source={data.source} store={data.store} />
      <OrdersSwitchNote data={data} />
      <div
        data-testid="amazon-columns"
        style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', alignItems: 'start', gap: 12 }}
      >
        <div style={column}>
          {left}
          {setup}
        </div>
        <div style={column}>{right}</div>
      </div>
    </div>
  )
}

export default function Widget() {
  // Read again every 2 s while the body waits on the browser (Set-up's steps there, or the
  // owner's Resume while the extension is paused), and when the owner comes back to this window
  // from the browser: those come from the extension, which announces no event.
  const [polling, setPolling] = useState(false)
  const query = useQuery(
    overview,
    {},
    {
      refreshOn: [updated],
      refetchOnWindowFocus: true,
      ...(polling ? { refetchIntervalMs: WAIT_POLL_MS } : {}),
    },
  )
  const offline = useConnection() === 'offline'
  const { page } = useWidgetPage()
  const data = query.data
  const waits = data !== undefined && waitsOnBrowser(data)
  if (waits !== polling) setPolling(waits)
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
          : needsSetup(data)
            ? stepLine(data)
            : `${counted(data.arriving, 'order', 'orders')} on the way · ${counted(data.basket.units, 'item', 'items')} in the cart`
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
      {data !== undefined && (
        <Body
          data={data}
          page={page}
          reload={() => {
            void query.refetch()
          }}
        />
      )}
    </WidgetFrame>
  )
}
