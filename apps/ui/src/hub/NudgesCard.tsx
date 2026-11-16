// The hub's Nudges card (#490, ADR-0033): each nudge's switch, budget share, lock and room, and
// whether the lock may run. A change saves at once, as `cli masters set` and `cli nudges` do. The
// card never sets a `may`: a lock runs only once the owner makes its action Auto under Portal
// masters. A want's time stays there.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ownerOf } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Card, Toggle } from '@silas/ui'
import { useState } from 'react'
import type { z } from 'zod'
import {
  ChoicesOutput,
  coreKey,
  MastersView,
  MasterView,
  NudgesView,
  PortalSwitches,
  useCoreGet,
  type NudgeView,
} from './api.ts'
import styles from './Hub.module.css'

const NUDGES = '/v1/nudges'
const MASTERS = '/v1/masters'
/** The room choice: the lights portal's rooms and zones, by bridge id; only the id is saved. */
const ROOMS = 'hue.rooms'
const MAY_TEXT = { auto: 'Auto', ask: 'Ask', never: 'Never' } as const
type Choice = z.output<typeof ChoicesOutput>['output']['choices'][number]

/** A whole number from `min` to `max`, or undefined. */
const whole = (min: number, max: number) => (t: string) => {
  const n = Number(t)
  return t !== '' && Number.isInteger(n) && n >= min && n <= max ? n : undefined
}

/** A link to the Portal masters card, where wants and `may` are set. */
function MastersLink() {
  return (
    <a
      href="#assistant"
      onClick={(e) => {
        e.preventDefault()
        document
          .querySelector('section[aria-label="Portal masters"]')
          ?.scrollIntoView({ behavior: 'smooth' })
      }}
    >
      Portal masters
    </a>
  )
}

export function NudgesCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const view = useCoreGet(NUDGES, NudgesView)
  const masters = useCoreGet(MASTERS, MastersView)
  const switches = useCoreGet('/v1/plugins/switches', PortalSwitches)
  const settings = view.data?.settings
  const lightsId = settings === undefined ? undefined : ownerOf(settings.lockAction)
  const portal = (id: string) => switches.data?.plugins.find((p) => p.id === id)
  const lights = lightsId === undefined ? undefined : portal(lightsId)
  const lightsOn = lights?.running === true
  const rooms = useQuery<z.output<typeof ChoicesOutput>, CoreError>({
    queryKey: coreKey(`/v1/actions/${ROOMS}#choices`),
    queryFn: ({ signal }) =>
      client.request('POST', `/v1/actions/${ROOMS}`, ChoicesOutput, { body: {}, signal }),
    enabled: lightsOn,
  })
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
  const may = masters.data?.masters
    .find((m) => m.id === lightsId)
    ?.may.find((a) => a.action === settings?.lockAction)?.may
  return (
    <Card title="Nudges" accent="warn">
      <p className={styles.muted}>
        A nudge starts at its portal’s goal time, set under <MastersLink />. A lock holds a room’s
        lights until the goal is met. Every nudge and every lock starts off.
      </p>
      {view.error !== null && <p className={styles.error}>{view.error.message}</p>}
      {view.data?.nudges.length === 0 && <p className={styles.muted}>No portal has a nudge.</p>}
      {view.data?.nudges.map((n) => (
        <NudgeRow
          key={n.name}
          n={n}
          portalName={portal(n.portal)?.name ?? n.portal}
          lightsOn={lightsOn}
          rooms={rooms.data?.output.choices ?? []}
          disabled={saveNudge.isPending}
          onSave={(change) => {
            saveNudge.mutate({ n, change })
          }}
        />
      ))}
      {switches.data !== undefined && lightsId !== undefined && !lightsOn && (
        <p className={styles.setup}>
          The {lights?.name ?? lightsId} portal is off, so the locks and their rooms wait until it
          is on again (the Widgets page).
        </p>
      )}
      {rooms.error !== null && (
        <p className={styles.error}>Rooms can’t be read: {rooms.error.message}</p>
      )}
      {settings !== undefined && masters.data !== undefined && (
        <p className={may === 'auto' ? styles.muted : styles.setup}>
          {may === undefined ? (
            <>
              <code>{settings.lockAction}</code> isn’t a running portal’s action, so no lock runs.
            </>
          ) : (
            <>
              A lock runs only while <code>{settings.lockAction}</code> is Auto under{' '}
              <MastersLink />: it is {MAY_TEXT[may]} now.
            </>
          )}
        </p>
      )}
      {saveNudge.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {saveNudge.error.message}
        </p>
      )}
    </Card>
  )
}

/**
 * One nudge: its switch, share and time, and with a lock step its lock and room. One row per
 * nudge, so tracking (#146) can add a history line under it.
 */
function NudgeRow(props: {
  n: NudgeView
  portalName: string
  lightsOn: boolean
  rooms: readonly Choice[]
  disabled: boolean
  onSave: (change: object) => void
}) {
  const { n, rooms, onSave } = props
  const lockOff = props.disabled || !props.lightsOn
  const room = n.lock.room
  return (
    <div className={styles.group} role="group" aria-label={n.title}>
      <div className={styles.groupHead}>
        <b>{n.title}</b>
        <span className={styles.muted}>{props.portalName}</span>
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
          On
        </label>
        <Field
          key={String(n.share)}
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
      <p className={styles.muted}>
        {n.next === null
          ? 'No time set: set it under Portal masters.'
          : `Starts at ${n.next.time}${n.on ? `, next on ${n.next.day}` : ''}; the time is set under Portal masters.`}
      </p>
      {n.lockStep && (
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
    </div>
  )
}

/**
 * One input, saved once when it loses focus (Enter leaves it): `parse` gives the value, or
 * undefined to put the saved one back. The same value as saved sends nothing.
 */
function Field<T>(props: {
  label: string
  type: 'number' | 'time' | 'color'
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
