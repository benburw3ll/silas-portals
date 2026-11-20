// The import: the owner picks one or more "Your Orders" CSVs from Amazon's data export, and each
// goes to amazon.import as text. A file over 4 MB goes in pieces, each with the header row, one
// call per piece. With nothing imported yet the widget shows the setup card: how to get the file.
import { useAction } from '@silas/sdk/react'
import { Button, Card } from '@silas/ui'
import { useRef, useState } from 'react'
import { basket, importOrders, orders, overview } from '../contract.ts'
import { counted, PIECE_BYTES, splitCsv } from './format.ts'
import { muted } from './shared.tsx'

type Note = { kind: 'busy' | 'done'; text: string } | { kind: 'error'; text: string }

/** The file input and its result line. `label` is the button's words. */
export function ImportButton({ label }: { label: string }) {
  const run = useAction(importOrders, { invalidates: [overview, orders, basket] })
  const picker = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState<Note | null>(null)

  async function importFiles(files: File[]) {
    let added = 0
    let updated = 0
    let skipped = 0
    try {
      for (const [f, file] of files.entries()) {
        const text = await file.text()
        const pieces = file.size > PIECE_BYTES ? splitCsv(text, PIECE_BYTES) : [text]
        for (const [p, csv] of pieces.entries()) {
          const where = files.length > 1 ? ` file ${String(f + 1)} of ${String(files.length)}` : ''
          const part =
            pieces.length > 1 ? `, part ${String(p + 1)} of ${String(pieces.length)}` : ''
          setNote({ kind: 'busy', text: `Importing${where}${part}…` })
          const out = await run.mutateAsync({ csv })
          added += out.added
          updated += out.updated
          skipped += out.skipped
        }
      }
      const rest = skipped > 0 ? `; ${counted(skipped, 'row', 'rows')} could not be read` : ''
      setNote({ kind: 'done', text: `Added ${String(added)}, updated ${String(updated)}${rest}.` })
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const busy = note?.kind === 'busy'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
      <input
        ref={picker}
        type="file"
        accept=".csv,text/csv"
        multiple
        aria-label="Choose the orders CSV"
        hidden
        onChange={(e) => {
          const files = [...(e.currentTarget.files ?? [])]
          // Cleared so picking the same file again imports it again.
          e.currentTarget.value = ''
          if (files.length > 0) void importFiles(files)
        }}
      />
      <Button
        variant="primary"
        disabled={busy}
        onClick={() => {
          picker.current?.click()
        }}
      >
        {label}
      </Button>
      {note !== null &&
        (note.kind === 'error' ? (
          <p role="alert" style={{ margin: 0 }}>
            {note.text}
          </p>
        ) : (
          <p aria-live="polite" style={{ ...muted, margin: 0 }}>
            {note.text}
          </p>
        ))}
    </div>
  )
}

/** Nothing imported yet: how to get the file, and the button. */
export function SetupCard() {
  return (
    <Card title="Import your orders" accent="info">
      <p style={{ marginTop: 0 }}>
        Amazon has no way to share your orders directly, so they come from its data export. On
        Amazon, open Account, then Request your data, and ask for Your Orders. When the email
        arrives, download and unzip it, then pick Retail.OrderHistory.1.csv here.
      </p>
      <ImportButton label="Import orders" />
    </Card>
  )
}
