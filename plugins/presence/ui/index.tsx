// Presence's widget (#508): home or away and since when, the pause switch, the owner's places
// (#509), what is kept (counts and times from presence.kept, and the arrivals and departures, a
// place's by its label from presence.places) and "Delete everything" behind a confirmation. Find
// My (O45): the Items card (the phone and the items, ./items.tsx) and the Apple card (the two
// sign-ins, ./apple.tsx), whose steps open each other's parts. No device address, shared
// location or coordinate is ever here: the portal's answers hold none.
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  Toggle,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  forget,
  kept,
  places,
  setPaused,
  status,
  updated,
  type Kept,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AppleCard, useAppleSteps } from './apple.tsx'
import { ItemsCard } from './items.tsx'
import { PlacesCard } from './places.tsx'

const line: CSSProperties = { margin: '0 0 8px', color: 'var(--wb-text-secondary)' }
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }

function compactOf(
  data: Status | undefined,
  offline: boolean,
  time: (at: string) => string,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) return { value: '--', state: 'Loading', tone: 'neutral' }
  if (data.setup !== null) {
    return {
      value: '--',
      state: COMPACT_STATE_TEXT.needsSetup,
      tone: COMPACT_STATE_TONE.needsSetup,
    }
  }
  if (data.paused) return { value: '--', state: 'Paused', tone: 'neutral' }
  if (data.since === null) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  return {
    value: data.home ? 'Home' : 'Away',
    state: `since ${time(data.since)}`,
    tone: data.home ? 'good' : 'neutral',
  }
}

/** How a kept arrival or departure reads; a place's by its label, or "a place" once it's gone. */
function changeText(r: Kept['recent'][number], labels: ReadonlyMap<string, string>): string {
  const place = (r.placeId === null ? undefined : labels.get(r.placeId)) ?? 'a place'
  if (r.kind === 'atPlace') return `At ${place}`
  if (r.kind === 'leftPlace') return `Left ${place}`
  return r.kind === 'arrived' ? 'Arrived' : 'Left'
}

function heldLine(what: string, held: Kept['sightings'], time: (at: string) => string): string {
  if (held.count === 0 || held.oldest === null || held.newest === null) return `${what}: none.`
  return `${what}: ${String(held.count)}, ${time(held.oldest)} to ${time(held.newest)}.`
}

export default function PresenceWidget() {
  const offline = useConnection() === 'offline'
  const timeZone = useOwner()?.timeZone
  const now = useQuery(status, {}, { refreshOn: [updated] })
  const held = useQuery(kept, {}, { refreshOn: [updated] })
  const named = useQuery(places, {})
  const labels = new Map((named.data?.places ?? []).map((p) => [p.id, p.label]))
  const refresh = { invalidates: [status, kept] }
  const pause = useAction(setPaused, refresh)
  const wipe = useAction(forget, refresh)
  const [confirming, setConfirming] = useState(false)
  const steps = useAppleSteps()
  // The latest change's failure only (#922): a line from an earlier one goes once a later
  // change, of any kind, has been made.
  const failed = [pause, wipe].reduce((a, b) => (b.submittedAt > a.submittedAt ? b : a)).error

  const time = (at: string) =>
    new Date(at).toLocaleString(undefined, {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
    })
  const data = now.data
  // The header's status line, in the compact line's own words: "Home since Thu 9:45 PM",
  // "Paused", or the shared words for offline, needs setup and no data yet (#854).
  const glance = compactOf(data, offline, time)
  const headline =
    data === undefined && !offline ? undefined : glance.value === '--' ? (
      glance.state
    ) : (
      <>
        {glance.value} {glance.state}
      </>
    )

  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      subtitle={headline}
      compact={glance}
      width={300}
      actions={
        <StaleBadge
          updatedAt={now.dataUpdatedAt > 0 ? new Date(now.dataUpdatedAt) : null}
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      <Card title="Now">
        {data === undefined ? (
          <p style={line}>Loading…</p>
        ) : data.setup !== null ? (
          <p style={line}>{data.setup}</p>
        ) : (
          <p style={line} data-testid="presence-now">
            {data.since === null
              ? 'Not seen yet.'
              : `${data.home ? 'Home' : 'Away'} since ${time(data.since)}.`}{' '}
            {data.paused ? 'Paused: nothing is looked for or kept.' : null}
          </p>
        )}
        <p style={{ ...row, margin: 0 }}>
          <span style={{ flex: 1 }}>Paused</span>
          <Toggle
            checked={data?.paused === true}
            label="Paused"
            disabled={data === undefined || offline || pause.isPending}
            onChange={(next) => {
              pause.mutate({ paused: next })
            }}
          />
        </p>
        {data === undefined ? null : (
          <p style={{ ...line, marginTop: 8 }}>
            Away after {String(data.awayAfterMinutes)} minutes with no sighting.
          </p>
        )}
      </Card>
      {failed === null ? null : (
        <p role="alert" style={{ ...line, color: 'var(--wb-tone-warn-to)' }}>
          That didn&apos;t work: {failed.message}
        </p>
      )}
      <ItemsCard offline={offline} steps={steps} />
      <PlacesCard offline={offline} />
      <AppleCard offline={offline} steps={steps} />
      <Card title="What is kept">
        {held.data === undefined ? (
          <p style={line}>Loading…</p>
        ) : (
          <>
            <p style={line}>{heldLine('Sightings (a day at most)', held.data.sightings, time)}</p>
            <p style={line}>{heldLine('Arrivals and departures', held.data.changes, time)}</p>
            <p style={line}>
              {heldLine('Last shared location (a day at most)', held.data.fix, time)}
            </p>
            <p style={line}>
              {heldLine("Items' last reports (a day at most)", held.data.itemReports, time)}
            </p>
            <p style={line}>
              {heldLine("Items' arrivals and departures", held.data.itemChanges, time)}
            </p>
            {held.data.recent.length === 0 ? null : (
              <ul data-testid="presence-recent" style={{ ...line, paddingLeft: 18 }}>
                {held.data.recent.map((r) => (
                  <li key={`${r.kind}-${r.at}`}>
                    {changeText(r, labels)} {time(r.at)}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {confirming ? (
          <div role="alertdialog" aria-label="Delete everything" aria-describedby="presence-why">
            <p id="presence-why" style={line}>
              Every sighting, arrival and departure goes. The devices and settings stay.
            </p>
            <div style={row}>
              <Button
                disabled={wipe.isPending || offline}
                onClick={() => {
                  wipe.mutate(
                    {},
                    {
                      onSettled: () => {
                        setConfirming(false)
                      },
                    },
                  )
                }}
              >
                Delete everything
              </Button>
              <Button
                autoFocus
                onClick={() => {
                  setConfirming(false)
                }}
              >
                Keep
              </Button>
            </div>
          </div>
        ) : (
          <Button
            disabled={offline}
            onClick={() => {
              setConfirming(true)
            }}
          >
            Delete everything
          </Button>
        )}
      </Card>
    </WidgetFrame>
  )
}
