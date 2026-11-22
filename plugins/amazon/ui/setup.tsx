// Set-up, a fold at the foot of the body, open only while the portal has nothing yet: the
// browser link with the one step that is missing, the store, and Import for the export. New
// orders come from the export until the owner decides how Amazon's order pages are read.
import type { CSSProperties } from 'react'
import { ImportButton } from './import.tsx'
import { muted, type Overview } from './shared.tsx'

const fold: CSSProperties = {
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  padding: '8px 10px',
}

/** The one browser step still missing, or null when the link is ready. */
export function missingStep(data: Overview): string | null {
  const s = data.source
  if (!s.linked) return 'Link a browser in Settings'
  if (s.attention === 'Sign in to Amazon in your browser') return s.attention
  if (data.store !== null && !s.allowed) return 'Allow the Amazon host in the extension'
  return null
}

/** Whether the portal is still needs-setup: nothing imported and nothing read. */
export const needsSetup = (data: Overview): boolean =>
  data.lines === 0 && data.source.readAt === null

export function SetupFold({ data }: { data: Overview }) {
  const step = missingStep(data)
  return (
    <details open={needsSetup(data)} style={fold} data-testid="amazon-setup">
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Set-up</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
        <p style={{ margin: 0 }}>
          <strong>Browser:</strong> {step ?? 'linked'}
          {data.source.linked && data.source.away ? ' (closed now)' : ''}
        </p>
        <p style={{ margin: 0 }}>
          <strong>Store:</strong>{' '}
          {data.store ?? 'none yet: pick your Amazon store on the hub’s Portals page'}
        </p>
        <p style={{ ...muted, margin: 0 }}>
          Your orders come from Amazon's export for now. On Amazon, open Account, then Request your
          data, and ask for Your Orders. When the email arrives, download and unzip it, then pick
          Retail.OrderHistory.1.csv here.
        </p>
        <ImportButton label={data.lines === 0 ? 'Import orders' : 'Import a newer export'} />
      </div>
    </details>
  )
}
