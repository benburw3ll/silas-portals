// The finding box (#505): one line, taking the focus. Enter hands the line to the shell, which
// saves it with the capture it took before the box opened and closes the box; Escape discards
// both. The box has no core token and no other way out: the shell's one command for it is
// `finding_save`, and it asks to close through its title alone.
import { useState, type KeyboardEvent } from 'react'
import styles from './FindingBox.module.css'

export const MAX_FINDING_CHARS = 2000

/** What the page asks of its window: save the line (the shell closes the box), or close it. */
export interface FindingShell {
  save(text: string): Promise<void>
  close(): void
}

export function FindingBox({ shell }: { shell: FindingShell }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // The Enter or Escape that ends an input method's composition is the composition's.
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      shell.close()
      return
    }
    if (e.key !== 'Enter' || busy) return
    e.preventDefault()
    const line = text.trim()
    if (line === '') return
    setBusy(true)
    setError(null)
    // Saved, it stays busy until the shell closes the box, so a second Enter saves nothing.
    shell.save(line).then(
      () => undefined,
      (err: unknown) => {
        // The box keeps its words; the shell's command answers why with a line of text.
        setBusy(false)
        setError(err instanceof Error ? err.message : String(err))
      },
    )
  }

  return (
    <div className={styles.box}>
      <input
        className={styles.field}
        aria-label="Save a finding"
        placeholder="What did you notice? Enter saves, Escape discards."
        value={text}
        maxLength={MAX_FINDING_CHARS}
        spellCheck
        autoFocus
        // Read-only, not disabled, while it saves: the field keeps the focus, so Escape works.
        readOnly={busy}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={onKey}
      />
      {/* Between Enter and the shell closing the box (#882): a sign that it took the line. */}
      {busy && error === null && <p className={styles.note}>Saving…</p>}
      {error !== null && (
        <p className={styles.error} role="alert" title={`Not saved: ${error}`}>
          Not saved: {error}
        </p>
      )}
    </div>
  )
}
