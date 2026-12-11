// The Findings card on the System page (#505, moved from Settings by #613): what the owner noted about the app, from the
// finding hotkey or "Clunky:" in Telegram, newest first, each with its time, where from, its words
// and a thumbnail of its capture that opens full size in the card. Delete removes the finding and
// its capture. The export to a folder of the owner's is the CLI's (ADR-0013).
import { Button, Card } from '@silas/ui'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { authHeaders, readBoot } from '../boot.ts'
import { coreKey, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'
import css from './FindingsCard.module.css'

export const Finding = z.object({
  id: z.number(),
  text: z.string(),
  source: z.enum(['hotkey', 'telegram']),
  createdAt: z.string(),
  hasCapture: z.boolean(),
})
export type Finding = z.infer<typeof Finding>
const Findings = z.object({ findings: z.array(Finding) })
const Deleted = z.object({ deleted: z.boolean() })

const FROM: Record<Finding['source'], string> = { hotkey: 'Hotkey', telegram: 'Telegram' }
/** The newest shown, each fetching its capture: the rest are a line away in the CLI. */
export const SHOWN = 20

/** A capture's PNG, or null when there is none to show; `signal` stops it when its row goes. */
export type CaptureFetch = (id: number, signal: AbortSignal) => Promise<Blob | null>

/** The capture under the hub's own token: an image can't send one, so it is fetched. */
const fetchCapture: CaptureFetch = async (id, signal) => {
  const boot = await readBoot()
  const res = await fetch(`${boot.coreUrl}/v1/findings/${String(id)}/capture`, {
    headers: authHeaders(boot),
    signal,
  })
  return res.ok ? await res.blob() : null
}

export function FindingsCard({ capture = fetchCapture }: { capture?: CaptureFetch }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const list = useCoreGet('/v1/findings', Findings)
  const remove = useMutation<z.output<typeof Deleted>, CoreError, number>({
    mutationFn: (id) => client.request('DELETE', `/v1/findings/${String(id)}`, Deleted),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey('/v1/findings') }),
  })
  const all = list.data?.findings ?? []
  const findings = all.slice(0, SHOWN)
  return (
    <Card title="Findings">
      <p className={styles.muted}>
        What you noted about the app, from the finding hotkey or a Telegram message starting with
        “Clunky:”. To hand them to a findings run, export them to a folder you name:{' '}
        <code>cli findings export &lt;folder&gt;</code>
      </p>
      <LoadLine read={list} />
      {list.data !== undefined && findings.length === 0 && (
        <p className={styles.muted}>No findings yet.</p>
      )}
      {findings.length > 0 && (
        <ul className={css.list}>
          {findings.map((f) => (
            <FindingRow
              key={f.id}
              finding={f}
              capture={capture}
              deleting={remove.isPending && remove.variables === f.id}
              onDelete={() => {
                remove.mutate(f.id)
              }}
            />
          ))}
        </ul>
      )}
      {all.length > SHOWN && (
        <p className={styles.muted}>
          {String(all.length - SHOWN)} older ones: <code>cli findings list</code> shows them all.
        </p>
      )}
      {remove.error !== null && <p className={styles.error}>{remove.error.message}</p>}
    </Card>
  )
}

function FindingRow({
  finding,
  capture,
  deleting,
  onDelete,
}: {
  finding: Finding
  capture: CaptureFetch
  deleting: boolean
  onDelete: () => void
}) {
  const src = useCapture(finding, capture)
  const [open, setOpen] = useState(false)
  // Delete asks once in place (#824): a finding and its capture can't be brought back.
  const [asking, setAsking] = useState(false)
  const name = `finding ${String(finding.id)}`
  return (
    <li className={css.row}>
      <div className={css.meta}>
        <span className={styles.muted}>
          {new Date(finding.createdAt).toLocaleString([], {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}{' '}
          · {FROM[finding.source]}
        </span>
        {asking && (
          <Button disabled={deleting} aria-label={`Yes, delete ${name}`} onClick={onDelete}>
            Yes, delete
          </Button>
        )}
        {/* The same button turns into Keep, so a second press on the same spot deletes nothing. */}
        <Button
          disabled={deleting}
          aria-label={asking ? `Keep ${name}` : `Delete ${name}`}
          onClick={() => {
            setAsking(!asking)
          }}
        >
          {asking ? 'Keep' : 'Delete'}
        </Button>
      </div>
      <div className={css.head}>
        {src !== null && src !== MISSING && (
          <button
            type="button"
            className={css.thumbButton}
            aria-label={open ? `Close the capture of ${name}` : `Open the capture of ${name}`}
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
            }}
          >
            <img className={css.thumb} src={src} alt="" />
          </button>
        )}
        {/* The thumbnail's place while its capture loads, so the note doesn't move when it lands. */}
        {finding.hasCapture && src === null && <span className={css.thumbWait} aria-hidden />}
        <div className={css.body}>
          <p className={css.text}>{finding.text}</p>
          {src === MISSING && <span className={styles.muted}>Capture unavailable</span>}
        </div>
      </div>
      {open && src !== null && src !== MISSING && (
        <img className={css.full} src={src} alt={`The capture of ${name}`} />
      )}
    </li>
  )
}

const MISSING = 'missing'

/**
 * The capture as an object URL while the row shows, revoked when it goes; null without one or
 * until it loads; MISSING when it couldn't be read. A download still running when the row goes
 * is stopped.
 */
function useCapture(finding: Finding, capture: CaptureFetch): string | null {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    if (!finding.hasCapture || typeof URL.createObjectURL !== 'function') return
    let url: string | null = null
    const stop = new AbortController()
    capture(finding.id, stop.signal).then(
      (blob) => {
        if (stop.signal.aborted) return
        url = blob === null ? null : URL.createObjectURL(blob)
        setSrc(url ?? MISSING)
      },
      (err: unknown) => {
        // Stopped because the row went: nothing waits for it.
        if (stop.signal.aborted) return
        console.error('A capture could not be read', err)
        setSrc(MISSING)
      },
    )
    return () => {
      stop.abort()
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [finding.id, finding.hasCapture, capture])
  return src
}
