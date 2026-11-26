// Amazon's widget in the panel family (#1018, docs/design/amazon.md). With nothing imported or
// read, only Set-up shows, open: no empty lists. After it, top to bottom: the paused note while
// the owner paused the extension (#1031), the state line, the orders switch's note, then four
// tabs, one panel at a time so the body fits the console's pane (#1041): Shop (Shopping for you
// and the cart), Orders (Arriving, then Orders), Buy again (with its search and the Prices list)
// and Connection (what Set-up became). Every panel stays mounted, hidden while not chosen, so a
// search or a filter keeps its place between tabs. On the portal's full page (#468) the tabs stay,
// with Shop beside Orders under one tab.
import { useConnection, useQuery } from '@silas/sdk/react'
import {
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  formatAge,
  panelId,
  StaleBadge,
  tabId,
  Tabs,
  useRememberedTab,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
  type TabItem,
} from '@silas/ui'
import { useId, useState, type CSSProperties, type ReactNode } from 'react'
import { overview, updated, wishes } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { ArrivingSection } from './arriving.tsx'
import { BasketCard } from './basket.tsx'
import { CartsLine } from './carts.tsx'
import { ConnectionPanel } from './connection.tsx'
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
import { TAB_KEY, TAB_WORDS, TABS, type Tab } from './tabs.tsx'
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

/** The tabs' words with their counts: what is in the cart and on the way, and a pick waiting. */
export function tabItems(data: Overview, pickWaits: boolean, page: boolean): TabItem<Tab>[] {
  const cart = data.basket.units
  const shop = { word: TAB_WORDS.shop, count: cart, mark: pickWaits }
  const orders = { word: TAB_WORDS.orders, count: data.arriving }
  // What a screen reader hears after the word: "Shop, 3 in the cart, a pick waits for you".
  const shopNotes = [
    ...(cart > 0 ? [`${String(cart)} in the cart`] : []),
    ...(pickWaits ? ['a pick waits for you'] : []),
  ]
  const ordersNotes = data.arriving > 0 ? [`${String(data.arriving)} on the way`] : []
  const named = (word: string, notes: string[]) => [word, ...notes].join(', ')
  const rest: TabItem<Tab>[] = [
    { id: 'buy', parts: [{ word: TAB_WORDS.buy }], label: TAB_WORDS.buy },
    { id: 'connection', parts: [{ word: TAB_WORDS.connection }], label: TAB_WORDS.connection },
  ]
  if (page) {
    // Shop beside Orders on the wide page: one tab, both counts.
    const label = named('Shop and orders', [...shopNotes, ...ordersNotes])
    return [{ id: 'shop', parts: [shop, orders], label }, ...rest]
  }
  return [
    { id: 'shop', parts: [shop], label: named(TAB_WORDS.shop, shopNotes) },
    { id: 'orders', parts: [orders], label: named(TAB_WORDS.orders, ordersNotes) },
    ...rest,
  ]
}

/** One tab's panel: mounted always, hidden while another is chosen. */
function Panel(props: { tab: Tab; shown: Tab; ids: string; children: ReactNode; wide?: boolean }) {
  const hidden = props.tab !== props.shown
  return (
    <div
      role="tabpanel"
      id={panelId(props.ids, props.tab)}
      aria-labelledby={tabId(props.ids, props.tab)}
      hidden={hidden}
      data-testid={`amazon-panel-${props.tab}`}
    >
      <div style={props.wide === true ? column : { ...column, maxWidth: PAGE_COLUMN }}>
        {props.children}
      </div>
    </div>
  )
}

/** On the page, a panel of one column is no wider than this. */
const PAGE_COLUMN = 720

function Tabbed({ data, page, reload }: { data: Overview; page: boolean; reload: () => void }) {
  const ids = useId()
  const [tab, choose] = useRememberedTab(TAB_KEY, TABS, 'shop')
  // The same query Shopping for you reads: one request, and the tab knows a pick waits.
  const asked = useQuery(wishes, { via: 'widget' }, { refreshOn: [updated] })
  const pickWaits = asked.data?.wishes.some((w) => w.state === 'pick') === true
  // On the page Orders sits beside Shop, under Shop's tab.
  const shown: Tab = page && tab === 'orders' ? 'shop' : tab
  const shop = (
    <>
      <ShoppingSection />
      <BasketCard basket={data.basket} acting={data.source.acting} />
      <CartsLine />
    </>
  )
  const orders = (
    <>
      <ArrivingSection />
      <OrdersCard />
    </>
  )
  return (
    <>
      <Tabs
        items={tabItems(data, pickWaits, page)}
        tab={shown}
        onTab={choose}
        label="Amazon"
        ids={ids}
        markTestId="amazon-tab-mark"
      />
      {page ? (
        <Panel tab="shop" shown={shown} ids={ids} wide>
          <div
            data-testid="amazon-columns"
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              alignItems: 'start',
              gap: 12,
            }}
          >
            <div style={column}>{shop}</div>
            <div style={column}>{orders}</div>
          </div>
        </Panel>
      ) : (
        <>
          <Panel tab="shop" shown={shown} ids={ids} wide>
            {shop}
          </Panel>
          <Panel tab="orders" shown={shown} ids={ids} wide>
            {orders}
          </Panel>
        </>
      )}
      <Panel tab="buy" shown={shown} ids={ids} wide={!page}>
        <UsualCard top={data.top} />
      </Panel>
      <Panel tab="connection" shown={shown} ids={ids} wide={!page}>
        <ConnectionPanel data={data} reload={reload} />
      </Panel>
    </>
  )
}

function Body({ data, page, reload }: { data: Overview; page: boolean; reload: () => void }) {
  if (needsSetup(data)) {
    return (
      <div style={column}>
        <SetupFold data={data} reload={reload} />
      </div>
    )
  }
  return (
    <div style={column}>
      <PausedNote data={data} />
      <StateLine source={data.source} store={data.store} />
      <OrdersSwitchNote data={data} />
      <Tabbed data={data} page={page} reload={reload} />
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
