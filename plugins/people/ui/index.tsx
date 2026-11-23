// People's body. The screens are in docs/design/people.md.
import { WidgetFrame } from '@silas/ui'
import { manifest } from '../manifest.ts'

export default function Widget() {
  return (
    <WidgetFrame family="panel" title={manifest.name} width={300}>
      <p>No one here yet. Add a person by name; the rest can wait.</p>
    </WidgetFrame>
  )
}
