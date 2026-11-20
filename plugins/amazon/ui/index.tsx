// Amazon's widget. It loads amazon.status once, then follows amazon.updated live; the
// StaleBadge says when the data is old or core can't be reached.
import { useConnection, useLatest, useQuery } from '@silas/sdk/react'
import { Card, StaleBadge, WidgetFrame } from '@silas/ui'
import { status, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'

export default function Widget() {
  const fetched = useQuery(status, {})
  const live = useLatest(updated)
  const offline = useConnection() === 'offline'
  const data =
    live !== null && (fetched.data === undefined || live.payload.at >= fetched.data.at)
      ? live.payload
      : fetched.data
  return (
    <WidgetFrame
      family="panel"
      title={manifest.name}
      width={300}
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(data.at)}
          staleAfterMs={30 * 60_000}
          offline={offline}
        />
      }
    >
      <Card title="Status">
        <p>{data?.message ?? 'Loading…'}</p>
      </Card>
    </WidgetFrame>
  )
}
