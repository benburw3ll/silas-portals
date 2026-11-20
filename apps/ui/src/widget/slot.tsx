// A card slot's page (ADR-0032): widget.html#/<plugin>?view=slot&card=<view>, in a slot window the
// shell opens at a glance slot's rect, under the portal's own `plugin:<id>` token. It draws the
// portal's card (its UI module's `cards[<view>]`) in the slot's frame: the portal's name, the
// state chip and the card under them, filling the window. The window's size is the slot's, never
// the page's: nothing here asks the shell to fit it. The card's one way into the body is
// useSlotCard().expand, which the shell carries out for this window's own slot only.
import { GLANCE_SHAPES } from '@silas/sdk'
import { useConnection, useCore } from '@silas/sdk/react'
import { glanceStateOf, SlotCardContext, SlotCardFrame, type GlanceState } from '@silas/ui'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ComponentType } from 'react'
import { z } from 'zod'
import tiles from '../scene/slots/Slots.module.css'
import { expandSlot } from '../shell.ts'
import type { WidgetModule } from '../widgets.gen.ts'

/** What a slot says where the portal offers no card by that name. */
export const NO_CARD = 'This card is not available'

/** How often the card's state (ready, needs setup) is read again. */
const STATE_EVERY_MS = 60_000

const Plugins = z.object({ plugins: z.array(z.object({ id: z.string(), name: z.string() })) })
const Answer = z.object({
  shape: z.enum(GLANCE_SHAPES),
  state: z.string(),
  updatedAt: z.string(),
  payload: z.unknown(),
})

const SLOT = { expand: expandSlot }
/** The tile's wrapper, edge to edge in the slot's window. */
const FILL = { inset: 0 } as const

/** The portal's name and the card's state, under the window's own token. */
function useCardState(plugin: string, card: string): { name: string; state: GlanceState } {
  const client = useCore()
  const offline = useConnection() === 'offline'
  const name = useQuery({
    queryKey: ['slot-card', 'plugins'],
    queryFn: ({ signal }) => client.request('GET', '/v1/plugins', Plugins, { signal }),
  })
  const path = `/v1/portals/${encodeURIComponent(plugin)}/glance/${encodeURIComponent(card)}`
  const answer = useQuery({
    queryKey: ['slot-card', path],
    queryFn: ({ signal }) => client.request('GET', path, Answer, { signal }),
    refetchInterval: STATE_EVERY_MS,
  })
  const state: GlanceState = offline
    ? 'offline'
    : answer.data === undefined
      ? 'ready'
      : glanceStateOf(answer.data, 'card')
  return { name: name.data?.plugins.find((p) => p.id === plugin)?.name ?? plugin, state }
}

/** The card itself, once the portal's module has loaded. */
export function SlotCard({
  plugin,
  card,
  load,
}: {
  plugin: string
  card: string
  load: () => Promise<WidgetModule>
}) {
  const [found, setFound] = useState<ComponentType | null | undefined>(undefined)
  useEffect(() => {
    let stopped = false
    load().then(
      (mod) => {
        // Own keys only: a card named like an Object method is no card.
        const cards = mod.cards
        const c = cards !== undefined && Object.hasOwn(cards, card) ? cards[card] : undefined
        if (!stopped) setFound(() => c ?? null)
      },
      () => {
        if (!stopped) setFound(null)
      },
    )
    return () => {
      stopped = true
    }
  }, [load, card])
  const { name, state } = useCardState(plugin, card)
  const Card = found ?? null
  return (
    <SlotCardContext.Provider value={SLOT}>
      {/* A console tile like the ones beside it (#880): the console family and the tile's own
          rules (scene/slots/Slots.module.css), filling the window. */}
      <div data-wb-family="console" data-variant="console" className={tiles.place} style={FILL}>
        <SlotCardFrame portalName={name} state={found === null ? 'ready' : state}>
          {found === undefined ? null : Card === null ? <p>{NO_CARD}</p> : <Card />}
        </SlotCardFrame>
      </div>
    </SlotCardContext.Provider>
  )
}
