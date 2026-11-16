// The Echo widget, a first cut: the bridge's state and the number of switches. The pairing code,
// the switches and "Forget pairing" come with the full widget (#493, part 3).
import { useQuery } from '@silas/sdk/react'
import { Card, WidgetFrame } from '@silas/ui'
import { status, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'

const STATE_TEXT = {
  stopped: 'Not running',
  'needs-setup': 'Waiting to pair',
  ready: 'Paired',
  failing: 'Not responding',
} as const

export default function Widget() {
  const { data } = useQuery(status, {}, { refreshOn: [updated] })
  return (
    <WidgetFrame family="glass" title={manifest.name} width={300}>
      <Card title="Bridge">
        <p>{data === undefined ? 'Loading…' : STATE_TEXT[data.state]}</p>
        <p>{data === undefined ? '' : `${String(data.switches)} switches`}</p>
      </Card>
    </WidgetFrame>
  )
}
