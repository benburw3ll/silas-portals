// Deals's widget (widget lane).
import { WidgetFrame } from '@silas/ui'
import { manifest } from '../manifest.ts'

export default function Widget() {
  return (
    <WidgetFrame family="panel" title={manifest.name} width={300}>
      <p>Deals</p>
    </WidgetFrame>
  )
}
