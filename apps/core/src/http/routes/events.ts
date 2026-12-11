// /v1/events: a WebSocket that streams plugin events, so widgets don't poll.
//
// Connect with subprotocols ["silas.v1", "bearer.<token>"], then send
//   {"type":"subscribe","topics":["usage.*"]}  or  {"type":"unsubscribe","topics":[...]}
// The server answers {"type":"subscribed","topics":[...]} (the full current list), then sends
// retained events for the new topics with "retained": true, then live ones as
//   {"type":"event","topic","payload","at","seq"}
// Mistakes come back as {"type":"error","error":"invalid_message"|"forbidden"|"too_many_topics"}.
// A token "plugin:<id>" may subscribe to <id>'s topics and to the exact topics in <id>'s
// manifest `listens` (ADR-0026); a screen's (#75) to <id>'s own only. An old alias of a topic
// works too; its events come under the name the client asked for.
import { upgradeWebSocket } from '@hono/node-server'
import { ownerOf } from '@silas/sdk'
import { Hono, type Context } from 'hono'
import type { WSContext } from 'hono/ws'
import { z } from 'zod'
import { ADMIN, hasScope, LAYOUT, pluginScope, SCENE } from '../../auth/scopes.ts'
import type { TokenRegistry } from '../../auth/tokens.ts'
import { matches, TOPIC_PATTERN, type BusEvent, type EventBus } from '../../events/bus.ts'
import { GLANCE_CHANGED, SCENE_CHANGED } from '../../events/core-events.ts'
import type { Logger } from '../../log.ts'
import { RESERVED_IDS, type PluginRegistry } from '../../plugins/registry.ts'
import type { AuthVariables } from '../middleware/auth.ts'

export const EVENTS_PROTOCOL = 'silas.v1'
export const MAX_TOPICS = 50

const Topics = z.array(z.string().regex(TOPIC_PATTERN)).min(1).max(MAX_TOPICS)
const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), topics: Topics }),
  z.object({ type: z.literal('unsubscribe'), topics: Topics }),
])

/** "*" needs admin; "<plugin>.*" and "<plugin>.<event>" need that plugin's scope. */
export const topicScope = (pattern: string): string =>
  pattern === '*' ? ADMIN : pluginScope(ownerOf(pattern))

/**
 * The topics a token may subscribe to besides its plugins' own (ADR-0026): for each scope
 * `plugin:<id>` it holds exactly, `<id>`'s `listens`, aliases resolved. Exact topics only. A
 * screen's (#75, `screen: true`) gets none of `listens`: no portal's page hears another's events,
 * so a device paired with `--portals` hears those portals, and the layout's two topics.
 */
export function listenedTopics(
  scopes: readonly string[],
  registry: PluginRegistry,
  { screen = false }: { screen?: boolean } = {},
): Set<string> {
  const prefix = pluginScope('')
  const topics = new Set<string>()
  // The scene page (ADR-0030) hears that a glance view changed, never "<id>.updated" itself (#388).
  const scene = scopes.includes(SCENE) || scopes.includes(LAYOUT)
  if (scene) topics.add(GLANCE_CHANGED.topic)
  for (const scope of screen ? [] : scopes) {
    if (!scope.startsWith(prefix) || scope.endsWith('*')) continue
    for (const topic of registry.listensOf(scope.slice(prefix.length))) topics.add(topic)
  }
  // The scene window (ADR-0030): its settings' event only, never a portal's `<id>.updated`.
  if (scene) topics.add(SCENE_CHANGED.topic)
  return topics
}

/**
 * The topics, as the client subscribed to them, that an event reaches: its own topic when a
 * subscription matches it, and an old alias of it the client asked for by that name.
 */
function labels(requested: Iterable<string>, topic: string, registry: PluginRegistry): string[] {
  const found = new Set<string>()
  for (const t of requested) {
    if (matches(t, topic)) found.add(topic)
    else if (registry.resolveTopic(t) === topic) found.add(t)
  }
  return [...found]
}

function parse(data: unknown): unknown {
  if (typeof data !== 'string') return null
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}

export function eventRoutes(
  bus: EventBus,
  log: Logger,
  registry: PluginRegistry,
  tokens?: TokenRegistry,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  // Each open socket under its token's id, so a revoked token's sockets close at once (#75).
  const open = new Map<string, Set<WSContext>>()
  tokens?.onRevoked((ids) => {
    for (const id of ids) {
      for (const ws of open.get(id) ?? []) ws.close(4401, 'revoked')
      open.delete(id)
    }
  })

  r.get(
    '/',
    upgradeWebSocket(
      (c: Context<{ Variables: AuthVariables }>) => {
        const { id, scopes, kind } = c.get('auth')
        // A screen (#75) hears its portals' own events, through `plugin:*` or exact scopes, and of
        // core's only what its `layout` lists: never core's or Silas's own topics through the
        // wildcard, nor another portal's through a portal's `listens`.
        const screen = kind === 'device' || kind === 'child'
        const listened = listenedTopics(scopes, registry, { screen })
        const allowed = (t: string) =>
          listened.has(registry.resolveTopic(t)) ||
          (hasScope(scopes, topicScope(t)) && !(screen && RESERVED_IDS.has(ownerOf(t))))
        const topics = new Set<string>()
        let unsubscribe: (() => void) | undefined

        const send = (ws: WSContext, message: object) => {
          if (ws.readyState === 1) ws.send(JSON.stringify(message))
        }
        // Topic, payload, time and sequence number only: an event's cause stays in core.
        const sendEvents = (
          ws: WSContext,
          requested: Iterable<string>,
          event: BusEvent,
          retained = false,
        ) => {
          const { payload, at, seq } = event
          for (const topic of labels(requested, event.topic, registry)) {
            send(ws, { type: 'event', topic, payload, at, seq, ...(retained ? { retained } : {}) })
          }
        }
        const resubscribe = (ws: WSContext) => {
          unsubscribe?.()
          const patterns = [...topics].map((t) => registry.resolveTopic(t))
          unsubscribe = bus.subscribe(patterns, (event) => {
            sendEvents(ws, topics, event)
          })
        }

        return {
          onOpen(_evt: unknown, ws) {
            // Revoked between the upgrade's check and now: no socket outlives its token.
            if (tokens?.byId(id) === null) {
              ws.close(4401, 'revoked')
              return
            }
            let set = open.get(id)
            if (set === undefined) {
              set = new Set()
              open.set(id, set)
            }
            set.add(ws)
          },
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
            const denied = requested.filter((t) => !allowed(t))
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
            const retained = bus.retainedFor(added.map((t) => registry.resolveTopic(t)))
            for (const event of retained) sendEvents(ws, added, event, true)
          },
          onClose(_evt: unknown, ws) {
            unsubscribe?.()
            const set = open.get(id)
            set?.delete(ws)
            if (set?.size === 0) open.delete(id)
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
