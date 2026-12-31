// Settings → Devices (#75, ADR-0019): add a Mac (AddMac.tsx), pair a browser with a one-time code,
// see the paired devices, revoke one. Admin only, so the hub's own window shows it; a screen sees "Open this on the
// hub" for the whole page. The code and its link show once, here, until they run out; no QR code
// yet (no small enough library is in the workspace), the link and the code are typed or sent.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { AddMac } from './AddMac.tsx'
import { coreKey, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'
import { short } from './time.ts'

const DEVICES = '/v1/devices'

export const DevicesView = z.object({
  devices: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      pairedAt: z.string(),
      lastUsedAt: z.string().nullable(),
      state: z.enum(['active', 'expired', 'idle']),
      children: z.number(),
    }),
  ),
  screens: z.object({ host: z.string(), port: z.number() }).nullable(),
})

export const PairCode = z.object({
  code: z.string(),
  name: z.string(),
  expiresAt: z.string(),
  link: z.string().nullable(),
})

const STATE: Record<z.output<typeof DevicesView>['devices'][number]['state'], string> = {
  active: '',
  expired: ' · ran out: pair it again',
  idle: ' · unused for 30 days: pair it again',
}

/** "4:59" until the code runs out, then null; the tick that finds it run out is the last. */
function useTimeLeft(until: string | null): string | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (until === null) return
    const end = Date.parse(until)
    const timer = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (t >= end) clearInterval(timer)
    }, 1_000)
    return () => {
      clearInterval(timer)
    }
  }, [until])
  if (until === null) return null
  const left = Math.ceil((Date.parse(until) - now) / 1000)
  if (left <= 0) return null
  return `${String(Math.floor(left / 60))}:${String(left % 60).padStart(2, '0')}`
}

/** What a new Mac is called: "Mac", then "Mac 2". */
export function macName(taken: readonly string[]): string {
  let name = 'Mac'
  for (let n = 2; taken.includes(name); n++) name = `Mac ${String(n)}`
  return name
}

/** How often the list is read while a code waits, so the device shows as it pairs. */
const WAIT_MS = 2_000

/** When a device was paired or last used, in the hub's one short form (time.ts). */
const day = (iso: string | null): string => (iso === null ? 'never' : short(iso))

export function DevicesCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  // The code on show, whether it is for a Mac's app, and the devices there were before it.
  const [made, setMade] = useState<
    (z.output<typeof PairCode> & { mac: boolean; before: readonly string[] }) | null
  >(null)
  const left = useTimeLeft(made?.expiresAt ?? null)
  const list = useCoreGet(DEVICES, DevicesView, left === null ? {} : { refetchMs: WAIT_MS })
  const devices = list.data?.devices ?? []
  const paired =
    made !== null && devices.some((d) => d.name === made.name && !made.before.includes(d.id))
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(DEVICES), exact: true })
  const pair = useMutation<z.output<typeof PairCode>, CoreError, { name: string; mac: boolean }>({
    mutationFn: (device) =>
      client.request('POST', `${DEVICES}/pair`, PairCode, { body: { name: device.name } }),
    onSuccess: (code, { mac }) => {
      setMade({ ...code, mac, before: devices.map((d) => d.id) })
      setName('')
      // The listener may have opened just now: its address shows with the list.
      void refresh()
    },
  })
  const revoke = useMutation<unknown, CoreError, string>({
    mutationFn: (id) =>
      client.request('DELETE', `${DEVICES}/${encodeURIComponent(id)}`, z.unknown()),
    onSuccess: refresh,
  })
  const screens = list.data?.screens ?? null
  return (
    <Card title="Devices">
      <div className={styles.form}>
        <AddMac
          busy={pair.isPending}
          onReady={() => {
            pair.mutate({ name: macName(devices.map((d) => d.name)), mac: true })
          }}
        />
        {made !== null && paired && (
          <p className={styles.ok} role="status">
            {made.name} is paired.
          </p>
        )}
        {made !== null && !paired && left !== null && (
          <div role="status" aria-label="Pairing code">
            <p>
              Code for {made.name}:{' '}
              <strong className={styles.num} style={{ fontSize: 20 }}>
                {made.code}
              </strong>{' '}
              ({left} left, works once)
            </p>
            {made.mac && (
              <p className={styles.hint}>
                On the Mac, sign in to Tailscale with the same account, open Silas Portals and type
                this code. It finds this PC by itself.
              </p>
            )}
            {made.link !== null && (
              <p className={styles.hint}>
                {made.mac ? 'Or, in a browser there, open: ' : 'Or open on the device: '}
                <code>{made.link}</code>
              </p>
            )}
          </div>
        )}
        {made !== null && !paired && left === null && (
          <p className={styles.hint}>That code ran out. Make another one.</p>
        )}
        {screens !== null && (
          <p className={styles.hint}>
            Or a browser on another device: name it here, then open the link there.
          </p>
        )}
        {screens !== null && (
          <form
            className={styles.row}
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim() !== '') pair.mutate({ name: name.trim(), mac: false })
            }}
          >
            <label className={styles.field}>
              Device name
              <input
                value={name}
                maxLength={64}
                placeholder="Laptop"
                onChange={(e) => {
                  setName(e.target.value)
                }}
              />
            </label>
            {/* Its own width, at the field's foot: a row stretches every child otherwise. */}
            <div className={styles.actions} style={{ flex: 'none', alignSelf: 'end' }}>
              <Button type="submit" disabled={pair.isPending || name.trim() === ''}>
                Pair a device
              </Button>
            </div>
          </form>
        )}
        {pair.error !== null && <p className={styles.error}>{pair.error.message}</p>}
        <LoadLine read={list} />
        {list.data?.devices.length === 0 && <p className={styles.hint}>No paired devices.</p>}
        {list.data !== undefined && list.data.devices.length > 0 && (
          <ul className={styles.list} aria-label="Paired devices">
            {list.data.devices.map((d) => (
              <li key={d.id}>
                <span>
                  <strong>{d.name}</strong> · paired {day(d.pairedAt)} · last used{' '}
                  {day(d.lastUsedAt)}
                  {STATE[d.state]}
                </span>{' '}
                <Button
                  disabled={revoke.isPending}
                  onClick={() => {
                    revoke.mutate(d.id)
                  }}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
        {revoke.error !== null && <p className={styles.error}>{revoke.error.message}</p>}
      </div>
    </Card>
  )
}
