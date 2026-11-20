// GitHub's widget. A stub with the contract's shape: the body lane replaces it with the runners,
// the pull requests by repository and their links.
import { useLatest, useQuery } from '@silas/sdk/react'
import { WidgetFrame } from '@silas/ui'
import { status, updated } from '../contract.ts'
import { manifest } from '../manifest.ts'

export default function Widget() {
  const fetched = useQuery(status, {})
  const live = useLatest(updated)
  const data = live?.payload ?? fetched.data
  return (
    <WidgetFrame family="panel" title={manifest.name} width={720}>
      <p>{data === undefined ? 'Loading…' : `${String(data.totals.open)} open`}</p>
    </WidgetFrame>
  )
}
