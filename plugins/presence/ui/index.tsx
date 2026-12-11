// Presence's body (O46, ADR-0087; docs/design/v1-screens.md section 10): close to the Find My
// app's list, in one column. Now: HOME or AWAY and since when, or "Find my phone" while no device
// is named (./now.tsx, ./search.tsx). Devices: the owner's Apple devices with Sound and Map, and
// Apple: the one sign-in (./apple.tsx). What is kept: a closed fold (./kept.tsx). It reads
// presence.status on open and on presence.updated, and the device list on open and on Refresh;
// nothing runs on a timer but the search's own steps while a search is on. It offers no
// automation, nudge, reminder or alert.
import { useConnection, useQuery } from '@silas/sdk/react'
import {
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState } from 'react'
import { status, updated, type Status } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AppleCard, DevicesCard, useDeviceList } from './apple.tsx'
import { KeptCard } from './kept.tsx'
import { isSetUp, NowCard } from './now.tsx'
import { Failure, useTimes } from './shared.tsx'

/**
 * The compact tile's and the rail row's words: Home or Away and since when; paused, "Paused";
 * while no device is named, "Find my phone". Nothing in a warning tone.
 */
export function compactOf(
  data: Status | undefined,
  offline: boolean,
  time: (at: string) => string,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) return { value: '--', state: 'Loading', tone: 'neutral' }
  if (data.paused) return { value: '--', state: 'Paused', tone: 'neutral' }
  if (!isSetUp(data)) return { value: '--', state: 'Find my phone', tone: 'neutral' }
  if (data.since === null) return { value: '--', state: 'Looking', tone: 'neutral' }
  return {
    value: data.home ? 'Home' : 'Away',
    state: `since ${time(data.since)}`,
    tone: data.home ? 'good' : 'neutral',
  }
}

export default function PresenceWidget() {
  const offline = useConnection() === 'offline'
  const { when } = useTimes()
  // Read again at the owner's midnight too, so "since 6:12 PM" gains its weekday once that is
  // yesterday: nothing else draws the body again overnight.
  const now = useQuery(status, {}, { refreshOn: [updated], refreshOnDayTurn: true })
  const data = now.data
  // No helper in this build (a dev run), learnt from a sign-in step or the list's answer: the
  // Apple row is one line, and there is no form.
  const [formNoHelper, setFormNoHelper] = useState(false)
  const devices = useDeviceList(data, formNoHelper)
  const noHelper = formNoHelper || devices.noHelper
  const reread = () => {
    void now.refetch()
  }
  const onNoHelper = () => {
    setFormNoHelper(true)
  }

  // The header's status line, in the compact line's own words: "Home since 6:12 PM", "Paused",
  // "Find my phone", or the shared words for offline and no data yet (#854).
  const glance = compactOf(data, offline, when)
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
      width={340}
      actions={
        <StaleBadge
          updatedAt={now.dataUpdatedAt > 0 ? new Date(now.dataUpdatedAt) : null}
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      {/* The status read failed and nothing was read before: core's one line, not "Loading…". */}
      {now.error !== null && data === undefined && !offline ? (
        <Failure testId="presence-failed">{now.error.message}</Failure>
      ) : (
        <>
          <NowCard data={data} at={now.dataUpdatedAt} offline={offline} reread={reread} />
          <DevicesCard data={data} offline={offline} devices={devices} noHelper={noHelper} />
          <AppleCard
            data={data}
            offline={offline}
            noHelper={noHelper}
            onNoHelper={onNoHelper}
            reread={reread}
          />
          <KeptCard data={data} offline={offline} />
        </>
      )}
    </WidgetFrame>
  )
}
