// Hue on the server (a port of v0.1's Hue widget and the hub's Hue code, ADR-0012).
// - hue.poll reads the bridge every 10 seconds, as v0.1's widget did, and sends hue.updated when
//   anything the widget shows has changed. Scenes, with their swatches, are read every 10 minutes.
// - Shadow mode: v0.1 still controls the lights and keeps the on-for times
//   (data\hub\hue-onsince.json, written by its hub). The poll mirrors that file; core refuses
//   hue.set, hue.mood and hue.apply, and sends no alert.
// - Write mode (after the cutover): the poll keeps the on-for times itself, and raises
//   hue.onTooLong for a room that has been on longer than the owner's hours (ADR-0015).
// Logs carry counts and states only, never room or light names.
import {
  ActionError,
  defineAlert,
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  type AlertDef,
  type PluginContext,
} from '@widgetbutler/sdk'
import { eq } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { apply, dashboard, mood, set, status, updated, type Dashboard } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { openBridge, type BridgeScene, type Fetch, type HueBridge } from './bridge.ts'
import {
  dashboardOf,
  findScene,
  findSceneByName,
  findTarget,
  kindOf,
  minutes,
  moodLights,
  moodSystem,
  onFor,
  roomNames,
  statusOf,
  type Groups,
  type Scenes,
} from './model.ts'
import { onSince } from './schema.ts'

/** How long the scene list and swatches are kept before the bridge is asked again. */
const SCENES_MS = 10 * 60_000
/** A dashboard younger than this is answered from memory. */
const FRESH_MS = 10_000
/** v0.1's wait before reading a change back from the bridge. */
const VERIFY_MS = 1_500
/** v0.1's widget lists at most this many scenes as /hue buttons. */
const SCENE_BUTTONS = 12

const OnTooLongOptions = z.object({
  hours: z
    .number()
    .min(0)
    .max(24)
    .default(3)
    .describe('Hours a room is on before I ask (0 = never)'),
  snoozeMinutes: z.int().min(5).max(720).default(60).describe('Snooze, in minutes'),
})

const MoodReply = z.object({
  summary: z.string(),
  lights: z.array(
    z.object({
      id: z.string(),
      on: z.boolean().nullable(),
      bri: z.number().nullable(),
      xy: z.array(z.number()).nullable(),
      ct: z.number().nullable(),
    }),
  ),
})

/** v0.1's hub file of on-since times (data\hub\hue-onsince.json); only rooms are read. */
const LegacyOnSince = z.object({
  groups: z
    .record(z.string(), z.object({ name: z.string(), since: z.string() }).loose())
    .catch({})
    .default({}),
})

const utf8 = new TextEncoder()

/** A button's command within Telegram's 64 bytes ("wb:" + it), cut at a character boundary. */
function fitCommand(command: string, maxBytes = 61): string {
  let out = command
  while (utf8.encode(out).length > maxBytes) out = out.slice(0, -1)
  return out
}

export interface HueOptions {
  /** The bridge's HTTP; tests pass a fake bridge. */
  fetch?: Fetch
  /** v0.1's pause before reading a change back; tests skip it. */
  sleep?: (ms: number) => Promise<void>
}

export function huePlugin(opts: HueOptions = {}) {
  const fetchFn: Fetch = opts.fetch ?? ((url, init) => fetch(url, init))
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))

  // Per core process: the scene list with swatches, the last dashboard, the last v0.1 file read.
  let scenes: { list: Scenes; at: number } | null = null
  let last: Dashboard | null = null
  let lastJson = ''
  let legacyHash: string | null = null

  const bridgeFor = (ctx: PluginContext) => openBridge(ctx, fetchFn)

  /** The scene list, with each room scene's light states for its swatches; cached. */
  async function readScenes(ctx: PluginContext, bridge: HueBridge, force: boolean) {
    const now = ctx.now().getTime()
    if (!force && scenes !== null && now - scenes.at < SCENES_MS) return scenes.list
    const list = await bridge.scenes()
    const previous = scenes?.list ?? {}
    const out: Scenes = {}
    for (const [id, s] of Object.entries(list)) {
      if (s.group === undefined) {
        out[id] = s
        continue
      }
      const known = previous[id]
      if (known?.lightstates !== undefined && known.lastupdated === s.lastupdated) {
        out[id] = { ...s, lightstates: known.lightstates }
        continue
      }
      const full: BridgeScene | null = await bridge.scene(id).catch(() => null)
      out[id] = full === null ? s : { ...s, lightstates: full.lightstates }
    }
    scenes = { list: out, at: now }
    return out
  }

  const roomRows = (ctx: PluginContext) => ctx.db.select().from(onSince).all()

  /** Shadow mode: mirror v0.1's on-since file into the table, when it has changed. */
  async function importLegacy(ctx: PluginContext): Promise<void> {
    if (ctx.legacyRoot === null) return
    let raw: string
    try {
      raw = await readFile(join(ctx.legacyRoot, 'data', 'hub', 'hue-onsince.json'), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      raw = ''
    }
    const hash = createHash('sha256').update(raw).digest('hex')
    if (hash === legacyHash) return
    let groups: Record<string, { name: string; since: string }>
    try {
      groups = raw === '' ? {} : LegacyOnSince.parse(JSON.parse(raw.replace(/^\uFEFF/, ''))).groups
    } catch {
      ctx.log.warn({}, 'v0.1’s on-since file could not be read; keeping the last copy')
      return
    }
    const rows = Object.entries(groups).flatMap(([room, g]) => {
      const t = Date.parse(g.since)
      return Number.isNaN(t) ? [] : [{ room, name: g.name, since: new Date(t).toISOString() }]
    })
    legacyHash = hash
    // v0.1's hub rewrites the file every 2 minutes (its "updated" stamp), mostly with the same
    // rooms and times: only a real change is written and logged.
    const key = (r: { room: string; name: string; since: string }) =>
      `${r.room}|${r.name}|${r.since}`
    const before = roomRows(ctx).map(key).sort()
    const after = rows.map(key).sort()
    if (before.length === after.length && before.every((k, i) => k === after[i])) return
    ctx.db.transaction((tx) => {
      tx.delete(onSince).run()
      if (rows.length > 0) tx.insert(onSince).values(rows).run()
    })
    ctx.log.info({ rooms: rows.length }, 'imported v0.1’s on-since times')
  }

  /**
   * Write mode: a room seen on gets an on-since time, kept until it's seen off; then its alert
   * ends, so the next time it's on the timer (and any "keep on") starts afresh, as in v0.1.
   */
  async function track(ctx: PluginContext, groups: Groups): Promise<void> {
    const known = new Map(roomRows(ctx).map((r) => [r.room, r]))
    const now = ctx.now().toISOString()
    for (const [id, g] of Object.entries(groups)) {
      if (g.type !== 'Room' && g.type !== 'Zone') continue
      const row = known.get(id)
      if (g.state?.any_on !== true) {
        if (row === undefined) continue
        ctx.db.delete(onSince).where(eq(onSince.room, id)).run()
        await ctx.alerts.resolve(onTooLong, id)
      } else if (row === undefined) {
        ctx.db.insert(onSince).values({ room: id, name: g.name, since: now }).run()
      } else if (row.name !== g.name) {
        ctx.db.update(onSince).set({ name: g.name }).where(eq(onSince.room, id)).run()
      }
    }
  }

  /** Write mode: asks about each room on longer than the owner's hours (rooms, not zones). */
  async function checkAlerts(ctx: PluginContext, groups: Groups): Promise<void> {
    const { hours, snoozeMinutes } = await ctx.alerts.options(onTooLong)
    if (hours <= 0) return
    const limit = hours * 3_600_000
    const now = ctx.now().getTime()
    for (const row of roomRows(ctx)) {
      if (groups[row.room]?.type !== 'Room') continue
      const age = now - Date.parse(row.since)
      if (age <= limit) continue
      await ctx.alerts.raise(onTooLong, row.room, {
        text: `💡 **${row.name}** has been on for ${onFor(age)}. Turn it off?`,
        buttons: [
          [
            { text: 'Turn off', id: 'off' },
            { text: `Snooze ${minutes(snoozeMinutes)}`, id: 'snooze' },
          ],
          [{ text: 'Keep on until I turn it off', id: 'keep' }],
        ],
      })
    }
  }

  /** Reads the bridge, keeps the on-for times, and sends hue.updated if anything changed. */
  async function refresh(ctx: PluginContext, opts: { scenes?: boolean } = {}): Promise<Dashboard> {
    const mode = ctx.mode()
    let next: Dashboard
    let groups: Groups | null = null
    try {
      const bridge = await bridgeFor(ctx)
      const [g, lights] = await Promise.all([bridge.groups(), bridge.lights()])
      groups = g
      const sceneList = await readScenes(ctx, bridge, opts.scenes === true)
      if (mode === 'shadow') await importLegacy(ctx)
      else await track(ctx, g)
      next = dashboardOf({
        groups: g,
        lights,
        scenes: sceneList,
        onSince: new Map(roomRows(ctx).map((r) => [r.room, r.since])),
        mode,
        updatedAt: ctx.now().toISOString(),
        error: null,
      })
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      // Keep showing the last state, marked with why it's stale.
      next =
        last === null
          ? {
              ...dashboardOf({
                groups: {},
                lights: {},
                scenes: {},
                onSince: new Map(),
                mode,
                updatedAt: null,
                error: null,
              }),
            }
          : { ...last }
      next.error = err.message
    }
    last = next
    const json = JSON.stringify({ ...next, updatedAt: null })
    if (json !== lastJson) {
      lastJson = json
      ctx.emit(updated, next)
      ctx.log.info(
        { rooms: next.rooms.length, on: next.lightsOn, error: next.error !== null },
        'lights changed',
      )
    }
    if (mode === 'write' && groups !== null) await checkAlerts(ctx, groups)
    return next
  }

  async function current(ctx: PluginContext): Promise<Dashboard> {
    const updatedAt = last?.updatedAt
    if (last !== null && last.error === null && updatedAt !== null && updatedAt !== undefined) {
      if (ctx.now().getTime() - Date.parse(updatedAt) < FRESH_MS) return last
    }
    return await refresh(ctx)
  }

  const roomName = (ctx: PluginContext, id: string) =>
    ctx.db.select().from(onSince).where(eq(onSince.room, id)).get()?.name ?? `Room ${id}`

  const onTooLong: AlertDef<typeof OnTooLongOptions> = defineAlert({
    name: 'hue.onTooLong',
    title: 'A room has been on too long',
    description:
      'Asks over Telegram whether to turn off a room that has been on for longer than the set hours.',
    options: OnTooLongOptions,
    onButton: async ({ key, button }, ctx) => {
      const name = roomName(ctx, key)
      if (button === 'off') {
        const bridge = await bridgeFor(ctx)
        const error = await bridge.put(`/groups/${key}/action`, { on: false })
        if (error !== null)
          throw new ActionError('bridge_refused', `Couldn't turn off ${name}: ${error}`)
        ctx.db.delete(onSince).where(eq(onSince.room, key)).run()
        return { text: `✅ ${name} turned off.`, resolve: true }
      }
      if (button === 'keep') {
        return {
          text: `💡 Keeping ${name} on. I won't ask again until it's been turned off.`,
          mute: true,
        }
      }
      const { snoozeMinutes } = await ctx.alerts.options(onTooLong)
      return {
        text: `⏰ Keeping ${name} on. I'll ask again in ${minutes(snoozeMinutes)} if it's still on.`,
        snoozeMinutes,
      }
    },
  })

  return definePlugin({
    manifest,
    actions: [
      implement(status, async (_input, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, lights, list] = await Promise.all([
          bridge.groups(),
          bridge.lights(),
          bridge.scenes(),
        ])
        return statusOf(groups, lights, list)
      }),

      implement(set, async ({ target, power, brightness, scene }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const hit = findTarget(groups, lights, target)
        if (hit === null) {
          throw new ActionError(
            'not_found',
            `No room or light named "${target}". Rooms: ${roomNames(groups)}`,
            404,
          )
        }
        const body: { on?: boolean; bri?: number; scene?: string } = {}
        if (power !== undefined) body.on = power === 'on'
        if (brightness !== undefined) {
          body.bri = Math.max(1, Math.min(254, Math.round(brightness * 2.54)))
          if (body.on !== false) body.on = true
        }
        if (scene !== undefined) {
          if (hit.kind !== 'group') {
            throw new ActionError('not_a_room', 'Scenes apply to rooms, not single lights')
          }
          const id = findScene(await bridge.scenes(), scene, hit.id)
          if (id === null) throw new ActionError('not_found', `No scene "${scene}"`, 404)
          body.scene = id
        }
        if (Object.keys(body).length === 0)
          throw new ActionError('nothing_to_change', 'Nothing to change')
        const path = hit.kind === 'group' ? `/groups/${hit.id}/action` : `/lights/${hit.id}/state`
        const error = await bridge.put(path, body)
        if (error !== null) throw new ActionError('bridge_refused', error, 422)
        await sleep(VERIFY_MS)
        const requested = { ...body, ...(scene === undefined ? {} : { scene }) }
        let verifiedState: { any_on?: boolean; all_on?: boolean; on?: boolean; bri?: number }
        let isOn: boolean
        if (hit.kind === 'group') {
          const g = await bridge.group(hit.id)
          isOn = g?.state?.any_on === true
          verifiedState = {
            ...(g?.state === undefined ? {} : { any_on: g.state.any_on, all_on: g.state.all_on }),
            ...(g?.action?.bri === undefined ? {} : { bri: g.action.bri }),
          }
        } else {
          const l = await bridge.light(hit.id)
          isOn = l?.state.on === true
          verifiedState = {
            ...(l === null ? {} : { on: l.state.on }),
            ...(l?.state.bri === undefined ? {} : { bri: l.state.bri }),
          }
        }
        const verified = body.on === undefined || isOn === body.on
        ctx.log.info({ kind: hit.kind, verified }, 'lights set')
        await refresh(ctx)
        return {
          ok: verified,
          target: hit.name,
          type: hit.kind,
          requested,
          verified_state: verifiedState,
          ...(verified ? {} : { error: 'Bridge accepted the command but state did not change' }),
        }
      }),

      implement(mood, async ({ description }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const reply = await ctx.ai.askJson(MoodReply, {
          model: 'claude-sonnet-5-5',
          effort: 'low',
          maxTokens: 4_000,
          system: moodSystem(moodLights(groups, lights)),
          messages: [{ role: 'user', content: description }],
        })
        let changed = 0
        let skipped = 0
        for (const x of reply.output.lights) {
          const light = lights[x.id]
          if (light === undefined || light.state.reachable === false) {
            skipped++
            continue
          }
          const kind = kindOf(light)
          const state: Record<string, unknown> = { transitiontime: 4 }
          if (x.on !== null) state.on = x.on
          if (x.on !== false) {
            if (x.bri !== null) state.bri = Math.max(1, Math.min(254, Math.round(x.bri)))
            const [cx, cy] = x.xy ?? []
            const unit = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10_000) / 10_000
            if (cx !== undefined && cy !== undefined && x.xy?.length === 2 && kind === 'color') {
              state.xy = [unit(cx), unit(cy)]
            } else if (x.ct !== null && kind !== 'dimmable') {
              state.ct = Math.max(153, Math.min(500, Math.round(x.ct)))
            }
          }
          await bridge.put(`/lights/${x.id}/state`, state)
          changed++
        }
        ctx.log.info({ changed, skipped, usd: reply.usd }, 'mood applied')
        await refresh(ctx)
        return {
          ok: changed > 0,
          result: reply.output.summary,
          lights_changed: changed,
          skipped_unreachable: skipped,
          ...(changed > 0 ? {} : { error: 'No reachable lights were changed' }),
        }
      }),

      implement(dashboard, (_input, ctx) => current(ctx)),

      implement(apply, async ({ kind, id, on, bri, hue, sat, ct, scene }, ctx) => {
        const bridge = await bridgeFor(ctx)
        const body: Record<string, unknown> = {}
        if (scene !== undefined) {
          if (kind !== 'room')
            throw new ActionError('not_a_room', 'Scenes apply to rooms, not single lights')
          body.scene = scene
        }
        if (on !== undefined) body.on = on
        if (bri !== undefined) body.bri = bri
        if (hue !== undefined) body.hue = hue
        if (sat !== undefined) body.sat = sat
        if (ct !== undefined) body.ct = ct
        if (Object.keys(body).length === 0)
          throw new ActionError('nothing_to_change', 'Nothing to change')
        // A colour or brightness turns the light on, as the bridge expects.
        if (body.on === undefined && body.scene === undefined) body.on = true
        const path = kind === 'room' ? `/groups/${id}/action` : `/lights/${id}/state`
        const error = await bridge.put(path, body)
        if (error !== null) throw new ActionError('bridge_refused', error, 422)
        return await refresh(ctx)
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'hue.poll',
        description:
          'Reads the lights every 10 seconds; in write mode, keeps on-for times and alerts.',
        schedule: '*/10 * * * * *',
        catchUp: false,
        quiet: true,
        timeoutMs: 60_000,
        run: async (ctx) => {
          await refresh(ctx)
        },
      }),
    ],
    commands: [
      defineCommand({
        command: 'hue',
        description: 'on | off | <scene>: the lights',
        run: async (arg, ctx) => {
          const a = arg.trim()
          const bridge = await bridgeFor(ctx)
          if (a === '') {
            const names = [...new Set(Object.values(await bridge.scenes()).map((s) => s.name))]
            return {
              text: 'Usage: /hue on | off | <scene name>',
              buttons: [
                [
                  { text: 'On', command: '/hue on' },
                  { text: 'Off', command: '/hue off' },
                ],
                ...names
                  .slice(0, SCENE_BUTTONS)
                  .map((n) => [{ text: n, command: fitCommand(`/hue ${n}`) }]),
              ],
            }
          }
          if (/^(on|off)$/i.test(a)) {
            const error = await bridge.put('/groups/0/action', { on: /^on$/i.test(a) })
            await refresh(ctx)
            return { text: error === null ? `💡 Lights ${a.toLowerCase()}` : `Hue error: ${error}` }
          }
          const found = findSceneByName(await bridge.scenes(), a)
          if (found === null) return { text: `No scene matching "${a}"` }
          const [id, s] = found
          const error = await bridge.put(`/groups/${s.group ?? '0'}/action`, { scene: id })
          await refresh(ctx)
          return { text: error === null ? `💡 Scene "${s.name}" activated` : `Hue error: ${error}` }
        },
      }),
    ],
    alerts: [onTooLong],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default huePlugin()
