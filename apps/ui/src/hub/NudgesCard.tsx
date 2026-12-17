// The hub's Nudges card (#490, ADR-0033): each nudge's switch, budget share, lock and room, the
// nudge settings, whether the lock may run, and the kill switch that ends every lock. A change
// saves at once, as `cli masters set` and `cli nudges` do. The card never sets a `may`: a lock
// runs only once the owner makes its action Auto on its portal's page, where a want's time is set.
// The rows are each portal's own page's (#616); the Alerts page keeps the settings for every
// portal (#1440), beside what else Silas sends on Telegram.
// Each tracked nudge shows its last 14 days (#146): its outcomes and its held days, counts only.
// A nudge with a voice step (#495) picks a saying from the say action's portal, by id, and says
// "Voice off" with the one step that turns it on.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ownerOf } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Swatches, Toggle } from '@silas/ui'
import { useState } from 'react'
import type { z } from 'zod'
import {
  ChoicesOutput,
  coreKey,
  MastersView,
  MasterView,
  NudgeSettings,
  NudgesView,
  NudgeStatsView,
  PortalStates,
  PortalSwitches,
  ReleasedOutput,
  useCoreGet,
  type NudgeView,
} from './api.ts'
import styles from './Hub.module.css'
import { actionWords } from './PortalParts.tsx'
import { useRefusals } from './refusals.ts'
import { portalHref } from './route.ts'

const NUDGES = '/v1/nudges'
/** The tracked runs of the last 14 days, today included, per nudge. */
const LAST_14 = '/v1/nudges/stats?days=14'
const MASTERS = '/v1/masters'
/** An action's label from /v1/masters (#812), so this card names it as its may row does. */
const labelOf = (
  masters: { masters: readonly MasterView[] } | undefined,
  action: string,
): string | undefined =>
  masters?.masters.flatMap((m) => m.may).find((a) => a.action === action)?.label
/** The room choice: the lights portal's rooms and zones, by bridge id; only the id is saved. */
const ROOMS = 'hue.rooms'
const MAY_TEXT = { auto: 'Auto', ask: 'Ask', never: 'Never' } as const
type Choice = z.output<typeof ChoicesOutput>['output']['choices'][number]
/** Saves a settings change; answers whether core took it. */
type Save = (body: Partial<NudgeSettings>) => Promise<boolean>

/** A whole number from `min` to `max`, or undefined. */
const whole = (min: number, max: number) => (t: string) => {
  const n = Number(t)
  return t !== '' && Number.isInteger(n) && n >= min && n <= max ? n : undefined
}
/** The lock's light colours, red (core's default) first: the light a lock holds a room in. */
const LOCK_COLOURS = [
  ['Red', '#ff0000'],
  ['Orange', '#ff8000'],
  ['Yellow', '#ffd000'],
  ['Green', '#00ff40'],
  ['Blue', '#0040ff'],
  ['Purple', '#8000ff'],
  ['White', '#ffffff'],
] as const

/**
 * What the nudge rows and the settings read and save, shared by the card and a portal's page.
 * `shows` picks the nudges the caller shows as rows: the card shows none.
 */
function useNudges(shows: (n: NudgeView) => boolean) {
  const client = useCore()
  const queryClient = useQueryClient()
  const view = useCoreGet(NUDGES, NudgesView)
  const masters = useCoreGet(MASTERS, MastersView)
  const switches = useCoreGet('/v1/plugins/switches', PortalSwitches)
  const stats = useCoreGet(LAST_14, NudgeStatsView)
  const settings = view.data?.settings
  const shown = (view.data?.nudges ?? []).filter(shows)
  const lightsId = settings === undefined ? undefined : ownerOf(settings.lockAction)
  const portal = (id: string) => switches.data?.plugins.find((p) => p.id === id)
  const lights = lightsId === undefined ? undefined : portal(lightsId)
  const lightsOn = lights?.running === true
  // Whether the lights portal is set up, as the Portals page reads it (#1498). A status that
  // can't be read (an older core) leaves the rooms to be read as before.
  const statuses = useCoreGet('/v1/portals/status', PortalStates)
  const statusRead = statuses.data !== undefined || statuses.error !== null
  const lightsNeedsSetup =
    lightsOn &&
    statuses.data?.portals.find((s) => s.id === lightsId)?.status.state === 'needs-setup'
  // Read only while a shown nudge has a lock step, the one step that needs a room, and the lights
  // are set up: the Silas page's card shows no row, and a home with no bridge stored answers 503
  // (#1275), so nothing is asked until the status says it can answer (#1498).
  const rooms = useQuery<z.output<typeof ChoicesOutput>, CoreError>({
    queryKey: coreKey(`/v1/actions/${ROOMS}#choices`),
    queryFn: ({ signal }) =>
      client.request('POST', `/v1/actions/${ROOMS}`, ChoicesOutput, { body: {}, signal }),
    enabled: lightsOn && statusRead && !lightsNeedsSetup && shown.some((n) => n.lockStep),
  })
  // The voice step (#495): the say action's portal lists its sayings as `<portal>.sayings`
  // (`echo.sayings`), read only while that portal runs and a shown nudge has a voice step.
  const sayId = settings === undefined ? undefined : ownerOf(settings.sayAction)
  const sayPortal = sayId === undefined ? undefined : portal(sayId)
  const anyVoice = shown.some((n) => n.voiceStep)
  const sayings = useQuery<z.output<typeof ChoicesOutput>, CoreError>({
    queryKey: coreKey(`/v1/actions/${sayId ?? ''}.sayings#choices`),
    queryFn: ({ signal }) =>
      client.request('POST', `/v1/actions/${sayId ?? ''}.sayings`, ChoicesOutput, {
        body: {},
        signal,
      }),
    enabled: sayPortal?.running === true && anyVoice,
  })
  const voice: Voice = {
    action: settings?.sayAction ?? '',
    portal: sayPortal === undefined ? null : { name: sayPortal.name, on: sayPortal.running },
    may: masters.data?.masters
      .find((m) => m.id === sayId)
      ?.may.find((a) => a.action === settings?.sayAction)?.may,
    label: labelOf(masters.data, settings?.sayAction ?? ''),
    choices: sayings.data?.output.choices ?? [],
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(NUDGES) })
  const saveNudge = useMutation<MasterView, CoreError, { n: NudgeView; change: object }>({
    mutationFn: ({ n, change }) =>
      client.request('PATCH', `${MASTERS}/${encodeURIComponent(n.portal)}`, MasterView, {
        body: { nudges: { [n.name]: change } },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: coreKey(MASTERS) })
      await refresh()
    },
  })
  const saveSettings = useMutation<NudgeSettings, CoreError, Partial<NudgeSettings>>({
    mutationFn: (body) => client.request('PATCH', `${NUDGES}/settings`, NudgeSettings, { body }),
    onSuccess: refresh,
  })
  const may = masters.data?.masters
    .find((m) => m.id === lightsId)
    ?.may.find((a) => a.action === settings?.lockAction)?.may
  return {
    view,
    masters,
    switches,
    stats,
    settings,
    shown,
    lightsId,
    lights,
    lightsOn,
    lightsNeedsSetup,
    rooms,
    sayings,
    voice,
    refresh,
    saveNudge,
    saveSettings,
    may,
    portal,
  }
}

/**
 * The nudge rows (#490): every portal's, or one portal's on its own page (#616), each with its
 * switch, lock, room, voice step and last 14 days, and the lines that say why a lock waits.
 */
export function NudgeRows({ portal: only }: { portal?: string }) {
  const {
    view,
    stats,
    lights,
    lightsId,
    lightsOn,
    lightsNeedsSetup,
    rooms,
    sayings,
    voice,
    saveNudge,
    portal,
    switches,
    shown: nudges,
  } = useNudges((n) => only === undefined || n.portal === only)
  // Each refused field starts over from the saved value, and only that one (refusals.ts).
  const { tries, refused } = useRefusals()
  return (
    <>
      {view.error !== null && <p className={styles.error}>{view.error.message}</p>}
      {only !== undefined && view.isPending && <p className={styles.muted}>Loading…</p>}
      {view.data !== undefined && nudges.length === 0 && (
        <p className={styles.muted}>
          {only === undefined ? 'No portal has a nudge.' : 'This portal has no nudges.'}
        </p>
      )}
      {nudges.map((n) => (
        <NudgeRow
          key={n.name}
          n={n}
          // On a portal's own page its name would only repeat the page's.
          portalName={only === undefined ? (portal(n.portal)?.name ?? n.portal) : null}
          last14={
            stats.data === undefined ? null : stats.data.nudges.find((s) => s.name === n.name)
          }
          lightsOn={lightsOn}
          lightsSetup={
            lightsNeedsSetup
              ? `Locks need ${lights?.name ?? lightsId ?? 'the lights'} set up.`
              : null
          }
          rooms={rooms.data?.output.choices ?? []}
          voice={voice}
          disabled={saveNudge.isPending}
          tries={tries}
          onSave={(change) => {
            saveNudge.mutate(
              { n, change },
              {
                onError: () => {
                  refused(...Object.keys(change).map((field) => `${n.name}.${field}`))
                },
              },
            )
          }}
        />
      ))}
      {(only === undefined || nudges.some((n) => n.lockStep)) &&
        switches.data !== undefined &&
        lightsId !== undefined &&
        !lightsOn && (
          <p className={styles.setup}>
            The {lights?.name ?? lightsId} portal is off, so the locks, their rooms and Release
            every lock wait until it is on again (the Portals page).
          </p>
        )}
      {/* Only where a nudge here needs them; the lights portal's own page says why. */}
      {rooms.error !== null && nudges.some((n) => n.lockStep) && (
        <p className={styles.setup} title={rooms.error.message}>
          Rooms can’t be read yet: see{' '}
          <PageLink id={lightsId ?? ''} name={lights?.name ?? lightsId ?? ''} />.
        </p>
      )}
      {sayings.error !== null && nudges.some((n) => n.voiceStep) && (
        <p className={styles.setup} title={sayings.error.message}>
          Sayings can’t be read yet: see{' '}
          <PageLink id={ownerOf(voice.action)} name={voice.portal?.name ?? voice.action} />.
        </p>
      )}
      {saveNudge.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {saveNudge.error.message}
        </p>
      )}
    </>
  )
}

/** "the <name> page": a portal's own page (#616), where its goals and `may` are set. */
function PageLink({ id, name }: { id: string; name: string }) {
  return (
    <a className={styles.link} href={portalHref(id, location.hash)}>
      the {name} page
    </a>
  )
}

export function NudgesCard() {
  // The card shows no nudge's row, so it reads no rooms or sayings for one.
  const { masters, settings, refresh, saveSettings, may, portal, lightsId, lights } = useNudges(
    () => false,
  )
  const named = (action: string) => actionWords(action, labelOf(masters.data, action))
  return (
    <Card title="Nudges, for every portal">
      <p className={styles.muted}>
        A nudge starts at a goal’s time, or when something happens in its portal. A lock holds a
        room’s lights until the goal is met. Every nudge and every lock starts off: each one’s
        switch, lock and room are on its portal’s page.
      </p>
      {settings !== undefined && masters.data !== undefined && (
        <p className={may === 'auto' ? styles.muted : styles.setup}>
          {/* /v1/masters lists running portals only: an off lights portal has no `may` (#811). */}
          {may === undefined && lights !== undefined && !lights.running ? (
            <>The {lights.name} portal is off, so no lock runs.</>
          ) : may === undefined ? (
            <>
              <code>{settings.lockAction}</code> isn’t a running portal’s action, so no lock runs.
            </>
          ) : (
            <>
              A lock runs only while “{named(settings.lockAction)}” is Auto on{' '}
              <PageLink id={lightsId ?? ''} name={lights?.name ?? lightsId ?? ''} />: it is{' '}
              {MAY_TEXT[may]} now.
            </>
          )}
        </p>
      )}
      {settings !== undefined && (
        <SettingsFields
          settings={settings}
          disabled={saveSettings.isPending}
          onSave={(body) =>
            saveSettings.mutateAsync(body).then(
              () => true,
              () => false,
            )
          }
        />
      )}
      {saveSettings.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {saveSettings.error.message}
        </p>
      )}
      {settings !== undefined && (
        <ReleaseLocks
          action={settings.unlockAllAction}
          disabled={portal(ownerOf(settings.unlockAllAction))?.running !== true}
          onDone={refresh}
        />
      )}
    </Card>
  )
}

type Last14 = NudgeStatsView['nudges'][number] | undefined

/** The voice step's action, its portal (null when not compiled in), its `may` and the sayings. */
interface Voice {
  action: string
  portal: { name: string; on: boolean } | null
  may: keyof typeof MAY_TEXT | undefined
  /** The action's label (#812), as its may row shows it. */
  label: string | undefined
  choices: readonly Choice[]
}

/** Whether a nudge's voice step speaks, or the one step that turns it on (#495). */
function VoiceLine(props: { voice: Voice; saying: string | null }) {
  const { voice } = props
  if (voice.portal?.on !== true) {
    return (
      <p className={styles.setup}>
        Voice off: switch the {voice.portal?.name ?? voice.action} portal on (the Portals page).
      </p>
    )
  }
  if (props.saying === null) return <p className={styles.setup}>Voice off: pick a saying.</p>
  if (voice.may !== 'auto') {
    return (
      <p className={styles.setup}>
        Voice off: make “{actionWords(voice.action, voice.label)}” Auto on{' '}
        <PageLink id={ownerOf(voice.action)} name={voice.portal.name} />.
      </p>
    )
  }
  return <p className={styles.muted}>Voice on: the saying is said at its step.</p>
}

/** "Last 14 days: 9 acted, 1 snoozed, 2 held", or that none was tracked. */
function last14Line(s: Last14): string {
  const counts = [...Object.entries(s?.outcomes ?? {}), ['held', heldOf(s)] as const]
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${String(n)} ${k}`)
  return `Last 14 days: ${counts.length === 0 ? 'nothing tracked' : counts.join(', ')}`
}
const heldOf = (s: Last14): number => Object.values(s?.held ?? {}).reduce((a, b) => a + b, 0)

/**
 * What starts a nudge (#1275). Only a nudge that starts at a goal's time points to Goals and
 * times (`elsewhere`: on its portal's page, not this one); any other its portal starts itself, on
 * a cue or an event, and says so in its own line, or shows nothing without one.
 */
function startLine(n: NudgeView, elsewhere: boolean): string | null {
  if (!n.startsAtGoal) return n.description.trim() === '' ? null : n.description
  if (n.next === null) {
    return `No time set: set it under Goals and times${elsewhere ? ' on its page' : ''}.`
  }
  const next = n.on ? `, next on ${n.next.day}` : ''
  return `Starts at ${n.next.time}${next}; the time is set under Goals and times.`
}

/**
 * One nudge: its switch, share and time, and with a lock step its lock and room; under it, its
 * last 14 days (#146) once the stats came (null before, or when they can't be read).
 */
function NudgeRow(props: {
  n: NudgeView
  /** Its portal's name, or null on that portal's own page. */
  portalName: string | null
  last14: Last14 | null
  lightsOn: boolean
  /** While the lights portal needs setup, the one line that stands for the lock and its room. */
  lightsSetup: string | null
  rooms: readonly Choice[]
  voice: Voice
  disabled: boolean
  /** A field's refusals (refusals.ts), by `<nudge>.<field>`: a new count starts it over. */
  tries: (field: string) => string
  onSave: (change: object) => void
}) {
  const { n, rooms, voice, onSave } = props
  const lockOff = props.disabled || !props.lightsOn
  const room = n.lock.room
  const saying = n.saying
  const start = startLine(n, props.portalName !== null)
  return (
    <div className={styles.group} role="group" aria-label={n.title}>
      <div className={styles.groupHead}>
        <b>{n.title}</b>
        {props.portalName !== null && <span className={styles.muted}>{props.portalName}</span>}
      </div>
      <div className={styles.row}>
        <label className={styles.line}>
          <Toggle
            checked={n.on}
            label={`${n.title} nudge`}
            disabled={props.disabled}
            onChange={(on) => {
              onSave({ on })
            }}
          />
          Nudge me
        </label>
        <Field
          key={`${String(n.share)}:${props.tries(`${n.name}.share`)}`}
          label="Budget share (%)"
          type="number"
          value={n.share === null ? '' : String(Math.round(n.share * 100))}
          placeholder="The portal’s own"
          parse={(t) => (t === '' ? null : whole(0, 100)(t))}
          onSave={(pct) => {
            onSave({ share: pct === null ? null : pct / 100 })
          }}
        />
      </div>
      {props.last14 !== null && <p className={styles.muted}>{last14Line(props.last14)}</p>}
      {start !== null && <p className={styles.muted}>{start}</p>}
      {/* No lock runs and no room can be read until the lights are set up (#1498). */}
      {n.lockStep && props.lightsSetup !== null && (
        <p className={styles.muted}>{props.lightsSetup}</p>
      )}
      {n.lockStep && props.lightsSetup === null && (
        <div className={styles.row}>
          <label className={styles.line}>
            <Toggle
              checked={n.lock.on}
              label={`${n.title} lock`}
              disabled={lockOff}
              onChange={(on) => {
                onSave({ lock: { on } })
              }}
            />
            Lock the lights
          </label>
          <label className={styles.field}>
            Room
            <select
              value={room ?? ''}
              disabled={lockOff}
              onChange={(e) => {
                const id = e.currentTarget.value
                onSave({ lock: { room: id === '' ? null : id } })
              }}
            >
              <option value="">No room</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
              {room !== null && !rooms.some((r) => r.id === room) && (
                <option value={room}>Room {room}</option>
              )}
            </select>
          </label>
        </div>
      )}
      {n.voiceStep && (
        <>
          <div className={styles.row}>
            <label className={styles.field}>
              Saying
              <select
                value={saying ?? ''}
                disabled={props.disabled || voice.portal?.on !== true}
                onChange={(e) => {
                  const id = e.currentTarget.value
                  onSave({ saying: id === '' ? null : id })
                }}
              >
                <option value="">No saying</option>
                {voice.choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
                {saying !== null && !voice.choices.some((c) => c.id === saying) && (
                  <option value={saying}>The chosen saying</option>
                )}
              </select>
            </label>
          </div>
          <VoiceLine voice={voice} saying={saying} />
        </>
      )}
    </div>
  )
}

/** The settings' whole numbers, with core's bounds. */
const NUMBERS = [
  ['daily', 'Most nudges a day', 0, 50],
  ['perPortal', 'Most a day per portal', 0, 50],
  ['snoozeMinutes', 'Snooze minutes', 5, 240],
  ['fadeMinutes', 'Fade minutes', 0, 60],
] as const
/** The lock's action names, saved together: core keeps the lock and its unlock in one portal. */
const ACTIONS = [
  ['lockAction', 'Lock action'],
  ['unlockAction', 'Unlock action'],
  ['unlockAllAction', 'Release-all action'],
] as const

/**
 * The nudge settings (PATCH /v1/nudges/settings): each saves on its own, the actions together.
 * Every field waits while a save runs, so a second change is built on the first.
 */
function SettingsFields(props: { settings: NudgeSettings; disabled: boolean; onSave: Save }) {
  const { settings: s, disabled } = props
  // Each refused field starts over from the saved value, and only that one (refusals.ts).
  const { tries, refused } = useRefusals()
  const onSave = (body: Partial<NudgeSettings>) => {
    void props.onSave(body).then((ok) => {
      if (!ok) refused(...Object.keys(body))
    })
  }
  const [names, setNames] = useState<Partial<Record<(typeof ACTIONS)[number][0], string>>>({})
  const changed = Object.fromEntries(
    ACTIONS.flatMap(([f]) => {
      const v = names[f]?.trim()
      return v === undefined || v === s[f] ? [] : [[f, v]]
    }),
  )
  return (
    <div className={styles.group} role="group" aria-label="Nudge settings">
      <div className={styles.row}>
        {NUMBERS.map(([field, label, min, max]) => (
          <Field
            key={`${field}${String(s[field])}:${tries(field)}`}
            label={label}
            type="number"
            value={String(s[field])}
            parse={whole(min, max)}
            disabled={disabled}
            onSave={(v) => {
              onSave({ [field]: v })
            }}
          />
        ))}
        {/* The lock's colour, saved on a click; a colour set elsewhere shows as one more swatch. */}
        <div className={styles.field}>
          Lock colour
          <Swatches
            className={styles.swatches}
            label="Lock colour"
            value={s.colour}
            options={LOCK_COLOURS}
            disabled={disabled}
            onPick={(c) => {
              onSave({ colour: c })
            }}
          />
        </div>
      </div>
      {/* The action names are set once, if ever: folded away from the everyday settings. */}
      <details>
        <summary>Lock actions</summary>
        <div className={styles.row}>
          {ACTIONS.map(([field, label]) => (
            <label key={field} className={styles.field}>
              {label}
              <input
                value={names[field] ?? s[field]}
                spellCheck={false}
                onChange={(e) => {
                  setNames({ ...names, [field]: e.currentTarget.value })
                }}
              />
            </label>
          ))}
          <div className={styles.actions}>
            <Button
              disabled={disabled || Object.keys(changed).length === 0}
              onClick={() => {
                // The typed names stay until core takes them, so a refused name can be fixed.
                void props.onSave(changed).then((ok) => {
                  if (ok) setNames({})
                })
              }}
            >
              Save actions
            </Button>
          </div>
        </div>
      </details>
    </div>
  )
}

/**
 * One input, saved once when it loses focus (Enter leaves it): `parse` gives the value, or
 * undefined to put the saved one back. The same value as saved sends nothing.
 */
function Field<T>(props: {
  label: string
  type: 'number' | 'time'
  value: string
  placeholder?: string
  disabled?: boolean
  parse: (text: string) => T | undefined
  onSave: (value: T) => void
}) {
  const [text, setText] = useState(props.value)
  const commit = () => {
    const v = props.parse(text.trim())
    if (v === undefined || v === props.parse(props.value)) setText(props.value)
    else props.onSave(v)
  }
  return (
    <label className={styles.field}>
      {props.label}
      <input
        type={props.type}
        value={text}
        disabled={props.disabled === true}
        {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
    </label>
  )
}

/**
 * The kill switch: asks first, then runs the settings' release-all action through core's action
 * route, a chain the owner started, and says how many locks it ended.
 */
function ReleaseLocks(props: { action: string; disabled: boolean; onDone: () => Promise<void> }) {
  const client = useCore()
  const [asking, setAsking] = useState(false)
  const release = useMutation<z.output<typeof ReleasedOutput>, CoreError>({
    mutationFn: () =>
      client.request('POST', `/v1/actions/${encodeURIComponent(props.action)}`, ReleasedOutput, {
        body: {},
      }),
    onSuccess: async () => {
      setAsking(false)
      await props.onDone()
    },
  })
  const n = release.data?.output.released
  return (
    <div className={styles.group}>
      <div className={styles.actions}>
        <Button
          disabled={props.disabled || release.isPending}
          onClick={() => {
            release.reset()
            setAsking(true)
          }}
        >
          Release every lock
        </Button>
        {n !== undefined && (
          <span className={styles.ok} role="status">
            Released {n} {n === 1 ? 'lock' : 'locks'}.
          </span>
        )}
      </div>
      {asking && !props.disabled && (
        <div className={styles.actions} role="group" aria-label="Release every lock?">
          <span>Every locked room goes back to how it was. Release them?</span>
          <Button
            disabled={release.isPending}
            onClick={() => {
              release.mutate()
            }}
          >
            Yes, release them
          </Button>
          <Button
            onClick={() => {
              setAsking(false)
            }}
          >
            Keep them
          </Button>
        </div>
      )}
      {release.error !== null && (
        <p className={styles.error} role="alert">
          Not released: {release.error.message}
        </p>
      )}
    </div>
  )
}
