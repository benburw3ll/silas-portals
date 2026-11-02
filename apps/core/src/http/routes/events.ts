// /v1/events: a WebSocket that streams plugin events, so widgets don't poll.
//
// Connect with subprotocols ["widgetbutler.v1", "bearer.<token>"], then send
//   {"type":"subscribe","topics":["usage.*"]}  or  {"type":"unsubscribe","topics":[...]}
// The server answers {"type":"subscribed","topics":[...]} (the full current list), then sends
// retained events for the new topics with "retained": true, then live ones as
//   {"type":"event","topic","payload","at","seq"}
// Mistakes come back as {"type":"error","error":"invalid_message"|"forbidden"|"too_many_topics"}.
import { upgradeWebSocket } from '@hono/node-server'
import { ownerOf } from '@widgetbutler/sdk'
import { Hono, type Context } from 'hono'
import type { WSContext } from 'hono/ws'
import { z } from 'zod'
import { ADMIN, hasScope, pluginScope } from '../../auth/scopes.ts'
import { TOPIC_PATTERN, type BusEvent, type EventBus } from '../../events/bus.ts'
import type { Logger } from '../../log.ts'
import type { AuthVariables } from '../middleware/auth.ts'

export const EVENTS_PROTOCOL = 'widgetbutler.v1'
export const MAX_TOPICS = 50

const Topics = z.array(z.string().regex(TOPIC_PATTERN)).min(1).max(MAX_TOPICS)
const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), topics: Topics }),
  z.object({ type: z.literal('unsubscribe'), topics: Topics }),
])

/** "*" needs admin; "<plugin>.*" and "<plugin>.<event>" need that plugin's scope. */
export const topicScope = (pattern: string): string =>
  pattern === '*' ? ADMIN : pluginScope(ownerOf(pattern))

function parse(data: unknown): unknown {
  if (typeof data !== 'string') return null
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}

export function eventRoutes(bus: EventBus, log: Logger): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  r.get(
    '/',
    upgradeWebSocket(
      (c: Context<{ Variables: AuthVariables }>) => {
        const { id, scopes } = c.get('auth')
        const topics = new Set<string>()
        let unsubscribe: (() => void) | undefined

        const send = (ws: WSContext, message: object) => {
          if (ws.readyState === 1) ws.send(JSON.stringify(message))
        }
        const sendEvent = (ws: WSContext, event: BusEvent, retained = false) => {
          send(ws, { type: 'event', ...event, ...(retained ? { retained } : {}) })
        }
        const resubscribe = (ws: WSContext) => {
          unsubscribe?.()
          unsubscribe = bus.subscribe([...topics], (event) => {
            sendEvent(ws, event)
          })
        }

        return {
          // Typed by hand: hono's MessageEvent type needs the DOM lib, which core doesn't load.
          onMessage(evt: { data: unknown }, ws) {
            const msg = ClientMessage.safeParse(parse(evt.data))
            if (!msg.success) {
              send(ws, { type: 'error', error: 'invalid_message' })
              return
            }
            const requested = msg.data.topics
            if (msg.data.type === 'unsubscribe') {
              for (const t of requested) topics.delete(t)
              resubscribe(ws)
              send(ws, { type: 'subscribed', topics: [...topics] })
              return
            }
            const denied = requested.filter((t) => !hasScope(scopes, topicScope(t)))
            if (denied.length > 0) {
              send(ws, { type: 'error', error: 'forbidden', topics: denied })
              return
            }
            const added = requested.filter((t) => !topics.has(t))
            if (topics.size + added.length > MAX_TOPICS) {
              send(ws, { type: 'error', error: 'too_many_topics' })
              return
            }
            for (const t of added) topics.add(t)
            resubscribe(ws)
            send(ws, { type: 'subscribed', topics: [...topics] })
            for (const event of bus.retainedFor(added)) sendEvent(ws, event, true)
          },
          onClose() {
            unsubscribe?.()
          },
          onError() {
            log.warn({ token: id }, 'event socket error')
          },
        }
      },
      {
        onError: (err) => {
          log.error({ err }, 'event socket handler failed')
        },
      },
    ),
  )

  return r
}
