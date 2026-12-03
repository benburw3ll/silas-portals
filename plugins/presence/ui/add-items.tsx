// The "Add items" fold of Presence's Items card (#1377, ADR-0084 decision 8): the owner picks the
// exporter's zip or item plists, ./export-file.ts reads them here, the names found are listed and
// ticked, and "Add n" sends only the ticked items' names and keys to presence.importItems. The
// file's bytes never reach state; the keys leave it once added or closed, and nothing is stored.
import { useCore } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { importItems, MAX_ITEMS } from '../contract.ts'
import { alertLine, line, muted, quiet, row } from './apple.tsx'
import { pickTooBig, plainName, readExport, TOO_BIG, type FoundItem } from './export-file.ts'

const name: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--wb-text)',
}

type Note =
  | { kind: 'reading' }
  | { kind: 'sending' }
  | { kind: 'empty'; text: string }
  | { kind: 'done'; added: number; updated: number }
  | { kind: 'error'; text: string }

interface Found {
  items: FoundItem[]
  ticked: boolean[]
  unread: number
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`

/** "1 file in it couldn't be read, so its item is left out." */
const unreadLine = (n: number) =>
  `${plural(n, 'file', 'files')} in it couldn't be read, so ${n === 1 ? 'its item is' : 'their items are'} left out.`

/** The "Add items" fold: the export picked, its items listed and ticked, and "Add n". */
export function AddItems(props: { offline: boolean; onAdded: () => void; onClose: () => void }) {
  const core = useCore()
  const picker = useRef<HTMLInputElement>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const busy = note?.kind === 'reading' || note?.kind === 'sending'
  const n = found === null ? 0 : found.ticked.filter(Boolean).length

  async function read(files: File[]) {
    setFound(null)
    // Too many files, or too many bytes in all, is refused before any of them is read.
    if (pickTooBig(files.map((f) => f.size))) {
      setNote({ kind: 'error', text: TOO_BIG })
      return
    }
    setNote({ kind: 'reading' })
    try {
      // The bytes stay in this call's locals: only the names and keys reach state.
      const out = await readExport(
        await Promise.all(
          files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
        ),
      )
      if (!out.ok) {
        setNote({ kind: 'error', text: out.why })
        return
      }
      if (out.items.length === 0) {
        const none = 'No items were found in that export.'
        setNote({
          kind: 'empty',
          text: out.unread > 0 ? `${none} ${unreadLine(out.unread)}` : none,
        })
        return
      }
      setFound({ items: out.items, ticked: out.items.map(() => true), unread: out.unread })
      setNote(null)
    } catch {
      setNote({ kind: 'error', text: "That file couldn't be read as an export." })
    }
  }

  async function add(f: Found) {
    // Only the ticked items' names and keys: nothing else of the file.
    const chosen = f.items.filter((_, i) => f.ticked[i] === true)
    setNote({ kind: 'sending' })
    try {
      const out = await core.call(importItems, {
        items: chosen.map((it) => ({ name: it.name, key: it.key })),
      })
      setFound(null)
      setNote({ kind: 'done', added: out.added, updated: out.updated })
      props.onAdded()
    } catch (err) {
      setNote({
        kind: 'error',
        text: `That didn't work: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  let message: ReactNode = null
  if (note?.kind === 'reading') message = <p style={line}>Reading the file…</p>
  else if (note?.kind === 'sending') message = <p style={line}>Adding…</p>
  else if (note?.kind === 'empty') message = <p style={line}>{note.text}</p>
  else if (note?.kind === 'done') {
    message = (
      <p data-testid="presence-added" style={line}>
        Added <Num>{note.added}</Num>, updated <Num>{note.updated}</Num>.
      </p>
    )
  } else if (note?.kind === 'error') {
    message = (
      <p role="alert" style={alertLine}>
        {note.text}
      </p>
    )
  }

  return (
    <div role="group" aria-label="Add items" style={{ display: 'grid', gap: 6 }}>
      <input
        ref={picker}
        type="file"
        accept=".zip,.plist,application/zip"
        multiple
        aria-label="Export file"
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          // Cleared, so nothing of the pick stays on the field and the same file reads again.
          e.currentTarget.value = ''
          if (files.length > 0) void read(files)
        }}
      />
      {found === null ? (
        <>
          <p style={{ ...muted, margin: 0 }}>
            Pick the zip the OpenTagViewer exporter wrote, or the item .plist files in it.
          </p>
          <p style={{ ...row, margin: 0 }}>
            <Button
              disabled={busy || props.offline}
              onClick={() => {
                picker.current?.click()
              }}
            >
              Choose the export
            </Button>
            <Button style={quiet} onClick={props.onClose}>
              Close
            </Button>
          </p>
        </>
      ) : (
        <>
          <p style={{ ...line, margin: 0 }}>
            Found {plural(found.items.length, 'item', 'items')}.
            {found.unread > 0 ? ` ${unreadLine(found.unread)}` : null}
          </p>
          {/* An item's name is outside text (ADR-0059): shown as text only. */}
          <ul data-testid="presence-found" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {found.items.map((it, i) => (
              <li key={`${String(i)}-${it.name}`}>
                <label style={{ ...row, minHeight: 28, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={found.ticked[i] === true}
                    onChange={(e) => {
                      const on = e.currentTarget.checked
                      setFound((f) =>
                        f === null
                          ? f
                          : { ...f, ticked: f.ticked.map((t, j) => (j === i ? on : t)) },
                      )
                    }}
                    style={{ margin: 0, accentColor: 'var(--wb-tone-info)' }}
                  />
                  <span style={{ ...name, flex: 1 }}>{plainName(it.name)}</span>
                </label>
              </li>
            ))}
          </ul>
          {n > MAX_ITEMS ? (
            <p style={{ ...alertLine, margin: 0 }}>
              At most {MAX_ITEMS} items are kept: untick {n - MAX_ITEMS}.
            </p>
          ) : null}
          <p style={{ ...row, margin: 0 }}>
            <Button
              variant="primary"
              disabled={n === 0 || n > MAX_ITEMS || busy || props.offline}
              onClick={() => {
                void add(found)
              }}
            >
              Add <Num>{n}</Num>
            </Button>
            <Button
              style={quiet}
              disabled={busy}
              onClick={() => {
                // Closing drops the keys read from the file.
                setFound(null)
                setNote(null)
                props.onClose()
              }}
            >
              Cancel
            </Button>
          </p>
        </>
      )}
      <p style={{ ...muted, margin: 0 }}>
        The file is read here. Only the keys of the items you add are kept, encrypted; the file is
        not.
      </p>
      {message === null ? null : <div aria-live="polite">{message}</div>}
    </div>
  )
}
